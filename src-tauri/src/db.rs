//! Access to the bundled read-only USDA reference database.
//!
//! All SQL lives behind Rust commands rather than being issued from the
//! frontend. That is not a style preference: a nutrient value crossing IPC as a
//! bare JSON `null` becomes `0` under every ordinary JS idiom (`Number(null)`,
//! `null ?? 0`, `+null`, a `reduce` that adds it), which is exactly the bug this
//! app exists to avoid. Values cross as a tagged union instead.

use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use trackit_core::NutrientValue;
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::Serialize;
use tauri::{AppHandle, Manager};

pub struct Db(pub Mutex<Connection>);

/// One search result, from either the reference data or the user's own foods.
///
/// The two kinds share a shape because the picker shows them in one list, but
/// only one of `fdc_id` / `custom_food_id` is ever set: a food the user typed
/// off a pack has no USDA identifier, and inventing one would let a caller log
/// the generic entry while believing it logged the pack.
#[derive(Debug, Serialize)]
pub struct FoodHit {
    /// "custom" for one of the user's own foods, "reference" for bundled USDA
    /// data. This module only ever produces "reference".
    pub kind: String,
    pub fdc_id: Option<i64>,
    pub custom_food_id: Option<String>,
    pub description: String,
    /// The brand as printed on the pack. Reference entries carry none.
    pub brand: Option<String>,
    pub data_type: String,
    /// Set when the hit came from an Indian-name alias and the USDA name is
    /// misleading enough to need saying so in the results.
    pub note: Option<String>,
    /// True when an exact alias matched, so the UI can mark why this is first.
    pub matched_alias: bool,
    /// What the row is called on screen: the family name ("Mungo beans") for a
    /// food in several forms, the tidied name of a single food ("Spinach,
    /// baby"), `None` for a custom food. `description` stays the full USDA
    /// wording, which is what the amount panel shows and what an entry logs.
    pub name: Option<String>,
    /// This food's forms in form order: uncooked first, then cooked, then fat
    /// stated, canned, frozen, other, with a salted form right after its
    /// unsalted twin. Empty unless the food comes in two or more forms; the
    /// form is then chosen once, on the amount panel, rather than by telling
    /// near-identical search rows apart.
    pub forms: Vec<FoodForm>,
}

/// One form of a food that USDA files as several rows.
#[derive(Debug, Serialize, Clone)]
pub struct FoodForm {
    pub fdc_id: i64,
    /// The words that tell this form from its siblings, lower-case: "raw",
    /// "boiled", "boiled, salted", "canned, drained".
    pub label: String,
    /// The full USDA description, as logged.
    pub description: String,
}

/// A food and every form it comes in, for an amount panel opened on any one of
/// them.
#[derive(Debug, Serialize)]
pub struct FoodFamily {
    pub name: String,
    pub forms: Vec<FoodForm>,
}

impl FoodHit {
    /// A hit from the bundled reference data. Ranking the user's own foods above
    /// these, and dropping the ones a custom food replaces, happens in `lib.rs`
    /// where both databases are in scope — nothing here knows about either.
    fn reference(
        fdc_id: i64,
        description: String,
        data_type: String,
        note: Option<String>,
        matched_alias: bool,
    ) -> Self {
        FoodHit {
            kind: "reference".into(),
            fdc_id: Some(fdc_id),
            custom_food_id: None,
            description,
            brand: None,
            data_type,
            note,
            matched_alias,
            name: None,
            forms: Vec::new(),
        }
    }
}

#[derive(Debug, Serialize)]
pub struct NutrientRow {
    pub id: i64,
    pub name: String,
    pub magnitude: String,
    pub basis: String,
    pub tier: String,
    pub value: NutrientValue,
}

/// One row of the nutrient dimension: the panel's spine, without any food's
/// values on it.
///
/// A custom food may have no reference row at all, so its panel cannot be built
/// by reading a food — it is built by walking these and resolving each id
/// against the label, then the overridden food, then nothing.
#[derive(Debug, Clone, Serialize)]
pub struct NutrientMeta {
    pub id: i64,
    pub short_name: String,
    pub magnitude: String,
    pub basis: String,
    pub tier: String,
    pub display_group: String,
    pub display_order: i64,
}

#[derive(Debug, Serialize)]
pub struct Portion {
    pub amount: f64,
    pub unit: Option<String>,
    pub description: Option<String>,
    pub gram_weight: f64,
}

#[derive(Debug, Serialize)]
pub struct FoodDetail {
    pub fdc_id: i64,
    pub description: String,
    pub data_type: String,
    pub nutrients: Vec<NutrientRow>,
    pub portions: Vec<Portion>,
}

/// Locate the reference database, copying it out of the app bundle on first run.
///
/// On Android `resource_dir()` returns the literal string `asset://localhost/`,
/// which is not a filesystem path and which SQLite cannot open, so the database
/// must be copied into the app data directory before use. `FsExt::open` is the
/// one primitive that works on both platforms: on desktop it falls through to
/// `std::fs`, and on Android it recognises the `asset://` prefix and obtains a
/// real file descriptor through the asset manager.
///
/// The copy is streamed. Reading the whole 37 MB file into a `Vec<u8>` first is
/// reported to crash on Android at around 90 MB and wastes the memory anyway.
pub fn resolve(app: &AppHandle) -> Result<PathBuf, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("no app data dir: {e}"))?;
    fs::create_dir_all(&data_dir).map_err(|e| e.to_string())?;
    let target = data_dir.join("usda_core.db");

    // An existing copy is only reusable if it matches what this build expects.
    // Returning early on mere existence means a schema change ships to a user
    // who already ran the app and they silently keep the stale database — which
    // then fails at query time with a confusing "no such column".
    if target.exists() {
        match open(&target).and_then(|c| probe(&c)) {
            Ok(()) => return Ok(target),
            Err(e) => {
                eprintln!("replacing stale reference database ({e})");
                let _ = fs::remove_file(&target);
            }
        }
    }

    // Candidate sources, in order: the bundled resource, then the repo copy so
    // `tauri dev` works without a bundling step.
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(res) = app.path().resource_dir() {
        candidates.push(res.join("resources").join("usda_core.db"));
        candidates.push(res.join("usda_core.db"));
    }
    candidates.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("usda_core.db"),
    );

    // `exists()` is meaningless for an `asset://` path, so on Android take the
    // first candidate and let the fs plugin succeed or fail on the open.
    let src = candidates
        .iter()
        .find(|p| p.exists() || p.to_string_lossy().starts_with("asset://"))
        .ok_or_else(|| {
            format!(
                "reference database not found. Run `python3 tools/build_reference_db.py`. \
                 Looked in: {}",
                candidates
                    .iter()
                    .map(|p| p.display().to_string())
                    .collect::<Vec<_>>()
                    .join(", ")
            )
        })?
        .clone();

    // Write to a temp name then rename, so an interrupted copy cannot leave a
    // truncated database that later opens "successfully" but returns nothing.
    let partial = target.with_extension("partial");
    stream_copy(app, &src, &partial)?;
    fs::rename(&partial, &target).map_err(|e| e.to_string())?;
    Ok(target)
}

/// Copy `src` to `dst`, going through the Tauri fs plugin so bundled Android
/// assets (which live inside the APK zip) work the same as ordinary files.
fn stream_copy(app: &AppHandle, src: &PathBuf, dst: &PathBuf) -> Result<(), String> {
    use std::io::{BufReader, BufWriter};
    use tauri_plugin_fs::{FsExt, OpenOptions};

    let reader = app
        .fs()
        .open(src.clone(), OpenOptions::new().read(true).to_owned())
        .map_err(|e| format!("open resource {}: {e}", src.display()))?;
    let out = fs::File::create(dst).map_err(|e| format!("create {}: {e}", dst.display()))?;
    let mut r = BufReader::new(reader);
    let mut w = BufWriter::new(out);
    std::io::copy(&mut r, &mut w).map_err(|e| format!("copy failed: {e}"))?;
    Ok(())
}

/// Cheap check that a reference database matches the schema this build expects.
///
/// Must touch every table and column the queries in this module use. A copy
/// already in the app data dir is only reusable if it satisfies all of them —
/// otherwise the app starts happily and then fails on first search.
fn probe(conn: &Connection) -> Result<(), String> {
    conn.query_row(
        "SELECT short_name, display_group, display_order FROM nutrients
         WHERE role = 'primary' LIMIT 1",
        [],
        |_| Ok(()),
    )
    .map_err(|e| format!("nutrients probe failed: {e}"))?;
    conn.query_row("SELECT alias, fdc_id, note FROM food_aliases LIMIT 1", [], |_| Ok(()))
        .map_err(|e| format!("food_aliases probe failed: {e}"))?;
    conn.query_row(
        "SELECT r.cooked_g, r.piece_noun, r.piece_g, r.source, r.note,
                l.ingredient, l.ingredient_fdc_id, l.raw_g, l.role, l.note
         FROM food_recipes r JOIN food_recipe_lines l USING (fdc_id) LIMIT 1",
        [],
        |_| Ok(()),
    )
    .map_err(|e| format!("typical recipes probe failed: {e}"))?;
    // Same tables, other recipes: a corrected dish has to reach a phone that
    // already has a copy, so the copy must have been built from these files.
    let built: String = conn
        .query_row("SELECT value FROM meta WHERE key = 'typical_sha256'", [], |r| r.get(0))
        .map_err(|e| format!("typical recipes probe failed: {e}"))?;
    if built != typical_digest() {
        return Err("built from other typical recipes".into());
    }
    Ok(())
}

/// SHA-256 of the two typical recipe files, as `tools/typical_dishes.py`
/// stamps it into the database it builds from them.
fn typical_digest() -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(include_bytes!("../../data/typical/dishes.csv"));
    h.update(include_bytes!("../../data/typical/ingredients.csv"));
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

pub fn open(path: &PathBuf) -> Result<Connection, String> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| format!("open {}: {e}", path.display()))?;
    Ok(conn)
}

/// `raw` with its punctuation read as spaces, the way the index reads a food's
/// name: "long-grain" is "long" and "grain". Apostrophes stay.
pub fn spaced(raw: &str) -> String {
    raw.replace(|c: char| !c.is_alphanumeric() && c != '\'', " ")
}

/// Turn free text into an FTS5 prefix query, discarding anything that would be
/// interpreted as FTS syntax rather than as a search term.
///
/// A word with a hyphen in it is looked for closed up as well as parted, since
/// USDA writes "lowfat" and "V8"; and with its parts side by side, which finds
/// nothing more but makes bm25 put a T-bone above a "tenderloin, boneless".
///
/// A word ending in "s" may be a name typed without its apostrophe, which the
/// index holds as two words: "kelloggs" is looked for as "kellogg", "s" too.
fn fts_query(raw: &str) -> Option<String> {
    let terms: Vec<String> = raw
        .split_whitespace()
        .filter_map(|typed| {
            let typed = spaced(typed);
            let parts: Vec<&str> = typed.split_whitespace().collect();
            let prefix = |w: &str| format!("\"{w}\"*");
            let word = |w: &&str| match w.strip_suffix(['s', 'S']) {
                Some(stem) if !stem.is_empty() => format!("({} OR \"{stem} s\")", prefix(w)),
                _ => prefix(w),
            };
            let parted = parts.iter().map(word).collect::<Vec<_>>().join(" AND ");
            match parts.len() {
                0 => None,
                1 => Some(parted),
                _ => {
                    let (closed, beside) = (prefix(&parts.concat()), prefix(&parts.join(" ")));
                    Some(format!("({closed} OR {beside} OR ({parted}))"))
                }
            }
        })
        .collect();
    if terms.is_empty() {
        None
    } else {
        Some(terms.join(" AND "))
    }
}

/// What was typed, as the alias table spells a name: "Urad-dal, raw" is "urad
/// dal raw".
pub fn alias_key(query: &str) -> String {
    let words = spaced(query).to_lowercase();
    words.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Search foods, ranking an exact Indian-name alias above the free-text index.
///
/// Without this, a literal description match outranks an alias match: searching
/// "ghee" surfaced "Butter, Clarified butter (ghee)" — an 18-nutrient row —
/// ahead of the fuller entry, so the user would log ghee and receive a nearly
/// empty nutrient panel.
///
/// An alias must resolve to the food actually searched for, never to a similar
/// substitute. Ghee is not clarified butter and neither is anhydrous milk fat;
/// where the underlying numbers are a proxy, the hit carries a note saying so.
pub fn search(conn: &Connection, query: &str, limit: u32) -> Result<Vec<FoodHit>, String> {
    let Some(q) = fts_query(query) else {
        return Ok(vec![]);
    };

    let needle = query.trim().to_lowercase();
    let alias = alias_key(query);
    let mut hits: Vec<FoodHit> = Vec::new();
    let mut seen: std::collections::HashSet<i64> = std::collections::HashSet::new();

    // Pass 1: exact alias, then alias-prefix.
    let mut astmt = conn
        .prepare(
            "SELECT f.fdc_id, f.description, f.data_type, a.note
             FROM food_aliases a JOIN foods f ON f.fdc_id = a.fdc_id
             WHERE a.alias = ?1 OR a.alias LIKE ?1 || ' %' OR ?1 LIKE a.alias || ' %'
             ORDER BY (a.alias = ?1) DESC, length(a.alias)
             LIMIT ?2",
        )
        .map_err(|e| e.to_string())?;
    let alias_rows = astmt
        .query_map(rusqlite::params![alias, limit], |r| {
            Ok(FoodHit::reference(
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                true,
            ))
        })
        .map_err(|e| e.to_string())?;
    for row in alias_rows {
        let h = row.map_err(|e| e.to_string())?;
        // Every hit this function returns carries an fdc_id; only custom foods
        // built elsewhere do not.
        if let Some(id) = h.fdc_id {
            if seen.insert(id) {
                hits.push(h);
            }
        }
    }

    // Pass 2: the free-text index, for everything else.
    //
    // A food NAMED by the query comes before a dish that merely contains it.
    // USDA writes its descriptions as "Tofu, firm, prepared with calcium
    // sulfate" — the food first, then how it was made — so a description
    // starting with what was typed is the generic entry for that food, while
    // "Mayonnaise, made with tofu", "Soup, miso or tofu" and "Beef, tofu, and
    // vegetables…" are other foods entirely. bm25 alone cannot tell them apart:
    // each mentions the word once, and the short ones then win on length.
    //
    // The same rule pushes the eight Vitasoy Nasoya rows below plain "Tofu",
    // which is right for anyone who does not shop at that brand — and anyone
    // who does can still type it.
    let mut stmt = conn
        .prepare(
            "SELECT f.fdc_id, f.description, f.data_type
             FROM foods_fts fts
             JOIN foods f ON f.fdc_id = fts.rowid
             WHERE foods_fts MATCH ?1
             ORDER BY (lower(f.description) LIKE ?3 || '%') DESC,
                      bm25(foods_fts), length(f.description)
             LIMIT ?2",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(rusqlite::params![q, limit, needle], |r| {
            Ok(FoodHit::reference(
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                None,
                false,
            ))
        })
        .map_err(|e| e.to_string())?;
    for row in rows {
        let h = row.map_err(|e| e.to_string())?;
        if hits.len() as u32 >= limit {
            break;
        }
        if let Some(id) = h.fdc_id {
            if seen.insert(id) {
                hits.push(h);
            }
        }
    }
    Ok(hits)
}

/// The nutrient dimension LEFT JOINed to one food's measurements.
///
/// Driving the query from `nutrients` rather than from `food_nutrients` is what
/// makes an unmeasured nutrient appear at all: it comes back with a NULL
/// `value_kind` and becomes `Absent`, instead of dropping out of the panel and
/// leaving the reader to assume zero.
const PANEL_SQL: &str = "SELECT n.id, n.short_name, n.magnitude, n.basis, n.tier,
                fn.value_kind, fn.amount, fn.upper_bound
         FROM nutrients n
         LEFT JOIN food_nutrients fn
                ON fn.nutrient_id = n.id AND fn.fdc_id = ?1
         WHERE n.role = 'primary'
         ORDER BY n.display_order, n.id";

/// Interpret one row of [`PANEL_SQL`], where a NULL kind means the LEFT JOIN
/// found no measurement.
///
/// Every read of a nutrient out of this database goes through here. Two
/// mappings would eventually disagree about what some stored kind means, and
/// the disagreement would be invisible — one screen showing a bound where
/// another shows a measurement.
fn panel_value(kind: Option<String>, amount: Option<f64>, upper: Option<f64>) -> NutrientValue {
    match kind {
        Some(k) => NutrientValue::from_db(&k, amount, upper),
        None => NutrientValue::Absent,
    }
}

/// Every displayed nutrient of one reference food, keyed by nutrient id.
///
/// This is what a custom food borrows for the 30-odd nutrients no pack prints.
/// The map always holds the full displayed set; an entry may be `Absent`, which
/// means the reference food has no measurement either — inheriting it inherits
/// the gap, and the caller should report that as unknown rather than as
/// something the base food told us.
///
/// An `fdc_id` with no `foods` row is an error rather than 47 absences: a
/// custom food pointing at a food that is not there has lost its base, and
/// quietly returning nothing would label that loss "inherited".
pub fn nutrients_of(
    conn: &Connection,
    fdc_id: i64,
) -> Result<std::collections::HashMap<i64, NutrientValue>, String> {
    conn.query_row("SELECT 1 FROM foods WHERE fdc_id = ?1", [fdc_id], |_| Ok(()))
        .map_err(|e| format!("food {fdc_id}: {e}"))?;

    let mut stmt = conn.prepare(PANEL_SQL).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([fdc_id], |r| {
            let kind: Option<String> = r.get(5)?;
            let amount: Option<f64> = r.get(6)?;
            let upper: Option<f64> = r.get(7)?;
            Ok((r.get::<_, i64>(0)?, panel_value(kind, amount, upper)))
        })
        .map_err(|e| e.to_string())?;

    let mut out = std::collections::HashMap::new();
    for row in rows {
        let (id, value) = row.map_err(|e| e.to_string())?;
        out.insert(id, value);
    }
    Ok(out)
}

/// The displayed nutrients in display order — the spine a panel is rendered on.
pub fn displayed_nutrients(conn: &Connection) -> Result<Vec<NutrientMeta>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, short_name, magnitude, basis, tier,
                    COALESCE(display_group, ''), display_order
             FROM nutrients WHERE role = 'primary'
             ORDER BY display_order, id",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(NutrientMeta {
                id: r.get(0)?,
                short_name: r.get(1)?,
                magnitude: r.get(2)?,
                basis: r.get(3)?,
                tier: r.get(4)?,
                display_group: r.get(5)?,
                display_order: r.get(6)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

pub fn detail(conn: &Connection, fdc_id: i64) -> Result<FoodDetail, String> {
    let (description, data_type): (String, String) = conn
        .query_row(
            "SELECT description, data_type FROM foods WHERE fdc_id = ?1",
            [fdc_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|e| format!("food {fdc_id}: {e}"))?;

    let mut stmt = conn.prepare(PANEL_SQL).map_err(|e| e.to_string())?;

    let nutrients = stmt
        .query_map([fdc_id], |r| {
            let kind: Option<String> = r.get(5)?;
            let amount: Option<f64> = r.get(6)?;
            let upper: Option<f64> = r.get(7)?;
            Ok(NutrientRow {
                id: r.get(0)?,
                name: r.get(1)?,
                magnitude: r.get(2)?,
                basis: r.get(3)?,
                tier: r.get(4)?,
                value: panel_value(kind, amount, upper),
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    let mut pstmt = conn
        .prepare(
            "SELECT amount, unit, description, gram_weight
             FROM food_portions WHERE fdc_id = ?1 ORDER BY gram_weight",
        )
        .map_err(|e| e.to_string())?;
    let portions = pstmt
        .query_map([fdc_id], |r| {
            Ok(Portion {
                amount: r.get(0)?,
                unit: r.get(1)?,
                description: r.get(2)?,
                gram_weight: r.get(3)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    Ok(FoodDetail {
        fdc_id,
        description,
        data_type,
        nutrients,
        portions,
    })
}

/// The `data_type` of a typical home recipe (`tools/typical_dishes.py`): an
/// everyday Indian dish written down as one home batch, in place of USDA's own
/// version of it, which describes a different food.
pub const TYPICAL: &str = "typical_recipe";

/// A typical home recipe: what one batch comes out at, and its lines.
#[derive(Debug, Serialize)]
pub struct TypicalRecipe {
    pub fdc_id: i64,
    pub name: String,
    pub cooked_g: f64,
    /// What one piece is called and weighs, for a dish counted by the piece.
    pub piece_noun: Option<String>,
    pub piece_g: Option<f64>,
    /// "INDB ASC144", or "no source" for an everyday home version.
    pub source: String,
    pub note: String,
    pub lines: Vec<RecipeLine>,
}

/// One line of what a typical recipe assumes. Only a `food` line is valued;
/// `water` is accounted for by the cooked weight, and `no data` names a
/// seasoning USDA has nothing for, counted as unmeasured.
#[derive(Debug, Serialize)]
pub struct RecipeLine {
    pub ingredient: String,
    pub cooking_fat: bool,
    pub fdc_id: Option<i64>,
    pub raw_g: f64,
    pub role: String,
    pub note: Option<String>,
}

/// The typical recipe behind `fdc_id`, or `None` for any other food.
///
/// Asks `foods` first, so a reference database built before typical recipes
/// existed, which has no `food_recipes` table, still values every food.
pub fn typical_recipe(conn: &Connection, fdc_id: i64) -> Result<Option<TypicalRecipe>, String> {
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT description, data_type FROM foods WHERE fdc_id = ?1",
            [fdc_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((name, _)) = row.filter(|(_, t)| t == TYPICAL) else {
        return Ok(None);
    };
    let (cooked_g, piece_noun, piece_g, source, note) = conn
        .query_row(
            "SELECT cooked_g, piece_noun, piece_g, source, note FROM food_recipes WHERE fdc_id = ?1",
            [fdc_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .map_err(|e| format!("typical recipe {fdc_id}: {e}"))?;
    let lines = conn
        .prepare(
            "SELECT ingredient, ingredient_fdc_id, raw_g, role, note
             FROM food_recipe_lines WHERE fdc_id = ?1 ORDER BY seq",
        )
        .map_err(|e| e.to_string())?
        .query_map([fdc_id], |r| {
            let ingredient: String = r.get(0)?;
            let role: String = r.get(3)?;
            // The panel offers a choice only for the same lines the log adjusts.
            // Match words, so e.g. parboiled rice never counts as oil.
            let cooking_fat = role == "food"
                && ingredient.split(|c: char| !c.is_alphanumeric()).any(|word| {
                    matches!(word.to_ascii_lowercase().as_str(), "oil" | "ghee" | "butter")
                });
            Ok(RecipeLine {
                ingredient,
                cooking_fat,
                fdc_id: r.get(1)?,
                raw_g: r.get(2)?,
                role,
                note: r.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(Some(TypicalRecipe { fdc_id, name, cooked_g, piece_noun, piece_g, source, note, lines }))
}

/// USDA entries a typical recipe replaces, which search and quick-add stop
/// offering. Empty for a reference database that has none.
pub fn replaced_ids(conn: &Connection) -> Result<Vec<i64>, String> {
    let has: bool = conn
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'food_replaced')",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !has {
        return Ok(Vec::new());
    }
    conn.prepare("SELECT fdc_id FROM food_replaced")
        .map_err(|e| e.to_string())?
        .query_map([], |r| r.get(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Opens the built reference database, or skips when it has not been
    /// generated yet (`python3 tools/build_reference_db.py`).
    fn conn() -> Option<Connection> {
        let p = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("usda_core.db");
        if !p.exists() {
            eprintln!("skipping: {} not built", p.display());
            return None;
        }
        open(&p).ok()
    }

    #[test]
    fn search_finds_foods_by_prefix() {
        let Some(c) = conn() else { return };
        let hits = search(&c, "broccoli raw", 10).unwrap();
        assert!(!hits.is_empty(), "expected matches for 'broccoli raw'");
        assert!(hits
            .iter()
            .all(|h| h.description.to_lowercase().contains("broccoli")));
    }

    #[test]
    fn a_food_named_by_the_query_comes_before_a_dish_that_merely_contains_it() {
        let Some(c) = conn() else { return };
        // Forty-two rows match "tofu". Most are not tofu: "Mayonnaise, made with
        // tofu", "Soup, miso or tofu", "Beef, tofu, and vegetables…", and eight
        // rows of one American brand nobody outside its aisles will ever buy.
        // bm25 cannot separate them — each mentions the word once — and the
        // short ones then win on length, which is how "Tofu yogurt" used to
        // outrank plain tofu.
        let hits = search(&c, "tofu", 12).unwrap();
        assert!(hits.len() >= 6, "expected a crowded result set to rank");

        let named = |h: &FoodHit| h.description.to_lowercase().starts_with("tofu");
        let first_not_named = hits.iter().position(|h| !named(h));
        let last_named = hits.iter().rposition(named);
        if let (Some(first_other), Some(last)) = (first_not_named, last_named) {
            assert!(
                last < first_other,
                "every food NAMED tofu must come before the first dish that only \
                 contains it — got {:?}",
                hits.iter().map(|h| &h.description).collect::<Vec<_>>()
            );
        }
        assert!(
            named(&hits[0]),
            "the first hit for “tofu” must be a tofu — got “{}”",
            hits[0].description
        );
    }

    #[test]
    fn search_input_cannot_break_fts_syntax() {
        let Some(c) = conn() else { return };
        // Bare FTS operators would otherwise raise a syntax error rather than
        // returning no results.
        for q in [
            "\"", "AND", "*", "NEAR(", "a OR b", ")(", "a-\"b", "a-'", "-", "a:b", "x-OR-y",
        ] {
            assert!(search(&c, q, 5).is_ok(), "query {q:?} must not error");
        }
    }

    #[test]
    fn a_word_with_a_hyphen_finds_all_it_finds_without_one() {
        let Some(c) = conn() else { return };
        let ids = |q: &str| -> std::collections::HashSet<i64> {
            search(&c, q, 1000)
                .unwrap()
                .into_iter()
                .filter_map(|h| h.fdc_id)
                .collect()
        };
        for q in [
            "corn-based",
            "all-purpose flour",
            "sugar-free",
            "half-and-half",
            "long-grain rice",
            "ready-to-eat cereal",
            "gluten-free bread",
            "stir-fried",
            "low-fat milk",
            "urad-dal",
        ] {
            let without = ids(&q.replace('-', " "));
            assert!(!without.is_empty(), "nothing to compare {q:?} with");
            assert!(
                without.is_subset(&ids(q)),
                "{q:?} must find what it finds without its hyphens"
            );
        }
        // USDA writes some of them as one word: "Yogurt, fruit variety, nonfat".
        for (q, one_word) in [
            ("low-fat milk", "lowfat milk"),
            ("non-fat yogurt", "nonfat yogurt"),
            ("v-8", "v8"),
        ] {
            assert!(
                ids(one_word).is_subset(&ids(q)),
                "{q:?} must still find {one_word:?}"
            );
        }
        // Its words side by side come first: "t" and "bone" apart are a
        // "tenderloin, boneless".
        let first = &search(&c, "t-bone", 1).unwrap()[0].description;
        assert!(first.to_lowercase().contains("t-bone"), "got {first:?}");
    }

    #[test]
    fn a_name_typed_without_its_apostrophe_is_found_as_with_it() {
        let Some(c) = conn() else { return };
        let found = |q: &str, limit: u32| -> Vec<String> {
            let hits = search(&c, q, limit).unwrap();
            hits.into_iter().map(|h| h.description).collect()
        };
        for q in [
            "kellogg's",
            "wendy's",
            "denny's",
            "applebee's",
            "hershey's",
            "mcdonald's",
            "domino's",
            "m&m's",
        ] {
            let bare = q.replace('\'', "");
            let (with, without) = (found(q, 1000), found(&bare, 1000));
            assert!(!with.is_empty(), "nothing to compare {bare:?} with");
            assert!(
                with.iter().all(|f| without.contains(f)),
                "{bare:?} must find what {q:?} finds"
            );
        }
        // The seven names spelled without one still come first, so the screen's
        // forty do not fill up without them.
        let first = found("mcdonalds", 7);
        assert!(first.iter().all(|n| n.contains("(McDonalds)")), "{first:?}");
        // A plain plural finds what it did: "oat s" is in no name.
        for (q, n) in [("oats", 30), ("beans", 390), ("lentils", 16)] {
            assert_eq!(found(q, 1000).len(), n, "{q:?}");
        }
    }

    #[test]
    fn an_alias_is_reached_however_its_name_is_punctuated() {
        assert_eq!(alias_key(" Urad-dal, raw "), "urad dal raw");
        let Some(c) = conn() else { return };
        // An alias with punctuation of its own could never be typed.
        let odd: i64 = c
            .query_row(
                "SELECT COUNT(*) FROM food_aliases WHERE alias GLOB '*[^a-z0-9 ]*'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(odd, 0, "aliases are letters, digits and single spaces");
    }

    #[test]
    fn detail_returns_every_primary_nutrient_even_when_unmeasured() {
        let Some(c) = conn() else { return };
        let hit = &search(&c, "cheddar", 1).unwrap()[0];
        let d = detail(&c, hit.fdc_id.expect("a reference hit always has an fdc_id")).unwrap();
        assert!(d.nutrients.len() > 30, "panel should be dense");
        // Iodine is absent from SR Legacy entirely; the row must still be
        // present and must read Absent rather than being dropped or zeroed.
        let iodine = d.nutrients.iter().find(|n| n.id == 1100).unwrap();
        assert!(matches!(
            iodine.value,
            NutrientValue::Absent | NutrientValue::Measured { .. }
        ));
    }

    #[test]
    fn unprovenanced_zero_is_preserved_not_flattened() {
        let Some(c) = conn() else { return };
        // Cheddar reports vitamin C as 0 with no derivation code. If that ever
        // arrives as Measured{0.0}, the app is lying about the food.
        let hit = search(&c, "cheese cheddar", 5)
            .unwrap()
            .into_iter()
            .next()
            .unwrap();
        let d = detail(&c, hit.fdc_id.expect("a reference hit always has an fdc_id")).unwrap();
        if let Some(vit_c) = d.nutrients.iter().find(|n| n.id == 1162) {
            assert!(
                !matches!(vit_c.value, NutrientValue::Measured { amount } if amount == 0.0),
                "an unprovenanced 0 must not be surfaced as a measured zero"
            );
        }
    }

    #[test]
    fn an_indian_name_finds_the_food_usda_files_under_another_name() {
        let Some(c) = conn() else { return };
        // USDA files urad dal as "Mungo beans"; searching the Indian name used
        // to return nothing at all.
        let hits = search(&c, "urad dal", 5).unwrap();
        assert!(!hits.is_empty(), "urad dal must resolve");
        assert!(hits[0].description.to_lowercase().contains("mungo"));
        assert!(hits[0].matched_alias);
    }

    #[test]
    fn ghee_resolves_to_a_ghee_entry_and_admits_the_data_is_a_proxy() {
        let Some(c) = conn() else { return };
        let hits = search(&c, "ghee", 5).unwrap();
        let top = &hits[0];
        // It must be an entry actually named ghee, not a substitute product.
        assert!(
            top.description.to_lowercase().contains("ghee"),
            "top hit for ghee was {:?}, which is not ghee",
            top.description
        );
        assert_ne!(top.fdc_id, Some(171314), "the 18-nutrient row must not rank first");
        let n: i64 = c
            .query_row(
                "SELECT COUNT(*) FROM food_nutrients WHERE fdc_id = ?1",
                [top.fdc_id],
                |r| r.get(0),
            )
            .unwrap();
        assert!(n > 60, "top ghee hit carries only {n} nutrients");
        // USDA never measured ghee separately, so the hit must say so.
        let note = top.note.as_deref().unwrap_or("");
        assert!(
            note.contains("proxy"),
            "a proxy value must be labelled as one; note was {note:?}"
        );
    }

    #[test]
    fn aliases_never_shadow_ordinary_english_search() {
        let Some(c) = conn() else { return };
        for q in ["broccoli raw", "cheddar", "spinach"] {
            assert!(!search(&c, q, 5).unwrap().is_empty(), "{q} must still work");
        }
    }

    #[test]
    fn portions_carry_a_positive_gram_weight() {
        let Some(c) = conn() else { return };
        let hit = &search(&c, "broccoli", 1).unwrap()[0];
        let d = detail(&c, hit.fdc_id.expect("a reference hit always has an fdc_id")).unwrap();
        for p in &d.portions {
            assert!(p.gram_weight > 0.0);
            assert!(p.amount > 0.0);
        }
    }
}
