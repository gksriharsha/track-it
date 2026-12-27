//! Typical home recipes (`tools/typical_dishes.py`): search and portion valuation.

use rusqlite::Connection;

use crate::family_tests::{refdb, user_db};
use crate::{add_frozen_portion, db, merge_hits_shaped, per_100g_each, store, ToValue};

/// An ingredient picker's search (`dishes` false), or the Food screen's.
fn hits(rc: &Connection, uc: &Connection, q: &str, dishes: bool) -> Vec<i64> {
    let replaced = db::replaced_ids(rc).unwrap();
    merge_hits_shaped(rc, uc, q, vec![], &replaced, false, 40, false, dishes)
        .unwrap()
        .iter()
        .filter_map(|h| h.fdc_id)
        .collect()
}

#[test]
fn an_ingredient_picker_never_offers_a_typical_recipe() {
    let Some(rc) = refdb() else { return };
    let uc = user_db();
    for q in ["pappu", "sambar", "rice", "idli"] {
        let found = hits(&rc, &uc, q, false);
        assert!(found.iter().all(|f| *f < 100_000_000), "{q}: {found:?}");
    }
}

// Always run, even before the reference database is built. Two cooking fats,
// a word containing "oil", a missing ingredient and water in the cooked weight.
fn oil_fixture() -> Connection {
    let rc = Connection::open_in_memory().unwrap();
    rc.execute_batch(
        "CREATE TABLE foods (fdc_id, description, data_type);
         INSERT INTO foods VALUES (1,'Rice dish','typical_recipe'), (2,'Rice','food'), (3,'Oil','food');
         CREATE TABLE food_recipes (fdc_id, cooked_g, piece_noun, piece_g, source, note);
         INSERT INTO food_recipes VALUES (1,100,NULL,NULL,'no source','');
         CREATE TABLE food_recipe_lines (fdc_id, seq, ingredient, ingredient_fdc_id, raw_g, role, note);
         INSERT INTO food_recipe_lines VALUES
            (1,1,'Parboiled rice',2,40,'food',NULL), (1,2,'Oil',3,5,'food',NULL),
            (1,3,'Water',NULL,48,'water',NULL), (1,4,'Ghee',3,5,'food',NULL),
            (1,5,'Curry leaves',NULL,2,'no data',NULL);
         CREATE TABLE nutrients (id, short_name, magnitude, basis, tier, role, display_order);
         INSERT INTO nutrients VALUES (1008,'Energy','kcal','','','primary',1),
                                      (1003,'Protein','g','','','primary',2);
         CREATE TABLE food_nutrients (fdc_id, nutrient_id, value_kind, amount, upper_bound);
         INSERT INTO food_nutrients VALUES (2,1008,'measured',300,NULL), (3,1008,'measured',900,NULL),
                                           (2,1003,'measured',8,NULL);",
    ).unwrap();
    rc
}

#[test]
fn oil_choices_preview_and_freeze_the_same_portion() {
    let rc = oil_fixture();
    let mut uc = user_db();
    for factor in [None, Some(0.0), Some(0.5), Some(1.0), Some(1.5)] {
        let item: ToValue = serde_json::from_value(serde_json::json!({
            "fdcId": 1, "oilFactor": factor
        })).unwrap();
        let preview = per_100g_each(&rc, &uc, &[item]).pop().unwrap().unwrap();
        let level = factor.unwrap_or(1.0);
        assert_eq!(preview.energy.lower, 120.0 + 90.0 * level);
        assert_eq!(preview.energy.upper, None, "a missing ingredient stays unknown");
        assert_eq!(preview.protein.lower, 3.2, "parboiled rice isn't oil");
        let id = add_frozen_portion(
            &rc, &mut uc, "2026-12-01", Some("lunch"), store::Source::Food(1), "Rice dish",
            store::Quantity::Grams(150.0), None, &store::Tags::default(), factor,
        ).unwrap();
        let snap = store::snapshot_of(&uc, &id).unwrap().unwrap();
        assert_eq!(snap.basis == store::SnapBasis::Corrected, level != 1.0);
        assert_eq!(snap.corrected_at.is_some(), level != 1.0);
        assert_eq!(snap.components.len(), if level == 0.0 { 2 } else { 4 });
        let parts = snap.components.iter().map(|c| {
            let v = c.values.iter().find(|(id, _)| *id == 1008)
                .map(|(_, v)| v.clone()).unwrap_or(crate::NutrientValue::Absent);
            crate::contribution_of(c, v)
        }).collect::<Vec<_>>();
        let saved = crate::sum(&parts);
        assert_eq!(saved.lower, preview.energy.lower * 1.5);
        assert_eq!(saved.coverage, preview.energy.coverage);
    }
}

#[test]
fn a_failed_oil_adjustment_leaves_no_unadjusted_or_partial_log() {
    let rc = oil_fixture();
    let mut uc = user_db();
    uc.execute_batch(
        "CREATE TRIGGER fail_late BEFORE INSERT ON entry_components
         WHEN NEW.description = 'Ghee'
         BEGIN SELECT RAISE(ABORT, 'failed on second fat'); END;",
    ).unwrap();
    let mut save = |fdc_id, oil| add_frozen_portion(
        &rc, &mut uc, "2026-12-01", Some("lunch"), store::Source::Food(fdc_id), "Rice dish",
        store::Quantity::Grams(150.0), None, &store::Tags::default(), Some(oil),
    );
    assert!(save(1, 2.0).is_err());
    assert!(save(2, 0.5).is_err());
    assert!(save(1, 0.5).unwrap_err().contains("failed on second fat"));
    rc.execute("DELETE FROM food_recipe_lines WHERE ingredient_fdc_id = 3", []).unwrap();
    assert!(save(1, 0.5).is_err());
    assert!(store::day(&uc, "2026-12-01").unwrap().is_empty());
}
