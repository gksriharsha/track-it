//! Your own measures: what one of your bowls of a dish weighs, or one of your
//! rotis, weighed once and counted after.
//!
//! A measure belongs to one food, because a bowl of dal and the same bowl of
//! rice are different weights. It is only ever a way to type an amount: an
//! entry logged by it stores grams like any other, so changing or dropping a
//! measure never moves a day already logged.
//!
//! A ladle is the exception that measures anything (`food` = 'any'): what a
//! ladleful of batter weighs is near enough what one of sambar does. A piece
//! of a dish can then be counted in ladles — one dosa is one ladle of batter,
//! one idli half — and follows the ladle if it is weighed again.

use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::State;

use crate::store::{self, now_iso};

/// The `food` of a ladle, which measures any food.
pub const ANY: &str = "any";

pub const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS own_measures (
  -- 'food:<fdc id>', 'custom:<id>', 'recipe:<id>' or 'cook:<id>', or 'any'
  -- for a ladle.
  food       TEXT NOT NULL,
  noun       TEXT NOT NULL,
  -- What one weighs. For a piece counted in ladles, what that came to when it
  -- was saved: what it falls back on if the ladle is later dropped.
  grams      REAL NOT NULL CHECK (grams > 0),
  -- A piece counted in ladles: which ladle, and how many of it.
  ladle      TEXT,
  ladles     REAL CHECK (ladles IS NULL OR ladles > 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (food, noun),
  CHECK ((ladle IS NULL) = (ladles IS NULL))
);
"#;

/// Creates the table, and rebuilds the one-measure-per-food shape it had
/// before a food could be counted several ways.
pub fn init(conn: &Connection) -> Result<(), String> {
    let old: bool = conn
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE name = 'own_measures')
                AND NOT EXISTS (SELECT 1 FROM pragma_table_info('own_measures') WHERE name = 'ladle')",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if old {
        conn.execute_batch("ALTER TABLE own_measures RENAME TO own_measures_v1;")
            .map_err(|e| e.to_string())?;
    }
    conn.execute_batch(SCHEMA).map_err(|e| e.to_string())?;
    if old {
        conn.execute_batch(
            "INSERT INTO own_measures (food, noun, grams, updated_at)
               SELECT food, noun, grams, updated_at FROM own_measures_v1;
             DROP TABLE own_measures_v1;",
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Measure {
    pub food: String,
    pub noun: String,
    pub grams: f64,
    pub ladle: Option<String>,
    pub ladles: Option<f64>,
}

/// Every measure, a piece counted in ladles at what its ladle weighs now.
pub fn list(conn: &Connection) -> Result<Vec<Measure>, String> {
    conn.prepare(
        "SELECT m.food, m.noun, COALESCE(m.ladles * l.grams, m.grams), m.ladle, m.ladles
           FROM own_measures m
           LEFT JOIN own_measures l ON l.food = 'any' AND l.noun = m.ladle
          ORDER BY m.updated_at, m.noun",
    )
    .map_err(|e| e.to_string())?
    .query_map([], |r| {
        Ok(Measure { food: r.get(0)?, noun: r.get(1)?, grams: r.get(2)?, ladle: r.get(3)?, ladles: r.get(4)? })
    })
    .map_err(|e| e.to_string())?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|e| e.to_string())
}

/// Sets one of the food's measures, replacing the one of that name. With
/// `ladles`, it is that many of the ladle named, and `grams` is ignored.
pub fn save(
    conn: &Connection,
    food: &str,
    noun: &str,
    grams: f64,
    ladles: Option<(&str, f64)>,
) -> Result<(), String> {
    let noun = noun.trim();
    if noun.is_empty() || noun.chars().count() > 30 {
        return Err("a measure is named in a word or two, up to 30 characters".into());
    }
    let known = ["food:", "custom:", "recipe:", "cook:"];
    if food != ANY && !known.iter().any(|k| food.strip_prefix(k).is_some_and(|id| !id.is_empty())) {
        return Err(format!("{food} does not name a food"));
    }
    let grams = match ladles {
        None => grams,
        Some((ladle, n)) => {
            let each: f64 = conn
                .query_row(
                    "SELECT grams FROM own_measures WHERE food = 'any' AND noun = ?1",
                    [ladle],
                    |r| r.get(0),
                )
                .map_err(|_| format!("there is no {ladle} to count by"))?;
            each * n
        }
    };
    if !(grams.is_finite() && grams > 0.0) {
        return Err("a measure must weigh more than nothing".into());
    }
    conn.execute(
        "INSERT INTO own_measures (food, noun, grams, ladle, ladles, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(food, noun) DO UPDATE SET grams = ?3, ladle = ?4, ladles = ?5, updated_at = ?6",
        params![food, noun, grams, ladles.map(|l| l.0), ladles.map(|l| l.1), now_iso(conn)?],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn list_measures(user: State<'_, store::Store>) -> Result<Vec<Measure>, String> {
    let conn = user.0.lock().map_err(|e| e.to_string())?;
    list(&conn)
}

#[tauri::command]
pub fn save_measure(
    food: String,
    noun: String,
    grams: f64,
    ladle: Option<String>,
    ladles: Option<f64>,
    user: State<'_, store::Store>,
) -> Result<(), String> {
    let conn = user.0.lock().map_err(|e| e.to_string())?;
    save(&conn, &food, &noun, grams, ladle.as_deref().zip(ladles))
}

#[tauri::command]
pub fn delete_measure(food: String, noun: String, user: State<'_, store::Store>) -> Result<(), String> {
    let conn = user.0.lock().map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM own_measures WHERE food = ?1 AND noun = ?2", [&food, &noun])
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        init(&c).unwrap();
        c
    }
    fn grams(c: &Connection, food: &str, noun: &str) -> f64 {
        list(c).unwrap().into_iter().find(|m| m.food == food && m.noun == noun).unwrap().grams
    }

    #[test]
    fn a_food_is_counted_several_ways_and_a_bad_measure_is_refused() {
        let c = db();
        save(&c, "recipe:r1", " bowl ", 180.0, None).unwrap();
        save(&c, "recipe:r1", "bowl", 200.0, None).unwrap();
        save(&c, "recipe:r1", "glass", 60.0, None).unwrap();
        assert_eq!(list(&c).unwrap().len(), 2);
        assert_eq!(grams(&c, "recipe:r1", "bowl"), 200.0);
        assert!(save(&c, "recipe:r1", "", 60.0, None).is_err());
        assert!(save(&c, "recipe:r1", "bowl", 0.0, None).is_err());
        assert!(save(&c, "recipe:r1", "bowl", f64::NAN, None).is_err());
        assert!(save(&c, "bowl", "bowl", 60.0, None).is_err());
        assert!(save(&c, "food:", "bowl", 60.0, None).is_err());
    }

    #[test]
    fn a_dosa_is_a_ladle_of_batter_and_follows_the_ladle() {
        let c = db();
        assert!(save(&c, "recipe:batter", "dosa", 0.0, Some(("ladle", 1.0))).is_err(), "no ladle yet");
        save(&c, ANY, "ladle", 90.0, None).unwrap();
        save(&c, "recipe:batter", "dosa", 0.0, Some(("ladle", 1.0))).unwrap();
        save(&c, "recipe:batter", "idli", 0.0, Some(("ladle", 0.5))).unwrap();
        assert_eq!((grams(&c, "recipe:batter", "dosa"), grams(&c, "recipe:batter", "idli")), (90.0, 45.0));
        // Weighed again: the pieces counted in it move, nothing else does.
        save(&c, ANY, "ladle", 100.0, None).unwrap();
        assert_eq!((grams(&c, "recipe:batter", "dosa"), grams(&c, "recipe:batter", "idli")), (100.0, 50.0));
        // The ladle dropped: a dosa keeps what it last came to when saved.
        c.execute("DELETE FROM own_measures WHERE food = 'any'", []).unwrap();
        assert_eq!(grams(&c, "recipe:batter", "dosa"), 90.0);
    }

    #[test]
    fn the_one_measure_a_food_had_survives_the_rebuild() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE own_measures (food TEXT PRIMARY KEY, noun TEXT NOT NULL,
               grams REAL NOT NULL, updated_at TEXT NOT NULL);
             INSERT INTO own_measures VALUES ('recipe:r1', 'bowl', 180, '2026-12-01T00:00:00Z');",
        )
        .unwrap();
        init(&c).unwrap();
        init(&c).unwrap();
        assert_eq!(grams(&c, "recipe:r1", "bowl"), 180.0);
    }
}
