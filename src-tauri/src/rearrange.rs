//! Rearranging what is already logged: having it again on another day, moving
//! it to the sitting or the day it belonged to, putting a sitting in order,
//! and changing what went into one helping of a dish.
//!
//! Three different things happen here, and they must not be confused.
//!
//! - A COPY is a new entry. It is something eaten again, so it is valued as
//!   the food stands now — the same entry the long way round would write, as
//!   a one-tap row's is. Nothing is carried over from the old snapshot.
//! - A MOVE and a REORDER are the same entry, said to have been had somewhere
//!   else. Its frozen values are not touched: where an entry stands is not
//!   nutrition.
//! - A change to one ingredient of a helping is a correction, recorded as one.

use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, State};

use crate::{add_frozen, after_write, check_meal_filter, db, store};

/// What a copy wrote, and what it could not.
#[derive(Debug, Serialize)]
pub struct Copied {
    /// The new entries, in the order asked for. What an Undo removes.
    pub ids: Vec<String>,
    /// The names of what was not copied, because it can no longer be logged:
    /// a food or recipe since deleted, a pot since finished.
    pub skipped: Vec<String>,
}

/// Whether the thing an entry was logged from can still be logged.
fn loggable(conn: &Connection, e: &store::LogEntry) -> Result<bool, String> {
    let (sql, id) = match (
        e.source_kind.as_str(),
        &e.recipe_id,
        &e.cook_id,
        &e.custom_food_id,
        &e.supplement_id,
    ) {
        ("food", ..) => return Ok(true),
        ("recipe", Some(id), ..) => ("SELECT deleted_at IS NULL FROM recipes WHERE id = ?1", id),
        ("cook", _, Some(id), ..) => (
            "SELECT deleted_at IS NULL AND finished_at IS NULL FROM cooks WHERE id = ?1",
            id,
        ),
        ("custom", _, _, Some(id), _) => {
            ("SELECT deleted_at IS NULL FROM custom_foods WHERE id = ?1", id)
        }
        ("supplement", _, _, _, Some(id)) => {
            ("SELECT deleted_at IS NULL FROM supplements WHERE id = ?1", id)
        }
        _ => return Ok(false),
    };
    match conn.query_row(sql, [id], |r| r.get::<_, bool>(0)) {
        Ok(live) => Ok(live),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(false),
        Err(e) => Err(e.to_string()),
    }
}

/// Log one entry again, on `logged_on`, at `meal` or at its own sitting.
fn copy_one(
    refconn: &Connection,
    conn: &mut Connection,
    e: &store::LogEntry,
    logged_on: &str,
    meal: Option<&str>,
) -> Result<String, String> {
    let Some(meal) = meal.or(e.meal.as_deref()) else {
        return Err("water is logged from its bottle, not copied".into());
    };
    let source = match (
        e.fdc_id,
        e.recipe_id.as_deref(),
        e.cook_id.as_deref(),
        e.custom_food_id.as_deref(),
        e.supplement_id.as_deref(),
    ) {
        (Some(id), ..) => store::Source::Food(id),
        (_, Some(id), ..) => store::Source::Recipe(id),
        (_, _, Some(id), ..) => store::Source::Cook(id),
        (_, _, _, Some(id), _) => store::Source::Custom(id),
        (_, _, _, _, Some(id)) => store::Source::Supplement(id),
        _ => return Err("that entry names nothing to log again".into()),
    };
    // In what it was had in: a count, a volume, a dose, and otherwise a weight.
    // Never the scale reading — nothing was weighed today.
    let quantity = match (e.pieces, e.ml, e.units, e.grams) {
        (Some(n), ..) => store::Quantity::Pieces(n),
        (_, Some(v), ..) => store::Quantity::Millilitres(v),
        (_, _, Some(u), _) => store::Quantity::Units(u),
        (_, _, _, Some(g)) => store::Quantity::Grams(g),
        _ => return Err("that entry records no amount to log again".into()),
    };
    let tags = store::Tags {
        origin: e.origin.clone(),
        cuisine: e.cuisine.clone(),
    };
    let first = add_frozen(
        refconn, conn, logged_on, Some(meal), source, &e.description, quantity, None, &tags,
    );
    // A pack switched back to grams since cannot take a count or a volume, so
    // the helping is had again by the mass it was valued at.
    match (first, quantity, e.grams) {
        (Err(_), store::Quantity::Pieces(_) | store::Quantity::Millilitres(_), Some(g)) => {
            add_frozen(
                refconn,
                conn,
                logged_on,
                Some(meal),
                source,
                &e.description,
                store::Quantity::Grams(g),
                None,
                &tags,
            )
        }
        (r, ..) => r,
    }
}

/// Have entries again on another day: each a new entry, valued as its food
/// stands now. `meal` puts them all in one sitting; without it each keeps its
/// own.
#[tauri::command]
pub fn copy_entries(
    ids: Vec<String>,
    logged_on: String,
    meal: Option<String>,
    app: AppHandle,
    refdb: State<'_, db::Db>,
    user: State<'_, store::Store>,
) -> Result<Copied, String> {
    check_meal_filter(meal.as_deref())?;
    let refconn = refdb.0.lock().map_err(|e| e.to_string())?;
    let mut conn = user.0.lock().map_err(|e| e.to_string())?;
    store::shift_iso(&conn, &logged_on, 0)?;
    let mut out = Copied { ids: Vec::new(), skipped: Vec::new() };
    for id in &ids {
        let e = store::entry_by_id(&conn, id)?;
        let done = if loggable(&conn, &e)? {
            copy_one(&refconn, &mut conn, &e, &logged_on, meal.as_deref()).ok()
        } else {
            None
        };
        match done {
            Some(new) => out.ids.push(new),
            None => out.skipped.push(e.description),
        }
    }
    after_write(&app, Ok(out))
}

/// Say entries were had on another day, or at another sitting. See [`relocate`].
#[tauri::command]
pub fn move_entries(
    ids: Vec<String>,
    logged_on: String,
    meal: Option<String>,
    app: AppHandle,
    user: State<'_, store::Store>,
) -> Result<(), String> {
    check_meal_filter(meal.as_deref())?;
    let mut conn = user.0.lock().map_err(|e| e.to_string())?;
    after_write(&app, relocate(&mut conn, &ids, &logged_on, meal.as_deref()))
}

/// Move entries to `logged_on`, and to `meal` when one is given.
///
/// The entry is the same entry: its id, when it was logged, its frozen values
/// and its draw on a pot all stay. Water has no sitting and keeps none. A
/// moved entry gives up its place in the order it left and joins the end of
/// the sitting it arrives in. All or none.
pub fn relocate(
    conn: &mut Connection,
    ids: &[String],
    logged_on: &str,
    meal: Option<&str>,
) -> Result<(), String> {
    store::shift_iso(conn, logged_on, 0)?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let now = store::now_iso(&tx)?;
    for id in ids {
        let n = tx
            .execute(
                "UPDATE log_entries
                    SET logged_on = ?2,
                        meal = CASE WHEN meal IS NULL THEN NULL ELSE COALESCE(?3, meal) END,
                        position = NULL, updated_at = ?4
                  WHERE id = ?1 AND deleted_at IS NULL",
                rusqlite::params![id, logged_on, meal, now],
            )
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err(format!("log entry {id} is not in your history, so nothing was moved"));
        }
    }
    tx.commit().map_err(|e| e.to_string())
}

/// Put a sitting in the order given. See [`arrange`].
#[tauri::command]
pub fn reorder_entries(ids: Vec<String>, user: State<'_, store::Store>) -> Result<(), String> {
    let mut conn = user.0.lock().map_err(|e| e.to_string())?;
    arrange(&mut conn, &ids)
}

/// Number the entries as listed. The caller lists a whole sitting, so an entry
/// logged to it afterwards — which has no number — follows them.
pub fn arrange(conn: &mut Connection, ids: &[String]) -> Result<(), String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    for (i, id) in ids.iter().enumerate() {
        tx.execute(
            "UPDATE log_entries SET position = ?2 WHERE id = ?1 AND deleted_at IS NULL",
            rusqlite::params![id, i as i64],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())
}

/// Change one ingredient of one helping. See [`correct_part`].
#[tauri::command]
pub fn correct_component(
    entry_id: String,
    ordinal: usize,
    grams: Option<f64>,
    app: AppHandle,
    user: State<'_, store::Store>,
) -> Result<(), String> {
    let mut conn = user.0.lock().map_err(|e| e.to_string())?;
    after_write(&app, correct_part(&mut conn, &entry_id, ordinal, grams))
}

/// Change how much of one ingredient went into one helping of a dish, or with
/// `grams` of `None` leave it out — for the day the dal had no ghee in it.
///
/// The recipe and the pot are not touched, and nor is any other helping: this
/// is one entry's frozen copy, corrected and marked as corrected. The entry's
/// own weight stays what was weighed on the plate.
///
/// Only for an entry made of several things. One food's amount is the entry's
/// amount, and is corrected as that.
pub fn correct_part(
    conn: &mut Connection,
    entry_id: &str,
    ordinal: usize,
    grams: Option<f64>,
) -> Result<(), String> {
    let Some(mut snap) = store::snapshot_of(conn, entry_id)? else {
        return Err(format!("log entry {entry_id} has no stored nutrition to correct"));
    };
    if snap.components.len() < 2 {
        return Err("this entry is one food; correct its amount instead".into());
    }
    if ordinal >= snap.components.len() {
        return Err(format!("log entry {entry_id} has no part {ordinal} to correct"));
    }
    match grams {
        None => {
            snap.components.remove(ordinal);
        }
        Some(g) if g.is_finite() && g > 0.0 => match snap.components[ordinal].quantity {
            store::SnapQuantity::Grams(_) => {
                snap.components[ordinal].quantity = store::SnapQuantity::Grams(g)
            }
            store::SnapQuantity::Servings(_) => {
                return Err("that part is counted, not weighed".into())
            }
        },
        Some(_) => return Err("a corrected weight must be a positive number".into()),
    }
    snap.basis = store::SnapBasis::Corrected;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let now = store::now_iso(&tx)?;
    snap.corrected_at = Some(now.clone());
    store::write_snapshot(&tx, entry_id, &snap)?;
    tx.execute(
        "UPDATE log_entries SET updated_at = ?2 WHERE id = ?1",
        rusqlite::params![entry_id, now],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}
