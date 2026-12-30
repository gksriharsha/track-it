//! A home estimate describes a weight of cooked food. Its nutrition belongs
//! to that weight, while the log records only what was served.

use std::collections::HashSet;

use rusqlite::Connection;
use serde::Deserialize;
use tauri::{AppHandle, State};

use crate::{
    after_write, db, imported_food, resolve_contribution, store, valid_iso_date,
    ImportNutrientInput, MEALS,
};

#[derive(Debug, Deserialize)]
pub(crate) struct HomeDish {
    logged_on: String,
    meal: String,
    name: String,
    basis_g: f64,
    nutrients: Vec<ImportNutrientInput>,
    /// The net weight the user reviewed, including when using a scale.
    grams: f64,
    gross_g: Option<f64>,
    vessel_ids: Vec<String>,
    cuisine: Option<String>,
    #[serde(default)]
    origin: Option<String>,
    #[serde(default)]
    place: Option<String>,
}

#[tauri::command]
pub(crate) fn log_home_dish(
    dish: HomeDish,
    app: AppHandle,
    refdb: State<'_, db::Db>,
    user: State<'_, store::Store>,
) -> Result<String, String> {
    let out = {
        let refconn = refdb.0.lock().map_err(|e| e.to_string())?;
        let mut conn = user.0.lock().map_err(|e| e.to_string())?;
        log(&refconn, &mut conn, &dish)
    };
    after_write(&app, out)
}

fn log(refconn: &Connection, conn: &mut Connection, dish: &HomeDish) -> Result<String, String> {
    if !valid_iso_date(&dish.logged_on) || !MEALS.contains(&dish.meal.as_str()) {
        return Err("Choose a valid date and meal.".into());
    }
    if dish.name.trim().is_empty() {
        return Err("Give the dish a name.".into());
    }
    if !dish.basis_g.is_finite() || dish.basis_g <= 0.0 {
        return Err("Enter the cooked weight covered by the nutrition values.".into());
    }
    if !dish.grams.is_finite() || dish.grams <= 0.0 {
        return Err("Enter a positive weight for your portion.".into());
    }
    if dish.nutrients.is_empty() {
        return Err("Enter at least one nutrient value.".into());
    }

    // Read the live bowl weights and save the food, entry and frozen values
    // in a single transaction. A failed log must leave no reusable food.
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let (grams, tare) = match (dish.gross_g, dish.vessel_ids.is_empty()) {
        (None, true) => (dish.grams, None),
        (Some(gross_g), false) => {
            let mut seen = HashSet::new();
            if dish.vessel_ids.iter().any(|id| !seen.insert(id)) {
                return Err("Select each bowl only once.".into());
            }
            let (net, tare_g, note) = store::weigh(&tx, gross_g, &dish.vessel_ids)?;
            if (net - dish.grams).abs() > 0.05 {
                return Err("The bowl weight changed. Check your portion and try again.".into());
            }
            (
                net,
                Some(store::Tare {
                    gross_g,
                    tare_g,
                    note: note.ok_or("Select a bowl.")?,
                }),
            )
        }
        _ => return Err("A bowl and its scale reading must be supplied together.".into()),
    };

    let origin = dish
        .origin
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| Some("home".into()));
    store::check_origin(origin.as_deref())?;
    let brand = dish
        .place
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let food = store::CustomFood {
        brand,
        serving_label: Some(store::HOME_ESTIMATE.into()),
        ..imported_food(dish.name.trim(), dish.basis_g, &dish.nutrients)
    };
    let food_id = store::save_custom_food_in(&tx, None, &food)?;
    let source = store::Source::Custom(&food_id);
    let quantity = store::Quantity::Grams(grams);
    let (recipe, components) = resolve_contribution(refconn, &tx, source, &food.name, quantity)?;
    // An unsupported nutrient id would otherwise silently disappear when
    // resolving the panel. Also catch overflow after conversion to per 100 g.
    for n in &dish.nutrients {
        let value = components
            .iter()
            .flat_map(|c| &c.values)
            .find(|(id, _)| *id == n.nutrient_id);
        match value {
            Some((_, crate::NutrientValue::Measured { amount }))
                if amount.is_finite() && (amount * (grams / 100.0)).is_finite() => {}
            _ => return Err(format!("Check the value for nutrient {}.", n.nutrient_id)),
        }
    }
    let snap = store::Snapshot {
        basis: store::SnapBasis::Logged,
        frozen_at: store::now_iso(&tx)?,
        corrected_at: None,
        recipe,
        components,
    };
    let tags = store::Tags {
        origin,
        cuisine: dish.cuisine.clone(),
    };
    let id = store::add(
        &tx,
        &dish.logged_on,
        Some(&dish.meal),
        source,
        &food.name,
        quantity,
        tare.as_ref(),
        &tags,
    )?;
    store::write_snapshot(&tx, &id, &snap)?;
    if tare.is_some() {
        store::touch_vessels(&tx, &dish.vessel_ids)?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::family_tests::{refdb, user_db};
    use crate::{collect_day, nutrient_dim, NutrientValue};
    use std::sync::Mutex;

    const DAY: &str = "2026-10-06";

    fn dish() -> HomeDish {
        HomeDish {
            logged_on: DAY.into(),
            meal: "dinner".into(),
            name: "  Dal  ".into(),
            basis_g: 500.0,
            nutrients: vec![
                ImportNutrientInput {
                    nutrient_id: 1008,
                    amount: 800.0,
                },
                ImportNutrientInput {
                    nutrient_id: 1003,
                    amount: 30.0,
                },
                ImportNutrientInput {
                    nutrient_id: 1093,
                    amount: 0.0,
                },
            ],
            grams: 125.0,
            gross_g: None,
            vessel_ids: vec![],
            cuisine: Some(" Indian ".into()),
            origin: None,
            place: None,
        }
    }

    #[test]
    fn recent_home_dishes_lists_reusable_estimates_and_scales_different_portions() {
        let Some(rc) = refdb() else { return };
        let mut uc = user_db();
        let id = log(&rc, &mut uc, &dish()).unwrap();
        let first = store::entry_by_id(&uc, &id).unwrap();
        let food_id = first.custom_food_id.clone().unwrap();

        let recent = store::recent_home_dishes(&uc, DAY, 10).unwrap();
        assert_eq!(recent.len(), 1);
        assert_eq!(recent[0].custom_food_id.as_deref(), Some(food_id.as_str()));
        assert_eq!(recent[0].last_grams, 125.0);

        // Reuse the saved per-100g food on a later day with a different portion (250 g = 2x).
        let source = store::Source::Custom(&food_id);
        let qty = store::Quantity::Grams(250.0);
        let (recipe, components) = resolve_contribution(&rc, &uc, source, "Dal", qty).unwrap();
        let snap = store::Snapshot {
            basis: store::SnapBasis::Logged,
            frozen_at: store::now_iso(&uc).unwrap(),
            corrected_at: None,
            recipe,
            components,
        };
        let reuse_id = store::add(
            &uc,
            "2026-10-08",
            Some("lunch"),
            source,
            "Dal",
            qty,
            None,
            &store::Tags::default(),
        )
        .unwrap();
        store::write_snapshot(&uc, &reuse_id, &snap).unwrap();

        let dim = nutrient_dim(&rc).unwrap();
        let user = store::Store(Mutex::new(uc));
        let (_, breakdowns, _) = collect_day(&rc, &user, &dim, "2026-10-08").unwrap();
        // 800 kcal / 500 g = 160 kcal / 100 g => 250 g = 400 kcal
        assert!((breakdowns[0].energy.as_ref().unwrap().lower - 400.0).abs() < 1e-6);
    }

    #[test]
    fn weighed_restaurant_estimate_preserves_origin_and_place() {
        let Some(rc) = refdb() else { return };
        let mut uc = user_db();
        let input = HomeDish {
            name: "Pad Thai".into(),
            origin: Some("ordered_in".into()),
            place: Some(" Thai Express ".into()),
            ..dish()
        };
        let id = log(&rc, &mut uc, &input).unwrap();
        let e = store::entry_by_id(&uc, &id).unwrap();
        assert_eq!(e.origin.as_deref(), Some("ordered_in"));
        let food = store::get_custom_food(&uc, e.custom_food_id.as_deref().unwrap()).unwrap();
        assert_eq!(food.brand.as_deref(), Some("Thai Express"));
        assert!(food.is_home_estimate());
    }

    #[test]
    fn only_the_food_in_the_bowl_counts_and_unknowns_stay_unknown() {
        let Some(rc) = refdb() else { return };
        let mut uc = user_db();
        let bowl = store::save_vessel(&uc, None, "Bowl", 180.0).unwrap();
        let spoon = store::save_vessel(&uc, None, "Spoon", 20.0).unwrap();
        let input = HomeDish {
            gross_g: Some(325.0),
            vessel_ids: vec![bowl, spoon],
            ..dish()
        };
        let id = log(&rc, &mut uc, &input).unwrap();
        let e = store::entry_by_id(&uc, &id).unwrap();
        assert_eq!(e.description, "Dal");
        assert_eq!(e.origin.as_deref(), Some("home"));
        assert_eq!(e.cuisine.as_deref(), Some("Indian"));
        assert_eq!(
            (e.grams, e.gross_g, e.tare_g),
            (Some(125.0), Some(325.0), Some(200.0))
        );
        assert_eq!(e.tare_note.as_deref(), Some("Bowl + Spoon"));
        assert!(store::list_vessels(&uc)
            .unwrap()
            .iter()
            .all(|v| v.last_used_at.is_some()));
        let food = store::get_custom_food(&uc, e.custom_food_id.as_deref().unwrap()).unwrap();
        assert!(food.is_home_estimate());
        assert_eq!(food.serving_g, 500.0);
        assert_eq!((food.brand, food.piece_noun, e.pieces), (None, None, None));
        let snap = store::snapshot_of(&uc, &id).unwrap().unwrap();
        let c = &snap.components[0];
        assert!(c.description.contains("from an estimate"));
        assert_eq!(c.quantity, store::SnapQuantity::Grams(125.0));
        assert!(c
            .values
            .contains(&(1003, NutrientValue::Measured { amount: 6.0 })));
        assert!(c
            .values
            .contains(&(1093, NutrientValue::Measured { amount: 0.0 })));
        assert!(!c.values.iter().any(|(id, _)| *id == 1004));
        let dim = nutrient_dim(&rc).unwrap();
        let user = store::Store(Mutex::new(uc));
        let (_, breakdowns, _) = collect_day(&rc, &user, &dim, DAY).unwrap();
        assert_eq!(breakdowns[0].energy.as_ref().unwrap().lower, 200.0);
    }

    #[test]
    fn a_second_paste_offers_one_weighed_repeat_without_miscategorising_the_dish() {
        let Some(rc) = refdb() else { return };
        let mut uc = user_db();
        log(&rc, &mut uc, &dish()).unwrap();
        let later = HomeDish {
            logged_on: "2026-10-07".into(),
            basis_g: 100.0,
            grams: 220.0,
            ..dish()
        };
        let id = log(&rc, &mut uc, &later).unwrap();
        let e = store::entry_by_id(&uc, &id).unwrap();
        assert_eq!((e.grams, e.tare_g, e.gross_g), (Some(220.0), None, None));
        let foods = store::search_custom_foods(&uc, "dal", 10, true).unwrap();
        assert_eq!(foods.len(), 1);
        assert_eq!(e.custom_food_id.as_ref(), Some(&foods[0].id));
        assert!(store::search_custom_foods(&uc, "dal", 10, false)
            .unwrap()
            .is_empty());
        assert!(store::list_custom_foods(&uc).unwrap().is_empty());
        assert!(store::dates_with_existing_imports(&uc, &[DAY.into()])
            .unwrap()
            .is_empty());
        assert!(store::recent_restaurant_dishes(&uc, DAY, 10)
            .unwrap()
            .is_empty());
        let repeat = store::frequent_foods_at(&uc, DAY, 10, Some("dinner")).unwrap();
        assert_eq!(repeat.len(), 1);
        assert!(!repeat[0].restaurant);
        assert_eq!(repeat[0].last_grams, 220.0);
        assert_eq!(repeat[0].custom_food_id, e.custom_food_id);
        let tags = store::recall_tags(&uc, store::Source::Custom(&foods[0].id)).unwrap();
        assert_eq!(tags.origin.as_deref(), Some("home"));
        let dim = nutrient_dim(&rc).unwrap();
        let user = store::Store(Mutex::new(uc));
        let (_, breakdowns, _) = collect_day(&rc, &user, &dim, &later.logged_on).unwrap();
        let energy = breakdowns[0].energy.as_ref().unwrap();
        assert!((energy.lower - 1760.0).abs() < 1e-6);
    }

    #[test]
    fn a_restaurant_dish_of_the_same_name_is_a_separate_search_result() {
        let Some(rc) = refdb() else { return };
        let mut uc = user_db();
        log(&rc, &mut uc, &dish()).unwrap();
        let restaurant = crate::ImportRowInput {
            logged_on: DAY.into(),
            meal: "lunch".into(),
            description: "Dal".into(),
            nutrients: dish().nutrients,
            source_row: 1,
            origin: Some("eaten_out".into()),
            cuisine: None,
            grams: Some(500.0),
            piece_noun: Some("portion".into()),
            place: None,
        };
        crate::import_one_row(&rc, &mut uc, &restaurant).unwrap();
        let own = store::search_custom_foods(&uc, "dal", 10, true).unwrap();
        assert_eq!(own.len(), 2);
        let hits = crate::merge_hits(&rc, &uc, "dal", own, &[], false, 10).unwrap();
        assert!(hits.iter().any(|hit| hit.data_type == "restaurant_dish"));
        assert!(hits
            .iter()
            .any(|hit| hit.data_type == "custom_food"
                && hit.note.as_deref() == Some("Home estimate")));
        let restaurants = store::recent_restaurant_dishes(&uc, DAY, 10).unwrap();
        assert_eq!(restaurants.len(), 1);
        assert_eq!(restaurants[0].last_pieces, Some(1.0));
    }

    #[test]
    fn bad_input_or_a_failed_snapshot_leaves_no_food_or_entry() {
        let Some(rc) = refdb() else { return };
        let mut uc = user_db();
        let bowl = store::save_vessel(&uc, None, "Bowl", 180.0).unwrap();
        for bad in [
            HomeDish {
                grams: 0.0,
                ..dish()
            },
            HomeDish {
                basis_g: f64::NAN,
                ..dish()
            },
            HomeDish {
                logged_on: "2026-02-31".into(),
                ..dish()
            },
            HomeDish {
                meal: "other".into(),
                ..dish()
            },
            HomeDish {
                name: " ".into(),
                ..dish()
            },
            HomeDish {
                nutrients: vec![],
                ..dish()
            },
            HomeDish {
                gross_g: Some(125.0),
                ..dish()
            },
            HomeDish {
                vessel_ids: vec![bowl.clone()],
                ..dish()
            },
        ] {
            assert!(log(&rc, &mut uc, &bad).is_err());
        }
        for (gross, ids) in [
            (180.0, vec![bowl.clone()]),
            (306.0, vec![bowl.clone()]),
            (485.0, vec![bowl.clone(), bowl.clone()]),
            (305.0, vec!["missing".into()]),
        ] {
            let bad = HomeDish {
                gross_g: Some(gross),
                vessel_ids: ids,
                ..dish()
            };
            assert!(log(&rc, &mut uc, &bad).is_err());
        }
        for (nutrient_id, amount) in [(1008, 1.0), (1004, -1.0), (999999, 0.0)] {
            let mut bad = dish();
            bad.nutrients.push(ImportNutrientInput {
                nutrient_id,
                amount,
            });
            assert!(log(&rc, &mut uc, &bad).is_err());
        }
        uc.execute_batch(
            "CREATE TRIGGER fail BEFORE INSERT ON entry_snapshots
                          BEGIN SELECT RAISE(ABORT, 'snapshot failed'); END;",
        )
        .unwrap();
        let valid = HomeDish {
            gross_g: Some(305.0),
            vessel_ids: vec![bowl],
            ..dish()
        };
        assert!(log(&rc, &mut uc, &valid)
            .unwrap_err()
            .contains("snapshot failed"));
        assert!(store::list_vessels(&uc).unwrap()[0].last_used_at.is_none());
        assert!(store::day(&uc, DAY).unwrap().is_empty());
        let count: i64 = uc
            .query_row("SELECT count(*) FROM custom_foods", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 0);
    }
}
