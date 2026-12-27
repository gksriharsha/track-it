//! Which foods a nutrient came from, over a stretch of days.
//!
//! Read from what each entry was frozen with, so it adds up the way the day
//! does. Only measured amounts are counted: a food with no figure for the
//! nutrient is absent from the list, not shown as supplying none.

use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::State;

use crate::{db, family_index, store};

/// One food as it was logged, and what it supplied of the nutrient.
#[derive(Debug, Serialize, PartialEq)]
pub struct FoodShare {
    pub description: String,
    pub source_kind: String,
    /// Set for a reference food, so it can be given search's short name.
    pub fdc_id: Option<i64>,
    pub name: Option<String>,
    /// In the nutrient's own unit, summed over the period.
    pub amount: f64,
    /// How many times it was logged, and on how many days.
    pub times: i64,
    pub days: i64,
}

/// Every food logged between the two days that has a figure for the nutrient,
/// the largest supplier first.
pub fn foods_for(conn: &Connection, nutrient_id: i64, from: &str, to: &str) -> Result<Vec<FoodShare>, String> {
    conn.prepare(
        // A component's value is per 100 g, or per label serving for a dose,
        // which is the scale `Contribution` sums a day by.
        "SELECT e.description,
                MAX(CASE WHEN e.source_kind = 'food' THEN e.fdc_id END),
                SUM(n.amount * COALESCE(c.grams / 100.0, c.servings)) AS amount,
                COUNT(DISTINCT e.id), COUNT(DISTINCT e.logged_on), e.source_kind
           FROM log_entries e
           JOIN entry_components c ON c.entry_id = e.id
           JOIN entry_nutrients n ON n.entry_id = c.entry_id AND n.ordinal = c.ordinal
          WHERE e.deleted_at IS NULL AND e.logged_on BETWEEN ?2 AND ?3
            AND n.nutrient_id = ?1 AND n.value_kind = 'measured' AND n.amount > 0
          GROUP BY e.description, e.source_kind
          ORDER BY amount DESC, e.description",
    )
    .map_err(|e| e.to_string())?
    .query_map(params![nutrient_id, from, to], |r| {
        Ok(FoodShare {
            description: r.get(0)?,
            fdc_id: r.get(1)?,
            name: None,
            amount: r.get(2)?,
            times: r.get(3)?,
            days: r.get(4)?,
            source_kind: r.get(5)?,
        })
    })
    .map_err(|e| e.to_string())?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|e| e.to_string())
}

/// Async for the same reason as `get_day`: the short names wait on the index.
#[tauri::command(async)]
pub fn nutrient_foods(
    nutrient_id: i64,
    from: String,
    to: String,
    refdb: State<'_, db::Db>,
    user: State<'_, store::Store>,
) -> Result<Vec<FoodShare>, String> {
    let index = family_index(&refdb);
    let mut foods = {
        let conn = user.0.lock().map_err(|e| e.to_string())?;
        foods_for(&conn, nutrient_id, &from, &to)?
    };
    if let Some(index) = &index {
        for f in foods.iter_mut() {
            f.name = f.fdc_id.and_then(|id| index.entry_name(id, &f.description));
        }
    }
    Ok(foods)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One entry of one component, frozen with one value for nutrient 1089.
    fn entry(c: &Connection, id: &str, day: &str, name: &str, grams: f64, kind: &str, per100: Option<f64>) {
        c.execute(
            "INSERT INTO log_entries (id, logged_on, meal, fdc_id, description, grams, created_at, updated_at)
             VALUES (?1, ?2, 'lunch', ?3, ?4, ?5, 't', 't')",
            params![id, day, name.len() as i64, name, grams],
        )
        .unwrap();
        c.execute("INSERT INTO entry_snapshots (entry_id, frozen_at, basis) VALUES (?1, 't', 'logged')", [id])
            .unwrap();
        c.execute(
            "INSERT INTO entry_components (entry_id, ordinal, description, grams, has_data)
             VALUES (?1, 0, ?2, ?3, 1)",
            params![id, name, grams],
        )
        .unwrap();
        c.execute(
            "INSERT INTO entry_nutrients (entry_id, ordinal, nutrient_id, value_kind, amount)
             VALUES (?1, 0, 1089, ?2, ?3)",
            params![id, kind, per100],
        )
        .unwrap();
    }

    #[test]
    fn foods_are_ranked_by_what_they_supplied_and_only_measured_values_count() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(store::SCHEMA).unwrap();
        entry(&c, "a", "2026-10-01", "Spinach", 100.0, "measured", Some(2.7));
        entry(&c, "b", "2026-10-02", "Spinach", 50.0, "measured", Some(2.7));
        entry(&c, "c", "2026-10-02", "Lentils", 200.0, "measured", Some(3.3));
        entry(&c, "d", "2026-10-02", "Rice", 200.0, "measured_zero", None);
        entry(&c, "e", "2026-10-09", "Lentils", 200.0, "measured", Some(3.3));
        c.execute("UPDATE log_entries SET deleted_at = 't' WHERE id = 'b'", []).unwrap();

        let got = foods_for(&c, 1089, "2026-10-01", "2026-10-07").unwrap();
        let names: Vec<_> = got.iter().map(|f| (f.description.as_str(), f.fdc_id, f.times, f.days)).collect();
        assert_eq!(names, vec![("Lentils", Some(7), 1, 1), ("Spinach", Some(7), 1, 1)]);
        assert_eq!(got[0].source_kind, "food");
        assert!((got[0].amount - 6.6).abs() < 1e-9);
        assert!((got[1].amount - 2.7).abs() < 1e-9);
    }
}
