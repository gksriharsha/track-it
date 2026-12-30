//! The user's own mutable data: what they logged, and when.
//!
//! Kept in a separate SQLite file from the bundled USDA reference database so a
//! dataset upgrade can replace the reference data without ever touching user
//! logs (`docs/decisions.md` D9). Ids are UUID-shaped text and rows carry
//! `updated_at` / `deleted_at` so adding sync later does not require migrating
//! every primary key.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

use trackit_core::NutrientValue;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

pub struct Store(pub Mutex<Connection>);

// The v29 rebuild and a fresh log must enforce the same constraints.
macro_rules! log_entries_v29 {
    ($table:literal) => {
        concat!("CREATE TABLE ", $table, r#" (
  id          TEXT PRIMARY KEY,
  logged_on   TEXT NOT NULL,              -- ISO date, local
  -- Which sitting this was part of, or NULL for a thing that was not had at
  -- one. Nullable for exactly one kind of entry: water. A meal is a sitting,
  -- and food belongs to one because that is genuinely how it was eaten; a
  -- bottle is refilled and sipped from across a whole day, so naming a meal
  -- for it would record a fact the user never gave — the same failure as a
  -- nutrient stored as 0 when it was merely unmeasured.
  --
  -- Stated as a disjunction rather than left as a bare `CHECK (meal IN (...))`:
  -- once the column is nullable that predicate evaluates to NULL for a NULL
  -- meal, and SQLite treats a NULL CHECK as PASSING — so the shorter form
  -- would silently stop constraining the non-null case. Same trap as `grams`.
  meal        TEXT CHECK (meal IS NULL OR
                meal IN ('breakfast','lunch','dinner','snack')),
  -- Exactly one source id, except for water entered directly in ml.
  source_kind TEXT NOT NULL DEFAULT 'food'
                CHECK (source_kind IN ('food','recipe','cook','custom','supplement','water')),
  fdc_id      INTEGER,
  recipe_id   TEXT REFERENCES recipes(id),
  -- A portion of a pot that was actually made. Distinct from `recipe_id`, and
  -- the difference is the point: a recipe entry portions the batch as written,
  -- a cook entry portions the batch that existed. Both stay loggable, because
  -- on a day you followed the recipe there is nothing to adjust.
  cook_id     TEXT REFERENCES cooks(id),
  custom_food_id TEXT REFERENCES custom_foods(id),
  supplement_id  TEXT REFERENCES supplements(id),
  bottle_id      TEXT REFERENCES bottles(id),
  description TEXT NOT NULL,              -- denormalised so history survives a dataset swap
  -- What was eaten, in grams. NULL for exactly one kind of entry: a supplement,
  -- which is taken by count. A tablet's mass is not on the pack, is mostly
  -- excipient, and — the part that decides this — is not what its nutrients
  -- arrived in proportion to. Inventing one would be D1's failure a table over,
  -- where the text names a quantity different from the value it encodes.
  --
  -- The CHECK is restated as an explicit disjunction rather than left as
  -- `grams REAL CHECK (grams > 0)`: once the column is nullable that predicate
  -- evaluates to NULL for a NULL grams, and SQLite treats a NULL CHECK as
  -- PASSING — so the shorter form would silently stop enforcing positivity.
  grams       REAL,
  -- The dose taken, counted in the supplement's own unit noun. One tablet of a
  -- two-tablet serving is 1; the halving happens at read time against
  -- `supplements.serving_units`, never here and never in the stored panel.
  units       REAL,
  -- How the weight was arrived at, when it came off a scale with the vessel on
  -- it. NULL for a weight typed in directly. `tare_note` is denormalised for
  -- the same reason `description` is: deleting a vessel must never retroactively
  -- change or break a day that used it.
  gross_g     REAL,
  tare_g      REAL,
  tare_note   TEXT,
  -- Where this dish came from and what kind of food it is. Both are the user's
  -- own answer and both are NULL until they give one: "not recorded" has to be
  -- structurally distinct from "recorded as home", the same discipline
  -- NutrientValue::Absent enforces for composition. Nothing in the read path
  -- may substitute a default for either.
  origin      TEXT CHECK (origin IS NULL OR
                origin IN ('home','ordered_in','eaten_out','packaged')),
  -- Free text, in the user's own words, because a fixed list would force a
  -- wrong answer on the dishes they eat most: gobi manchurian is neither
  -- "Indian" nor "Chinese", and one "Indian" bar covering four fifths of every
  -- period is a constant rather than a chart.
  cuisine     TEXT,
  -- `folded(cuisine)` — the grouping identity, so "South Indian", "south
  -- indian" and "SOUTH  Indian" are one bar and not three. Written by the same
  -- function that folds a custom food's name; SQLite's own lower() is
  -- ASCII-only and cannot be used for this.
  cuisine_key TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  deleted_at  TEXT,
  -- A drink measured in ml, either from a pack or plain water entered
  -- directly. Keep the volume for display and correction alongside the mass
  -- used by nutrient sums. Bottle readings still use their own calibration.
  ml          REAL CHECK (ml IS NULL OR (ml > 0 AND grams IS NOT NULL)),
  -- How many pieces were had, for one of the user's own foods whose pack
  -- counts its serving (`custom_foods.serving_pieces`): "3 figs". With what a
  -- piece was called then, denormalised for the reason `description` is.
  -- `grams` is set beside it as those pieces' share of the pack's serving. A
  -- count, so never beside a volume measured.
  pieces      REAL CHECK (pieces IS NULL OR (pieces > 0 AND grams IS NOT NULL AND ml IS NULL)),
  piece_noun  TEXT CHECK ((piece_noun IS NULL) = (pieces IS NULL)),
  -- Where the entry stands in its sitting, once the user has arranged the
  -- sitting by hand. NULL until then: an entry with none follows those with
  -- one, in the order it was logged, so a food added later lands at the end.
  position    INTEGER CHECK (position IS NULL OR position >= 0),
  CHECK ((source_kind = 'food')   = (fdc_id    IS NOT NULL)),
  CHECK ((source_kind = 'recipe') = (recipe_id IS NOT NULL)),
  CHECK ((source_kind = 'cook')   = (cook_id   IS NOT NULL)),
  CHECK ((source_kind = 'custom') = (custom_food_id IS NOT NULL)),
  -- A fourth biconditional is required, not optional: the three above are all
  -- satisfied by a row with every id NULL (FALSE = FALSE is TRUE), so without
  -- this one a supplement row could be stored naming no supplement at all.
  CHECK ((source_kind = 'supplement') = (supplement_id IS NOT NULL)),
  -- Water has either a bottle or a direct volume. A direct volume has no
  -- scale reading or bottle note. Other drinks may still carry their own ml.
  CONSTRAINT water_source CHECK (
    CASE WHEN source_kind = 'water' THEN
      (bottle_id IS NOT NULL AND ml IS NULL) OR
      (bottle_id IS NULL AND ml IS NOT NULL AND gross_g IS NULL AND tare_note IS NULL)
    ELSE bottle_id IS NULL END
  ),
  -- Water has no sitting, and everything else has one. A biconditional rather
  -- than a one-way rule, for the reason the id checks above are: permitting a
  -- NULL meal generally would let a plain food be stored with no sitting at
  -- all, which is a gap in a fact the logging screen always collects.
  CHECK ((source_kind = 'water') = (meal IS NULL)),
  -- Counted xor weighed. A weighed scoop of powder is not an exception to this
  -- — its values really are per a mass, so it belongs in custom_foods, where
  -- the per-100 g machinery is already correct for it.
  CHECK ((source_kind = 'supplement') = (grams IS NULL)),
  CHECK ((source_kind = 'supplement') = (units IS NOT NULL)),
  CHECK (grams IS NULL OR grams > 0),
  CHECK (units IS NULL OR units > 0),
  -- A tare is the provenance of a mass; attached to an entry that has no mass
  -- it describes nothing.
  CHECK (grams IS NOT NULL OR gross_g IS NULL),
  CHECK ((gross_g IS NULL) = (tare_g IS NULL)),
  CHECK (gross_g IS NULL OR gross_g > tare_g),
  CHECK ((cuisine IS NULL) = (cuisine_key IS NULL))
);"#)
    };
}

pub const SCHEMA: &str = concat!(log_entries_v29!("IF NOT EXISTS log_entries"), r#"
CREATE INDEX IF NOT EXISTS idx_log_day ON log_entries(logged_on) WHERE deleted_at IS NULL;
-- The index on cuisine_key is deliberately NOT here. SCHEMA runs before
-- migrate(), so on a database still in an older shape the column it indexes
-- does not exist yet and the whole batch would fail. It is created at the end
-- of migrate() instead, once the table is known to have the column.

-- Cutlery and cookware with a known empty weight, so a plate can go on the
-- scale food and all. Each row is ONE physical object weighed empty once:
-- two katoris off the same shelf differ by several grams, so a table keyed
-- by vessel TYPE would reintroduce the error the tare exists to remove.
CREATE TABLE IF NOT EXISTS vessels (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  grams        REAL NOT NULL CHECK (grams > 0),
  -- Drives picker order: the vessel you used last is the one you reach for.
  last_used_at TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  deleted_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_vessels_live ON vessels(name) WHERE deleted_at IS NULL;

-- A water bottle, weighed full once, the same way a vessel is weighed empty
-- once: a physical object with a known reference weight, not a type of
-- object. Consumption for a day is read as how much of a FULL bottle is
-- gone — full_g is the number this feature starts from, never something
-- derived from what the reference database claims to know about water.
CREATE TABLE IF NOT EXISTS bottles (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  full_g       REAL NOT NULL CHECK (full_g > 0),
  -- Weighed empty, the way a vessel is. With `full_g` it gives what the bottle
  -- holds in water; on its own it gives nothing, which is why the conversion
  -- needs `volume_ml` too.
  empty_g      REAL CHECK (empty_g IS NULL OR empty_g > 0),
  -- What the maker calls it, in millilitres — a litre bottle is 1000 here even
  -- when it takes 940 g of water to the line its owner fills to. That is the
  -- point: the label is the unit its owner thinks in, and the two weighings
  -- say how many grams of theirs make one of those.
  volume_ml    REAL CHECK (volume_ml IS NULL OR volume_ml > 0),
  -- Drives picker order: the bottle you used last is the one you reach for.
  last_used_at TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  deleted_at   TEXT,
  -- Both halves or neither. A bottle weighed empty but never named a volume
  -- cannot be converted any better than one that was never weighed, and
  -- storing half a calibration would let a read path believe it had one.
  CHECK ((empty_g IS NULL) = (volume_ml IS NULL)),
  -- A full bottle weighs more than an empty one. Without this the capacity can
  -- come out zero or negative and the scale factor is a division by nothing.
  CHECK (empty_g IS NULL OR full_g > empty_g)
);
CREATE INDEX IF NOT EXISTS idx_bottles_live ON bottles(name) WHERE deleted_at IS NULL;

-- A user recipe: a composite food defined as ingredients in proportion.
-- Storing ingredients rather than a nutrient snapshot is what keeps the
-- breakdown honest — a dish's values derive from ingredients that each carry
-- their own measured data AND their own gaps, and those gaps must propagate
-- rather than being laundered into a confident zero.
--
-- A recipe is an intention, never a measurement. What was actually made is a
-- `cooks` row: the same lines dialled up or down, some left out, some swapped,
-- and a pot that was put on a scale. Everything here is the ideal it started
-- from.
CREATE TABLE IF NOT EXISTS recipes (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  -- What the dish comes out at, cooked, when made at the amounts below. The
  -- user's own single weighing of a finished pot, NOT a sum of the ingredients:
  -- an ingredient is weighed raw and the pot gains or loses water, so the two
  -- figures are different numbers about different things.
  --
  -- One weighing per dish is the most that can honestly be asked. A person can
  -- put each ingredient on a scale before it goes in; nobody can lift the rajma
  -- back out of a finished curry and weigh it apart from the onions. So the
  -- cooked side of the arithmetic is measured exactly once, here, and every
  -- portion divides by it.
  --
  -- Not a claim about how much you will make -- a cook carries its own scale,
  -- and its own reading off a scale, which beat this.
  yield_g     REAL NOT NULL CHECK (yield_g > 0),
  -- How many people the batch feeds, if the user chose to say. NULL is the
  -- normal case and is never filled in: the same dal feeds two on a weeknight
  -- and six when there are guests, so a number here is a note about a typical
  -- evening rather than a property of the recipe. Nothing in the nutrition
  -- arithmetic reads it — portioning divides by a yield, never by this.
  servings    REAL CHECK (servings IS NULL OR servings > 0),
  notes       TEXT,
  -- Where this dish usually comes from and what the user calls its cuisine.
  -- A DEFAULT only: it pre-fills the picker when the recipe has never been
  -- logged, and is never written into a past entry. A recipe is the user's own
  -- construct, so asking once in the builder is their statement rather than a
  -- guess — which is why reference foods get no equivalent, there being 13,694
  -- of those and no honest source of a default for any of them.
  default_origin  TEXT,
  default_cuisine TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  deleted_at  TEXT
);

CREATE TABLE IF NOT EXISTS recipe_ingredients (
  id          TEXT PRIMARY KEY,
  recipe_id   TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  position    INTEGER NOT NULL,
  -- What this line is made of: a reference food, one of the user's own foods,
  -- or -- when both are NULL -- a line with no composition data at all, which
  -- still counts its mass against the day's coverage.
  --
  -- Both, because a generic entry is often not the thing in the kitchen. USDA
  -- has forty-two rows matching "tofu", eight of them one American brand and
  -- none of them the block from Costco; a person who has transcribed their own
  -- pack has better data about their own dinner than any of them, and refusing
  -- it here would have sent them to pick a stranger's brand instead. See D23.
  fdc_id      INTEGER,
  custom_food_id TEXT REFERENCES custom_foods(id),
  description TEXT NOT NULL,
  -- What goes in, weighed before it is cooked. The only weight an ingredient
  -- has, and deliberately so: raw is the one state in which a single
  -- ingredient can actually be put on a scale.
  --
  -- The raw-to-cooked change is real and large -- dry rajma roughly triples --
  -- but it is DERIVED rather than collected. Nutrient mass is conserved through
  -- cooking while concentration is not, so this weight against the raw food's
  -- composition is the ingredient's whole contribution, and `recipes.yield_g`
  -- is what a portion of the finished dish divides by. See D22.
  raw_g       REAL NOT NULL CHECK (raw_g > 0),
  -- Whether the dish is still the dish without this line. It changes nothing
  -- about the recipe's own arithmetic — it is a note to the person at the
  -- stove, telling them which lines they may skip without having made
  -- something else. Leaving a line out is recorded on the cook, never here:
  -- a recipe that omits its own ingredient is just a different recipe.
  optional    INTEGER NOT NULL DEFAULT 0 CHECK (optional IN (0,1)),
  -- Added by feel rather than weighed: salt, oil, ketchup. `raw_g` is then the
  -- amount the person wrote, and what goes into a pot is that times the
  -- correction their kitchen containers give for the food. See D28.
  to_taste    INTEGER NOT NULL DEFAULT 0 CHECK (to_taste IN (0,1)),
  -- One or the other, or neither. A line naming both would have two answers
  -- for what it is made of, and nothing downstream could choose between them.
  CHECK (fdc_id IS NULL OR custom_food_id IS NULL)
);
CREATE INDEX IF NOT EXISTS idx_ri_recipe ON recipe_ingredients(recipe_id, position);

-- Named portions ("1 katori", "1 dosa") so a user need not weigh every meal.
-- Unrelated to `recipes.servings`: this is a label for an amount on a plate,
-- not a count of the people a batch feeds.
CREATE TABLE IF NOT EXISTS recipe_servings (
  id        TEXT PRIMARY KEY,
  recipe_id TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  label     TEXT NOT NULL,
  grams     REAL NOT NULL CHECK (grams > 0)
);
CREATE INDEX IF NOT EXISTS idx_rs_recipe ON recipe_servings(recipe_id);

-- One pot, actually made. Where a recipe says what the dish should be, a cook
-- says what it was: the same lines scaled, dialled, left out or swapped, and a
-- pot that went on a scale.
--
-- It exists because the two are not the same claim and never were. Logging
-- straight off a recipe portions a batch nobody made -- fine on a day you
-- followed it, a fiction on a day you halved it and skipped the hing. A cook is
-- the only place in the app where an ingredient amount is a measurement.
--
-- A cook stays open until it is finished, because a pot lasts longer than a
-- meal. What is left is derived from the entries logged against it, never
-- stored: deleting an entry has to put the food back, and a counter would
-- drift away from the log it is supposed to describe.
CREATE TABLE IF NOT EXISTS cooks (
  id          TEXT PRIMARY KEY,
  -- What this started from. NULL is allowed twice over: a pot can be cooked
  -- without a written recipe, and a recipe deleted afterwards must not take
  -- the pot with it.
  recipe_id   TEXT REFERENCES recipes(id),
  -- Denormalised for the same reason log_entries.description is. Rewriting or
  -- deleting the recipe must not rename a pot already in the fridge.
  name        TEXT NOT NULL,
  cooked_on   TEXT NOT NULL,          -- ISO date, local
  cooked_at   TEXT NOT NULL,          -- instant, so two pots on one day order
  -- What the recipe was multiplied by before any single line was dialled.
  -- Recorded rather than inferred from the amounts: "half the recipe, with
  -- extra onion" is a different statement from the weights it produces, and
  -- only the first is any use the next time this is cooked.
  scale       REAL NOT NULL DEFAULT 1 CHECK (scale > 0),
  -- What the recipe says this dish comes out at, times the scale, frozen when
  -- the pot was opened. The fallback divisor, and the reason a pot can be
  -- portioned before anyone finds the scale.
  --
  -- Frozen rather than read back through `recipe_id` for the same reason
  -- `planned_g` is: rewriting the recipe next month must not silently
  -- re-portion a pot that is already in the fridge.
  expected_yield_g REAL NOT NULL CHECK (expected_yield_g > 0),
  -- What the pot weighed. NULL means it never went on a scale, and the yield
  -- falls back to the figure above. The two are separate columns because one is
  -- a measurement and the other is an estimate, and which one a portion was
  -- divided by is exactly the sort of thing this app refuses to lose.
  --
  -- A weighed yield below the expected one is normal, not an error: water
  -- leaves a pot, nutrients do not. Dividing by what the pot actually weighs is
  -- what concentrates a reduced dal correctly.
  weighed_yield_g REAL CHECK (weighed_yield_g IS NULL OR weighed_yield_g > 0),
  -- How that weight was arrived at, when it came off a scale with the pot on
  -- it. `tare_note` is denormalised like log_entries.tare_note, so deleting a
  -- vessel cannot retroactively change what a pot was recorded as weighing.
  gross_g     REAL,
  tare_g      REAL,
  tare_note   TEXT,
  -- Copied from the recipe when the cook was opened, and editable here. The
  -- user's own statement about their own construct, which is the only thing
  -- D15 lets pre-fill a tag -- and keeping it on the pot is what lets a batch
  -- carry an answer that differs from the recipe's usual one.
  default_origin  TEXT CHECK (default_origin IS NULL OR
                    default_origin IN ('home','ordered_in','eaten_out','packaged')),
  default_cuisine TEXT,
  notes       TEXT,
  -- Empty, or thrown out. A finished pot leaves the Available list but stays
  -- readable, because entries logged from it still name it. Never set
  -- automatically: a pot reading 4 g left is not a claim that it is empty.
  finished_at TEXT,
  -- Water stirred into what was left, to loosen a batter gone stiff in the
  -- fridge: the grams added in all, and how far that has spread what the pot
  -- held (`thin` 1.2: a gram now carries 1/1.2 of what it did). See `thin_cook`.
  water_g     REAL NOT NULL DEFAULT 0 CHECK (water_g >= 0),
  thin        REAL NOT NULL DEFAULT 1 CHECK (thin >= 1),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  deleted_at  TEXT,
  -- A tare describes how a weight was reached, so it cannot outlive the
  -- weight: the same pairing log_entries enforces on its own reading.
  CHECK (weighed_yield_g IS NOT NULL OR gross_g IS NULL),
  CHECK ((gross_g IS NULL) = (tare_g IS NULL)),
  CHECK (gross_g IS NULL OR gross_g > tare_g)
);
CREATE INDEX IF NOT EXISTS idx_cooks_open ON cooks(cooked_at DESC)
  WHERE deleted_at IS NULL AND finished_at IS NULL;

CREATE TABLE IF NOT EXISTS cook_ingredients (
  id          TEXT PRIMARY KEY,
  cook_id     TEXT NOT NULL REFERENCES cooks(id) ON DELETE CASCADE,
  position    INTEGER NOT NULL,
  -- A reference food, one of the user's own, or neither -- as on a recipe, and
  -- for the same reasons. A swap at the stove may go either way round: the
  -- recipe's generic paneer replaced by the brand actually in the fridge, or
  -- the other way when the usual one ran out.
  fdc_id      INTEGER,
  custom_food_id TEXT REFERENCES custom_foods(id),
  description TEXT NOT NULL,
  -- The raw weight the recipe called for at this cook's scale, frozen when the
  -- cook was opened. It is what the dial is centred on, and it keeps "what
  -- moved" answerable after the recipe itself has been rewritten. 0 for a line
  -- thrown in at the stove that the recipe never mentioned.
  planned_g   REAL NOT NULL CHECK (planned_g >= 0),
  -- What actually went in, weighed raw -- the one weight an ingredient has,
  -- here as on a recipe. Zero is meaningful and allowed: it is the record of an
  -- ingredient deliberately left out, which is a different fact from the line
  -- never having been in the dish. This is the one place in the app where a
  -- zero weight is a measurement rather than a missing one.
  raw_g       REAL NOT NULL CHECK (raw_g >= 0),
  -- What this stood in for, when it was a substitution. Both are kept: the
  -- substitute is what was eaten, the original is what the dish was meant to
  -- be, and collapsing them would lose the reason the numbers differ.
  substituted_for TEXT,
  -- Added by feel. `planned_g` is then the written amount and `raw_g` is it
  -- times `taste_factor`, the container correction when the pot was saved --
  -- frozen with it, so a container finished next week does not re-value a pot
  -- already in the fridge. See D28.
  to_taste    INTEGER NOT NULL DEFAULT 0 CHECK (to_taste IN (0,1)),
  taste_factor REAL CHECK (taste_factor IS NULL OR taste_factor >= 0),
  CHECK (fdc_id IS NULL OR custom_food_id IS NULL)
);
CREATE INDEX IF NOT EXISTS idx_ci_cook ON cook_ingredients(cook_id, position);

-- A food as the pack describes it, which is what the person actually ate.
-- `overrides_fdc_id` points at the generic reference entry this replaces, so a
-- branded bar can supersede "Chocolate, milk" in search while still borrowing
-- the 30-odd nutrients no label prints.
CREATE TABLE IF NOT EXISTS custom_foods (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  brand            TEXT,
  overrides_fdc_id INTEGER,
  -- Label figures are per serving; everything else in this app is per 100 g.
  -- Without this, transcribed values are wrong by whatever the serving is.
  serving_g        REAL NOT NULL CHECK (serving_g > 0),
  serving_label    TEXT,
  ingredients      TEXT,
  barcode          TEXT,
  photo_label       TEXT,
  photo_ingredients TEXT,
  -- Spreadsheet rows and pasted estimates stay out of the pack library.
  -- Estimates can be logged again via search and repeats (see estimated_dish).
  -- History can still resolve every kind of imported food.
  import_only INTEGER NOT NULL DEFAULT 0,
  -- What the pack's percentages are percentages OF: the Daily Values of a
  -- current panel (2020 onward), or the older panel's 1993 reference amounts.
  -- A statement about the pack, made once, and the basis every `printed_pct`
  -- below converts against. See D29.
  dv_basis TEXT NOT NULL DEFAULT 'current' CHECK (dv_basis IN ('current','older')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  -- The serving as a volume, for a pack whose panel is per millilitre: "per
  -- 100 ml", "per can (330 ml)". NULL for a pack whose serving is a weight,
  -- which is nearly all of them. Where it is set, `serving_g` holds this volume
  -- counted at 1 g per ml — the mass the per-100 g sums divide by, never a
  -- weighing — and the food is logged in millilitres (`log_entries.ml`). The
  -- assumption cancels out of anything logged by volume, which is all the
  -- logging screen offers for such a food.
  serving_ml REAL CHECK (serving_ml IS NULL OR serving_ml > 0),
  -- The serving counted in pieces, where the pack counts it: "2 figs (57 g)"
  -- is 2, and `piece_noun` is what one is called, singular — "fig". NULL
  -- together for a pack that does not count its serving. A piece is the
  -- pack's own share of its serving, never a weighing: a fig is half the 57 g
  -- the pack says two come to. Such a food can be logged by the piece
  -- (`log_entries.pieces`).
  serving_pieces REAL CHECK (serving_pieces IS NULL OR serving_pieces > 0),
  piece_noun TEXT CHECK ((piece_noun IS NULL) = (serving_pieces IS NULL)
                         AND (piece_noun IS NULL OR length(trim(piece_noun)) > 0))
);
CREATE INDEX IF NOT EXISTS idx_cf_live ON custom_foods(name)
  WHERE deleted_at IS NULL AND import_only = 0;
CREATE INDEX IF NOT EXISTS idx_cf_override ON custom_foods(overrides_fdc_id)
  WHERE deleted_at IS NULL AND overrides_fdc_id IS NOT NULL;

-- One row per nutrient the pack actually prints. A nutrient with NO row here is
-- not zero: it is unknown, and is either inherited from the overridden food or
-- reported absent.
CREATE TABLE IF NOT EXISTS custom_food_nutrients (
  id          TEXT PRIMARY KEY,
  food_id     TEXT NOT NULL REFERENCES custom_foods(id) ON DELETE CASCADE,
  nutrient_id INTEGER NOT NULL,
  -- Only the kinds a LABEL can express. 'measured_zero' is deliberately absent:
  -- a pack cannot assert a true zero, only a figure below a rounding threshold.
  kind        TEXT NOT NULL CHECK (kind IN ('measured','label_zero','below_loq','trace')),
  amount      REAL,   -- per serving, as printed
  upper       REAL,   -- per serving
  -- Set when the pack printed this line as a percentage of the Daily Value
  -- rather than an amount ("Vitamin A 10%"). It is what was printed; `amount`
  -- or `upper` is then derived from it against the food's `dv_basis`, and is
  -- what every reader uses, so nothing downstream has to know a percentage
  -- was ever involved.
  printed_pct REAL CHECK (printed_pct IS NULL OR printed_pct >= 0),
  -- The compound, where an older panel's percentage cannot be converted
  -- without it: retinol or beta-carotene for vitamin A, natural or synthetic
  -- vitamin E, added folic acid or food folate. See D29.
  label_form  TEXT,
  CHECK ((kind = 'measured') = (amount IS NOT NULL)),
  CHECK ((kind = 'measured') = (upper IS NULL)),
  CHECK (amount IS NULL OR amount >= 0),
  CHECK (upper IS NULL OR upper > 0),
  UNIQUE (food_id, nutrient_id)
);
CREATE INDEX IF NOT EXISTS idx_cfn_food ON custom_food_nutrients(food_id);

-- A supplement as its Supplement Facts panel describes it.
--
-- Deliberately NOT a kind of custom food. A custom food may override a generic
-- reference entry, because both describe the same eaten thing and the generic
-- one can honestly fill the gaps a pack does not print. There is no USDA entry
-- standing behind "one multivitamin tablet", and borrowing one would credit a
-- pill with values measured in a food. A supplement therefore inherits nothing:
-- it asserts what its panel lists, and nothing else.
CREATE TABLE IF NOT EXISTS supplements (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  brand         TEXT,
  -- What one of these is called, singular: "tablet", "capsule", "softgel",
  -- "gummy", "sachet", "drop". Free text rather than a CHECK, because a
  -- vocabulary that had never heard of a sachet would push the transcriber into
  -- calling it something it is not.
  unit_noun     TEXT NOT NULL,
  -- What the panel's figures are per, counted in `unit_noun`s: "Serving Size
  -- 2 tablets" is 2. Mandatory and positive for exactly the reason
  -- custom_foods.serving_g is — every figure below is per THIS, and without it
  -- each one is wrong by whatever the serving turns out to be. Per D1 the
  -- printed quantity and the amounts stay separate: no per-tablet figure is
  -- ever derived and stored in their place.
  serving_units REAL NOT NULL CHECK (serving_units > 0),
  serving_label TEXT,                     -- the pack's own wording, verbatim
  -- What this person usually takes, when that is not the panel's serving. It
  -- only pre-fills the dose; the dose itself lives on the log entry, so
  -- changing your mind about how many you take cannot rewrite what you already
  -- took.
  default_units REAL CHECK (default_units IS NULL OR default_units > 0),
  -- Which labelling regime the pack was printed under. This is not bureaucratic
  -- detail: it decides what the panel's SILENCE is worth. A US panel must not
  -- declare one of fifteen mandatory nutrients below the declarable-zero
  -- threshold, so omitting one asserts a bound; FSSAI has no mandatory
  -- micronutrient list and no threshold, so omission there asserts nothing.
  -- Asked once, never inferred — nothing about a bottle says which market
  -- printed it.
  regime        TEXT NOT NULL DEFAULT 'other' CHECK (regime IN ('us','other')),
  -- The user's own assertion that the panel lists everything in the product.
  -- The ONLY route by which an unlisted nutrient becomes a true zero rather
  -- than an unknown: no regulation supports the claim, because a nutrient can
  -- be present from an undeclared route (a botanical extract, an algae base, an
  -- oil carrier). Stored as their claim, and shown back to them as one.
  panel_complete INTEGER NOT NULL DEFAULT 0 CHECK (panel_complete IN (0,1)),
  other_ingredients TEXT,                 -- "Other Ingredients", as printed
  barcode           TEXT,
  photo_panel       TEXT,
  photo_ingredients TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_sup_live ON supplements(name) WHERE deleted_at IS NULL;

-- One row per line the panel declares, per LABEL SERVING.
--
-- Every row is stored twice over: once as the pack prints it, once as this app
-- counts it. The printed columns are never read by the arithmetic — they are
-- what makes a conversion auditable, the way D3 keeps `raw_amount` beside a
-- clamped figure. An IU converts only when the compound is known (D6), so
-- `label_form` is load-bearing rather than decorative: it is what decides
-- whether `amount` exists at all.
CREATE TABLE IF NOT EXISTS supplement_nutrients (
  id            TEXT PRIMARY KEY,
  supplement_id TEXT NOT NULL REFERENCES supplements(id) ON DELETE CASCADE,
  -- The order the pack prints them. A Supplement Facts panel is not the fixed
  -- fifteen lines of a Nutrition Facts panel, so its own order is the only one
  -- that lets a reader follow the pack down the screen.
  position      INTEGER NOT NULL,
  nutrient_id   INTEGER NOT NULL,

  -- as the panel prints it
  label_amount  REAL NOT NULL CHECK (label_amount >= 0),
  label_unit    TEXT NOT NULL CHECK (label_unit IN ('g','mg','ug','IU','kcal')),
  label_form    TEXT NOT NULL,            -- supplement::Form, "unspecified" if unsaid

  -- as this app counts it, per label serving, in the nutrient's own magnitude
  -- and basis. 'not_converted' is what keeps a line honest when its figure
  -- cannot be put on that basis — 400 IU of vitamin E with no form named. It
  -- reaches the day as unknown and unbounded while the printed columns still
  -- say exactly what the pack said; dropping the row instead would lose the
  -- transcription and make the pack look silent on a nutrient it declares.
  kind   TEXT NOT NULL CHECK (kind IN
           ('measured','label_zero','below_loq','trace','not_converted')),
  amount REAL,
  upper  REAL,
  -- Why the conversion was refused, in a sentence, so the screen can say it.
  convert_note TEXT,

  CHECK ((kind = 'measured') = (amount IS NOT NULL)),
  CHECK ((kind IN ('label_zero','below_loq','trace')) = (upper IS NOT NULL)),
  CHECK (kind <> 'not_converted' OR (amount IS NULL AND upper IS NULL)),
  CHECK ((kind = 'not_converted') = (convert_note IS NOT NULL)),
  CHECK (amount IS NULL OR amount >= 0),
  CHECK (upper IS NULL OR upper > 0),
  UNIQUE (supplement_id, nutrient_id)
);
CREATE INDEX IF NOT EXISTS idx_sn_supp ON supplement_nutrients(supplement_id, position);

-- A line the panel prints that names no nutrient this app tracks: "Ashwagandha
-- root extract 600 mg", "Panax ginseng 200 mg". A US panel sets these below the
-- bar with no Daily Value (21 CFR 101.36(b)(3)). Kept as printed and never read
-- by the arithmetic: crediting a root extract with any nutrient would be
-- inventing data. The amount is NULL where the pack names an ingredient without
-- one, as a proprietary blend does for its parts.
CREATE TABLE IF NOT EXISTS supplement_actives (
  id            TEXT PRIMARY KEY,
  supplement_id TEXT NOT NULL REFERENCES supplements(id) ON DELETE CASCADE,
  position      INTEGER NOT NULL,
  name          TEXT NOT NULL CHECK (TRIM(name) <> ''),
  label_amount  REAL CHECK (label_amount IS NULL OR label_amount > 0),
  label_unit    TEXT CHECK (label_unit IN ('g','mg','ug')),
  CHECK ((label_amount IS NULL) = (label_unit IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_sa_supp ON supplement_actives(supplement_id, position);

-- Who the targets are for. Exactly one row, or none at all.
--
-- Every field is optional, and each unlocks a different amount. Age and sex
-- place someone in the DRI tables, which is what replaces the one-size Daily
-- Values. Height, weight and activity are what an energy estimate needs, and
-- without all of them there is no estimate — only a blank the user can fill in
-- with a figure of their own.
CREATE TABLE IF NOT EXISTS profile (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  -- The column of the published tables to read, not a statement about the
  -- person. The DRI tables have exactly two, so this does too.
  sex           TEXT CHECK (sex IN ('female','male')),
  -- Year rather than a full date: age is only ever used to pick a band, and
  -- the bands are years wide. It does mean age is right to within a year,
  -- which matters only for the few days either side of a band boundary.
  birth_year    INTEGER CHECK (birth_year IS NULL OR birth_year BETWEEN 1900 AND 2200),
  height_cm     REAL CHECK (height_cm IS NULL OR height_cm > 0),
  weight_kg     REAL CHECK (weight_kg IS NULL OR weight_kg > 0),
  activity      TEXT CHECK (activity IS NULL OR activity IN
                  ('sedentary','light','moderate','very_active','extra_active')),
  -- Pregnancy and lactation are their own columns in the DRI tables — folate
  -- goes from 400 to 600 µg, iron from 18 to 27 mg — so they are recorded
  -- rather than derived.
  life_stage    TEXT NOT NULL DEFAULT 'standard'
                  CHECK (life_stage IN ('standard','pregnant','lactating')),
  -- The user's own energy figure. NULL means "estimate it from the body above",
  -- and if that cannot be done either, the day shows what was eaten with no
  -- target at all — which is the honest outcome and what replaced a hard-coded
  -- 2,200 kcal that applied to nobody in particular.
  energy_kcal   REAL CHECK (energy_kcal IS NULL OR energy_kcal > 0),
  -- Flag ingredient lists that name meat, fish, gelatin and the like. Eggs and
  -- dairy count as vegetarian; see src/lib/vegetarian.ts.
  vegetarian_only INTEGER NOT NULL DEFAULT 0 CHECK (vegetarian_only IN (0,1)),
  updated_at    TEXT
);

-- Targets the user set themselves, which beat both reference tables.
--
-- No soft delete: removing one is a return to the published figure, not the
-- deletion of a fact, and nothing historical depends on it. Days already logged
-- are unaffected either way — a target is a lens on a day, never part of it.
CREATE TABLE IF NOT EXISTS nutrient_targets (
  nutrient_id INTEGER PRIMARY KEY,
  amount      REAL NOT NULL CHECK (amount > 0),
  -- Why, in the user's words: "what my doctor said", "training block".
  note        TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- One day, in the user's own words.
--
-- Not nutrition, and never read as any. Nothing in `collect_day`, in
-- `trackit_core::aggregate` or in the export module touches this table, so a
-- note can say "ate late, could not weigh the sambar" without a single figure
-- on the screen moving. That separation is the whole reason the table earns its
-- place: a person needs somewhere to put what the arithmetic cannot hold, and
-- the arithmetic has to stay exactly what it was.
--
-- Keyed by the DATE and nothing else. A day has one note, so making the date
-- the primary key is what turns "the note for the 14th" into a lookup instead
-- of a choice between rows, and what makes a second note for the same day
-- unrepresentable rather than merely unexpected.
--
-- One person's, like `log_entries`: deliberately absent from `row_version`, so
-- it never travels to a household peer. What somebody wrote down about their
-- own day is not a shared fact about the kitchen.
--
-- No soft delete, for the reason `nutrient_targets` has none: clearing a note
-- removes the user's own text rather than deleting a recorded fact, and nothing
-- historical is computed from it. The CHECK is what makes a blank row
-- impossible, so "this day has a note" is an EXISTS and never a string test --
-- `set_day_note` trims before it writes and deletes the row when nothing is
-- left, which is why a constraint the user could trip by typing a space cannot
-- reach them as a constraint code.
CREATE TABLE IF NOT EXISTS day_notes (
  logged_on  TEXT PRIMARY KEY,
  body       TEXT NOT NULL CHECK (TRIM(body) <> ''),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- What this person is allergic to: a common id ("peanut") or their own word
-- ("Mango"). Read against ingredient lists in the app (src/lib/allergens.ts);
-- no figure reads it. Not synced: it is about the person, not the kitchen.
CREATE TABLE IF NOT EXISTS allergens (
  name       TEXT PRIMARY KEY COLLATE NOCASE CHECK (TRIM(name) <> '' AND LENGTH(name) <= 60),
  created_at TEXT NOT NULL
);

-- A day the person marked as one they had a reaction on. What happened goes in
-- the day's note; this only says it did, so reaction days can be compared with
-- the rest. Not synced, like the log.
CREATE TABLE IF NOT EXISTS reaction_days (
  logged_on  TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);

-- ---------------------------------------------------------------------------
-- Activity: what a person did, beside what they ate (D26).
--
-- Kept out of `log_entries` because nothing about it is nutrition: no
-- snapshot, no meal, no grams. And kept out of every day's energy figure,
-- which no activity row is ever read by -- see `trackit_core::activity`.
--
-- One person's, like the log: absent from `row_version`, so none of it travels
-- to a household peer. `exercises` included for now — a library of lifts is
-- closer to the kitchen than to the log, and could join the shared list later,
-- but the sets that point at it never would.
--
-- `minutes` and `effort` are required for every kind but strength. A walk
-- without a length is not a fact about anything; a gym session is its sets,
-- and how long it took is often not known.
CREATE TABLE IF NOT EXISTS activities (
  id           TEXT PRIMARY KEY,
  logged_on    TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN
                 ('walk','run','cycle','swim','yoga','strength','sport','dance','other')),
  label        TEXT CHECK (label IS NULL OR TRIM(label) <> ''),
  minutes      REAL CHECK (minutes IS NULL OR (minutes > 0 AND minutes <= 1440)),
  effort       TEXT CHECK (effort IS NULL OR effort IN ('light','moderate','vigorous')),
  note         TEXT CHECK (note IS NULL OR TRIM(note) <> ''),
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  -- Set when the session is edited after the day it belongs to, so a changed
  -- past says it was changed (the rule `entry_snapshots.basis` keeps for food).
  corrected_at TEXT,
  deleted_at   TEXT,
  CHECK (kind = 'strength' OR (minutes IS NOT NULL AND effort IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_activity_day ON activities(logged_on) WHERE deleted_at IS NULL;

-- The user's own lifts, plus any of the common ones they have used: a common
-- lift gets a row the first time it is logged, so every set has an id to point
-- at. Retired rather than deleted, because sets in the past still name it.
CREATE TABLE IF NOT EXISTS exercises (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL CHECK (TRIM(name) <> ''),
  name_key   TEXT NOT NULL,
  load       TEXT NOT NULL CHECK (load IN ('weight','body','time')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_exercise_key ON exercises(name_key) WHERE deleted_at IS NULL;

-- One set, written the moment it is entered: a session half-way through at the
-- gym loses nothing if the phone kills the app. `exercise_name` is the name as
-- it was when the set was written, so renaming a lift later does not rename
-- what was lifted in March.
CREATE TABLE IF NOT EXISTS activity_sets (
  id            TEXT PRIMARY KEY,
  activity_id   TEXT NOT NULL REFERENCES activities(id),
  position      INTEGER NOT NULL CHECK (position >= 0),
  exercise_id   TEXT NOT NULL REFERENCES exercises(id),
  exercise_name TEXT NOT NULL,
  reps          INTEGER CHECK (reps IS NULL OR (reps BETWEEN 1 AND 1000)),
  load_kg       REAL CHECK (load_kg IS NULL OR (load_kg >= 0 AND load_kg <= 1000)),
  seconds       INTEGER CHECK (seconds IS NULL OR (seconds BETWEEN 1 AND 86400)),
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  deleted_at    TEXT,
  CHECK (reps IS NOT NULL OR seconds IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_set_activity ON activity_sets(activity_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_set_exercise ON activity_sets(exercise_id) WHERE deleted_at IS NULL;

-- ---------------------------------------------------------------------------
-- Frozen history.
--
-- A logged entry records something already eaten, so its nutrition must not
-- move afterwards. Before these tables existed a day's totals were recomputed
-- on every read from whatever the recipe, the custom food, the supplement and
-- the bundled reference database said TODAY -- so correcting a product's label,
-- adjusting a recipe, or shipping a new USDA extract silently rewrote months of
-- history.
--
-- Two facts about the world decide this, and neither is a database concern. A
-- manufacturer reformulates, so the pack eaten in March genuinely differed from
-- the pack bought in June. And a home recipe is not a formula -- the cook varies
-- it every time it is made. Neither is a correction to a past day; both are new
-- facts about a new day.
--
-- So each entry keeps its own copy of what it contributed and the day is read
-- from that copy. Nothing below references recipes, custom_foods or supplements:
-- a snapshot has to outlive whatever produced it, which is what lets deleting a
-- recipe remove it from future logging without touching the days it is already
-- part of.

CREATE TABLE IF NOT EXISTS entry_snapshots (
  entry_id   TEXT PRIMARY KEY REFERENCES log_entries(id) ON DELETE CASCADE,
  -- When these values were frozen, which is NOT when the food was eaten: an
  -- entry logged before this existed was frozen at the next launch afterwards.
  frozen_at  TEXT NOT NULL,
  -- 'logged'     — frozen as the entry was written, from what was believed then.
  -- 'backfilled' — frozen later, from what was believed at backfill time.
  -- 'corrected'  — the user deliberately changed it after the fact. Immutable
  --                by default is only honest if a real mistake can still be
  --                fixed; what must never happen is a change nobody asked for,
  --                so a correction is recorded as one rather than blended in.
  basis      TEXT NOT NULL CHECK (basis IN ('logged','backfilled','corrected')),
  -- When the user last corrected it. `frozen_at` keeps saying when the entry
  -- was first valued, so both facts survive instead of one overwriting the
  -- other.
  corrected_at TEXT,
  -- A recipe entry's identity as it stood when logged. Denormalised for the
  -- same reason log_entries.description is: renaming or deleting the recipe
  -- must not change what a past day says was eaten.
  recipe_name     TEXT,
  recipe_yield_g  REAL CHECK (recipe_yield_g IS NULL OR recipe_yield_g > 0),
  recipe_servings REAL CHECK (recipe_servings IS NULL OR recipe_servings > 0),
  -- For a portion of a pot: 1 when recipe_yield_g was the pot weighed, 0 when
  -- it was the recipe's expected yield because nobody weighed it. NULL for a
  -- recipe, which has no pot, and where it was never known (see v20).
  recipe_yield_weighed INTEGER CHECK (recipe_yield_weighed IS NULL OR recipe_yield_weighed IN (0,1))
);

CREATE TABLE IF NOT EXISTS entry_components (
  entry_id    TEXT NOT NULL REFERENCES entry_snapshots(entry_id) ON DELETE CASCADE,
  -- Display order, and half of the key the nutrient rows hang off.
  ordinal     INTEGER NOT NULL,
  description TEXT NOT NULL,
  -- Kept so the breakdown can still name the reference food this came from.
  -- Values are NEVER re-read through it; that is the entire point of the table.
  fdc_id      INTEGER,
  -- Exactly one of these is set, mirroring the two shapes a contribution can
  -- take: a mass, which enters the day's coverage denominator, or a count of
  -- label servings, which must stay out of it. A tablet has a mass, but its
  -- nutrients did not arrive in proportion to that mass.
  grams       REAL,
  servings    REAL,
  has_data    INTEGER NOT NULL CHECK (has_data IN (0,1)),
  PRIMARY KEY (entry_id, ordinal),
  CHECK ((grams IS NULL) <> (servings IS NULL)),
  CHECK (grams    IS NULL OR grams    > 0),
  CHECK (servings IS NULL OR servings > 0)
);

CREATE TABLE IF NOT EXISTS entry_nutrients (
  entry_id    TEXT NOT NULL,
  ordinal     INTEGER NOT NULL,
  nutrient_id INTEGER NOT NULL,
  -- The vocabulary food_nutrients uses, round-tripped through
  -- NutrientValue::to_db / ::from_db. Storing a bare amount would throw away
  -- which nutrients were measured, inherited, label-declared or merely unknown,
  -- and every bound this app reports is built on that distinction.
  value_kind  TEXT NOT NULL,
  amount      REAL,
  upper_bound REAL,
  PRIMARY KEY (entry_id, ordinal, nutrient_id),
  FOREIGN KEY (entry_id, ordinal)
    REFERENCES entry_components(entry_id, ordinal) ON DELETE CASCADE
);

-- ---------------------------------------------------------------------------
-- Household sync
--
-- One kitchen, several devices. What is shared is the KITCHEN: the pots, the
-- recipes behind them, the packs on the shelf, the vessels on the scale. What
-- is never shared is the EATING -- log entries and everything frozen off them,
-- the profile, the targets. Those are one person's, and merging them would put
-- someone else's dinner in your day.
--
-- The whole arm rests on one rule, stated once here: the unit of replication is
-- a PARENT ROW AND ALL OF ITS CHILDREN, versioned once on the parent. That is
-- not an optimisation. `save_cook` deletes and reinserts every
-- `cook_ingredients` row with fresh ids on each save, so merging children
-- individually would UNION two edits of one pot rather than choosing between
-- them: eleven ingredient lines where there were five, a summed yield twice
-- what the pot holds, and -- because `snapshot_for` divides a portion by that
-- yield -- every helping logged afterwards frozen at half its real nutrition.
-- The children have no `updated_at` to merge on in any case, and under this
-- rule they never need one.

-- Who this installation is. A singleton like `profile`, for the same reason:
-- there is exactly one of it, and a second row would be a second identity for
-- one device.
CREATE TABLE IF NOT EXISTS this_device (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  -- Stamped on every row this device authors. Minted once by the same
  -- generator every other id uses, and NEVER rewritten: rewriting it would make
  -- this device's own past writes look like a stranger's, and every merge
  -- already decided against them would silently become wrong.
  device_id  TEXT NOT NULL,
  -- What the pairing screen calls this device, in the user's own words. A
  -- default is offered from the platform and can be changed; nothing infers it
  -- from a hostname, which is a fact about a network rather than about a person
  -- in a kitchen.
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  -- This device's own X25519 static keypair, minted once and NEVER rewritten,
  -- for the same reason `device_id` is not: every `peers.static_pk` row on
  -- every other device in the house points at this key, and minting a second
  -- one would make this device a stranger to all of them with nothing on any
  -- screen to say so.
  --
  -- NULL together, and that is a real state rather than a gap: a database that
  -- has just migrated has an identity and no key yet, because minting one needs
  -- the protocol crate and this file has no business depending on it. Nothing
  -- may read a NULL here as an empty key.
  --
  -- The secret half is in the app-private SQLite file because Android Keystore
  -- cannot hold an exportable X25519 key at minSdk 24. Excluding it from a
  -- platform backup is therefore a manifest question rather than a schema one.
  static_pk  BLOB CHECK (static_pk IS NULL OR length(static_pk) = 32),
  static_sk  BLOB CHECK (static_sk IS NULL OR length(static_sk) = 32),
  CHECK ((static_pk IS NULL) = (static_sk IS NULL))
);

-- One row per household device this one has been paired with, and the only
-- per-peer state a sync run reads or writes.
CREATE TABLE IF NOT EXISTS peers (
  device_id       TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  -- The peer's 32-byte X25519 static public key. Identity is proved by the
  -- Noise handshake against this value, never by anything the peer announces
  -- about itself -- which is what keeps an unpaired device on the same Wi-Fi
  -- from being able to say anything this app will act on.
  -- A 31-byte key is not an error anywhere in the handshake; it is a session
  -- that silently never completes. So the length is a constraint rather than
  -- something the transport is trusted to have checked.
  static_pk       BLOB NOT NULL UNIQUE CHECK (length(static_pk) = 32),
  paired_at       TEXT NOT NULL,
  -- The highest `row_version.seq` IN THAT PEER'S OWN NUMBERING whose row this
  -- device has durably applied. Their numbering, not ours: it is meaningless
  -- anywhere except inside a request addressed to this peer, which is why it
  -- lives here rather than in one global counter.
  --
  -- 0 means "nothing yet", which is also where a device that has just joined
  -- the household starts -- so a full first sync needs no separate code path.
  applied_through INTEGER NOT NULL DEFAULT 0 CHECK (applied_through >= 0),
  -- How far this peer says it has got through OUR feed, in OUR numbering.
  --
  -- The mirror of `applied_through`, and it has to be a second column rather
  -- than a reuse of that one: the two numbers count different feeds, and
  -- `queued_for_peers` compared them as though they counted the same one --
  -- arithmetic on two unrelated counters, printed on the Household screen as a
  -- backlog. Written only when an ack arrives, and only ever forward.
  acked_through   INTEGER NOT NULL DEFAULT 0 CHECK (acked_through >= 0),
  last_synced_at  TEXT,
  -- Where this device answered from last time, so the next sync can dial it
  -- directly instead of sweeping a subnet. A hint and never an identity:
  -- reaching this address proves nothing, and the handshake against `static_pk`
  -- is still the only thing that says who answered. The port is the one the
  -- peer ANNOUNCED it listens on, not the ephemeral source port a connection
  -- came from -- dialling the latter would miss every time. All three are NULL
  -- until a session has actually completed.
  last_addr       TEXT,
  last_port       INTEGER CHECK (last_port IS NULL OR
                    (last_port BETWEEN 1 AND 65535)),
  last_addr_at    TEXT,
  -- Pairing is revocable, and soft-deleted like every other user record: a
  -- device that comes back after being removed must be recognised as the same
  -- one rather than re-admitted as a stranger. Revocation is local -- it stops
  -- future sync, it does not reach back into what that device already holds.
  deleted_at      TEXT,
  CHECK ((last_addr IS NULL) = (last_port IS NULL)),
  CHECK ((last_addr IS NULL) = (last_addr_at IS NULL))
);

-- What each shared row's current state is worth in a merge, and where it sits
-- in this device's outgoing feed. ONE row per shared row, ever -- a register,
-- not a journal.
--
-- Two jobs in one table on purpose. An append-only log would need a compaction
-- pass to stop growing, and compaction is exactly what moves a row underneath a
-- peer's watermark; holding one row per tracked row makes the feed
-- self-compacting and "what changed since N" a single index scan.
CREATE TABLE IF NOT EXISTS row_version (
  -- Which table the row lives in. A closed set rather than free text, because
  -- this list IS the definition of what the household shares, and this is the
  -- one place the apply path can read it back out of the database instead of
  -- trusting a constant in Rust to have stayed in step.
  --
  -- Absent and staying absent: log_entries, entry_snapshots, entry_components,
  -- entry_nutrients, profile, nutrient_targets -- those are one person's. Also
  -- absent: recipe_ingredients, recipe_servings, cook_ingredients,
  -- custom_food_nutrients, supplement_nutrients, supplement_actives -- those
  -- travel inside their parent and have no identity that survives an edit.
  table_name TEXT NOT NULL CHECK (table_name IN
    ('recipes','cooks','custom_foods','supplements','vessels','bottles','cook_draws')),
  row_id     TEXT NOT NULL,
  -- How many times this row has been written by anybody, counted forward rather
  -- than read off a clock. This is why `updated_at` is not the merge input: two
  -- household clocks disagree, and `now_iso` is accurate only to the second --
  -- the same limit `recall_tags` already works around -- so a wall-clock
  -- comparison decides real conflicts by whose phone runs fast, and drops the
  -- edit made later in real time without saying so.
  --
  -- A local write sets this to the old value plus one. Applying a peer's row
  -- ADOPTS their number unchanged: it is their write, not a new one.
  version    INTEGER NOT NULL CHECK (version > 0),
  -- Which device made the write this version counts. Breaks a tie at equal
  -- version, identically on every device -- which is what makes the merge
  -- converge rather than merely stop.
  device_id  TEXT NOT NULL,
  -- Where this row sits in THIS device's outgoing feed. Moved past every other
  -- row on every write, so "changed since N" is `seq > N`.
  --
  -- Note what it is not. Applying a peer's row moves the row to the head of our
  -- feed -- so a third device can learn it from us -- while leaving `version`
  -- alone. The fact travelled; the write did not happen again.
  seq        INTEGER NOT NULL,
  -- When the write happened, on the writing device's clock. For the pairing
  -- screen, and for reading a feed by eye. Nothing in the merge reads it.
  changed_at TEXT NOT NULL,
  PRIMARY KEY (table_name, row_id)
);
CREATE INDEX IF NOT EXISTS idx_rowver_feed ON row_version(seq);

-- One helping taken out of a pot, by anybody, on any device in the household.
--
-- The pot is shared; the eating is not. A peer's helping has to come off
-- `remaining_g` or the fridge disagrees with itself -- but it must never reach
-- a day's nutrition, which is that person's business and is frozen against
-- THEIR reference data, not this device's. Those two requirements together are
-- what makes this a table of its own rather than a `log_entries` row with a
-- device column on it: the nutrition arm cannot read a table it does not join
-- to, and that is a guarantee rather than a filter somebody has to remember.
--
-- This is the ONLY input to `Cook::logged_g`, on every device INCLUDING the one
-- that ate. Summing entries here and draws there would be two definitions of
-- one quantity: the first restored backup that duplicated a device id -- an
-- Android restore, a Time Machine restore, a copied app data folder -- would
-- count every local helping twice and drain every pot at double speed, in
-- silence.
--
-- Keyed by the id of the log entry it projects, the way `entry_snapshots` is,
-- and for the same reason: the same helping re-sent is the same row, a
-- corrected helping is one row updated, and a deleted helping is that row's
-- tombstone. A draw with an id of its own would need a correspondence to the
-- entry that nothing in the schema could enforce.
CREATE TABLE IF NOT EXISTS cook_draws (
  -- The authoring device's `log_entries.id`. Deliberately WITHOUT a REFERENCES
  -- clause: on every device except the one that ate, the entry this names is
  -- not here and never will be. The id is borrowed as a stable identity, not
  -- used as a pointer.
  entry_id   TEXT PRIMARY KEY,
  cook_id    TEXT NOT NULL REFERENCES cooks(id),
  -- Which device took it, so the pot can say why it holds less than you last
  -- saw. Resolved to a name through `peers`, and never inferred into a person:
  -- a device is not who was holding it.
  device_id  TEXT NOT NULL,
  grams      REAL NOT NULL CHECK (grams > 0),
  -- The authoring device's own local date and instant, carried verbatim and
  -- never re-stamped on arrival. When food left the pot is a fact about the
  -- kitchen; re-stamping it would turn it into a fact about the network.
  taken_on   TEXT NOT NULL,
  taken_at   TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_draws_cook ON cook_draws(cook_id)
  WHERE deleted_at IS NULL;

-- An aggregate that arrived before the row it depends on.
--
-- Held whole rather than applied in part. A cook with none of its ingredients
-- is not a smaller cook: `Cook::seal` falls back to the summed line weights
-- when a pot was never weighed, an empty sum is zero, and a zero yield is
-- either a divisor that voids a portion or one that cannot value it at all.
-- Half a pot is worse than no pot.
CREATE TABLE IF NOT EXISTS sync_pending (
  table_name  TEXT NOT NULL,
  row_id      TEXT NOT NULL,
  -- The aggregate exactly as received. Kept verbatim so a retry re-decides from
  -- the peer's own bytes rather than from something already interpreted here.
  payload     TEXT NOT NULL,
  -- What is missing, in a sentence, so a stuck pairing can say so on screen
  -- instead of appearing to have finished.
  reason      TEXT NOT NULL,
  received_at TEXT NOT NULL,
  PRIMARY KEY (table_name, row_id)
);

-- Whether this connection is currently applying a peer's changes.
--
-- Read by every change-tracking trigger. When it is 1 the triggers stand down
-- and the apply path writes `row_version` itself -- because only the applier
-- knows the version to record, and it is the PEER'S version, not a fresh local
-- one. Recording a local version there would make an applied row look locally
-- authored and win itself straight back.
--
-- A real table rather than a temp one so the inline tests, which build a
-- database from SCHEMA alone, have it: a trigger body referencing a temp table
-- that is not there fails the statement that fired it.
--
-- Set to 1 INSIDE the apply transaction and cleared before commit, so a crash
-- rolls it back rather than leaving change tracking switched off for good.
-- `open` forces it to 0 as well, which costs nothing and closes the case where
-- it somehow survived anyway.
CREATE TABLE IF NOT EXISTS sync_control (
  id       INTEGER PRIMARY KEY CHECK (id = 1),
  applying INTEGER NOT NULL DEFAULT 0 CHECK (applying IN (0,1))
);
INSERT OR IGNORE INTO sync_control (id, applying) VALUES (1, 0);
"#);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LogEntry {
    pub id: String,
    /// The entered volume of water or the volume derived from a bottle,
    /// including whether that conversion needed a density assumption.
    ///
    /// Computed here rather than on the screen because the conversion belongs
    /// to the bottle, and a screen holding a list of entries does not have the
    /// bottles to hand.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub water: Option<trackit_core::water::Volume>,
    pub logged_on: String,
    /// The sitting this was part of, or `None` for water — which is drunk
    /// across the whole day and belongs to no one meal. See the `meal` column.
    pub meal: Option<String>,
    pub source_kind: String,
    pub fdc_id: Option<i64>,
    pub recipe_id: Option<String>,
    /// The pot this portion came out of. Distinct from `recipe_id`: a recipe
    /// entry portioned the batch as written, a cook entry portioned the batch
    /// that existed.
    pub cook_id: Option<String>,
    pub custom_food_id: Option<String>,
    pub supplement_id: Option<String>,
    pub bottle_id: Option<String>,
    pub description: String,
    /// What a reference food entry is called on screen, the short name search
    /// gives it ("Mungo beans, boiled"), while `description` keeps the full
    /// USDA wording it was logged with. Never stored: worked out where a day
    /// is drawn (`name_day` in lib.rs), and only while that wording is still
    /// the dataset's. `None` from every read here, and always `None` for the
    /// user's own foods, dishes, pots, supplements and water, which keep the
    /// names they were logged under.
    #[serde(default)]
    pub name: Option<String>,
    /// What was eaten, in grams. `None` for a supplement and for nothing else —
    /// a dose is counted, not weighed. Never read this as `0`.
    pub grams: Option<f64>,
    /// The grams are the importer's placeholder ([`NOMINAL_G`]) and not a
    /// weight: the spreadsheet row gave none. The sums run on them; no screen
    /// may print them.
    #[serde(default)]
    pub nominal_g: bool,
    /// The dose taken, counted in the supplement's own unit noun. `Some` for a
    /// supplement and `None` for everything else.
    pub units: Option<f64>,
    /// Millilitres entered directly for plain water or a pack measured by
    /// volume. Bottle entries have only a derived volume in `water`.
    pub ml: Option<f64>,
    /// How many pieces were had, for one of the user's own foods whose pack
    /// counts its serving, and what a piece was called then: 3 and "fig".
    /// `grams` beside them is their share of the pack's serving. `None` for
    /// everything weighed, measured or dosed.
    pub pieces: Option<f64>,
    pub piece_noun: Option<String>,
    /// The scale reading and what came off it, when the entry was weighed with
    /// vessels under the food. All three are NULL together for a typed weight.
    pub gross_g: Option<f64>,
    pub tare_g: Option<f64>,
    pub tare_note: Option<String>,
    /// Where the dish came from, and what the user calls its cuisine. `None`
    /// means they have not said — which is a different fact from any answer
    /// they could give, and must never be filled in with one.
    pub origin: Option<String>,
    pub cuisine: Option<String>,
    /// The origin the entry has by what it is, when that leaves nothing to
    /// ask: see [`implied_origin`]. `None` when only the user can say.
    pub implied_origin: Option<String>,
}

/// One supplement, as its Supplement Facts panel describes it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Supplement {
    pub id: String,
    pub name: String,
    pub brand: Option<String>,
    /// What one of these is called, singular: "tablet", "capsule", "gummy".
    pub unit_noun: String,
    /// How many of those the panel's figures are per.
    pub serving_units: f64,
    pub serving_label: Option<String>,
    pub default_units: Option<f64>,
    /// "us" for a 21 CFR 101.36 Supplement Facts panel, "other" otherwise.
    pub regime: String,
    /// The user's assertion that the panel lists everything in the product.
    pub panel_complete: bool,
    pub other_ingredients: Option<String>,
    pub barcode: Option<String>,
    pub photo_panel: Option<String>,
    pub photo_ingredients: Option<String>,
    pub nutrients: Vec<SupplementNutrient>,
    /// Lines that name no nutrient, in the order the pack prints them.
    #[serde(default)]
    pub actives: Vec<SupplementActive>,
}

/// A line the panel prints that names no nutrient this app tracks — a herb or
/// an extract. See the `supplement_actives` table comment.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SupplementActive {
    pub name: String,
    /// `None`, with `label_unit`, where the pack gives no amount.
    pub label_amount: Option<f64>,
    pub label_unit: Option<String>,
}

/// One line a supplement panel prints, kept both as printed and as counted.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SupplementNutrient {
    pub nutrient_id: i64,
    pub position: i64,
    /// The figure exactly as the pack prints it, with its unit and the chemical
    /// form named beside it. These three are never read by the arithmetic; they
    /// are what makes the conversion below auditable.
    pub label_amount: f64,
    pub label_unit: String,
    pub label_form: String,
    /// What that figure is on this app's basis, per label serving.
    /// `not_converted` when the pack's figure cannot be put on it at all.
    pub kind: String,
    pub amount: Option<f64>,
    pub upper: Option<f64>,
    /// Why the conversion was refused, in a sentence the screen can show.
    pub convert_note: Option<String>,
}

/// One physical vessel, weighed empty once. Not a vessel type — see the
/// `vessels` table comment.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Vessel {
    pub id: String,
    pub name: String,
    pub grams: f64,
    pub last_used_at: Option<String>,
}

/// One physical water bottle, weighed full once. Not a bottle type — see the
/// `bottles` table comment.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Bottle {
    pub id: String,
    pub name: String,
    pub full_g: f64,
    /// Weighed empty. `None` on a bottle nobody has finished describing.
    pub empty_g: Option<f64>,
    /// What the maker calls it, in millilitres.
    pub volume_ml: Option<f64>,
    pub last_used_at: Option<String>,
}

/// How a weight was arrived at, when it came off a scale with the vessel on it.
#[derive(Debug, Clone)]
pub struct Tare {
    pub gross_g: f64,
    pub tare_g: f64,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecipeIngredient {
    pub id: String,
    pub position: i64,
    /// A reference food. `None` when this line is one of the user's own foods,
    /// or when it has no composition data at all — the recipe still records it
    /// either way, so a gap stays visible instead of vanishing.
    pub fdc_id: Option<i64>,
    /// One of the user's own transcribed foods. Never set alongside `fdc_id`.
    ///
    /// `#[serde(default)]` so a builder draft written before own foods could be
    /// ingredients still deserializes.
    #[serde(default)]
    pub custom_food_id: Option<String>,
    pub description: String,
    /// Weighed before it went in — the one weight an ingredient has. See the
    /// `recipe_ingredients` table comment and D22.
    pub raw_g: f64,
    /// Whether the dish survives without this line. A note for the person at
    /// the stove; the recipe's own arithmetic ignores it.
    ///
    /// `#[serde(default)]` so a payload written before the flag existed — a
    /// restored builder draft, most likely — still deserializes, as required.
    #[serde(default)]
    pub optional: bool,
    /// Added by feel; `raw_g` is the written amount. See the table comment.
    #[serde(default)]
    pub to_taste: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecipeServing {
    pub id: String,
    pub label: String,
    pub grams: f64,
}

/// One line of a pot, as it actually went in.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CookIngredient {
    pub id: String,
    pub position: i64,
    pub fdc_id: Option<i64>,
    /// One of the user's own foods. Never set alongside `fdc_id`.
    #[serde(default)]
    pub custom_food_id: Option<String>,
    pub description: String,
    /// The raw weight the recipe called for at this cook's scale. The dial's
    /// centre.
    pub planned_g: f64,
    /// What went in, weighed raw. Zero means deliberately left out — see the
    /// table comment.
    pub raw_g: f64,
    /// The line this replaced, when it was a substitution.
    #[serde(default)]
    pub substituted_for: Option<String>,
    /// Added by feel: `planned_g` is the written amount, `raw_g` that times
    /// `taste_factor`. See the table comment.
    #[serde(default)]
    pub to_taste: bool,
    /// The container correction this line was valued at. `None` on a line
    /// the screen has not had saved yet; saving fills it in from the
    /// containers as they stand, and keeps it on every later save.
    #[serde(default)]
    pub taste_factor: Option<f64>,
}

/// One pot, actually made. See the `cooks` table comment for why it exists.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Cook {
    pub id: String,
    pub recipe_id: Option<String>,
    pub name: String,
    pub cooked_on: String,
    pub cooked_at: String,
    pub scale: f64,
    /// What the recipe says this dish comes out at, times this pot's scale,
    /// frozen when the pot was opened. See [`Cook::yield_g`].
    pub expected_yield_g: f64,
    /// What the pot weighed, when it was weighed. See [`Cook::yield_g`].
    pub weighed_yield_g: Option<f64>,
    pub gross_g: Option<f64>,
    pub tare_g: Option<f64>,
    pub tare_note: Option<String>,
    pub default_origin: Option<String>,
    pub default_cuisine: Option<String>,
    pub notes: Option<String>,
    pub finished_at: Option<String>,
    /// Water stirred into what was left, in grams, all told. See [`thin_cook`].
    pub water_g: f64,
    /// How far that water has spread what the pot held: 1 untouched, 1.2 where
    /// a gram now carries 1/1.2 of what it did.
    pub thin: f64,
    pub ingredients: Vec<CookIngredient>,
    /// How much of the pot has been logged already, in grams. Summed from the
    /// live entries against this cook rather than stored, so deleting an entry
    /// puts the food back.
    pub logged_g: f64,
    /// What a portion of this pot is divided by. Derived — see [`Cook::seal`].
    pub yield_g: f64,
    /// What is left, in grams. Derived — see [`Cook::seal`].
    pub remaining_g: f64,
}

impl Cook {
    /// Fill in the two derived figures.
    ///
    /// They are fields rather than methods so the frontend sees the same
    /// numbers the nutrition arm divides by, from the one definition here. Every
    /// path that builds a `Cook` ends with this call; nothing else may set them.
    ///
    /// **What you weighed wins.** `expected_yield_g` is what the recipe says
    /// this dish usually comes out at; a reading off a scale is the pot itself,
    /// and where both exist the measurement is the honest divisor — which is
    /// also what concentrates a reduced dal correctly, since water leaves a pot
    /// and nutrients do not.
    ///
    /// The summed ingredient weights are NOT a candidate. They are raw weights,
    /// and a pot of rajma weighs roughly three times what its dry beans did, so
    /// dividing a katori by them would read it as if it were dry — the single
    /// largest avoidable error in tracking Indian food. See D22.
    ///
    /// `remaining_g` never goes negative. Logging more than the pot held is
    /// allowed: grams are estimates, and going over says the yield was
    /// under-read, not that the fridge owes you food.
    ///
    /// **Water stirred in afterwards** adds weight and no food. It widens the
    /// divisor by `thin`, so a ladle of loosened batter is valued as less
    /// batter, and it is in the pot, so it counts toward what is left.
    pub fn seal(mut self) -> Self {
        let made = self.weighed_yield_g.unwrap_or(self.expected_yield_g);
        self.yield_g = made * self.thin;
        self.remaining_g = (made + self.water_g - self.logged_g).max(0.0);
        self
    }
}

/// Water stirred into what is left of a pot: the water it now holds in all,
/// and its new dilution.
///
/// Only what is LEFT is diluted, which is why this is a factor and not just a
/// bigger yield: 300 g of water into the 1500 g left of a 2000 g pot makes
/// every gram from here on 1500/1800 of what it was, whatever was eaten first.
pub fn thinned(remaining_g: f64, water_g: f64, thin: f64, added_g: f64) -> (f64, f64) {
    (water_g + added_g, thin * (remaining_g + added_g) / remaining_g)
}

/// Stir `added_g` of water into what is left of a pot, or with `None` take all
/// of its water back out (a mistyped amount). Entries already logged keep the
/// values they were frozen with either way.
pub fn thin_cook(conn: &Connection, id: &str, added_g: Option<f64>) -> Result<Cook, String> {
    let cook = get_cook(conn, id)?;
    let (water_g, thin) = match added_g {
        None => (0.0, 1.0),
        Some(w) => {
            if !(w.is_finite() && w > 0.0) {
                return Err("water added must be more than nothing".into());
            }
            if cook.remaining_g <= 0.0 {
                return Err(format!("{} has nothing left to loosen", cook.name));
            }
            thinned(cook.remaining_g, cook.water_g, cook.thin, w)
        }
    };
    conn.execute(
        "UPDATE cooks SET water_g = ?2, thin = ?3, updated_at = ?4 WHERE id = ?1",
        rusqlite::params![id, water_g, thin, now_iso(conn)?],
    )
    .map_err(|e| e.to_string())?;
    get_cook(conn, id)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Recipe {
    pub id: String,
    /// Local change sequence. A draft can outlive a household sync.
    pub revision: i64,
    pub name: String,
    /// The reference batch the proportions happen to be written at, not a
    /// claim about how much will be made.
    pub yield_g: f64,
    /// How many the batch feeds, if the user said so. `None` is the normal
    /// case and nothing fills it in — see the table comment. Never a divisor.
    #[serde(default)]
    pub servings: Option<f64>,
    pub notes: Option<String>,
    /// What the builder said this dish usually is. A default for the picker
    /// only — never written into an entry that already exists.
    pub default_origin: Option<String>,
    pub default_cuisine: Option<String>,
    pub ingredients: Vec<RecipeIngredient>,
    pub serving_options: Vec<RecipeServing>,
}

/// One nutrient as a nutrition panel prints it, per serving.
///
/// `kind` is restricted to what a pack can actually assert — see the
/// `custom_food_nutrients` CHECK. There is no variant for "not printed":
/// that is the absence of a row, because a nutrient the label omits is
/// unknown, and a row would make it look answered.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomNutrient {
    pub nutrient_id: i64,
    pub kind: String,        // measured | label_zero | below_loq | trace
    pub amount: Option<f64>, // per serving
    pub upper: Option<f64>,  // per serving
    /// The percentage of the Daily Value the pack printed, when it printed
    /// one instead of an amount. `amount` / `upper` are then derived from it
    /// on save — whatever the caller sent for them is replaced. See D29.
    #[serde(default)]
    pub printed_pct: Option<f64>,
    /// The compound an older panel's percentage needs, as a
    /// `supplement::Form` name. Ignored where no compound is asked for.
    #[serde(default)]
    pub label_form: Option<String>,
}

/// A food defined from its pack rather than from the reference dataset.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomFood {
    pub id: String,
    pub name: String,
    pub brand: Option<String>,
    pub overrides_fdc_id: Option<i64>,
    /// What the panel's figures are per, as a mass. For a pack whose serving is
    /// a volume this is `serving_ml` counted at 1 g per ml — see the column.
    pub serving_g: f64,
    /// The serving as a volume, for a pack whose panel is per ml; `None` for one
    /// whose serving is a weight. Where it is set the food is logged in
    /// millilitres. `#[serde(default)]` so a payload from before it existed —
    /// an older editor, a household peer on an older build — still reads, as a
    /// pack weighed in grams, which is what every such food was.
    #[serde(default)]
    pub serving_ml: Option<f64>,
    /// The serving counted in pieces, where the pack counts it — "2 figs
    /// (57 g)" is 2 — and what one piece is called, singular: "fig". Both
    /// `None` for a pack that does not count its serving; where set, the food
    /// can be logged by the piece. `#[serde(default)]` for the reason
    /// `serving_ml` has it.
    #[serde(default)]
    pub serving_pieces: Option<f64>,
    #[serde(default)]
    pub piece_noun: Option<String>,
    pub serving_label: Option<String>,
    pub ingredients: Option<String>,
    pub barcode: Option<String>,
    pub photo_label: Option<String>,
    pub photo_ingredients: Option<String>,
    pub nutrients: Vec<CustomNutrient>,
    /// Set by `import_log_rows` or `log_home_dish` — a bulk spreadsheet import, or a dish pasted
    /// in from an estimate — see the `custom_foods` table comment. `#[serde(default)]` because the existing custom-food editor's
    /// frontend payload does not send this field and must keep deserializing
    /// exactly as it does today, defaulting to `false`.
    #[serde(default)]
    pub import_only: bool,
    /// `current` or `older`: which Daily Values the pack's percentages are of.
    /// Defaults to `current` so a payload from before percentages existed
    /// still deserializes.
    #[serde(default = "default_dv_basis")]
    pub dv_basis: String,
}

fn default_dv_basis() -> String {
    "current".into()
}

/// The kinds a `custom_food_nutrients` row may carry, mirroring the table's
/// CHECK so a bad kind is refused with a sentence rather than a constraint code.
const LABEL_KINDS: [&str; 4] = ["measured", "label_zero", "below_loq", "trace"];

/// The schema version this build expects. Bump it whenever `SCHEMA` changes
/// shape, and add the corresponding arm to `migrate`.
pub(crate) const SCHEMA_VERSION: i64 = 29;

/// Change tracking for the household-shared tables.
///
/// Kept out of [`SCHEMA`] deliberately, and the reason is not the one that
/// keeps `idx_log_cuisine` out of it. That index is excluded because `SCHEMA`
/// runs before `migrate`, against whatever shape the table is still in. These
/// are excluded because of what happens AFTERWARDS: every migration arm here
/// rebuilds through a temp table and ends in `DROP TABLE`, and a `DROP` takes
/// the table's triggers with it. A trigger created by `SCHEMA` would be
/// destroyed by the very next rebuild of `cooks` or `custom_foods`, and the
/// device would go on running as a silent read-only member of the household —
/// publishing nothing, reporting no error, for as long as nobody noticed.
///
/// So they are installed at the end of `open`, unconditionally, on every
/// launch, by `DROP` then `CREATE` rather than `CREATE ... IF NOT EXISTS`.
/// `IF NOT EXISTS` would keep a stale trigger BODY forever once a new one
/// shipped — the same trap the fixture comment on `CREATE INDEX IF NOT EXISTS`
/// records further down this file.
///
/// Only the six shared parents and `cook_draws` are tracked. No child table has
/// a trigger, which is what makes the `ON DELETE CASCADE` on
/// `recipe_ingredients` and `recipe_servings` a non-question here: a cascade
/// fires nothing, because there is nothing on those tables to fire.
///
/// `WHEN (SELECT applying FROM sync_control) = 0` is the echo suppressor. While
/// a peer's changes are being applied the triggers stand down and the apply
/// path writes `row_version` itself, because the version to record is the
/// PEER'S and a trigger cannot know it. See the `sync_control` comment.
pub const SYNC_TRIGGERS: &str = r#"
DROP TRIGGER IF EXISTS trg_ver_recipes_ins;
DROP TRIGGER IF EXISTS trg_ver_recipes_upd;
DROP TRIGGER IF EXISTS trg_ver_cooks_ins;
DROP TRIGGER IF EXISTS trg_ver_cooks_upd;
DROP TRIGGER IF EXISTS trg_ver_custom_foods_ins;
DROP TRIGGER IF EXISTS trg_ver_custom_foods_upd;
DROP TRIGGER IF EXISTS trg_ver_supplements_ins;
DROP TRIGGER IF EXISTS trg_ver_supplements_upd;
DROP TRIGGER IF EXISTS trg_ver_vessels_ins;
DROP TRIGGER IF EXISTS trg_ver_vessels_upd;
DROP TRIGGER IF EXISTS trg_ver_bottles_ins;
DROP TRIGGER IF EXISTS trg_ver_bottles_upd;
DROP TRIGGER IF EXISTS trg_ver_cook_draws_ins;
DROP TRIGGER IF EXISTS trg_ver_cook_draws_upd;

CREATE TRIGGER trg_ver_recipes_ins AFTER INSERT ON recipes
WHEN (SELECT applying FROM sync_control) = 0
BEGIN
  INSERT INTO row_version (table_name, row_id, version, device_id, seq, changed_at)
  VALUES ('recipes', NEW.id, 1, (SELECT device_id FROM this_device),
          (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), NEW.updated_at)
  ON CONFLICT (table_name, row_id) DO UPDATE SET
    version = version + 1, device_id = (SELECT device_id FROM this_device),
    seq = (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), changed_at = NEW.updated_at;
END;
CREATE TRIGGER trg_ver_recipes_upd AFTER UPDATE ON recipes
WHEN (SELECT applying FROM sync_control) = 0
BEGIN
  INSERT INTO row_version (table_name, row_id, version, device_id, seq, changed_at)
  VALUES ('recipes', NEW.id, 1, (SELECT device_id FROM this_device),
          (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), NEW.updated_at)
  ON CONFLICT (table_name, row_id) DO UPDATE SET
    version = version + 1, device_id = (SELECT device_id FROM this_device),
    seq = (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), changed_at = NEW.updated_at;
END;

CREATE TRIGGER trg_ver_cooks_ins AFTER INSERT ON cooks
WHEN (SELECT applying FROM sync_control) = 0
BEGIN
  INSERT INTO row_version (table_name, row_id, version, device_id, seq, changed_at)
  VALUES ('cooks', NEW.id, 1, (SELECT device_id FROM this_device),
          (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), NEW.updated_at)
  ON CONFLICT (table_name, row_id) DO UPDATE SET
    version = version + 1, device_id = (SELECT device_id FROM this_device),
    seq = (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), changed_at = NEW.updated_at;
END;
CREATE TRIGGER trg_ver_cooks_upd AFTER UPDATE ON cooks
WHEN (SELECT applying FROM sync_control) = 0
BEGIN
  INSERT INTO row_version (table_name, row_id, version, device_id, seq, changed_at)
  VALUES ('cooks', NEW.id, 1, (SELECT device_id FROM this_device),
          (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), NEW.updated_at)
  ON CONFLICT (table_name, row_id) DO UPDATE SET
    version = version + 1, device_id = (SELECT device_id FROM this_device),
    seq = (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), changed_at = NEW.updated_at;
END;

CREATE TRIGGER trg_ver_custom_foods_ins AFTER INSERT ON custom_foods
WHEN (SELECT applying FROM sync_control) = 0
BEGIN
  INSERT INTO row_version (table_name, row_id, version, device_id, seq, changed_at)
  VALUES ('custom_foods', NEW.id, 1, (SELECT device_id FROM this_device),
          (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), NEW.updated_at)
  ON CONFLICT (table_name, row_id) DO UPDATE SET
    version = version + 1, device_id = (SELECT device_id FROM this_device),
    seq = (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), changed_at = NEW.updated_at;
END;
CREATE TRIGGER trg_ver_custom_foods_upd AFTER UPDATE ON custom_foods
WHEN (SELECT applying FROM sync_control) = 0
BEGIN
  INSERT INTO row_version (table_name, row_id, version, device_id, seq, changed_at)
  VALUES ('custom_foods', NEW.id, 1, (SELECT device_id FROM this_device),
          (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), NEW.updated_at)
  ON CONFLICT (table_name, row_id) DO UPDATE SET
    version = version + 1, device_id = (SELECT device_id FROM this_device),
    seq = (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), changed_at = NEW.updated_at;
END;

CREATE TRIGGER trg_ver_supplements_ins AFTER INSERT ON supplements
WHEN (SELECT applying FROM sync_control) = 0
BEGIN
  INSERT INTO row_version (table_name, row_id, version, device_id, seq, changed_at)
  VALUES ('supplements', NEW.id, 1, (SELECT device_id FROM this_device),
          (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), NEW.updated_at)
  ON CONFLICT (table_name, row_id) DO UPDATE SET
    version = version + 1, device_id = (SELECT device_id FROM this_device),
    seq = (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), changed_at = NEW.updated_at;
END;
CREATE TRIGGER trg_ver_supplements_upd AFTER UPDATE ON supplements
WHEN (SELECT applying FROM sync_control) = 0
BEGIN
  INSERT INTO row_version (table_name, row_id, version, device_id, seq, changed_at)
  VALUES ('supplements', NEW.id, 1, (SELECT device_id FROM this_device),
          (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), NEW.updated_at)
  ON CONFLICT (table_name, row_id) DO UPDATE SET
    version = version + 1, device_id = (SELECT device_id FROM this_device),
    seq = (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), changed_at = NEW.updated_at;
END;

CREATE TRIGGER trg_ver_vessels_ins AFTER INSERT ON vessels
WHEN (SELECT applying FROM sync_control) = 0
BEGIN
  INSERT INTO row_version (table_name, row_id, version, device_id, seq, changed_at)
  VALUES ('vessels', NEW.id, 1, (SELECT device_id FROM this_device),
          (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), NEW.updated_at)
  ON CONFLICT (table_name, row_id) DO UPDATE SET
    version = version + 1, device_id = (SELECT device_id FROM this_device),
    seq = (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), changed_at = NEW.updated_at;
END;
-- `last_used_at` is excluded on purpose, and the exception generalises. The
-- rule, stated once here and referred back to from `NOT_PORTABLE`: a column
-- whose value is a HANDLE INTO ONE DEVICE is not a fact about the kitchen.
-- `touch_vessels` runs on every weighed helping -- the hottest write in the app
-- -- and this column exists to order the picker by "the vessel you reached for
-- last". That is a statement about a PERSON riding on a shared object:
-- replicated, it would make one household member's katori reorder the other's
-- picker, and it would put a full vessel round-trip on the wire for every
-- serving while carrying nothing the household needs to know. The photo columns
-- on `custom_foods` and `supplements` are the same kind of thing one layer over
-- -- filenames in this device's own photos directory -- and they are excluded
-- in Rust rather than here, because there the exclusion has to work in BOTH
-- directions.
CREATE TRIGGER trg_ver_vessels_upd AFTER UPDATE OF name, grams, deleted_at ON vessels
WHEN (SELECT applying FROM sync_control) = 0
BEGIN
  INSERT INTO row_version (table_name, row_id, version, device_id, seq, changed_at)
  VALUES ('vessels', NEW.id, 1, (SELECT device_id FROM this_device),
          (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), NEW.updated_at)
  ON CONFLICT (table_name, row_id) DO UPDATE SET
    version = version + 1, device_id = (SELECT device_id FROM this_device),
    seq = (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), changed_at = NEW.updated_at;
END;

CREATE TRIGGER trg_ver_bottles_ins AFTER INSERT ON bottles
WHEN (SELECT applying FROM sync_control) = 0
BEGIN
  INSERT INTO row_version (table_name, row_id, version, device_id, seq, changed_at)
  VALUES ('bottles', NEW.id, 1, (SELECT device_id FROM this_device),
          (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), NEW.updated_at)
  ON CONFLICT (table_name, row_id) DO UPDATE SET
    version = version + 1, device_id = (SELECT device_id FROM this_device),
    seq = (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), changed_at = NEW.updated_at;
END;
-- `empty_g` and `volume_ml` are in this list because the v13 -> v14 arm added
-- them and this list was not updated with it. Without them, calibrating a
-- bottle wrote nothing to `row_version` and never entered the feed: a bottle
-- weighed empty on the Mac went on reading at the density of water on the
-- phone, for good, with nothing anywhere to say so. `last_used_at` stays out,
-- for the reason the vessels trigger above states.
CREATE TRIGGER trg_ver_bottles_upd
  AFTER UPDATE OF name, full_g, empty_g, volume_ml, deleted_at ON bottles
WHEN (SELECT applying FROM sync_control) = 0
BEGIN
  INSERT INTO row_version (table_name, row_id, version, device_id, seq, changed_at)
  VALUES ('bottles', NEW.id, 1, (SELECT device_id FROM this_device),
          (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), NEW.updated_at)
  ON CONFLICT (table_name, row_id) DO UPDATE SET
    version = version + 1, device_id = (SELECT device_id FROM this_device),
    seq = (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), changed_at = NEW.updated_at;
END;

CREATE TRIGGER trg_ver_cook_draws_ins AFTER INSERT ON cook_draws
WHEN (SELECT applying FROM sync_control) = 0
BEGIN
  INSERT INTO row_version (table_name, row_id, version, device_id, seq, changed_at)
  VALUES ('cook_draws', NEW.entry_id, 1, (SELECT device_id FROM this_device),
          (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), NEW.updated_at)
  ON CONFLICT (table_name, row_id) DO UPDATE SET
    version = version + 1, device_id = (SELECT device_id FROM this_device),
    seq = (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), changed_at = NEW.updated_at;
END;
CREATE TRIGGER trg_ver_cook_draws_upd AFTER UPDATE ON cook_draws
WHEN (SELECT applying FROM sync_control) = 0
BEGIN
  INSERT INTO row_version (table_name, row_id, version, device_id, seq, changed_at)
  VALUES ('cook_draws', NEW.entry_id, 1, (SELECT device_id FROM this_device),
          (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), NEW.updated_at)
  ON CONFLICT (table_name, row_id) DO UPDATE SET
    version = version + 1, device_id = (SELECT device_id FROM this_device),
    seq = (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), changed_at = NEW.updated_at;
END;
"#;

pub fn open(path: &PathBuf) -> Result<Connection, String> {
    let conn = Connection::open(path).map_err(|e| format!("open {}: {e}", path.display()))?;
    prepare(conn)
}

/// A raw SQLCipher key as it must appear in SQL: the `x'…'` hex form wrapped in
/// QUOTES, so it reaches SQLCipher as a string.
///
/// One function because two call sites disagreed about this and it cost the
/// whole feature. SQLCipher only reads `x'…'` as a raw key when it arrives as
/// a string value; the hex wrapper is a convention it looks for INSIDE the
/// string, not SQLite syntax. So:
///
/// - `PRAGMA key = "x'ABCD…'"` works. So does `rusqlite`'s `pragma_update`,
///   which quotes the value for you and is what every reader here uses.
/// - `PRAGMA key = x'ABCD…'` bare is a SYNTAX ERROR — SQLite's pragma grammar
///   has no place for a blob literal.
/// - `ATTACH … KEY x'ABCD…'` bare is accepted, because a KEY takes an
///   expression and a blob literal is one — and it is the trap. SQLCipher gets
///   a 32-byte BLOB rather than the string it looks for, treats it as a
///   passphrase, and derives a different key entirely. The database is written
///   and can never be opened again: "file is not a database" from the next
///   reader, `hmac check failed for pgno=1` in logcat.
///
/// That is exactly what shipped, and it meant switching encryption on could
/// never once succeed. Proved on both a device and the host, the second by
/// building a throwaway binary against `bundled-sqlcipher` and writing with one
/// spelling then reading with the other. No test in this tree could have caught
/// it, because SQLCipher is not compiled for the Mac at all: against plain
/// SQLite a `key` pragma is accepted and ignored, so every keyed path passes
/// while doing nothing. [`the_key_literal_is_quoted`] is the tripwire that can
/// run here — it pins the spelling rather than the behaviour.
///
/// Interpolating into SQL is safe rather than a lapse: the key is this build's
/// own hex from [`crate::backup::Dek::sqlcipher_key`] and never anything a
/// person typed. The assertion pins that too.
pub fn key_literal(key: &str) -> String {
    debug_assert!(
        key.len() == 67 && key.starts_with("x'") && key.ends_with('\''),
        "a raw SQLCipher key is x', 64 hex characters, and a closing quote"
    );
    format!("\"{key}\"")
}

/// Put a raw SQLCipher key on a connection. See [`key_literal`].
///
/// NOT gated on Android, unlike [`open_encrypted`]: plain SQLite parses the
/// pragma and ignores it, so this is harmless on the Mac, and compiling it
/// everywhere is what lets the spelling be tested here.
pub fn apply_key(conn: &Connection, key: &str) -> Result<(), String> {
    conn.execute_batch(&format!("PRAGMA key = {};", key_literal(key)))
        .map_err(|e| format!("keying the log: {e}"))
}

/// Open a SQLCipher-encrypted user database, keying it before anything else.
///
/// Separate from [`open`] for one reason, and it is a hard ordering constraint
/// rather than a preference: `PRAGMA key` has to be the FIRST statement on the
/// connection. Everything [`prepare`] does — asking for WAL, turning foreign
/// keys on, running `SCHEMA` — reads or writes a page, and against an encrypted
/// file an unkeyed read fails with "file is not a database". So the key goes on
/// here and the shared preparation follows, which is also why `open`'s body
/// lives in `prepare` and not in `open`.
///
/// `key` is the `x'…'` raw-key form. See `backup::Dek::sqlcipher_key`.
///
/// Android only, because SQLCipher is only compiled in there — see
/// `docs/decisions.md` D18. On any other platform a keyed database cannot be
/// opened at all, which is a fact worth failing on rather than papering over.
#[cfg(target_os = "android")]
pub fn open_encrypted(path: &PathBuf, key: &str) -> Result<Connection, String> {
    let conn = Connection::open(path).map_err(|e| format!("open {}: {e}", path.display()))?;
    apply_key(&conn, key)?;
    // Forces the codec to run NOW. Without this the wrong key surfaces later,
    // mid-query, as a confusing "file is not a database" against a table the
    // user was reading — rather than here, where the caller can say that the
    // log could not be unlocked.
    conn.query_row("SELECT count(*) FROM sqlite_master", [], |_| Ok(()))
        .map_err(|_| "that key does not unlock this log".to_string())?;
    prepare(conn)
}

/// Everything [`open`] does once a connection exists and is readable.
fn prepare(mut conn: Connection) -> Result<Connection, String> {
    // WAL is not the sqlite default and must be asked for explicitly.
    conn.pragma_update(None, "journal_mode", "WAL")
        .map_err(|e| e.to_string())?;
    conn.pragma_update(None, "foreign_keys", "ON")
        .map_err(|e| e.to_string())?;
    // Harmless while this process held the only connection — with one writer
    // there was never anything to wait for — and mandatory the moment the sync
    // worker opens its own. At the default of 0 a UI write that collides with
    // a sync write fails INSTANTLY with SQLITE_BUSY, and the user sees a saved
    // meal refuse to save because a pot arrived from the other phone.
    //
    // Note what this does NOT cover: in WAL, a deferred transaction that reads
    // and then tries to write after another connection has committed returns
    // SQLITE_BUSY_SNAPSHOT, and the busy handler is not invoked at all. Only
    // `BEGIN IMMEDIATE` avoids that, which is why the write paths use
    // `TransactionBehavior::Immediate` rather than relying on this.
    conn.busy_timeout(std::time::Duration::from_secs(5))
        .map_err(|e| e.to_string())?;
    // Keep the write-ahead log from becoming the thing every read has to walk.
    //
    // SQLite folds the WAL back into the database every 1,000 pages, which is
    // about 4 MB — but only ON A COMMIT. A burst of writes followed by nothing
    // but reads leaves the log sitting at its high-water mark, and every query
    // then reads through all of it. Measured on an emulator after a month of
    // entries was imported in one go: a 4 MB log turned a cold launch into
    // 25-30 seconds of an apparently frozen screen, at nearly zero CPU the
    // whole time, because the cost was I/O rather than work. Folding it in at
    // launch took the same launch to 4 seconds.
    //
    // `journal_size_limit` is what makes it stay small: without it the file is
    // reused at its old size after a checkpoint rather than truncated, so the
    // next launch reads the same distance again.
    conn.pragma_update(None, "journal_size_limit", 4 * 1024 * 1024)
        .map_err(|e| e.to_string())?;
    // Creates anything absent. Note this does NOT alter a table that already
    // exists in an older shape — that is what `migrate` is for.
    conn.execute_batch(SCHEMA).map_err(|e| e.to_string())?;
    migrate(&mut conn)?;
    // After `migrate`, because these reference tables an old database may
    // only now have reached the shape of. All new tables, so creating them is
    // the whole of their migration.
    conn.execute_batch(crate::containers::SCHEMA)
        .map_err(|e| e.to_string())?;
    conn.execute_batch(crate::kitchen::SCHEMA)
        .map_err(|e| e.to_string())?;
    crate::measures::init(&conn)?;
    // Belt and braces against a sync run that somehow left the flag raised.
    // Rolling back the apply transaction is what is supposed to clear it; this
    // costs one UPDATE at launch and closes the case where it did not, which
    // would otherwise be change tracking silently switched off for good.
    conn.execute("UPDATE sync_control SET applying = 0", [])
        .map_err(|e| e.to_string())?;
    install_sync_triggers(&conn)?;
    // An aggregate held for a dependency that has since arrived from a THIRD
    // device is released here, without anybody pressing anything. A held row is
    // otherwise invisible until the next sync with the device that sent it, and
    // that device may never be the one that has the missing pot.
    //
    // A failure must not stop the app. The rows stay held, which is exactly the
    // state they are already in, and the next launch tries again.
    if let Err(e) = drain_pending(&mut conn) {
        eprintln!("could not release aggregates held for a missing dependency: {e}");
    }
    // After `migrate`, because a migration is the largest burst of writes this
    // app ever makes and is exactly the case that leaves a long log behind.
    // TRUNCATE rather than PASSIVE: passive folds the pages in but leaves the
    // file at its old length, which is most of the cost. Nothing else has the
    // database open at this point, so it cannot block.
    let _: Result<i64, _> = conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| r.get(0));
    Ok(conn)
}

/// Install [`SYNC_TRIGGERS`], replacing any already there.
///
/// Called from `open` after `migrate`, and separately from the test helper —
/// which builds a database straight from `SCHEMA` and never calls `open`, so
/// without an explicit call no inline test would exercise change tracking at
/// all.
pub fn install_sync_triggers(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(SYNC_TRIGGERS)
        .map_err(|e| format!("installing sync triggers: {e}"))
}

fn columns(conn: &Connection, table: &str) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare(&format!("PRAGMA table_info({table})"))
        .map_err(|e| e.to_string())?;
    let cols = stmt
        .query_map([], |r| r.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(cols)
}

/// Whether `column` is declared NOT NULL on `table`.
///
/// Column presence is the usual gate here, but a migration that only loosens a
/// constraint adds no column to look for. Reading the declaration back is the
/// honest test for "has this table already been rebuilt": it asks the database
/// what shape it is in rather than inferring it from a version number that a
/// half-finished upgrade may have written.
fn column_is_not_null(conn: &Connection, table: &str, column: &str) -> Result<bool, String> {
    let mut stmt = conn
        .prepare(&format!("PRAGMA table_info({table})"))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok((r.get::<_, String>(1)?, r.get::<_, i64>(3)?))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows.iter().any(|(name, notnull)| name == column && *notnull == 1))
}

/// SQLite cannot loosen a CHECK in place. Rebuild only the personal log,
/// leaving all household tables alone. Keep rowid as well as position because
/// it breaks ties for entries created in the same second.
fn migrate_water_source(conn: &mut Connection) -> rusqlite::Result<()> {
    let current: bool = conn.query_row(
        "SELECT instr(sql, 'CONSTRAINT water_source') > 0 FROM sqlite_master
         WHERE type = 'table' AND name = 'log_entries'",
        [], |r| r.get(0),
    )?;
    if current {
        return Ok(());
    }

    // Some early logs already have missing references. Preserve their rows
    // and refuse any new violations. FK numbers can change on a rebuild.
    fn violations(c: &Connection) -> rusqlite::Result<Vec<(String, Option<i64>, String)>> {
        let mut stmt = c.prepare(
            "SELECT \"table\", rowid, parent FROM pragma_foreign_key_check ORDER BY 1, 2, 3",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        rows.collect()
    }

    // OFF must precede BEGIN. Otherwise dropping the old parent cascades
    // through every frozen snapshot. Restore enforcement even on rollback.
    conn.pragma_update(None, "foreign_keys", "OFF")?;
    let result = (|| {
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let before = violations(&tx)?;
        let definitions = {
            let mut stmt = tx.prepare(
                "SELECT sql FROM sqlite_master WHERE tbl_name = 'log_entries'
                   AND type IN ('index', 'trigger') AND sql IS NOT NULL ORDER BY rowid",
            )?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        tx.execute_batch(log_entries_v29!("log_entries_migrating"))?;
        // Upgraded databases can have a different physical column order.
        const COLUMNS: &str = "rowid, id, logged_on, meal, source_kind, fdc_id, recipe_id,
            cook_id, custom_food_id, supplement_id, bottle_id, description, grams, units,
            gross_g, tare_g, tare_note, origin, cuisine, cuisine_key, created_at, updated_at,
            deleted_at, ml, pieces, piece_noun, position";
        tx.execute_batch(&format!(
            "INSERT INTO log_entries_migrating ({COLUMNS}) SELECT {COLUMNS} FROM log_entries;
             DROP TABLE log_entries;
             ALTER TABLE log_entries_migrating RENAME TO log_entries;"
        ))?;
        for sql in definitions {
            tx.execute(&sql, [])?;
        }
        if violations(&tx)? != before {
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT_FOREIGNKEY),
                Some("the rebuilt log changed foreign key references".into()),
            ));
        }
        tx.commit()
    })();
    conn.pragma_update(None, "foreign_keys", "ON")?;
    result
}

/// Bring an existing user database up to `SCHEMA_VERSION`, preserving its rows.
///
/// This is user data, so a mismatch can never be resolved by deleting and
/// recreating the way the read-only reference database can be. Every migration
/// rebuilds through a temp table rather than using `ALTER TABLE ADD COLUMN`,
/// because SQLite cannot add a CHECK constraint to an existing table and the
/// constraints here are load-bearing — they are what keeps a log entry from
/// referencing both a food and a recipe, or neither.
fn migrate(conn: &mut Connection) -> Result<(), String> {
    let version: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if version >= SCHEMA_VERSION {
        return Ok(());
    }

    // v0 -> v1: log_entries gains source_kind / recipe_id so an entry can point
    // at a saved recipe. Rows predating this are all plain foods.
    if !columns(conn, "log_entries")?
        .iter()
        .any(|c| c == "source_kind")
    {
        // Foreign keys must be off around a table rebuild, and the pragma
        // cannot be changed inside a transaction.
        conn.pragma_update(None, "foreign_keys", "OFF")
            .map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(
            r#"
            CREATE TABLE log_entries_migrating (
              id          TEXT PRIMARY KEY,
              logged_on   TEXT NOT NULL,
              meal        TEXT NOT NULL CHECK (meal IN ('breakfast','lunch','dinner','snack')),
              source_kind TEXT NOT NULL DEFAULT 'food'
                            CHECK (source_kind IN ('food','recipe')),
              fdc_id      INTEGER,
              recipe_id   TEXT REFERENCES recipes(id),
              description TEXT NOT NULL,
              grams       REAL NOT NULL CHECK (grams > 0),
              created_at  TEXT NOT NULL,
              updated_at  TEXT NOT NULL,
              deleted_at  TEXT,
              CHECK ((source_kind = 'food')   = (fdc_id    IS NOT NULL)),
              CHECK ((source_kind = 'recipe') = (recipe_id IS NOT NULL))
            );
            INSERT INTO log_entries_migrating
              (id, logged_on, meal, source_kind, fdc_id, recipe_id,
               description, grams, created_at, updated_at, deleted_at)
            SELECT id, logged_on, meal, 'food', fdc_id, NULL,
                   description, grams, created_at, updated_at, deleted_at
            FROM log_entries;
            DROP TABLE log_entries;
            ALTER TABLE log_entries_migrating RENAME TO log_entries;
            CREATE INDEX IF NOT EXISTS idx_log_day
              ON log_entries(logged_on) WHERE deleted_at IS NULL;
            "#,
        )
        .map_err(|e| format!("migrating log_entries to v1: {e}"))?;
        tx.commit().map_err(|e| e.to_string())?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| e.to_string())?;
    }

    // v1 -> v2: log_entries gains gross_g / tare_g / tare_note so an entry can
    // record that its weight came off a scale with vessels under the food.
    // Rows predating this were all typed in directly, hence NULL. The `vessels`
    // table itself needs no arm here — `CREATE TABLE IF NOT EXISTS` in SCHEMA
    // creates it on open.
    if !columns(conn, "log_entries")?.iter().any(|c| c == "gross_g") {
        conn.pragma_update(None, "foreign_keys", "OFF")
            .map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(
            r#"
            CREATE TABLE log_entries_migrating (
              id          TEXT PRIMARY KEY,
              logged_on   TEXT NOT NULL,
              meal        TEXT NOT NULL CHECK (meal IN ('breakfast','lunch','dinner','snack')),
              source_kind TEXT NOT NULL DEFAULT 'food'
                            CHECK (source_kind IN ('food','recipe')),
              fdc_id      INTEGER,
              recipe_id   TEXT REFERENCES recipes(id),
              description TEXT NOT NULL,
              grams       REAL NOT NULL CHECK (grams > 0),
              gross_g     REAL,
              tare_g      REAL,
              tare_note   TEXT,
              created_at  TEXT NOT NULL,
              updated_at  TEXT NOT NULL,
              deleted_at  TEXT,
              CHECK ((source_kind = 'food')   = (fdc_id    IS NOT NULL)),
              CHECK ((source_kind = 'recipe') = (recipe_id IS NOT NULL)),
              CHECK ((gross_g IS NULL) = (tare_g IS NULL)),
              CHECK (gross_g IS NULL OR gross_g > tare_g)
            );
            INSERT INTO log_entries_migrating
              (id, logged_on, meal, source_kind, fdc_id, recipe_id,
               description, grams, gross_g, tare_g, tare_note,
               created_at, updated_at, deleted_at)
            SELECT id, logged_on, meal, source_kind, fdc_id, recipe_id,
                   description, grams, NULL, NULL, NULL,
                   created_at, updated_at, deleted_at
            FROM log_entries;
            DROP TABLE log_entries;
            ALTER TABLE log_entries_migrating RENAME TO log_entries;
            CREATE INDEX IF NOT EXISTS idx_log_day
              ON log_entries(logged_on) WHERE deleted_at IS NULL;
            "#,
        )
        .map_err(|e| format!("migrating log_entries to v2: {e}"))?;
        tx.commit().map_err(|e| e.to_string())?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| e.to_string())?;
    }

    // v2 -> v3: log_entries gains a third source, so an entry can point at a
    // food the user transcribed off a pack. Rows predating this are foods and
    // recipes, hence NULL. The `custom_foods` and `custom_food_nutrients`
    // tables need no arm here — `CREATE TABLE IF NOT EXISTS` in SCHEMA creates
    // them on open, which is also why the FK below has something to point at.
    if !columns(conn, "log_entries")?
        .iter()
        .any(|c| c == "custom_food_id")
    {
        conn.pragma_update(None, "foreign_keys", "OFF")
            .map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(
            r#"
            CREATE TABLE log_entries_migrating (
              id          TEXT PRIMARY KEY,
              logged_on   TEXT NOT NULL,
              meal        TEXT NOT NULL CHECK (meal IN ('breakfast','lunch','dinner','snack')),
              source_kind TEXT NOT NULL DEFAULT 'food'
                            CHECK (source_kind IN ('food','recipe','custom')),
              fdc_id      INTEGER,
              recipe_id   TEXT REFERENCES recipes(id),
              custom_food_id TEXT REFERENCES custom_foods(id),
              description TEXT NOT NULL,
              grams       REAL NOT NULL CHECK (grams > 0),
              gross_g     REAL,
              tare_g      REAL,
              tare_note   TEXT,
              created_at  TEXT NOT NULL,
              updated_at  TEXT NOT NULL,
              deleted_at  TEXT,
              CHECK ((source_kind = 'food')   = (fdc_id    IS NOT NULL)),
              CHECK ((source_kind = 'recipe') = (recipe_id IS NOT NULL)),
              CHECK ((source_kind = 'custom') = (custom_food_id IS NOT NULL)),
              CHECK ((gross_g IS NULL) = (tare_g IS NULL)),
              CHECK (gross_g IS NULL OR gross_g > tare_g)
            );
            INSERT INTO log_entries_migrating
              (id, logged_on, meal, source_kind, fdc_id, recipe_id, custom_food_id,
               description, grams, gross_g, tare_g, tare_note,
               created_at, updated_at, deleted_at)
            SELECT id, logged_on, meal, source_kind, fdc_id, recipe_id, NULL,
                   description, grams, gross_g, tare_g, tare_note,
                   created_at, updated_at, deleted_at
            FROM log_entries;
            DROP TABLE log_entries;
            ALTER TABLE log_entries_migrating RENAME TO log_entries;
            CREATE INDEX IF NOT EXISTS idx_log_day
              ON log_entries(logged_on) WHERE deleted_at IS NULL;
            "#,
        )
        .map_err(|e| format!("migrating log_entries to v3: {e}"))?;
        tx.commit().map_err(|e| e.to_string())?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| e.to_string())?;
    }

    // v3 -> v4: two features land in one shape change, because both add columns
    // to log_entries and SQLite cannot add a CHECK to an existing table — doing
    // them as two versions would mean rebuilding the same table twice.
    //
    //   * a fourth source, so an entry can point at a supplement, which is
    //     counted rather than weighed: `supplement_id` and `units` arrive, and
    //     `grams` becomes NULL for exactly that kind of row.
    //   * `origin` and `cuisine`, so a dish records whether it was made at home
    //     or ordered, and what the user calls it.
    //
    // Rows predating this are foods, recipes and custom foods, all weighed and
    // none tagged — hence NULL for every new column. The `supplements` and
    // `supplement_nutrients` tables need no arm: CREATE TABLE IF NOT EXISTS in
    // SCHEMA makes them on open, which is also why the new FK has something to
    // point at.
    if !columns(conn, "log_entries")?.iter().any(|c| c == "units") {
        conn.pragma_update(None, "foreign_keys", "OFF")
            .map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(
            r#"
            CREATE TABLE log_entries_migrating (
              id          TEXT PRIMARY KEY,
              logged_on   TEXT NOT NULL,
              meal        TEXT NOT NULL CHECK (meal IN ('breakfast','lunch','dinner','snack')),
              source_kind TEXT NOT NULL DEFAULT 'food'
                            CHECK (source_kind IN ('food','recipe','custom','supplement')),
              fdc_id      INTEGER,
              recipe_id   TEXT REFERENCES recipes(id),
              custom_food_id TEXT REFERENCES custom_foods(id),
              supplement_id  TEXT REFERENCES supplements(id),
              description TEXT NOT NULL,
              grams       REAL,
              units       REAL,
              gross_g     REAL,
              tare_g      REAL,
              tare_note   TEXT,
              origin      TEXT CHECK (origin IS NULL OR
                            origin IN ('home','ordered_in','eaten_out','packaged')),
              cuisine     TEXT,
              cuisine_key TEXT,
              created_at  TEXT NOT NULL,
              updated_at  TEXT NOT NULL,
              deleted_at  TEXT,
              CHECK ((source_kind = 'food')   = (fdc_id    IS NOT NULL)),
              CHECK ((source_kind = 'recipe') = (recipe_id IS NOT NULL)),
              CHECK ((source_kind = 'custom') = (custom_food_id IS NOT NULL)),
              CHECK ((source_kind = 'supplement') = (supplement_id IS NOT NULL)),
              CHECK ((source_kind = 'supplement') = (grams IS NULL)),
              CHECK ((source_kind = 'supplement') = (units IS NOT NULL)),
              CHECK (grams IS NULL OR grams > 0),
              CHECK (units IS NULL OR units > 0),
              CHECK (grams IS NOT NULL OR gross_g IS NULL),
              CHECK ((gross_g IS NULL) = (tare_g IS NULL)),
              CHECK (gross_g IS NULL OR gross_g > tare_g),
              CHECK ((cuisine IS NULL) = (cuisine_key IS NULL))
            );
            INSERT INTO log_entries_migrating
              (id, logged_on, meal, source_kind, fdc_id, recipe_id, custom_food_id,
               supplement_id, description, grams, units, gross_g, tare_g, tare_note,
               origin, cuisine, cuisine_key, created_at, updated_at, deleted_at)
            SELECT id, logged_on, meal, source_kind, fdc_id, recipe_id, custom_food_id,
                   NULL, description, grams, NULL, gross_g, tare_g, tare_note,
                   NULL, NULL, NULL,
                   created_at, updated_at, deleted_at
            FROM log_entries;
            DROP TABLE log_entries;
            ALTER TABLE log_entries_migrating RENAME TO log_entries;
            CREATE INDEX IF NOT EXISTS idx_log_day
              ON log_entries(logged_on) WHERE deleted_at IS NULL;
            CREATE INDEX IF NOT EXISTS idx_log_cuisine ON log_entries(cuisine_key)
              WHERE deleted_at IS NULL AND cuisine_key IS NOT NULL;
            "#,
        )
        .map_err(|e| format!("migrating log_entries to v4: {e}"))?;
        tx.commit().map_err(|e| e.to_string())?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| e.to_string())?;
    }

    // The recipe defaults carry no CHECK, so they can be added in place rather
    // than through a rebuild. `origin` is validated in Rust on the way in; the
    // load-bearing constraint is the one on log_entries, which is where the
    // answer that counts is actually stored.
    {
        let cols = columns(conn, "recipes")?;
        if !cols.iter().any(|c| c == "default_origin") {
            conn.execute_batch("ALTER TABLE recipes ADD COLUMN default_origin TEXT;")
                .map_err(|e| format!("adding recipes.default_origin: {e}"))?;
        }
        if !cols.iter().any(|c| c == "default_cuisine") {
            conn.execute_batch("ALTER TABLE recipes ADD COLUMN default_cuisine TEXT;")
                .map_err(|e| format!("adding recipes.default_cuisine: {e}"))?;
        }
    }

    // Indexes over columns that only exist from v4 onwards. Created here rather
    // than in SCHEMA because SCHEMA runs first, against whatever shape the
    // database is still in.
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_log_cuisine ON log_entries(cuisine_key)
           WHERE deleted_at IS NULL AND cuisine_key IS NOT NULL;",
    )
    .map_err(|e| format!("indexing cuisine_key: {e}"))?;

    // v4 -> v5: custom_foods gains import_only, so a bulk spreadsheet import
    // can create hundreds of rows that store and resolve exactly like any
    // other transcribed pack, while staying invisible in search and in "My
    // foods" — see the column's comment in SCHEMA. This is genuinely simpler
    // than every arm above: it adds no CHECK constraint, and SQLite can add a
    // column with a plain non-NULL literal default via ordinary
    // `ALTER TABLE ADD COLUMN`, so there is no need to rebuild the table
    // through a temp table the way a new CHECK would force. The index is
    // rebuilt because a bulk import can add far more rows than ordinary use of
    // this table ever did, and `list_custom_foods`/`search_custom_foods` need
    // the partial index to stay selective once most rows are import-only.
    if !columns(conn, "custom_foods")?
        .iter()
        .any(|c| c == "import_only")
    {
        conn.execute_batch(
            "ALTER TABLE custom_foods ADD COLUMN import_only INTEGER NOT NULL DEFAULT 0;
             DROP INDEX IF EXISTS idx_cf_live;
             CREATE INDEX idx_cf_live ON custom_foods(name)
               WHERE deleted_at IS NULL AND import_only = 0;",
        )
        .map_err(|e| format!("migrating custom_foods to v5: {e}"))?;
    }

    // v5 -> v6: the profile gains a body, a life stage and an energy figure, so
    // targets can come from the DRI tables rather than from one adult column of
    // Daily Values.
    //
    // Rebuilt through a temp table rather than extended with ALTER TABLE,
    // because the new columns carry CHECK constraints — an activity level and a
    // life stage are closed sets, and a weight is positive — and SQLite cannot
    // add a CHECK to an existing table. The INSERT ... SELECT preserves any row
    // that exists; in practice there is none, because until this version
    // nothing in the app ever wrote to this table.
    if !columns(conn, "profile")?.iter().any(|c| c == "life_stage") {
        conn.pragma_update(None, "foreign_keys", "OFF")
            .map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(
            r#"
            CREATE TABLE profile_migrating (
              id            INTEGER PRIMARY KEY CHECK (id = 1),
              sex           TEXT CHECK (sex IN ('female','male')),
              birth_year    INTEGER CHECK (birth_year IS NULL OR birth_year BETWEEN 1900 AND 2200),
              height_cm     REAL CHECK (height_cm IS NULL OR height_cm > 0),
              weight_kg     REAL CHECK (weight_kg IS NULL OR weight_kg > 0),
              activity      TEXT CHECK (activity IS NULL OR activity IN
                              ('sedentary','light','moderate','very_active','extra_active')),
              life_stage    TEXT NOT NULL DEFAULT 'standard'
                              CHECK (life_stage IN ('standard','pregnant','lactating')),
              energy_kcal   REAL CHECK (energy_kcal IS NULL OR energy_kcal > 0),
              updated_at    TEXT
            );
            INSERT INTO profile_migrating
              (id, sex, birth_year, height_cm, weight_kg, activity, life_stage,
               energy_kcal, updated_at)
            SELECT id, sex, birth_year, height_cm, NULL, NULL, 'standard', NULL, updated_at
            FROM profile;
            DROP TABLE profile;
            ALTER TABLE profile_migrating RENAME TO profile;
            "#,
        )
        .map_err(|e| format!("migrating profile to v6: {e}"))?;
        tx.commit().map_err(|e| e.to_string())?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| e.to_string())?;
    }

    // v6 -> v7: entry_snapshots / entry_components / entry_nutrients freeze what
    // each entry contributed at the moment it was logged.
    //
    // No arm is needed here. The three tables are new rather than reshaped, so
    // `CREATE TABLE IF NOT EXISTS` in SCHEMA -- which `open` runs before this
    // function -- creates them on an existing database exactly as on a new one,
    // and no existing table gains a column. Filling them for entries that
    // predate the feature is deliberately NOT done here: it needs the reference
    // database, which this module has no connection to, so it happens once at
    // startup and marks what it writes as `backfilled`.

    // v7 -> v8: a snapshot may be corrected on purpose.
    //
    // Rebuilt rather than ALTERed because `basis` carries a CHECK and SQLite
    // cannot add a value to one in place. The children are left alone: their
    // foreign key points at entry_id, which the rebuild preserves, and dropping
    // the parent with foreign_keys OFF leaves them untouched.
    if !columns(conn, "entry_snapshots")?
        .iter()
        .any(|c| c == "corrected_at")
    {
        conn.pragma_update(None, "foreign_keys", "OFF")
            .map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(
            r#"
            CREATE TABLE entry_snapshots_migrating (
              entry_id   TEXT PRIMARY KEY REFERENCES log_entries(id) ON DELETE CASCADE,
              frozen_at  TEXT NOT NULL,
              basis      TEXT NOT NULL CHECK (basis IN ('logged','backfilled','corrected')),
              corrected_at TEXT,
              recipe_name     TEXT,
              recipe_yield_g  REAL CHECK (recipe_yield_g IS NULL OR recipe_yield_g > 0),
              recipe_servings REAL CHECK (recipe_servings IS NULL OR recipe_servings > 0)
            );
            INSERT INTO entry_snapshots_migrating
              (entry_id, frozen_at, basis, corrected_at,
               recipe_name, recipe_yield_g, recipe_servings)
            SELECT entry_id, frozen_at, basis, NULL,
                   recipe_name, recipe_yield_g, recipe_servings
            FROM entry_snapshots;
            DROP TABLE entry_snapshots;
            ALTER TABLE entry_snapshots_migrating RENAME TO entry_snapshots;
            "#,
        )
        .map_err(|e| format!("migrating entry_snapshots to v8: {e}"))?;
        tx.commit().map_err(|e| e.to_string())?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| e.to_string())?;
    }

    // v8 -> v9: a recipe stops being a batch and becomes a set of proportions.
    //
    // `servings` was NOT NULL, which forced every recipe to answer a question
    // it cannot answer: the same dal feeds two on a weeknight and six when
    // there are guests. The column stays -- a user who wants to note "usually
    // four" should be able to -- but it stops being demanded, and nothing
    // writes it any more. Existing values carry over untouched rather than
    // being cleared: they are the user's own past statement, and deleting a
    // fact because the app stopped asking for it is not a migration.
    //
    // Nothing about the nutrition arithmetic moves. `servings` was never a
    // divisor; portioning has always been `grams / yield_g`.
    if column_is_not_null(conn, "recipes", "servings")? {
        conn.pragma_update(None, "foreign_keys", "OFF")
            .map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(
            r#"
            CREATE TABLE recipes_migrating (
              id          TEXT PRIMARY KEY,
              name        TEXT NOT NULL,
              yield_g     REAL NOT NULL CHECK (yield_g > 0),
              servings    REAL CHECK (servings IS NULL OR servings > 0),
              notes       TEXT,
              default_origin  TEXT,
              default_cuisine TEXT,
              created_at  TEXT NOT NULL,
              updated_at  TEXT NOT NULL,
              deleted_at  TEXT
            );
            INSERT INTO recipes_migrating
              (id, name, yield_g, servings, notes,
               default_origin, default_cuisine, created_at, updated_at, deleted_at)
            SELECT id, name, yield_g, servings, notes,
                   default_origin, default_cuisine, created_at, updated_at, deleted_at
            FROM recipes;
            DROP TABLE recipes;
            ALTER TABLE recipes_migrating RENAME TO recipes;
            "#,
        )
        .map_err(|e| format!("migrating recipes to v9: {e}"))?;
        tx.commit().map_err(|e| e.to_string())?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| e.to_string())?;
    }

    // v8 -> v9, second half: an ingredient can be marked optional.
    //
    // Rebuilt rather than ALTERed for the 0/1 CHECK. Every existing line
    // defaults to 0 -- required -- because a recipe written before the flag
    // existed said nothing about which of its ingredients could be skipped, and
    // guessing that a 1 g line is optional would be the app inventing the
    // user's intent.
    if !columns(conn, "recipe_ingredients")?
        .iter()
        .any(|c| c == "optional")
    {
        conn.pragma_update(None, "foreign_keys", "OFF")
            .map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(
            r#"
            CREATE TABLE recipe_ingredients_migrating (
              id          TEXT PRIMARY KEY,
              recipe_id   TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
              position    INTEGER NOT NULL,
              fdc_id      INTEGER,
              description TEXT NOT NULL,
              raw_g       REAL NOT NULL CHECK (raw_g > 0),
              cooked_g    REAL NOT NULL CHECK (cooked_g > 0),
              optional    INTEGER NOT NULL DEFAULT 0 CHECK (optional IN (0,1))
            );
            INSERT INTO recipe_ingredients_migrating
              (id, recipe_id, position, fdc_id, description, raw_g, cooked_g, optional)
            SELECT id, recipe_id, position, fdc_id, description, raw_g, cooked_g, 0
            FROM recipe_ingredients;
            DROP TABLE recipe_ingredients;
            ALTER TABLE recipe_ingredients_migrating RENAME TO recipe_ingredients;
            CREATE INDEX IF NOT EXISTS idx_ri_recipe ON recipe_ingredients(recipe_id, position);
            "#,
        )
        .map_err(|e| format!("migrating recipe_ingredients to v9: {e}"))?;
        tx.commit().map_err(|e| e.to_string())?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| e.to_string())?;
    }

    // v9 -> v10: a fifth source, so an entry can point at a bottle of water,
    // read at the end of the day the same way a plate is weighed on a vessel:
    // `bottle_id` arrives, and `source_kind` widens to 'water'.
    //
    // Rows predating this are food, recipe, custom and supplement entries,
    // never water, hence NULL for the new column. The `bottles` table needs no
    // arm: CREATE TABLE IF NOT EXISTS in SCHEMA makes it on open, which is
    // also why the new FK has something to point at.
    if !columns(conn, "log_entries")?.iter().any(|c| c == "bottle_id") {
        conn.pragma_update(None, "foreign_keys", "OFF")
            .map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(
            r#"
            CREATE TABLE log_entries_migrating (
              id          TEXT PRIMARY KEY,
              logged_on   TEXT NOT NULL,
              meal        TEXT NOT NULL CHECK (meal IN ('breakfast','lunch','dinner','snack')),
              source_kind TEXT NOT NULL DEFAULT 'food'
                            CHECK (source_kind IN ('food','recipe','custom','supplement','water')),
              fdc_id      INTEGER,
              recipe_id   TEXT REFERENCES recipes(id),
              custom_food_id TEXT REFERENCES custom_foods(id),
              supplement_id  TEXT REFERENCES supplements(id),
              bottle_id      TEXT REFERENCES bottles(id),
              description TEXT NOT NULL,
              grams       REAL,
              units       REAL,
              gross_g     REAL,
              tare_g      REAL,
              tare_note   TEXT,
              origin      TEXT CHECK (origin IS NULL OR
                            origin IN ('home','ordered_in','eaten_out','packaged')),
              cuisine     TEXT,
              cuisine_key TEXT,
              created_at  TEXT NOT NULL,
              updated_at  TEXT NOT NULL,
              deleted_at  TEXT,
              CHECK ((source_kind = 'food')   = (fdc_id    IS NOT NULL)),
              CHECK ((source_kind = 'recipe') = (recipe_id IS NOT NULL)),
              CHECK ((source_kind = 'custom') = (custom_food_id IS NOT NULL)),
              CHECK ((source_kind = 'supplement') = (supplement_id IS NOT NULL)),
              CHECK ((source_kind = 'water') = (bottle_id IS NOT NULL)),
              CHECK ((source_kind = 'supplement') = (grams IS NULL)),
              CHECK ((source_kind = 'supplement') = (units IS NOT NULL)),
              CHECK (grams IS NULL OR grams > 0),
              CHECK (units IS NULL OR units > 0),
              CHECK (grams IS NOT NULL OR gross_g IS NULL),
              CHECK ((gross_g IS NULL) = (tare_g IS NULL)),
              CHECK (gross_g IS NULL OR gross_g > tare_g),
              CHECK ((cuisine IS NULL) = (cuisine_key IS NULL))
            );
            INSERT INTO log_entries_migrating
              (id, logged_on, meal, source_kind, fdc_id, recipe_id, custom_food_id,
               supplement_id, bottle_id, description, grams, units, gross_g, tare_g, tare_note,
               origin, cuisine, cuisine_key, created_at, updated_at, deleted_at)
            SELECT id, logged_on, meal, source_kind, fdc_id, recipe_id, custom_food_id,
                   supplement_id, NULL, description, grams, units, gross_g, tare_g, tare_note,
                   origin, cuisine, cuisine_key, created_at, updated_at, deleted_at
            FROM log_entries;
            DROP TABLE log_entries;
            ALTER TABLE log_entries_migrating RENAME TO log_entries;
            CREATE INDEX IF NOT EXISTS idx_log_day
              ON log_entries(logged_on) WHERE deleted_at IS NULL;
            CREATE INDEX IF NOT EXISTS idx_log_cuisine ON log_entries(cuisine_key)
              WHERE deleted_at IS NULL AND cuisine_key IS NOT NULL;
            "#,
        )
        .map_err(|e| format!("migrating log_entries to v10: {e}"))?;
        tx.commit().map_err(|e| e.to_string())?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| e.to_string())?;
    }

    // v10 -> v11: a sixth source, so an entry can point at a pot that was
    // actually made rather than at the recipe it came from.
    //
    // `recipe_id` stays and keeps working. The two are different claims, not
    // successive versions of one: a recipe entry portions the batch as written,
    // a cook entry portions the batch that existed, and on a day you followed
    // the recipe there is nothing to adjust and no reason to open a cook sheet.
    //
    // Rows predating this all point at one of the five older sources, hence
    // NULL. The `cooks` table needs no arm — CREATE TABLE IF NOT EXISTS in
    // SCHEMA makes it on open, which is also why the new FK has something to
    // point at.
    if !columns(conn, "log_entries")?.iter().any(|c| c == "cook_id") {
        conn.pragma_update(None, "foreign_keys", "OFF")
            .map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(
            r#"
            CREATE TABLE log_entries_migrating (
              id          TEXT PRIMARY KEY,
              logged_on   TEXT NOT NULL,
              meal        TEXT NOT NULL CHECK (meal IN ('breakfast','lunch','dinner','snack')),
              source_kind TEXT NOT NULL DEFAULT 'food'
                            CHECK (source_kind IN ('food','recipe','cook','custom','supplement','water')),
              fdc_id      INTEGER,
              recipe_id   TEXT REFERENCES recipes(id),
              cook_id     TEXT REFERENCES cooks(id),
              custom_food_id TEXT REFERENCES custom_foods(id),
              supplement_id  TEXT REFERENCES supplements(id),
              bottle_id      TEXT REFERENCES bottles(id),
              description TEXT NOT NULL,
              grams       REAL,
              units       REAL,
              gross_g     REAL,
              tare_g      REAL,
              tare_note   TEXT,
              origin      TEXT CHECK (origin IS NULL OR
                            origin IN ('home','ordered_in','eaten_out','packaged')),
              cuisine     TEXT,
              cuisine_key TEXT,
              created_at  TEXT NOT NULL,
              updated_at  TEXT NOT NULL,
              deleted_at  TEXT,
              CHECK ((source_kind = 'food')   = (fdc_id    IS NOT NULL)),
              CHECK ((source_kind = 'recipe') = (recipe_id IS NOT NULL)),
              CHECK ((source_kind = 'cook')   = (cook_id   IS NOT NULL)),
              CHECK ((source_kind = 'custom') = (custom_food_id IS NOT NULL)),
              CHECK ((source_kind = 'supplement') = (supplement_id IS NOT NULL)),
              CHECK ((source_kind = 'water') = (bottle_id IS NOT NULL)),
              CHECK ((source_kind = 'supplement') = (grams IS NULL)),
              CHECK ((source_kind = 'supplement') = (units IS NOT NULL)),
              CHECK (grams IS NULL OR grams > 0),
              CHECK (units IS NULL OR units > 0),
              CHECK (grams IS NOT NULL OR gross_g IS NULL),
              CHECK ((gross_g IS NULL) = (tare_g IS NULL)),
              CHECK (gross_g IS NULL OR gross_g > tare_g),
              CHECK ((cuisine IS NULL) = (cuisine_key IS NULL))
            );
            INSERT INTO log_entries_migrating
              (id, logged_on, meal, source_kind, fdc_id, recipe_id, cook_id, custom_food_id,
               supplement_id, bottle_id, description, grams, units, gross_g, tare_g, tare_note,
               origin, cuisine, cuisine_key, created_at, updated_at, deleted_at)
            SELECT id, logged_on, meal, source_kind, fdc_id, recipe_id, NULL, custom_food_id,
                   supplement_id, bottle_id, description, grams, units, gross_g, tare_g, tare_note,
                   origin, cuisine, cuisine_key, created_at, updated_at, deleted_at
            FROM log_entries;
            DROP TABLE log_entries;
            ALTER TABLE log_entries_migrating RENAME TO log_entries;
            CREATE INDEX IF NOT EXISTS idx_log_day
              ON log_entries(logged_on) WHERE deleted_at IS NULL;
            CREATE INDEX IF NOT EXISTS idx_log_cuisine ON log_entries(cuisine_key)
              WHERE deleted_at IS NULL AND cuisine_key IS NOT NULL;
            "#,
        )
        .map_err(|e| format!("migrating log_entries to v11: {e}"))?;
        tx.commit().map_err(|e| e.to_string())?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| e.to_string())?;
    }

    // v11 -> v12: `meal` becomes nullable, and water is required to have no
    // meal at all.
    //
    // Water was logged through the food screen, meal picker included, which
    // asked which sitting a bottle belonged to. There is no answer: a bottle is
    // refilled and drunk from across the whole day. Whatever the picker
    // happened to be defaulted to by the clock got stored as if the user had
    // said it, which is the same class of invention as a nutrient stored as 0
    // when it was only unmeasured.
    //
    // The existing water rows have that meal cleared rather than carried over.
    // It is not a rewrite of anything the user stated — the value was the
    // form's, never theirs — and the new biconditional CHECK could not admit
    // those rows otherwise. Nothing about what was drunk changes: `grams`,
    // `gross_g`, `tare_g` and the frozen nutrient values are copied across
    // untouched, so every past day still totals exactly what it did.
    //
    // Guarded on the column's own declaration rather than on a new column,
    // since a migration that only loosens a constraint adds nothing to look
    // for. See `column_is_not_null`.
    if column_is_not_null(conn, "log_entries", "meal")? {
        conn.pragma_update(None, "foreign_keys", "OFF")
            .map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(
            r#"
            CREATE TABLE log_entries_migrating (
              id          TEXT PRIMARY KEY,
              logged_on   TEXT NOT NULL,
              meal        TEXT CHECK (meal IS NULL OR
                            meal IN ('breakfast','lunch','dinner','snack')),
              source_kind TEXT NOT NULL DEFAULT 'food'
                            CHECK (source_kind IN ('food','recipe','cook','custom','supplement','water')),
              fdc_id      INTEGER,
              recipe_id   TEXT REFERENCES recipes(id),
              cook_id     TEXT REFERENCES cooks(id),
              custom_food_id TEXT REFERENCES custom_foods(id),
              supplement_id  TEXT REFERENCES supplements(id),
              bottle_id      TEXT REFERENCES bottles(id),
              description TEXT NOT NULL,
              grams       REAL,
              units       REAL,
              gross_g     REAL,
              tare_g      REAL,
              tare_note   TEXT,
              origin      TEXT CHECK (origin IS NULL OR
                            origin IN ('home','ordered_in','eaten_out','packaged')),
              cuisine     TEXT,
              cuisine_key TEXT,
              created_at  TEXT NOT NULL,
              updated_at  TEXT NOT NULL,
              deleted_at  TEXT,
              CHECK ((source_kind = 'food')   = (fdc_id    IS NOT NULL)),
              CHECK ((source_kind = 'recipe') = (recipe_id IS NOT NULL)),
              CHECK ((source_kind = 'cook')   = (cook_id   IS NOT NULL)),
              CHECK ((source_kind = 'custom') = (custom_food_id IS NOT NULL)),
              CHECK ((source_kind = 'supplement') = (supplement_id IS NOT NULL)),
              CHECK ((source_kind = 'water') = (bottle_id IS NOT NULL)),
              CHECK ((source_kind = 'water') = (meal IS NULL)),
              CHECK ((source_kind = 'supplement') = (grams IS NULL)),
              CHECK ((source_kind = 'supplement') = (units IS NOT NULL)),
              CHECK (grams IS NULL OR grams > 0),
              CHECK (units IS NULL OR units > 0),
              CHECK (grams IS NOT NULL OR gross_g IS NULL),
              CHECK ((gross_g IS NULL) = (tare_g IS NULL)),
              CHECK (gross_g IS NULL OR gross_g > tare_g),
              CHECK ((cuisine IS NULL) = (cuisine_key IS NULL))
            );
            INSERT INTO log_entries_migrating
              (id, logged_on, meal, source_kind, fdc_id, recipe_id, cook_id, custom_food_id,
               supplement_id, bottle_id, description, grams, units, gross_g, tare_g, tare_note,
               origin, cuisine, cuisine_key, created_at, updated_at, deleted_at)
            SELECT id, logged_on,
                   CASE WHEN source_kind = 'water' THEN NULL ELSE meal END,
                   source_kind, fdc_id, recipe_id, cook_id, custom_food_id,
                   supplement_id, bottle_id, description, grams, units, gross_g, tare_g, tare_note,
                   origin, cuisine, cuisine_key, created_at, updated_at, deleted_at
            FROM log_entries;
            DROP TABLE log_entries;
            ALTER TABLE log_entries_migrating RENAME TO log_entries;
            CREATE INDEX IF NOT EXISTS idx_log_day
              ON log_entries(logged_on) WHERE deleted_at IS NULL;
            CREATE INDEX IF NOT EXISTS idx_log_cuisine ON log_entries(cuisine_key)
              WHERE deleted_at IS NULL AND cuisine_key IS NOT NULL;
            "#,
        )
        .map_err(|e| format!("migrating log_entries to v12: {e}"))?;
        tx.commit().map_err(|e| e.to_string())?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| e.to_string())?;
    }

    // v12 -> v13: the household.
    //
    // Additive throughout — not one existing table gains a column, gains a
    // CHECK, or loses a NOT NULL — so this is the first arm in this function
    // that needs no temp-table rebuild. That is the payoff of putting the merge
    // version in a side table rather than on the six shared parents: SQLite
    // cannot add a CHECK to an existing table, and `row_version.version > 0`
    // and the closed `table_name` set are worth having.
    //
    // Guarded on whether this device has been given an identity yet rather than
    // on a column, because there is no new column to test for. Same instinct as
    // `column_is_not_null`: ask the database what shape it is in rather than
    // infer it from a version number a half-finished upgrade may have written.
    let unidentified: bool = conn
        .query_row("SELECT NOT EXISTS (SELECT 1 FROM this_device)", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if unidentified {
        let device_id = new_id(conn)?;
        let minted_at = now_iso(conn)?;
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;

        // The identity is minted INSIDE this transaction, and that placement is
        // the whole point. It is also the guard for everything below it, so
        // committing it separately — as an earlier version of this arm did via
        // `ensure_device_identity` — meant a backfill that failed rolled back
        // its own work while leaving the guard satisfied. The next launch would
        // then skip the arm entirely, stamp user_version 13, and leave the user
        // with no draws at all: every pot in the fridge silently full, for good,
        // with no way back. Rolling the identity back with the work makes a
        // failure a retry instead of a one-way door.
        tx.execute(
            "INSERT INTO this_device (id, device_id, name, created_at) VALUES (1, ?1, ?2, ?3)",
            rusqlite::params![device_id, default_device_name(), minted_at],
        )
        .map_err(|e| format!("minting device identity for v13: {e}"))?;

        // Project every cook-sourced entry this device has ever written into
        // `cook_draws`.
        //
        // Skipping this is the worst bug this migration could ship, and it is a
        // pure omission with nothing to see. `logged_from_cook` now reads draws
        // and only draws, so a database that arrives here with none reports
        // every open pot as untouched: every pot in the fridge silently refills
        // itself, and "All that's left" offers food that was eaten months ago.
        //
        // Soft-deleted entries are included so their draws arrive already
        // tombstoned, which is what makes the `deleted_at IS NULL` filter in
        // `logged_from_cook` reproduce today's arithmetic exactly rather than
        // resurrecting helpings the user deleted.
        //
        // `grams` cannot be NULL or non-positive on a row that reaches this
        // SELECT: the source_kind biconditionals make grams mandatory for a
        // cook entry and `CHECK (grams IS NULL OR grams > 0)` makes it
        // positive. So `cook_draws`' own CHECK cannot fire here.
        tx.execute(
            "INSERT OR IGNORE INTO cook_draws
               (entry_id, cook_id, device_id, grams, taken_on, taken_at,
                created_at, updated_at, deleted_at)
             SELECT e.id, e.cook_id, ?1, e.grams, e.logged_on, e.created_at,
                    e.created_at, e.updated_at, e.deleted_at
               FROM log_entries e
               JOIN cooks c ON c.id = e.cook_id",
            [&device_id],
        )
        .map_err(|e| format!("backfilling cook_draws for v13: {e}"))?;

        // The invariant the backfill exists to preserve, asserted rather than
        // assumed: for every pot, what the draws now say was taken must equal
        // what the entries said before this migration existed. A mismatch means
        // the projection is wrong, and shipping it would quietly restate every
        // fridge in the household.
        //
        // Compared with a tolerance rather than `<>`. Both sides sum the same
        // REAL values, but over different tables and so in a different order,
        // and floating-point addition is not associative — two sums that are
        // the same quantity can differ in the last bit. Exact equality here
        // would refuse to start the app over an error of 10^-13 g.
        let drift: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM cooks c
                  WHERE ABS((SELECT COALESCE(SUM(grams), 0) FROM cook_draws d
                              WHERE d.cook_id = c.id AND d.deleted_at IS NULL)
                          - (SELECT COALESCE(SUM(grams), 0) FROM log_entries e
                              WHERE e.cook_id = c.id AND e.deleted_at IS NULL))
                        > 0.0001",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if drift != 0 {
            return Err(format!(
                "v13 backfill disagrees with the log on {drift} pot(s); refusing to \
                 continue rather than restate what is in the fridge"
            ));
        }

        // Seed the outgoing feed with everything already here.
        //
        // Without this a device that has been in use for months has nothing to
        // publish — `row_version` is empty, so "what changed since 0" is
        // nothing at all, and a freshly paired phone would receive an empty
        // kitchen from a Mac full of pots. This is the one deliberate flood.
        //
        // Everything is stamped `version = 1` by this device. That is honest:
        // before today no row had a version, and this device is the only one
        // that has ever written any of them.
        let mut seq: i64 = 0;
        for (table, id_col) in [
            ("vessels", "id"),
            ("bottles", "id"),
            ("recipes", "id"),
            ("cooks", "id"),
            ("custom_foods", "id"),
            ("supplements", "id"),
            ("cook_draws", "entry_id"),
        ] {
            tx.execute(
                &format!(
                    "INSERT OR IGNORE INTO row_version
                       (table_name, row_id, version, device_id, seq, changed_at)
                     SELECT '{table}', {id_col}, 1, ?1,
                            ?2 + ROW_NUMBER() OVER (ORDER BY {id_col}), updated_at
                       FROM {table}"
                ),
                rusqlite::params![device_id, seq],
            )
            .map_err(|e| format!("seeding row_version from {table} for v13: {e}"))?;
            seq = tx
                .query_row("SELECT COALESCE(MAX(seq), 0) FROM row_version", [], |r| r.get(0))
                .map_err(|e| e.to_string())?;
        }

        tx.commit().map_err(|e| e.to_string())?;
    }

    // v13 -> v14: a bottle records what it holds, not just what it weighs.
    //
    // Rebuilt rather than ALTERed because the two new columns carry CHECKs and
    // SQLite cannot add one to an existing table — the same reason every other
    // arm in this function rebuilds. Existing bottles keep their name and full
    // weight and come out uncalibrated, which is honest: nobody has weighed
    // them empty, so their water reads at the density of water and says so
    // until someone fills the two figures in.
    if !columns(conn, "bottles")?.iter().any(|c| c == "empty_g") {
        conn.pragma_update(None, "foreign_keys", "OFF")
            .map_err(|e| e.to_string())?;
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        tx.execute_batch(
            "CREATE TABLE bottles_migrating (
               id           TEXT PRIMARY KEY,
               name         TEXT NOT NULL,
               full_g       REAL NOT NULL CHECK (full_g > 0),
               empty_g      REAL CHECK (empty_g IS NULL OR empty_g > 0),
               volume_ml    REAL CHECK (volume_ml IS NULL OR volume_ml > 0),
               last_used_at TEXT,
               created_at   TEXT NOT NULL,
               updated_at   TEXT NOT NULL,
               deleted_at   TEXT,
               CHECK ((empty_g IS NULL) = (volume_ml IS NULL)),
               CHECK (empty_g IS NULL OR full_g > empty_g)
             );
             INSERT INTO bottles_migrating
               (id,name,full_g,last_used_at,created_at,updated_at,deleted_at)
             SELECT id,name,full_g,last_used_at,created_at,updated_at,deleted_at FROM bottles;
             DROP TABLE bottles;
             ALTER TABLE bottles_migrating RENAME TO bottles;
             CREATE INDEX IF NOT EXISTS idx_bottles_live ON bottles(name)
               WHERE deleted_at IS NULL;",
        )
        .map_err(|e| format!("migrating bottles to v14: {e}"))?;
        tx.commit().map_err(|e| e.to_string())?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| e.to_string())?;
    }

    // v14 -> v15: the household learns to talk.
    //
    // Two things the older schema had nowhere to put. This device's own Noise
    // keypair -- `this_device` held only an id, a name and an instant, so there
    // was no key with which to prove this device's identity to anybody. And an
    // address for a peer -- `peers` had none at all, which is what makes a
    // device unreachable for good once its DHCP lease changes.
    //
    // Existing rows come through with every new column NULL, and NULL is the
    // honest answer to all of them: this device has not minted a key yet and
    // nobody has been reached at any address. `acked_through` is the one
    // exception and it defaults to 0, which is already what "nothing has been
    // acknowledged" means everywhere else in this arm of the schema.
    //
    // Rebuilt rather than ALTERed for the reason every other arm here rebuilds:
    // the new columns carry CHECKs. It also buys `peers.static_pk` the
    // `length = 32` check it has never had.
    //
    // One hazard specific to the `this_device` rebuild, worth stating because a
    // reader will worry about it: all fourteen change-tracking triggers read
    // `(SELECT device_id FROM this_device)`. Dropping and renaming that table
    // does not drop them -- they hang off `recipes`, `cooks` and the rest, not
    // off `this_device`.
    //
    // They keep working across this arm, but NOT for the reason this comment
    // used to give. "They resolve the name at fire time" is true of firing and
    // false of renaming: since SQLite 3.25 `ALTER TABLE ... RENAME TO` re-parses
    // every trigger body in the schema so it can rewrite references to the old
    // name, and at that point in the batch `this_device` has just been dropped.
    // The re-parse then fails on the first trigger that names it and the whole
    // migration errors with
    //
    //     error in trigger trg_ver_recipes_ins: no such table: main.this_device
    //
    // which on a phone means the app does not start AT ALL. `legacy_alter_table`
    // is the documented switch for exactly this: it makes RENAME move the table
    // and leave every other schema object alone, which is what is wanted here
    // because the table ends the batch under the name those triggers already
    // use. Set around the transaction rather than inside it, next to the
    // `foreign_keys` pragma that cannot be changed inside one.
    //
    // This was invisible to the suite for a real reason, fixed alongside it:
    // `install_sync_triggers` runs in `open` AFTER `migrate`, so a fixture built
    // in memory and handed straight to `migrate` carries no triggers, while
    // every phone in the world has had them sitting in `sqlite_master` since
    // build 11's first launch. See
    // `migrates_a_v14_database_that_already_carries_the_sync_triggers`.
    if !columns(conn, "this_device")?.iter().any(|c| c == "static_pk") {
        conn.pragma_update(None, "foreign_keys", "OFF")
            .map_err(|e| e.to_string())?;
        conn.pragma_update(None, "legacy_alter_table", "ON")
            .map_err(|e| e.to_string())?;
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let result = tx.execute_batch(
            "CREATE TABLE this_device_migrating (
               id         INTEGER PRIMARY KEY CHECK (id = 1),
               device_id  TEXT NOT NULL,
               name       TEXT NOT NULL,
               created_at TEXT NOT NULL,
               static_pk  BLOB CHECK (static_pk IS NULL OR length(static_pk) = 32),
               static_sk  BLOB CHECK (static_sk IS NULL OR length(static_sk) = 32),
               CHECK ((static_pk IS NULL) = (static_sk IS NULL))
             );
             INSERT INTO this_device_migrating (id, device_id, name, created_at)
             SELECT id, device_id, name, created_at FROM this_device;
             DROP TABLE this_device;
             ALTER TABLE this_device_migrating RENAME TO this_device;",
        );
        // The transaction is finished BEFORE the pragmas are put back, because
        // `tx` borrows the connection and neither pragma can be set while it
        // lives. A failed batch is rolled back by dropping it.
        match &result {
            Ok(()) => tx.commit().map_err(|e| e.to_string())?,
            Err(_) => drop(tx),
        }
        // Restored whether the batch worked or not: leaving a connection in
        // legacy rename mode would silently change the behaviour of every arm
        // added after this one.
        conn.pragma_update(None, "legacy_alter_table", "OFF")
            .map_err(|e| e.to_string())?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| e.to_string())?;
        result.map_err(|e| format!("migrating this_device to v15: {e}"))?;
    }

    if !columns(conn, "peers")?.iter().any(|c| c == "acked_through") {
        conn.pragma_update(None, "foreign_keys", "OFF")
            .map_err(|e| e.to_string())?;
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        tx.execute_batch(
            "CREATE TABLE peers_migrating (
               device_id       TEXT PRIMARY KEY,
               name            TEXT NOT NULL,
               static_pk       BLOB NOT NULL UNIQUE CHECK (length(static_pk) = 32),
               paired_at       TEXT NOT NULL,
               applied_through INTEGER NOT NULL DEFAULT 0 CHECK (applied_through >= 0),
               acked_through   INTEGER NOT NULL DEFAULT 0 CHECK (acked_through >= 0),
               last_synced_at  TEXT,
               last_addr       TEXT,
               last_port       INTEGER CHECK (last_port IS NULL OR
                                 (last_port BETWEEN 1 AND 65535)),
               last_addr_at    TEXT,
               deleted_at      TEXT,
               CHECK ((last_addr IS NULL) = (last_port IS NULL)),
               CHECK ((last_addr IS NULL) = (last_addr_at IS NULL))
             );
             INSERT INTO peers_migrating
               (device_id,name,static_pk,paired_at,applied_through,last_synced_at,deleted_at)
             SELECT device_id,name,static_pk,paired_at,applied_through,last_synced_at,deleted_at
               FROM peers;
             DROP TABLE peers;
             ALTER TABLE peers_migrating RENAME TO peers;",
        )
        .map_err(|e| format!("migrating peers to v15: {e}"))?;
        tx.commit().map_err(|e| e.to_string())?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| e.to_string())?;
    }

    // v15 -> v16: an ingredient has one weight, and it is the raw one.
    //
    // Until now every line of a recipe and of a pot carried BOTH a raw and a
    // cooked weight, and the cooked one was what the nutrition arithmetic read.
    // That asked for a number nobody can produce: ingredients go on a scale one
    // at a time before they are cooked, and once they are cooked they are one
    // mixed dish — there is no way to lift the rajma back out of a curry and
    // weigh it apart from the onions. So the second figure was always going to
    // be a guess, and a guess was driving every calorie in the app.
    //
    // The replacement is arithmetic rather than a question. Nutrient mass is
    // conserved through cooking while concentration is not, so a raw weight
    // against the raw food's composition IS the ingredient's whole
    // contribution; what changes is the mass it is dissolved in, and that is
    // one weighing of one finished pot. See D22.
    //
    // Nothing already logged moves: an entry's nutrition was frozen when it was
    // written and no read path reaches back through these tables.
    //
    // Two arms, guarded separately, because they can arrive apart. `SCHEMA`
    // runs before this function and creates missing tables in their CURRENT
    // shape, so a database can reach here with a brand-new `cooks` and an old
    // `recipe_ingredients` — the fixtures that build one table by hand do
    // exactly that. Keying each rebuild on its own column keeps either half
    // idempotent.

    // The divisor first, while `cook_ingredients.cooked_g` is still there to
    // read it out of. Filling from each pot's own summed cooked weights is
    // exactly what the old fallback computed, so no existing pot changes what
    // its portions divide by. Recipes need no such fill: `recipes.yield_g`
    // already held the cooked batch weight and already meant what it now means.
    if !columns(conn, "cooks")?.iter().any(|c| c == "expected_yield_g") {
        // A pot's old divisor, read out of the column that is about to go. A
        // pot whose lines were all dialled to zero, or that has none left,
        // falls back to its own weighed yield and finally to 1 g -- a number
        // that portions nothing, on a pot that holds nothing.
        let summed = if columns(conn, "cook_ingredients")?
            .iter()
            .any(|c| c == "cooked_g")
        {
            "NULLIF((SELECT SUM(cooked_g) FROM cook_ingredients ci WHERE ci.cook_id = c.id), 0)"
        } else {
            "NULL"
        };
        conn.pragma_update(None, "foreign_keys", "OFF")
            .map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        // Filled by the rebuild's own SELECT rather than by an ALTER and an
        // UPDATE. An UPDATE on `cooks` would fire `trg_ver_cooks_upd` on every
        // real installed database, bumping each pot's sync version and telling
        // the household that food in the fridge had changed -- when all that
        // happened was a column being filled in. Nothing is attached to
        // `cooks_migrating`, so writing there says nothing to anybody.
        tx.execute_batch(&format!(
            r#"
            CREATE TABLE cooks_migrating (
              id          TEXT PRIMARY KEY,
              recipe_id   TEXT REFERENCES recipes(id),
              name        TEXT NOT NULL,
              cooked_on   TEXT NOT NULL,
              cooked_at   TEXT NOT NULL,
              scale       REAL NOT NULL DEFAULT 1 CHECK (scale > 0),
              expected_yield_g REAL NOT NULL CHECK (expected_yield_g > 0),
              weighed_yield_g REAL CHECK (weighed_yield_g IS NULL OR weighed_yield_g > 0),
              gross_g     REAL,
              tare_g      REAL,
              tare_note   TEXT,
              default_origin  TEXT CHECK (default_origin IS NULL OR
                                default_origin IN ('home','ordered_in','eaten_out','packaged')),
              default_cuisine TEXT,
              notes       TEXT,
              finished_at TEXT,
              created_at  TEXT NOT NULL,
              updated_at  TEXT NOT NULL,
              deleted_at  TEXT,
              CHECK (weighed_yield_g IS NOT NULL OR gross_g IS NULL),
              CHECK ((gross_g IS NULL) = (tare_g IS NULL)),
              CHECK (gross_g IS NULL OR gross_g > tare_g)
            );
            INSERT INTO cooks_migrating
              (id, recipe_id, name, cooked_on, cooked_at, scale, expected_yield_g,
               weighed_yield_g, gross_g, tare_g, tare_note, default_origin,
               default_cuisine, notes, finished_at, created_at, updated_at, deleted_at)
            SELECT c.id, c.recipe_id, c.name, c.cooked_on, c.cooked_at, c.scale,
                   COALESCE({summed}, c.weighed_yield_g, 1),
                   c.weighed_yield_g, c.gross_g, c.tare_g, c.tare_note, c.default_origin,
                   c.default_cuisine, c.notes, c.finished_at, c.created_at, c.updated_at,
                   c.deleted_at
            FROM cooks c;
            DROP TABLE cooks;
            ALTER TABLE cooks_migrating RENAME TO cooks;
            CREATE INDEX IF NOT EXISTS idx_cooks_open ON cooks(cooked_at DESC)
              WHERE deleted_at IS NULL AND finished_at IS NULL;
            "#
        ))
        .map_err(|e| format!("migrating cooks to v16: {e}"))?;
        tx.commit().map_err(|e| e.to_string())?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| e.to_string())?;
    }

    // Then the cooked weights themselves, now that nothing needs them.
    if columns(conn, "recipe_ingredients")?
        .iter()
        .any(|c| c == "cooked_g")
    {
        conn.pragma_update(None, "foreign_keys", "OFF")
            .map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(
            r#"
            CREATE TABLE recipe_ingredients_migrating (
              id          TEXT PRIMARY KEY,
              recipe_id   TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
              position    INTEGER NOT NULL,
              fdc_id      INTEGER,
              description TEXT NOT NULL,
              raw_g       REAL NOT NULL CHECK (raw_g > 0),
              optional    INTEGER NOT NULL DEFAULT 0 CHECK (optional IN (0,1))
            );
            INSERT INTO recipe_ingredients_migrating
              (id, recipe_id, position, fdc_id, description, raw_g, optional)
            SELECT id, recipe_id, position, fdc_id, description, raw_g, optional
            FROM recipe_ingredients;
            DROP TABLE recipe_ingredients;
            ALTER TABLE recipe_ingredients_migrating RENAME TO recipe_ingredients;
            CREATE INDEX IF NOT EXISTS idx_ri_recipe ON recipe_ingredients(recipe_id, position);
            "#,
        )
        .map_err(|e| format!("migrating recipe_ingredients to v16: {e}"))?;
        tx.commit().map_err(|e| e.to_string())?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| e.to_string())?;
    }

    if columns(conn, "cook_ingredients")?
        .iter()
        .any(|c| c == "cooked_g")
    {
        conn.pragma_update(None, "foreign_keys", "OFF")
            .map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(
            r#"
            CREATE TABLE cook_ingredients_migrating (
              id          TEXT PRIMARY KEY,
              cook_id     TEXT NOT NULL REFERENCES cooks(id) ON DELETE CASCADE,
              position    INTEGER NOT NULL,
              fdc_id      INTEGER,
              description TEXT NOT NULL,
              planned_g   REAL NOT NULL CHECK (planned_g >= 0),
              raw_g       REAL NOT NULL CHECK (raw_g >= 0),
              substituted_for TEXT
            );
            INSERT INTO cook_ingredients_migrating
              (id, cook_id, position, fdc_id, description, planned_g, raw_g, substituted_for)
            SELECT id, cook_id, position, fdc_id, description,
                   -- `planned_g` was a COOKED figure and is now a raw one, so it
                   -- has to be converted rather than copied: left alone, a pot
                   -- of rajma would read "900 g as written" beside a line that
                   -- actually holds 300 g of dry bean.
                   --
                   -- The line's own raw-to-cooked ratio is the right converter
                   -- and survives right up until this statement. A line dialled
                   -- to zero has lost it -- both weights are zero -- so it
                   -- borrows the pot's overall ratio, and a pot with nothing
                   -- left in it keeps the figure unchanged rather than
                   -- inventing one.
                   planned_g * COALESCE(
                     NULLIF(raw_g, 0) / NULLIF(cooked_g, 0),
                     (SELECT NULLIF(SUM(s.raw_g), 0) / NULLIF(SUM(s.cooked_g), 0)
                        FROM cook_ingredients s WHERE s.cook_id = cook_ingredients.cook_id),
                     1),
                   raw_g, substituted_for
            FROM cook_ingredients;
            DROP TABLE cook_ingredients;
            ALTER TABLE cook_ingredients_migrating RENAME TO cook_ingredients;
            CREATE INDEX IF NOT EXISTS idx_ci_cook ON cook_ingredients(cook_id, position);
            "#,
        )
        .map_err(|e| format!("migrating cook_ingredients to v16: {e}"))?;
        tx.commit().map_err(|e| e.to_string())?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| e.to_string())?;
    }

    // v16 -> v17: an ingredient may be one of the user's own foods.
    //
    // A recipe line could only ever be a reference food, and the ingredient
    // search filtered the user's own out and said so in a footnote. That was
    // backwards. USDA has forty-two rows matching "tofu" -- eight of them one
    // American brand, several of them dishes that merely contain tofu, none of
    // them the block this user actually buys -- so the effect was to make
    // somebody who had transcribed their own pack pick a stranger's brand
    // instead, and then carry that guess through every dish built on it.
    //
    // Added as a sibling column rather than a polymorphic `kind` + `id` pair:
    // `fdc_id` is an INTEGER with an index behind it and a custom id is a TEXT
    // uuid, so one column could hold either only by giving up both. The CHECK
    // is what makes "one or the other, or neither" unrepresentable rather than
    // merely discouraged; neither remains legal, and still means a line with no
    // composition data.
    //
    // Nothing existing moves: every line written before this is a reference
    // food and stays one, with the new column NULL.
    for table in ["recipe_ingredients", "cook_ingredients"] {
        if columns(conn, table)?.iter().any(|c| c == "custom_food_id") {
            continue;
        }
        conn.pragma_update(None, "foreign_keys", "OFF")
            .map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        // Rebuilt rather than ALTERed because the pairing is a CHECK, and
        // SQLite cannot add one in place. `ADD COLUMN` would leave the column
        // there with nothing stopping a row from setting both.
        let sql = if table == "recipe_ingredients" {
            r#"
            CREATE TABLE recipe_ingredients_migrating (
              id          TEXT PRIMARY KEY,
              recipe_id   TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
              position    INTEGER NOT NULL,
              fdc_id      INTEGER,
              custom_food_id TEXT REFERENCES custom_foods(id),
              description TEXT NOT NULL,
              raw_g       REAL NOT NULL CHECK (raw_g > 0),
              optional    INTEGER NOT NULL DEFAULT 0 CHECK (optional IN (0,1)),
              CHECK (fdc_id IS NULL OR custom_food_id IS NULL)
            );
            INSERT INTO recipe_ingredients_migrating
              (id, recipe_id, position, fdc_id, custom_food_id, description, raw_g, optional)
            SELECT id, recipe_id, position, fdc_id, NULL, description, raw_g, optional
            FROM recipe_ingredients;
            DROP TABLE recipe_ingredients;
            ALTER TABLE recipe_ingredients_migrating RENAME TO recipe_ingredients;
            CREATE INDEX IF NOT EXISTS idx_ri_recipe ON recipe_ingredients(recipe_id, position);
            "#
        } else {
            r#"
            CREATE TABLE cook_ingredients_migrating (
              id          TEXT PRIMARY KEY,
              cook_id     TEXT NOT NULL REFERENCES cooks(id) ON DELETE CASCADE,
              position    INTEGER NOT NULL,
              fdc_id      INTEGER,
              custom_food_id TEXT REFERENCES custom_foods(id),
              description TEXT NOT NULL,
              planned_g   REAL NOT NULL CHECK (planned_g >= 0),
              raw_g       REAL NOT NULL CHECK (raw_g >= 0),
              substituted_for TEXT,
              CHECK (fdc_id IS NULL OR custom_food_id IS NULL)
            );
            INSERT INTO cook_ingredients_migrating
              (id, cook_id, position, fdc_id, custom_food_id, description, planned_g, raw_g,
               substituted_for)
            SELECT id, cook_id, position, fdc_id, NULL, description, planned_g, raw_g,
                   substituted_for
            FROM cook_ingredients;
            DROP TABLE cook_ingredients;
            ALTER TABLE cook_ingredients_migrating RENAME TO cook_ingredients;
            CREATE INDEX IF NOT EXISTS idx_ci_cook ON cook_ingredients(cook_id, position);
            "#
        };
        tx.execute_batch(sql)
            .map_err(|e| format!("migrating {table} to v17: {e}"))?;
        tx.commit().map_err(|e| e.to_string())?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| e.to_string())?;
    }

    // v17 -> v18: a day may carry a note in the user's own words.
    //
    // No arm, and the absence is the whole story. `day_notes` is a brand-new
    // table that no existing table references and that nothing existing
    // references back, so `CREATE TABLE IF NOT EXISTS` in SCHEMA -- which
    // `open` runs before this function on every launch -- is the entire
    // migration. Not one row moves and not one constraint tightens.
    //
    // The version is bumped anyway rather than left at 17, because
    // SCHEMA_VERSION is what says which shape a build expects: a database
    // stamped 17 and a build that needs `day_notes` must not read as agreeing.
    // Re-running this function costs nothing -- every arm above is guarded on
    // what the database actually looks like rather than on the number, so an
    // already-current database falls through all of them.

    // v18 -> v19: activity, and the sets of a strength session (D26).
    //
    // No arm, for v17 -> v18's reason: `activities`, `exercises` and
    // `activity_sets` are new tables that reference only each other, so
    // SCHEMA creating them is the whole migration and no existing row moves.

    // v19 -> v20: whether the pot a portion came from had been weighed.
    //
    // A portion of a pot is divided by the pot's yield, and that yield is the
    // pot weighed if anybody weighed it and the recipe's expected yield if
    // not. The snapshot froze the number and not which of the two it was, so
    // Today printed "210 g of a 1,680 g pot" for both — an estimate read as a
    // weighing. The column is added plain, with no rebuild: SQLite can add a
    // nullable column with a CHECK in place, and no existing row has to move.
    //
    // Existing portions are then matched back to their pot, and only where
    // the match is exact is anything written. A portion divided by the very
    // weighing its pot carries now was taken after the pot was weighed. One
    // divided by the pot's expected yield was taken before any weighing —
    // had the pot been weighed by then, the weighing is what it would have
    // been divided by — however the pot reads today. Anything else, a pot
    // re-planned since, stays NULL, which reads as "not recorded" rather than
    // as either answer. This writes a label beside frozen figures and never a
    // figure: no portion's nutrition moves.
    if !columns(conn, "entry_snapshots")?
        .iter()
        .any(|c| c == "recipe_yield_weighed")
    {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(
            r#"
            ALTER TABLE entry_snapshots ADD COLUMN recipe_yield_weighed INTEGER
              CHECK (recipe_yield_weighed IS NULL OR recipe_yield_weighed IN (0,1));
            UPDATE entry_snapshots
               SET recipe_yield_weighed = (
                 SELECT CASE
                          WHEN c.weighed_yield_g IS NOT NULL
                               AND abs(c.weighed_yield_g - entry_snapshots.recipe_yield_g) < 0.005
                            THEN 1
                          WHEN abs(c.expected_yield_g - entry_snapshots.recipe_yield_g) < 0.005
                            THEN 0
                        END
                   FROM log_entries e JOIN cooks c ON c.id = e.cook_id
                  WHERE e.id = entry_snapshots.entry_id AND e.source_kind = 'cook')
             WHERE recipe_yield_g IS NOT NULL;
            "#,
        )
        .map_err(|e| format!("migrating entry_snapshots to v20: {e}"))?;
        tx.commit().map_err(|e| e.to_string())?;
    }

    // v20 -> v21: a pack whose serving is a volume or a count of pieces, and
    // entries measured or counted in them. Every column is added plain, as
    // v20's was: each is nullable with a CHECK that every existing row passes
    // as NULL, so nothing is rebuilt and no row moves. Every food already
    // saved has its serving as a weight and every entry already logged was
    // weighed or dosed, and NULL says exactly that. The order matters: a
    // column's CHECK may only name a column that is already there.
    //
    // One transaction for all of them, so a database is never left with
    // foods that can be measured or counted and nowhere to record it.
    const V21: [(&str, &str, &str); 6] = [
        ("custom_foods", "serving_ml", "REAL CHECK (serving_ml IS NULL OR serving_ml > 0)"),
        ("custom_foods", "serving_pieces", "REAL CHECK (serving_pieces IS NULL OR serving_pieces > 0)"),
        (
            "custom_foods",
            "piece_noun",
            "TEXT CHECK ((piece_noun IS NULL) = (serving_pieces IS NULL)
               AND (piece_noun IS NULL OR length(trim(piece_noun)) > 0))",
        ),
        ("log_entries", "ml", "REAL CHECK (ml IS NULL OR (ml > 0 AND grams IS NOT NULL))"),
        (
            "log_entries",
            "pieces",
            "REAL CHECK (pieces IS NULL OR (pieces > 0 AND grams IS NOT NULL AND ml IS NULL))",
        ),
        ("log_entries", "piece_noun", "TEXT CHECK ((piece_noun IS NULL) = (pieces IS NULL))"),
    ];
    let mut missing = Vec::new();
    for (table, column, shape) in V21 {
        if !columns(conn, table)?.iter().any(|c| c == column) {
            missing.push((table, column, shape));
        }
    }
    if !missing.is_empty() {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for (table, column, shape) in missing {
            tx.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {column} {shape};"))
                .map_err(|e| format!("migrating {table}.{column} to v21: {e}"))?;
        }
        tx.commit().map_err(|e| e.to_string())?;
    }

    // v21 -> v22: an ingredient line may be added by feel. See D28.
    //
    // Plain ADD COLUMN, because every new column has a constant default and
    // none tightens what existing rows may hold. Guarded on the columns rather
    // than the number, like every arm above. Last, because the earlier arms
    // rebuild both tables from their own older shapes.
    if !columns(conn, "recipe_ingredients")?.iter().any(|c| c == "to_taste") {
        conn.execute_batch(
            "ALTER TABLE recipe_ingredients ADD COLUMN to_taste INTEGER NOT NULL DEFAULT 0
               CHECK (to_taste IN (0,1));",
        )
        .map_err(|e| format!("migrating recipe_ingredients to v22: {e}"))?;
    }
    if !columns(conn, "cook_ingredients")?.iter().any(|c| c == "to_taste") {
        conn.execute_batch(
            "ALTER TABLE cook_ingredients ADD COLUMN to_taste INTEGER NOT NULL DEFAULT 0
               CHECK (to_taste IN (0,1));
             ALTER TABLE cook_ingredients ADD COLUMN taste_factor REAL
               CHECK (taste_factor IS NULL OR taste_factor >= 0);",
        )
        .map_err(|e| format!("migrating cook_ingredients to v22: {e}"))?;
    }

    // v22 -> v23: a pack's line may be a percentage of the Daily Value, and a
    // food says which Daily Values those are. See D29.
    //
    // Plain ADD COLUMN: each new column is nullable or has a constant default,
    // and none tightens what an existing row may hold. Every food already
    // saved was typed as amounts, so `current` is true of it whatever its
    // pack says — no percentage of it was ever converted against a basis.
    // Last, like the arm above it, so no earlier rebuild can drop the columns.
    if !columns(conn, "custom_foods")?.iter().any(|c| c == "dv_basis") {
        conn.execute_batch(
            "ALTER TABLE custom_foods ADD COLUMN dv_basis TEXT NOT NULL DEFAULT 'current'
               CHECK (dv_basis IN ('current','older'));",
        )
        .map_err(|e| format!("migrating custom_foods to v23: {e}"))?;
    }
    if !columns(conn, "custom_food_nutrients")?.iter().any(|c| c == "printed_pct") {
        conn.execute_batch(
            "ALTER TABLE custom_food_nutrients ADD COLUMN printed_pct REAL
               CHECK (printed_pct IS NULL OR printed_pct >= 0);
             ALTER TABLE custom_food_nutrients ADD COLUMN label_form TEXT;",
        )
        .map_err(|e| format!("migrating custom_food_nutrients to v23: {e}"))?;
    }

    // v23 -> v24: a supplement may print an ingredient that is no nutrient —
    // ashwagandha, ginseng. No arm, for v17 -> v18's reason: `supplement_actives`
    // is a new table that only references `supplements`, so SCHEMA creating it
    // is the whole migration and no existing row moves.

    // v24 -> v25: the profile may say the person eats only vegetarian food.
    // Plain ADD COLUMN, for v22 -> v23's reason: a constant default that every
    // existing profile already satisfies. Last, so no rebuild above can drop it.
    if !columns(conn, "profile")?.iter().any(|c| c == "vegetarian_only") {
        conn.execute_batch(
            "ALTER TABLE profile ADD COLUMN vegetarian_only INTEGER NOT NULL DEFAULT 0
               CHECK (vegetarian_only IN (0,1));",
        )
        .map_err(|e| format!("migrating profile to v25: {e}"))?;
    }

    // v25 -> v26: allergens and reaction days. No arm, for v17 -> v18's reason:
    // two new tables that reference nothing, so SCHEMA creating them is the
    // whole migration.

    // v26 -> v27: a sitting's entries may be put in an order by hand. Plain
    // ADD COLUMN, for v22 -> v23's reason: nullable, and NULL is what every
    // existing entry means — "as it was logged". Last, so no rebuild above
    // can drop it.
    if !columns(conn, "log_entries")?.iter().any(|c| c == "position") {
        conn.execute_batch(
            "ALTER TABLE log_entries ADD COLUMN position INTEGER
               CHECK (position IS NULL OR position >= 0);",
        )
        .map_err(|e| format!("migrating log_entries to v27: {e}"))?;
    }

    // v27 -> v28: water stirred into a stored pot. Plain ADD COLUMN with
    // constant defaults: every pot so far has had none. Last, so the older
    // rebuild of `cooks` above cannot drop the columns.
    if !columns(conn, "cooks")?.iter().any(|c| c == "thin") {
        conn.execute_batch(
            "ALTER TABLE cooks ADD COLUMN water_g REAL NOT NULL DEFAULT 0 CHECK (water_g >= 0);
             ALTER TABLE cooks ADD COLUMN thin REAL NOT NULL DEFAULT 1 CHECK (thin >= 1);",
        )
        .map_err(|e| format!("migrating cooks to v28: {e}"))?;
    }

    // v28 -> v29: water can be logged in ml without a bottle.
    migrate_water_source(conn).map_err(|e| format!("migrating log_entries to v29: {e}"))?;

    // Not in SCHEMA, for the reason `idx_log_cuisine` is not: SCHEMA runs
    // before this function, so on a database still in an older shape the
    // column this indexes does not exist yet and the whole batch would fail.
    // It matters here — `logged_from_cook` runs this lookup once per open pot
    // every time the Available list is drawn.
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_log_cook ON log_entries(cook_id)
           WHERE deleted_at IS NULL AND cook_id IS NOT NULL;",
    )
    .map_err(|e| e.to_string())?;

    conn.pragma_update(None, "user_version", SCHEMA_VERSION)
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// What one log entry points at. Exactly one, which is why this is an enum and
/// not four nullable parameters: the invalid combinations are unrepresentable
/// rather than merely rejected.
#[derive(Debug, Clone, Copy)]
pub enum Source<'a> {
    Food(i64),
    Recipe(&'a str),
    /// A portion of a pot that was actually made. Kept beside `Recipe` rather
    /// than replacing it: the two portion different things, and the batch as
    /// written is still the right answer on a day you followed it.
    Cook(&'a str),
    Custom(&'a str),
    Supplement(&'a str),
    Water(&'a str),
    /// A glass or other amount entered directly in ml, with no library item.
    DirectWater,
}

impl Source<'_> {
    fn kind(&self) -> &'static str {
        match self {
            Source::Food(_) => "food",
            Source::Recipe(_) => "recipe",
            Source::Cook(_) => "cook",
            Source::Custom(_) => "custom",
            Source::Supplement(_) => "supplement",
            Source::Water(_) | Source::DirectWater => "water",
        }
    }
}

/// How much of it. A dose is counted and a food is weighed, and the two are
/// separate variants so that no call site can supply a mass for a tablet.
///
/// A drink from a pack whose panel is per millilitre is measured instead, and
/// is a third variant for the same reason: no call site can pour a volume of
/// something whose figures are per gram. A pack that counts its serving —
/// "2 figs" — can be counted by the piece, a fourth, for the same reason
/// again: no call site can count pieces of a food that has none.
#[derive(Debug, Clone, Copy)]
pub enum Quantity {
    Grams(f64),
    Units(f64),
    Millilitres(f64),
    Pieces(f64),
}

/// The mass a millilitre is counted as, for a pack that gives its figures per
/// ml and a sum that runs on grams.
///
/// One, and not water's 0.9982 (see `trackit_core::water`): a can of cola or a
/// carton of milk is denser than water, not lighter, and nobody's pack states
/// how much. It costs nothing where it is used. A food measured by volume has
/// its serving counted at this figure AND every amount logged of it, so the
/// figure divides out and the nutrients are exactly the panel's per ml. It
/// would only show if such a drink were put on the scale, and nothing offers
/// that.
pub const GRAMS_PER_ML: f64 = 1.0;

/// A direct water entry keeps its ml unchanged. Only its nutrient contribution
/// needs a mass, using the same density as uncalibrated bottles in reverse.
pub fn water_mass(ml: f64) -> Result<f64, String> {
    if !(ml.is_finite() && ml > 0.0) {
        return Err("enter a positive volume of water in ml".into());
    }
    Ok(trackit_core::water::mass_of(ml))
}

/// The mass basis of `pieces` of one of the user's own foods, and what a piece
/// of it is called now.
///
/// A piece is the pack's own share of its serving — "2 figs (57 g)" makes a
/// fig 28.5 g — so the pieces are valued against exactly the serving the
/// panel's figures are per, and three figs are one and a half servings.
/// Refuses a food that does not count its serving: a piece of something with
/// no count would need a weight nobody gave.
pub fn mass_of_pieces(
    conn: &Connection,
    custom_food_id: &str,
    pieces: f64,
) -> Result<(f64, String), String> {
    if !(pieces.is_finite() && pieces > 0.0) {
        return Err("the pieces must be a positive number".into());
    }
    let (name, serving_g, per, noun): (String, f64, Option<f64>, Option<String>) = conn
        .query_row(
            "SELECT name, serving_g, serving_pieces, piece_noun FROM custom_foods WHERE id = ?1",
            [custom_food_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .map_err(|e| format!("custom food {custom_food_id}: {e}"))?;
    let (Some(per), Some(noun)) = (per, noun) else {
        return Err(format!(
            "{name} does not count its serving in pieces, so it is weighed rather than counted"
        ));
    };
    let grams = pieces * serving_g / per;
    if !(grams.is_finite() && grams > 0.0) {
        return Err(format!("{name} records a serving that cannot be shared into pieces"));
    }
    Ok((grams, noun))
}

/// The mass basis of `ml` of one of the user's own foods, and the food's
/// name, for a sentence.
///
/// Scaled by the food's own serving rather than by [`GRAMS_PER_ML`] directly,
/// so a volume is always valued against the same mass its panel was divided
/// by. Refuses a food whose serving is a weight: pouring a volume of something
/// whose figures are per gram would need a density nobody gave.
pub fn mass_of_volume(conn: &Connection, custom_food_id: &str, ml: f64) -> Result<f64, String> {
    if !(ml.is_finite() && ml > 0.0) {
        return Err("millilitres must be a positive number".into());
    }
    let (name, serving_g, serving_ml): (String, f64, Option<f64>) = conn
        .query_row(
            "SELECT name, serving_g, serving_ml FROM custom_foods WHERE id = ?1",
            [custom_food_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|e| format!("custom food {custom_food_id}: {e}"))?;
    let Some(serving_ml) = serving_ml else {
        return Err(format!(
            "{name} has its serving as a weight, so it is weighed in grams rather than measured in ml"
        ));
    };
    let grams = ml * serving_g / serving_ml;
    if !(grams.is_finite() && grams > 0.0) {
        return Err(format!("{name} records a serving that cannot scale a volume"));
    }
    Ok(grams)
}

/// The user's own answer about where a dish came from. Both fields are optional
/// because "not recorded" is a real state and is not any of the answers.
#[derive(Debug, Clone, Default)]
pub struct Tags {
    pub origin: Option<String>,
    pub cuisine: Option<String>,
}

/// The four origins a dish can have. Mirrors the table's CHECK so a bad value
/// is refused with a sentence rather than a constraint code.
const ORIGINS: [&str; 4] = ["home", "ordered_in", "eaten_out", "packaged"];

pub fn check_origin(origin: Option<&str>) -> Result<(), String> {
    match origin {
        None => Ok(()),
        Some(o) if ORIGINS.contains(&o) => Ok(()),
        Some(o) => Err(format!(
            "“{o}” is not one of the origins this app records ({})",
            ORIGINS.join(", ")
        )),
    }
}

/// A home estimate carries its origin even on a repeat that sends no tags.
/// A restaurant estimate leaves the choice of delivery or dining out open.
fn implied_origin(source_kind: &str, barcoded: bool, home_estimate: bool) -> Option<&'static str> {
    match source_kind {
        "recipe" | "cook" => Some("home"),
        "custom" if home_estimate => Some("home"),
        "custom" if barcoded => Some("packaged"),
        _ => None,
    }
}

/// Both flags must be false for a missing custom food in a history LEFT JOIN.
fn custom_origin_columns() -> String {
    format!(
        "COALESCE(TRIM(cf.barcode), '') <> '', ({} AND COALESCE(TRIM(cf.brand), '') = '')",
        home_estimate("cf")
    )
}

fn source_origin(conn: &Connection, kind: &str, custom_id: Option<&str>) -> Result<Option<&'static str>, String> {
    use rusqlite::OptionalExtension;
    let Some(id) = custom_id else { return Ok(implied_origin(kind, false, false)) };
    conn.query_row(
        &format!("SELECT {} FROM custom_foods cf WHERE cf.id = ?1", custom_origin_columns()),
        [id],
        |r| Ok(implied_origin(kind, r.get(0)?, r.get(1)?)),
    )
    .optional()
    .map(Option::flatten)
    .map_err(|e| e.to_string())
}

#[allow(clippy::too_many_arguments)]
pub fn add(
    conn: &Connection,
    logged_on: &str,
    // `None` only for water. Everything else was had at a sitting.
    meal: Option<&str>,
    source: Source<'_>,
    description: &str,
    quantity: Quantity,
    tare: Option<&Tare>,
    tags: &Tags,
) -> Result<String, String> {
    let kind = source.kind();
    // Checked here as well as in SQL, for the reason the counted-xor-weighed
    // pair above is: the table can only answer with a constraint code, and the
    // caller deserves a sentence.
    match (meal, source) {
        (Some(_), Source::Water(_) | Source::DirectWater) => {
            return Err("water is drunk across the day, so it is not logged against a meal".into())
        }
        (None, s) if !matches!(s, Source::Water(_) | Source::DirectWater) => {
            return Err(format!("a {} has to say which meal it was part of", s.kind()))
        }
        _ => {}
    }
    // Counted xor weighed, checked here as well as in SQL: the table can only
    // answer with a constraint code, and the caller deserves a sentence.
    let (grams, units, ml, pieces, piece_noun) = match (quantity, source) {
        (Quantity::Millilitres(v), Source::DirectWater) => {
            (Some(water_mass(v)?), None, Some(v), None, None)
        }
        (_, Source::DirectWater) => return Err("enter the water volume in ml".into()),
        (Quantity::Grams(_), Source::Supplement(_)) => {
            return Err("a supplement is taken by count, not by weight".into())
        }
        (Quantity::Units(_), s) if !matches!(s, Source::Supplement(_)) => {
            return Err(format!("a {} is logged by weight, not by count", s.kind()))
        }
        (Quantity::Grams(g), _) => {
            if !(g.is_finite() && g > 0.0) {
                return Err("grams must be a positive number".into());
            }
            (Some(g), None, None, None, None)
        }
        (Quantity::Units(u), _) => {
            if !(u.is_finite() && u > 0.0) {
                return Err("the dose must be a positive number".into());
            }
            (None, Some(u), None, None, None)
        }
        // For a pack that gives its figures per ml, the
        // mass beside it is what the sums run on; the volume is what was had.
        (Quantity::Millilitres(v), Source::Custom(id)) => {
            (Some(mass_of_volume(conn, id, v)?), None, Some(v), None, None)
        }
        // Counted, and only for a pack that counts its serving. The piece's
        // name is kept as it is now, so the entry says "3 figs" for good.
        (Quantity::Pieces(n), Source::Custom(id)) => {
            let (g, noun) = mass_of_pieces(conn, id, n)?;
            (Some(g), None, None, Some(n), Some(noun))
        }
        (Quantity::Millilitres(_) | Quantity::Pieces(_), Source::Supplement(_)) => {
            return Err("a supplement is taken by its own count, as a dose".into())
        }
        (Quantity::Millilitres(_), s) => {
            return Err(format!("a {} is logged by weight, not by volume", s.kind()))
        }
        (Quantity::Pieces(_), s) => {
            return Err(format!("a {} is logged by weight, not by the piece", s.kind()))
        }
    };
    // A tare is the provenance of a weighing, and a volume or a count was
    // never weighed.
    if tare.is_some() && ml.is_some() {
        return Err("a volume does not come off a scale, so it cannot carry a tare".into());
    }
    if tare.is_some() && pieces.is_some() {
        return Err("pieces counted do not come off a scale, so they cannot carry a tare".into());
    }
    check_origin(tags.origin.as_deref())?;
    let (fdc_id, recipe_id, cook_id, custom_food_id, supplement_id, bottle_id) = match source {
        Source::Food(id) => (Some(id), None, None, None, None, None),
        Source::Recipe(id) => (None, Some(id), None, None, None, None),
        Source::Cook(id) => (None, None, Some(id), None, None, None),
        Source::Custom(id) => (None, None, None, Some(id), None, None),
        Source::Supplement(id) => (None, None, None, None, Some(id), None),
        Source::Water(id) => (None, None, None, None, None, Some(id)),
        Source::DirectWater => (None, None, None, None, None, None),
    };
    let origin = source_origin(conn, kind, custom_food_id)?.or(tags.origin.as_deref());
    // A pack has no cuisine worth keeping: a can of Coke Zero is not "American".
    let cuisine = if origin == Some("packaged") { None } else { opt_trim(tags.cuisine.as_ref()) };
    let cuisine_key = cuisine.as_deref().map(folded);

    // The gross/tare/net invariant is checked where the row is written, not
    // only in the UI: a caller that has already done the subtraction wrong must
    // not be able to store a net weight that disagrees with its own provenance.
    if let Some(t) = tare {
        // A tare is the provenance of a mass. Attached to something that has no
        // mass it describes nothing, so it is refused rather than stored.
        let Some(net) = grams else {
            return Err("a dose does not come off a scale, so it cannot carry a tare".into());
        };
        if !t.gross_g.is_finite() || !t.tare_g.is_finite() {
            return Err("the scale reading and the tare must both be numbers".into());
        }
        if (t.gross_g - t.tare_g - net).abs() > 0.05 {
            return Err(format!(
                "{} g on the scale less {} g of vessels is not {} g",
                t.gross_g, t.tare_g, net
            ));
        }
    }
    let id = new_id(conn)?;
    let now = now_iso(conn)?;
    conn.execute(
        "INSERT INTO log_entries
           (id, logged_on, meal, source_kind, fdc_id, recipe_id, cook_id, custom_food_id,
            supplement_id, bottle_id, description, grams, units, gross_g, tare_g, tare_note,
            origin, cuisine, cuisine_key, created_at, updated_at, ml, pieces, piece_noun)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?20,?21,?22,?23)",
        rusqlite::params![
            id,
            logged_on,
            meal,
            kind,
            fdc_id,
            recipe_id,
            cook_id,
            custom_food_id,
            supplement_id,
            bottle_id,
            description,
            grams,
            units,
            tare.map(|t| t.gross_g),
            tare.map(|t| t.tare_g),
            tare.map(|t| t.note.as_str()),
            origin,
            cuisine,
            cuisine_key,
            now,
            ml,
            pieces,
            piece_noun
        ],
    )
    .map_err(|e| e.to_string())?;
    if let Source::Cook(cid) = source {
        draw_write(conn, &id, cid, grams, logged_on, &now)?;
    }
    Ok(id)
}

/// Insert when `id` is None, update in place when it is Some — one entry point
/// for adding a vessel and for re-weighing one.
pub fn save_vessel(
    conn: &Connection,
    id: Option<&str>,
    name: &str,
    grams: f64,
) -> Result<String, String> {
    if name.trim().is_empty() {
        return Err("a vessel needs a name".into());
    }
    if !(grams.is_finite() && grams > 0.0) {
        return Err("a vessel's empty weight must be a positive number".into());
    }
    let now = now_iso(conn)?;
    match id {
        Some(existing) => {
            let n = conn
                .execute(
                    "UPDATE vessels SET name = ?2, grams = ?3, updated_at = ?4
                     WHERE id = ?1 AND deleted_at IS NULL",
                    rusqlite::params![existing, name.trim(), grams, now],
                )
                .map_err(|e| e.to_string())?;
            if n == 0 {
                return Err(format!("vessel {existing} is not in the library"));
            }
            Ok(existing.to_string())
        }
        None => {
            let new = new_id(conn)?;
            conn.execute(
                "INSERT INTO vessels (id, name, grams, created_at, updated_at)
                 VALUES (?1,?2,?3,?4,?4)",
                rusqlite::params![new, name.trim(), grams, now],
            )
            .map_err(|e| e.to_string())?;
            Ok(new)
        }
    }
}

/// Most recently used first, never-used last, alphabetical within each.
pub fn list_vessels(conn: &Connection) -> Result<Vec<Vessel>, String> {
    let mut stmt = conn
        .prepare(
            // SQLite sorts NULLs last under DESC, which puts a vessel that has
            // never been used behind every one that has.
            "SELECT id, name, grams, last_used_at FROM vessels
             WHERE deleted_at IS NULL ORDER BY last_used_at DESC, name",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(Vessel {
                id: r.get(0)?,
                name: r.get(1)?,
                grams: r.get(2)?,
                last_used_at: r.get(3)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

pub fn delete_vessel(conn: &Connection, id: &str) -> Result<(), String> {
    let now = now_iso(conn)?;
    // Soft delete, matching recipes: past days keep the `tare_note` they were
    // logged with, and a future sync can propagate the deletion.
    conn.execute(
        "UPDATE vessels SET deleted_at = ?2, updated_at = ?2 WHERE id = ?1",
        rusqlite::params![id, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Resolve ids to live vessels, preserving the given order. Errors if any id is
/// unknown or deleted, so a stale client can never silently log an untared weight.
pub fn vessels_by_id(conn: &Connection, ids: &[String]) -> Result<Vec<Vessel>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, name, grams, last_used_at FROM vessels
             WHERE id = ?1 AND deleted_at IS NULL",
        )
        .map_err(|e| e.to_string())?;
    let mut out = Vec::with_capacity(ids.len());
    for id in ids {
        let v = stmt
            .query_row([id], |r| {
                Ok(Vessel {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    grams: r.get(2)?,
                    last_used_at: r.get(3)?,
                })
            })
            .map_err(|_| format!("vessel {id} is no longer in the library"))?;
        out.push(v);
    }
    Ok(out)
}

/// Turn a scale reading and the vessels under it into a net weight.
///
/// Returns `(net_g, tare_g, note)`. The vessel names are joined into a note so
/// the caller can denormalise them: deleting a vessel must never retroactively
/// change what something was recorded as weighing.
///
/// Only ids reach here, and the weights are read from the library — a caller
/// holding a stale figure cannot write a net the library disagrees with. No
/// vessels at all is legitimate: an untared scale with nothing under the food
/// has a tare of zero.
pub fn weigh(
    conn: &Connection,
    gross_g: f64,
    ids: &[String],
) -> Result<(f64, f64, Option<String>), String> {
    let vessels = vessels_by_id(conn, ids)?;
    let tare_g: f64 = vessels.iter().map(|v| v.grams).sum();
    let note = if vessels.is_empty() {
        None
    } else {
        Some(
            vessels
                .iter()
                .map(|v| v.name.as_str())
                .collect::<Vec<_>>()
                .join(" + "),
        )
    };
    let net_g = gross_g - tare_g;
    if !(net_g.is_finite() && net_g > 0.0) {
        return Err(format!(
            "the scale read {gross_g:.1} g and the vessels weigh {tare_g:.1} g, \
             which leaves nothing to weigh"
        ));
    }
    Ok((net_g, tare_g, note))
}

pub fn touch_vessels(conn: &Connection, ids: &[String]) -> Result<(), String> {
    let now = now_iso(conn)?;
    for id in ids {
        conn.execute(
            "UPDATE vessels SET last_used_at = ?2, updated_at = ?2 WHERE id = ?1",
            rusqlite::params![id, now],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Insert when `id` is None, update in place when it is Some — one entry point
/// for adding a bottle and for re-weighing one full.
pub fn save_bottle(
    conn: &Connection,
    id: Option<&str>,
    name: &str,
    full_g: f64,
    empty_g: Option<f64>,
    volume_ml: Option<f64>,
) -> Result<String, String> {
    if name.trim().is_empty() {
        return Err("a bottle needs a name".into());
    }
    if !(full_g.is_finite() && full_g > 0.0) {
        return Err("a bottle's full weight must be a positive number".into());
    }
    // Checked here as well as in SQL, for the reason every other input in this
    // file is: the table can only answer with a constraint code, and the person
    // filling in a form deserves a sentence.
    if empty_g.is_some_and(|g| !(g.is_finite() && g > 0.0)) {
        return Err("a bottle's empty weight must be a positive number".into());
    }
    if volume_ml.is_some_and(|v| !(v.is_finite() && v > 0.0)) {
        return Err("a bottle's volume must be a positive number".into());
    }
    if empty_g.is_some() != volume_ml.is_some() {
        return Err(
            "to read a bottle in litres it needs both its empty weight and the volume printed \
             on it — either both or neither"
                .into(),
        );
    }
    if empty_g.is_some_and(|e| e >= full_g) {
        return Err("a full bottle weighs more than an empty one".into());
    }
    let now = now_iso(conn)?;
    match id {
        Some(existing) => {
            let n = conn
                .execute(
                    "UPDATE bottles SET name = ?2, full_g = ?3, empty_g = ?4, volume_ml = ?5,
                            updated_at = ?6
                     WHERE id = ?1 AND deleted_at IS NULL",
                    rusqlite::params![existing, name.trim(), full_g, empty_g, volume_ml, now],
                )
                .map_err(|e| e.to_string())?;
            if n == 0 {
                return Err(format!("bottle {existing} is not in the library"));
            }
            Ok(existing.to_string())
        }
        None => {
            let new = new_id(conn)?;
            conn.execute(
                "INSERT INTO bottles (id, name, full_g, empty_g, volume_ml, created_at, updated_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?6)",
                rusqlite::params![new, name.trim(), full_g, empty_g, volume_ml, now],
            )
            .map_err(|e| e.to_string())?;
            Ok(new)
        }
    }
}

/// Most recently used first, never-used last, alphabetical within each.
pub fn list_bottles(conn: &Connection) -> Result<Vec<Bottle>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, name, full_g, empty_g, volume_ml, last_used_at FROM bottles
             WHERE deleted_at IS NULL ORDER BY last_used_at DESC, name",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(Bottle {
                id: r.get(0)?,
                name: r.get(1)?,
                full_g: r.get(2)?,
                empty_g: r.get(3)?,
                volume_ml: r.get(4)?,
                last_used_at: r.get(5)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

pub fn delete_bottle(conn: &Connection, id: &str) -> Result<(), String> {
    let now = now_iso(conn)?;
    // Soft delete, matching vessels: past days keep the bottle name they were
    // logged with, and a future sync can propagate the deletion.
    conn.execute(
        "UPDATE bottles SET deleted_at = ?2, updated_at = ?2 WHERE id = ?1",
        rusqlite::params![id, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Resolve one id to a live bottle. Errors if it is unknown or deleted, so a
/// stale client can never silently log against a full weight the library no
/// longer stands behind.
pub fn get_bottle(conn: &Connection, id: &str) -> Result<Bottle, String> {
    conn.query_row(
        "SELECT id, name, full_g, empty_g, volume_ml, last_used_at FROM bottles
         WHERE id = ?1 AND deleted_at IS NULL",
        [id],
        |r| {
            Ok(Bottle {
                id: r.get(0)?,
                name: r.get(1)?,
                full_g: r.get(2)?,
                empty_g: r.get(3)?,
                volume_ml: r.get(4)?,
                last_used_at: r.get(5)?,
            })
        },
    )
    .map_err(|_| format!("bottle {id} is no longer in the library"))
}

/// What a water entry logged without a scale says about itself, in
/// `tare_note`.
///
/// The note is the whole record of how the amount was arrived at, because
/// there is nothing else to record: no scale reading was taken, so `gross_g`
/// and `tare_g` stay NULL rather than being filled with the bottle's full and
/// empty weights as though somebody had weighed it. Those would be two
/// readings nobody made, and a later look at the entry would have no way to
/// tell them from real ones.
pub const WHOLE_BOTTLE_NOTE: &str = "whole bottle, not weighed";

/// The note on part of a bottle, judged by eye on the water sheet's slider
/// rather than read off a scale. The amount is a share of what the bottle
/// holds, so it is as good as the eye that set it, and the entry says so in
/// the place a weighed one keeps its reading.
pub const PART_BOTTLE_NOTE: &str = "part of a bottle, not weighed";

/// How much water a whole bottle holds: its full weight less its empty one.
///
/// Refused for a bottle that has never been weighed empty. Without that
/// figure the only number available is the full weight, which includes the
/// bottle — a steel flask is a third of its own full weight — and logging it
/// as water would overstate the day by the weight of the steel.
pub fn whole_bottle_g(bottle: &Bottle) -> Result<f64, String> {
    let Some(empty_g) = bottle.empty_g else {
        return Err(format!(
            "{} has never been weighed empty, so what a full one holds is not known — \
             weigh it after drinking instead, or add its empty weight in Water bottles",
            bottle.name
        ));
    };
    let held = bottle.full_g - empty_g;
    if !(held.is_finite() && held > 0.0) {
        // `save_bottle` refuses this shape, so reaching it means the row
        // arrived some other way — over the household feed, or from an older
        // build. Answered rather than logged as a negative amount of water.
        return Err(format!(
            "{} is recorded as weighing no more full than empty, so it holds nothing to log",
            bottle.name
        ));
    }
    Ok(held)
}

pub fn touch_bottle(conn: &Connection, id: &str) -> Result<(), String> {
    let now = now_iso(conn)?;
    conn.execute(
        "UPDATE bottles SET last_used_at = ?2, updated_at = ?2 WHERE id = ?1",
        rusqlite::params![id, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Seed a new recipe in tests using the same write as the builder.
#[cfg(test)]
pub fn save_recipe(
    conn: &mut Connection,
    name: &str,
    yield_g: f64,
    servings: Option<f64>,
    notes: Option<&str>,
    ingredients: &[RecipeIngredient],
    serving_options: &[RecipeServing],
    defaults: &Tags,
) -> Result<String, String> {
    write_recipe(conn, None, name, yield_g, servings, notes, ingredients, serving_options, defaults)
}

#[derive(Debug, Deserialize)]
pub struct RecipeEdit {
    pub id: String,
    pub revision: i64,
}

/// Only an edit supplies an existing id. A copy gets a new id and its own lines.
pub fn write_recipe(
    conn: &mut Connection,
    edit: Option<&RecipeEdit>,
    name: &str,
    yield_g: f64,
    servings: Option<f64>,
    notes: Option<&str>,
    ingredients: &[RecipeIngredient],
    serving_options: &[RecipeServing],
    defaults: &Tags,
) -> Result<String, String> {
    if name.trim().is_empty() {
        return Err("a recipe needs a name".into());
    }
    check_origin(defaults.origin.as_deref())?;
    if !(yield_g.is_finite() && yield_g > 0.0) {
        return Err("a recipe's reference batch must be a positive weight".into());
    }
    // Absent is fine and is the normal case. A number that was offered has to
    // be usable, though: a servings of 0 or NaN would sail past the column's
    // CHECK as a NULL never could, and would divide something later.
    if servings.is_some_and(|s| !(s.is_finite() && s > 0.0)) {
        return Err("if a recipe says how many it feeds, it must be a positive number".into());
    }
    if ingredients.is_empty() {
        return Err("a recipe needs at least one ingredient".into());
    }
    // The column CHECK forbids it too. Rejecting it here is what turns a
    // constraint violation into a sentence, and says which line went wrong.
    if let Some(bad) = ingredients
        .iter()
        .find(|i| i.fdc_id.is_some() && i.custom_food_id.is_some())
    {
        return Err(format!(
            "“{}” names both a reference food and one of your own; an ingredient is one or \
             the other",
            bad.description
        ));
    }
    if let Some(bad) = ingredients.iter().find(|i| !i.raw_g.is_finite() || i.raw_g <= 0.0) {
        return Err(format!("“{}” needs a weight above zero.", bad.description));
    }
    if serving_options.iter().any(|s| !s.grams.is_finite() || s.grams <= 0.0) {
        return Err("Each portion needs a weight above zero.".into());
    }
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let now = now_iso(&tx)?;
    let cuisine = opt_trim(defaults.cuisine.as_ref());
    let id = if let Some(edit) = edit {
        // Updating the parent once publishes the entire recipe through the sync
        // trigger. Pots and logged entries keep their own lines and weights.
        let changed = tx.execute(
            "UPDATE recipes SET name=?2, yield_g=?3, servings=?4, notes=?5,
                    default_origin=?6, default_cuisine=?7, updated_at=?8
             WHERE id=?1 AND deleted_at IS NULL AND ?9=COALESCE(
               (SELECT seq FROM row_version WHERE table_name='recipes' AND row_id=?1), 0)",
            rusqlite::params![edit.id, name.trim(), yield_g, servings, notes,
                              defaults.origin, cuisine, now, edit.revision],
        ).map_err(|e| e.to_string())?;
        if changed == 0 {
            return Err("This recipe changed or was deleted. Save your changes as a copy or discard the draft and reopen it.".into());
        }
        tx.execute("DELETE FROM recipe_ingredients WHERE recipe_id=?1", [&edit.id])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM recipe_servings WHERE recipe_id=?1", [&edit.id])
            .map_err(|e| e.to_string())?;
        edit.id.clone()
    } else {
        let id = new_id(&tx)?;
        tx.execute(
            "INSERT INTO recipes
               (id,name,yield_g,servings,notes,default_origin,default_cuisine,
                created_at,updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?8)",
            rusqlite::params![id, name.trim(), yield_g, servings, notes,
                              defaults.origin, cuisine, now],
        ).map_err(|e| e.to_string())?;
        id
    };
    for (i, ing) in ingredients.iter().enumerate() {
        let iid = new_id(&tx)?;
        tx.execute(
            "INSERT INTO recipe_ingredients
               (id,recipe_id,position,fdc_id,custom_food_id,description,raw_g,optional,
                to_taste)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            rusqlite::params![
                iid,
                id,
                i as i64,
                ing.fdc_id,
                ing.custom_food_id,
                ing.description,
                ing.raw_g,
                ing.optional as i64,
                ing.to_taste as i64
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    for so in serving_options {
        let sid = new_id(&tx)?;
        tx.execute(
            "INSERT INTO recipe_servings (id,recipe_id,label,grams) VALUES (?1,?2,?3,?4)",
            rusqlite::params![sid, id, so.label, so.grams],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(id)
}

/// Fetch a recipe for the picker and the recipe list. Soft-deleted recipes are
/// excluded — you should not be able to log one you have deleted.
pub fn get_recipe(conn: &Connection, id: &str) -> Result<Recipe, String> {
    get_recipe_inner(conn, id, false)
}

/// Fetch a recipe to expand a log entry that already references it, INCLUDING
/// one that has since been deleted.
///
/// Deleting a recipe must not retroactively break days that used it. Without
/// this, expansion would fail and the whole day would fail to load — history
/// disappearing because of an edit made today.
pub fn get_recipe_for_history(conn: &Connection, id: &str) -> Result<Recipe, String> {
    get_recipe_inner(conn, id, true)
}

fn get_recipe_inner(conn: &Connection, id: &str, include_deleted: bool) -> Result<Recipe, String> {
    let sql = "SELECT name, yield_g, servings, notes, default_origin, default_cuisine,
                      COALESCE(v.seq, 0)
               FROM recipes r LEFT JOIN row_version v ON v.table_name='recipes' AND v.row_id=r.id
               WHERE r.id=?1 AND (?2 OR r.deleted_at IS NULL)";
    let (name, yield_g, servings, notes, default_origin, default_cuisine, revision) = conn
        .query_row(sql, rusqlite::params![id, include_deleted], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, Option<String>>(5)?,
                r.get(6)?,
            ))
        })
        .map_err(|e| format!("recipe {id}: {e}"))?;

    let mut istmt = conn
        .prepare(
            "SELECT id, position, fdc_id, custom_food_id, description, raw_g, optional,
                    to_taste
             FROM recipe_ingredients WHERE recipe_id = ?1 ORDER BY position",
        )
        .map_err(|e| e.to_string())?;
    let ingredients = istmt
        .query_map([id], |r| {
            Ok(RecipeIngredient {
                id: r.get(0)?,
                position: r.get(1)?,
                fdc_id: r.get(2)?,
                custom_food_id: r.get(3)?,
                description: r.get(4)?,
                raw_g: r.get(5)?,
                optional: r.get::<_, i64>(6)? != 0,
                to_taste: r.get::<_, i64>(7)? != 0,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    let mut sstmt = conn
        .prepare("SELECT id, label, grams FROM recipe_servings WHERE recipe_id = ?1 ORDER BY grams")
        .map_err(|e| e.to_string())?;
    let serving_options = sstmt
        .query_map([id], |r| {
            Ok(RecipeServing {
                id: r.get(0)?,
                label: r.get(1)?,
                grams: r.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    Ok(Recipe {
        id: id.to_string(),
        revision,
        name,
        yield_g,
        servings,
        notes,
        default_origin,
        default_cuisine,
        ingredients,
        serving_options,
    })
}

pub fn list_recipes(conn: &Connection) -> Result<Vec<Recipe>, String> {
    let mut stmt = conn
        .prepare("SELECT id FROM recipes WHERE deleted_at IS NULL ORDER BY name")
        .map_err(|e| e.to_string())?;
    let ids = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    ids.iter().map(|i| get_recipe(conn, i)).collect()
}

// ---------------------------------------------------------------------------
// Cooks — one pot, actually made
// ---------------------------------------------------------------------------

/// Everything a cook is saved with. A struct rather than a dozen arguments
/// because the invalid combinations — a tare with no reading, a scale of zero —
/// are all checked in one place below.
#[derive(Debug, Clone, Default)]
pub struct CookInput {
    pub recipe_id: Option<String>,
    pub name: String,
    pub cooked_on: String,
    pub scale: f64,
    /// The scale reading with the pot on it, and the vessels under it. Only
    /// ids cross this boundary: the weights are re-summed here, so a screen
    /// holding a stale figure cannot write a yield the library disagrees with.
    pub gross_g: Option<f64>,
    pub vessel_ids: Vec<String>,
    /// A yield typed straight in, for a pot weighed on someone else's scale.
    /// Ignored when `gross_g` is given — a reading and its tare are the better
    /// record, and two sources for one number is how they drift apart.
    pub weighed_yield_g: Option<f64>,
    /// What the recipe says the dish comes out at, times `scale`. Carried from
    /// the draft rather than re-read, so editing the recipe later cannot
    /// re-portion a pot already in the fridge.
    pub expected_yield_g: f64,
    pub notes: Option<String>,
    pub defaults: Tags,
    pub ingredients: Vec<CookIngredient>,
}

/// What the screen sends when it saves a pot.
///
/// Separate from [`CookInput`] because this is the wire shape: it is what the
/// frontend serialises, so its field names are the ones the TypeScript side
/// writes, and only ids for the vessels — never their weights.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CookDraft {
    pub recipe_id: Option<String>,
    pub name: String,
    pub cooked_on: String,
    pub scale: f64,
    pub gross_g: Option<f64>,
    #[serde(default)]
    pub vessel_ids: Vec<String>,
    pub weighed_yield_g: Option<f64>,
    pub expected_yield_g: f64,
    pub notes: Option<String>,
    pub origin: Option<String>,
    pub cuisine: Option<String>,
    pub ingredients: Vec<CookIngredient>,
}

impl CookDraft {
    pub fn into_input(self) -> CookInput {
        CookInput {
            recipe_id: self.recipe_id,
            name: self.name,
            cooked_on: self.cooked_on,
            scale: self.scale,
            gross_g: self.gross_g,
            vessel_ids: self.vessel_ids,
            weighed_yield_g: self.weighed_yield_g,
            expected_yield_g: self.expected_yield_g,
            notes: self.notes,
            defaults: Tags {
                origin: self.origin,
                cuisine: self.cuisine,
            },
            ingredients: self.ingredients,
        }
    }
}

/// Save a pot, new or edited.
///
/// Unlike a recipe, a cook **is** editable in place: you add the second onion
/// half an hour after the first, and re-weigh the pot when it comes off the
/// heat. What must not move is anything already logged from it — and nothing
/// can, because an entry's nutrition was frozen at the moment it was written
/// and no read path reaches back through this table.
pub fn save_cook(
    conn: &mut Connection,
    id: Option<&str>,
    input: &CookInput,
) -> Result<String, String> {
    if input.name.trim().is_empty() {
        return Err("a cook needs a name".into());
    }
    check_origin(input.defaults.origin.as_deref())?;
    if !(input.scale.is_finite() && input.scale > 0.0) {
        return Err("the batch scale must be a positive number".into());
    }
    // The fallback divisor, so it has to exist before the pot does. A recipe
    // always states one and `draft_cook` scales it, which means a pot arriving
    // here without one came from somewhere that skipped the draft.
    if !(input.expected_yield_g.is_finite() && input.expected_yield_g > 0.0) {
        return Err("a pot needs what the dish comes out at, so a portion of it can be valued".into());
    }
    if input.ingredients.is_empty() {
        return Err("a cook needs at least one ingredient".into());
    }
    // Zero is allowed — it is how "left out" is written — but a negative or a
    // NaN would sail past the column CHECK on the NaN and mean nothing on the
    // negative.
    for ing in &input.ingredients {
        if ing.fdc_id.is_some() && ing.custom_food_id.is_some() {
            return Err(format!(
                "“{}” names both a reference food and one of your own; an ingredient is one \
                 or the other",
                ing.description
            ));
        }
        for (what, v) in [("planned", ing.planned_g), ("raw", ing.raw_g)] {
            if !(v.is_finite() && v >= 0.0) {
                return Err(format!(
                    "“{}” has a {what} weight that is not a number at or above zero",
                    ing.description
                ));
            }
        }
    }

    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let now = now_iso(&tx)?;

    // The yield, resolved once. A gross reading wins over a typed figure
    // because it carries its own provenance; `weigh` refuses a tare that
    // exceeds the reading, so an impossible pot is rejected rather than stored
    // as a negative.
    let (weighed_yield_g, gross_g, tare_g, tare_note) = match input.gross_g {
        Some(gross) => {
            let (net, tare, note) = weigh(&tx, gross, &input.vessel_ids)?;
            (Some(net), Some(gross), Some(tare), note)
        }
        None => match input.weighed_yield_g {
            Some(y) if y.is_finite() && y > 0.0 => (Some(y), None, None, None),
            Some(_) => return Err("a weighed yield must be a positive number".into()),
            None => (None, None, None, None),
        },
    };

    let id = match id {
        Some(existing) => {
            let n = tx
                .execute(
                    "UPDATE cooks SET recipe_id=?2, name=?3, cooked_on=?4, scale=?5,
                        weighed_yield_g=?6, gross_g=?7, tare_g=?8, tare_note=?9,
                        default_origin=?10, default_cuisine=?11, notes=?12, updated_at=?13,
                        expected_yield_g=?14
                     WHERE id=?1 AND deleted_at IS NULL",
                    rusqlite::params![
                        existing,
                        input.recipe_id,
                        input.name.trim(),
                        input.cooked_on,
                        input.scale,
                        weighed_yield_g,
                        gross_g,
                        tare_g,
                        tare_note,
                        input.defaults.origin.as_deref(),
                        opt_trim(input.defaults.cuisine.as_ref()),
                        opt_trim(input.notes.as_ref()),
                        now,
                        input.expected_yield_g
                    ],
                )
                .map_err(|e| e.to_string())?;
            if n == 0 {
                return Err(format!("cook {existing} is not there to update"));
            }
            tx.execute("DELETE FROM cook_ingredients WHERE cook_id = ?1", [existing])
                .map_err(|e| e.to_string())?;
            existing.to_string()
        }
        None => {
            let fresh = new_id(&tx)?;
            tx.execute(
                "INSERT INTO cooks
                   (id,recipe_id,name,cooked_on,cooked_at,scale,
                    expected_yield_g,weighed_yield_g,gross_g,tare_g,tare_note,
                    default_origin,default_cuisine,notes,created_at,updated_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?15,?7,?8,?9,?10,?11,?12,?13,?14,?14)",
                rusqlite::params![
                    fresh,
                    input.recipe_id,
                    input.name.trim(),
                    input.cooked_on,
                    now,
                    input.scale,
                    weighed_yield_g,
                    gross_g,
                    tare_g,
                    tare_note,
                    input.defaults.origin.as_deref(),
                    opt_trim(input.defaults.cuisine.as_ref()),
                    opt_trim(input.notes.as_ref()),
                    now,
                    input.expected_yield_g
                ],
            )
            .map_err(|e| e.to_string())?;
            fresh
        }
    };

    for (i, ing) in input.ingredients.iter().enumerate() {
        let iid = new_id(&tx)?;
        // A to-taste line is valued here and nowhere else, so the screen
        // cannot write an amount the containers disagree with. A line that
        // already carries a factor keeps it: re-saving a pot to add an onion
        // must not re-value the salt that went in on Tuesday.
        let (raw_g, taste_factor) = if ing.to_taste && ing.raw_g == 0.0 {
            // Left out at the stove: zero is a decision about this pot, and
            // valuing the written amount would put the line back in.
            (0.0, None)
        } else if ing.to_taste {
            let factor = match ing.taste_factor {
                Some(f) if f.is_finite() && f >= 0.0 => f,
                Some(_) => return Err(format!("“{}” carries a correction that is not a number", ing.description)),
                None => {
                    crate::containers::factor_for_line(&tx, ing.fdc_id, ing.custom_food_id.as_deref())?
                        .factor
                }
            };
            (ing.planned_g * factor, Some(factor))
        } else {
            (ing.raw_g, None)
        };
        tx.execute(
            "INSERT INTO cook_ingredients
               (id,cook_id,position,fdc_id,custom_food_id,description,planned_g,raw_g,
                substituted_for,to_taste,taste_factor)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
            rusqlite::params![
                iid,
                id,
                i as i64,
                ing.fdc_id,
                ing.custom_food_id,
                ing.description,
                ing.planned_g,
                raw_g,
                opt_trim(ing.substituted_for.as_ref()),
                ing.to_taste as i64,
                taste_factor
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(id)
}

pub fn get_cook(conn: &Connection, id: &str) -> Result<Cook, String> {
    get_cook_inner(conn, id, false)
}

/// Read a cook that may have been deleted.
///
/// Valuing an entry logged from a pot that has since been thrown away must
/// still work — the same reason `get_recipe_for_history` exists. Only history
/// may use it; the live screens must not show a deleted pot.
pub fn get_cook_for_history(conn: &Connection, id: &str) -> Result<Cook, String> {
    get_cook_inner(conn, id, true)
}

fn get_cook_inner(conn: &Connection, id: &str, include_deleted: bool) -> Result<Cook, String> {
    let sql = if include_deleted {
        "SELECT recipe_id, name, cooked_on, cooked_at, scale, weighed_yield_g,
                gross_g, tare_g, tare_note, default_origin, default_cuisine, notes,
                finished_at, expected_yield_g, water_g, thin
         FROM cooks WHERE id = ?1"
    } else {
        "SELECT recipe_id, name, cooked_on, cooked_at, scale, weighed_yield_g,
                gross_g, tare_g, tare_note, default_origin, default_cuisine, notes,
                finished_at, expected_yield_g, water_g, thin
         FROM cooks WHERE id = ?1 AND deleted_at IS NULL"
    };
    let mut cook = conn
        .query_row(sql, [id], |r| {
            Ok(Cook {
                id: id.to_string(),
                recipe_id: r.get(0)?,
                name: r.get(1)?,
                cooked_on: r.get(2)?,
                cooked_at: r.get(3)?,
                scale: r.get(4)?,
                weighed_yield_g: r.get(5)?,
                gross_g: r.get(6)?,
                tare_g: r.get(7)?,
                tare_note: r.get(8)?,
                default_origin: r.get(9)?,
                default_cuisine: r.get(10)?,
                notes: r.get(11)?,
                finished_at: r.get(12)?,
                expected_yield_g: r.get(13)?,
                water_g: r.get(14)?,
                thin: r.get(15)?,
                ingredients: Vec::new(),
                logged_g: 0.0,
                yield_g: 0.0,
                remaining_g: 0.0,
            })
        })
        .map_err(|e| format!("cook {id}: {e}"))?;

    let mut istmt = conn
        .prepare(
            "SELECT id, position, fdc_id, custom_food_id, description, planned_g, raw_g,
                    substituted_for, to_taste, taste_factor
             FROM cook_ingredients WHERE cook_id = ?1 ORDER BY position",
        )
        .map_err(|e| e.to_string())?;
    cook.ingredients = istmt
        .query_map([id], |r| {
            Ok(CookIngredient {
                id: r.get(0)?,
                position: r.get(1)?,
                fdc_id: r.get(2)?,
                custom_food_id: r.get(3)?,
                description: r.get(4)?,
                planned_g: r.get(5)?,
                raw_g: r.get(6)?,
                substituted_for: r.get(7)?,
                to_taste: r.get::<_, i64>(8)? != 0,
                taste_factor: r.get(9)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    cook.logged_g = logged_from_cook(conn, id)?;
    Ok(cook.seal())
}

/// How much of a pot has already been eaten, summed from the log.
///
/// Derived rather than stored. A counter would have to be decremented on every
/// delete and correction, and the first one it missed would leave the fridge
/// disagreeing with the diary — so the log stays the only record of what left
/// the pot.
/// Project one cook-sourced log entry into `cook_draws`.
///
/// Written in the same transaction as the entry, keyed by the entry's own id,
/// the way `entry_snapshots` is and for the same reason: the correspondence
/// between the helping and its projection has to be structural rather than
/// maintained by convention. A draw with an id of its own would need a mapping
/// nothing in the schema could enforce.
///
/// `taken_at` is `created_at` rather than a fresh clock reading: when the food
/// left the pot is a fact about the kitchen, and it must survive being carried
/// to another device unchanged.
fn draw_write(
    conn: &Connection,
    entry_id: &str,
    cook_id: &str,
    grams: Option<f64>,
    logged_on: &str,
    now: &str,
) -> Result<(), String> {
    // A cook entry always has a weight — the `source_kind`/`grams`
    // biconditionals on `log_entries` make it mandatory for everything but a
    // supplement. If that ever stops being true this must be heard about
    // rather than silently skipped, because a pot that stops shrinking looks
    // like food nobody ate.
    let Some(g) = grams else {
        return Err(format!(
            "log entry {entry_id} came out of a pot but records no weight"
        ));
    };
    conn.execute(
        "INSERT INTO cook_draws
           (entry_id, cook_id, device_id, grams, taken_on, taken_at, created_at, updated_at)
         VALUES (?1, ?2, (SELECT device_id FROM this_device), ?3, ?4, ?5, ?5, ?5)",
        rusqlite::params![entry_id, cook_id, g, logged_on, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// How much has come out of one pot, by anybody in the household.
///
/// Reads `cook_draws` and nothing else — including for helpings this device
/// logged itself, which are projected into that table by `add`, `remove` and
/// `correct_amount` in the same transaction that writes the entry.
///
/// It used to sum `log_entries` directly, and the obvious way to add a
/// household would have been to sum entries here PLUS a table of other
/// people's helpings there. That is two definitions of one quantity kept in
/// correspondence by convention, and the convention breaks the first time an
/// app data directory is duplicated — an Android restore, a Time Machine
/// restore, a copied folder. Two installs then share a device id, this
/// device's own helpings come back over the wire as somebody else's, and every
/// pot drains at twice the rate with nothing on screen to say so.
///
/// One table, read the same way everywhere, cannot do that. There is no
/// `device_id <> me` filter in the arithmetic, so the arithmetic does not
/// depend on device ids being unique.
fn logged_from_cook(conn: &Connection, cook_id: &str) -> Result<f64, String> {
    // COALESCE, because SUM over no rows is NULL rather than 0 — the one place
    // a `?? 0` is right, since "nothing logged" really is nothing eaten.
    conn.query_row(
        "SELECT COALESCE(SUM(grams), 0) FROM cook_draws
         WHERE cook_id = ?1 AND deleted_at IS NULL",
        [cook_id],
        |r| r.get(0),
    )
    .map_err(|e| e.to_string())
}

/// Pots with food still in them, newest first. What "Available foods" lists.
pub fn list_open_cooks(conn: &Connection) -> Result<Vec<Cook>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id FROM cooks
             WHERE deleted_at IS NULL AND finished_at IS NULL
             ORDER BY cooked_at DESC",
        )
        .map_err(|e| e.to_string())?;
    let ids = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    ids.iter().map(|i| get_cook(conn, i)).collect()
}

/// Mark a pot empty, or unmark it.
///
/// Always the user's own act. Nothing closes a pot because the arithmetic says
/// it is nearly gone: the yield is an estimate and four grams left is not a
/// claim about the fridge. Re-opening is allowed because "I found more of it"
/// is a thing that happens.
pub fn finish_cook(conn: &Connection, id: &str, finished: bool) -> Result<(), String> {
    let now = now_iso(conn)?;
    let n = conn
        .execute(
            "UPDATE cooks SET finished_at = ?2, updated_at = ?3
             WHERE id = ?1 AND deleted_at IS NULL",
            rusqlite::params![id, if finished { Some(&now) } else { None }, now],
        )
        .map_err(|e| e.to_string())?;
    if n == 0 {
        return Err(format!("cook {id} is not there to close"));
    }
    Ok(())
}

/// Soft delete, like every other user record here: days that already drew on
/// this pot keep their entries, and a future sync can see the deletion.
pub fn delete_cook(conn: &Connection, id: &str) -> Result<(), String> {
    let now = now_iso(conn)?;
    conn.execute(
        "UPDATE cooks SET deleted_at = ?2, updated_at = ?2 WHERE id = ?1",
        rusqlite::params![id, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn delete_recipe(conn: &Connection, id: &str) -> Result<(), String> {
    let now = now_iso(conn)?;
    conn.execute(
        "UPDATE recipes SET deleted_at = ?2, updated_at = ?2 WHERE id = ?1",
        rusqlite::params![id, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Trim an optional text field, treating a field the user left blank as absent.
/// A brand stored as `""` would print as a brand and sort as one.
fn opt_trim(v: Option<&String>) -> Option<String> {
    v.map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(String::from)
}

/// Reject a nutrient row a label could not have produced, before SQLite does.
/// The CHECKs on `custom_food_nutrients` would catch all of this, but they
/// report a constraint code; the person transcribing a pack deserves a sentence.
/// One line as stored: a percentage replaced by the amount it stands for.
///
/// A line with no `printed_pct` passes through untouched. One with a
/// percentage has its `amount` or `upper` derived from it, by kind:
///
/// - `measured`: the percentage of the Daily Value, as an amount.
/// - `label_zero`: a printed 0% — under 2% of the Daily Value, the threshold
///   below which a panel may print zero, then as now.
/// - `below_loq` / `trace`: "less than N%", as a ceiling at N%.
///
/// Whatever the caller sent for the amount is discarded: two sources for one
/// number is how they drift apart.
fn from_percent(
    n: &CustomNutrient,
    basis: trackit_core::daily_value::Basis,
) -> Result<CustomNutrient, String> {
    use trackit_core::daily_value as dv;
    use trackit_core::supplement::Form;
    let Some(pct) = n.printed_pct else {
        // A form without a percentage describes nothing.
        return Ok(CustomNutrient {
            label_form: None,
            ..n.clone()
        });
    };
    let line = dv::name(n.nutrient_id).unwrap_or("A line");
    if !(pct.is_finite() && pct >= 0.0) {
        return Err(format!("{line}: a printed percentage must be zero or more"));
    }
    let form = match n.label_form.as_deref() {
        None => Form::Unspecified,
        Some(s) => Form::parse(s)
            .ok_or_else(|| format!("{line}: “{s}” is not a form this app knows"))?,
    };
    let per = dv::per_percent(n.nutrient_id, basis, form)?;
    // Keep the form only where the basis asks for one, so a line edited from
    // an older panel to a current one does not carry a stale compound.
    let label_form = (!dv::forms(n.nutrient_id, basis).is_empty())
        .then(|| form.as_str().to_string());
    let (amount, upper) = match n.kind.as_str() {
        "measured" => (Some(pct * per), None),
        "label_zero" => (None, Some(2.0 * per)),
        "below_loq" | "trace" => {
            if pct <= 0.0 {
                return Err(format!("{line}: “less than 0%” is a claim of absence, not a bound"));
            }
            (None, Some(pct * per))
        }
        other => {
            return Err(format!(
                "{line}: a pack can print a number, a zero, a \"less than\" or a trace — not {other:?}"
            ))
        }
    };
    Ok(CustomNutrient {
        amount,
        upper,
        printed_pct: Some(pct),
        label_form,
        ..n.clone()
    })
}

fn check_nutrient(n: &CustomNutrient) -> Result<(), String> {
    if !LABEL_KINDS.contains(&n.kind.as_str()) {
        return Err(format!(
            "nutrient {}: a pack can print a number, a zero, a \"less than\" or a trace — not {:?}",
            n.nutrient_id, n.kind
        ));
    }
    if let Some(a) = n.amount {
        if !a.is_finite() || a < 0.0 {
            return Err(format!(
                "nutrient {}: a printed amount must be zero or more",
                n.nutrient_id
            ));
        }
    }
    if let Some(u) = n.upper {
        if !u.is_finite() || u <= 0.0 {
            return Err(format!(
                "nutrient {}: an upper bound must be a positive number",
                n.nutrient_id
            ));
        }
    }
    // A measured value is a point and a bound is an interval; carrying both, or
    // neither, would leave the panel unable to say which it is.
    if n.kind == "measured" {
        if n.amount.is_none() {
            return Err(format!(
                "nutrient {}: a printed value needs the number that is printed",
                n.nutrient_id
            ));
        }
        if n.upper.is_some() {
            return Err(format!(
                "nutrient {}: a printed value is a number, not a bound",
                n.nutrient_id
            ));
        }
    } else {
        if n.upper.is_none() {
            return Err(format!(
                "nutrient {}: a {} value needs the bound it sits under",
                n.nutrient_id, n.kind
            ));
        }
        if n.amount.is_some() {
            return Err(format!(
                "nutrient {}: a {} value is a bound, not a number",
                n.nutrient_id, n.kind
            ));
        }
    }
    Ok(())
}

/// Insert when `id` is None, replace in place when Some — one entry point for
/// creating a food and for editing one. Nutrient rows are replaced wholesale
/// inside the transaction, so an edit that drops a line really drops it: a row
/// left behind would keep asserting a value the pack no longer says.
pub fn save_custom_food(
    conn: &mut Connection,
    id: Option<&str>,
    f: &CustomFood,
) -> Result<String, String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let food_id = save_custom_food_in(&tx, id, f)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(food_id)
}

/// A pasted estimate and its first weighed entry must succeed together.
pub(crate) fn save_custom_food_in(
    tx: &rusqlite::Transaction<'_>,
    id: Option<&str>,
    f: &CustomFood,
) -> Result<String, String> {
    if f.name.trim().is_empty() {
        return Err("a custom food needs a name".into());
    }
    // A pack whose serving is a volume has its mass basis set here from that
    // volume, whatever the payload says: the two must not disagree, and the
    // volume is the one the pack printed.
    let serving_g = match f.serving_ml {
        Some(ml) => {
            if !(ml.is_finite() && ml > 0.0) {
                return Err(
                    "a serving must be a positive number of millilitres: the label's figures are per serving"
                        .into(),
                );
            }
            ml * GRAMS_PER_ML
        }
        None => {
            if !(f.serving_g.is_finite() && f.serving_g > 0.0) {
                return Err(
                    "a serving must weigh a positive number of grams: the label's figures are per serving"
                        .into(),
                );
            }
            f.serving_g
        }
    };
    // Counted in pieces: both halves or neither — a count with no name for
    // the piece could not be said back, and a name with no count could not be
    // valued.
    let piece_noun = opt_trim(f.piece_noun.as_ref());
    match (f.serving_pieces, piece_noun.as_deref()) {
        (None, None) => {}
        (Some(n), Some(_)) if n.is_finite() && n > 0.0 => {}
        (Some(_), Some(_)) => {
            return Err("the pieces in a serving must be a positive number".into())
        }
        (Some(_), None) => {
            return Err("say what one piece is called — a fig, a biscuit — or leave the pieces out".into())
        }
        (None, Some(_)) => {
            return Err("say how many pieces the serving is, or leave the pieces out".into())
        }
    }
    let basis = trackit_core::daily_value::Basis::parse(&f.dv_basis).ok_or_else(|| {
        format!(
            "“{}” is not a kind of label; a pack's percentages are of current or older Daily Values",
            f.dv_basis
        )
    })?;
    // A percentage is turned into the amount it stands for HERE, against the
    // food's own basis, so the screen cannot store a figure the arithmetic
    // disagrees with — and every reader downstream sees only an amount.
    let nutrients = f
        .nutrients
        .iter()
        .map(|n| from_percent(n, basis))
        .collect::<Result<Vec<_>, _>>()?;
    let mut seen: Vec<i64> = Vec::with_capacity(nutrients.len());
    for n in &nutrients {
        check_nutrient(n)?;
        if seen.contains(&n.nutrient_id) {
            return Err(format!(
                "nutrient {} is listed twice; a pack prints each line once",
                n.nutrient_id
            ));
        }
        seen.push(n.nutrient_id);
    }

    let name = f.name.trim().to_string();
    let brand = opt_trim(f.brand.as_ref());
    let serving_label = opt_trim(f.serving_label.as_ref());
    let ingredients = opt_trim(f.ingredients.as_ref());
    let barcode = opt_trim(f.barcode.as_ref());

    let now = now_iso(tx)?;
    let food_id = match id {
        Some(existing) => {
            let n = tx
                .execute(
                    "UPDATE custom_foods
                       SET name = ?2, brand = ?3, overrides_fdc_id = ?4, serving_g = ?5,
                           serving_label = ?6, ingredients = ?7, barcode = ?8,
                           photo_label = ?9, photo_ingredients = ?10, import_only = ?11,
                           updated_at = ?12, serving_ml = ?13, serving_pieces = ?14,
                           piece_noun = ?15, dv_basis = ?16
                     WHERE id = ?1 AND deleted_at IS NULL",
                    rusqlite::params![
                        existing,
                        name,
                        brand,
                        f.overrides_fdc_id,
                        serving_g,
                        serving_label,
                        ingredients,
                        barcode,
                        f.photo_label,
                        f.photo_ingredients,
                        f.import_only as i64,
                        now,
                        f.serving_ml,
                        f.serving_pieces,
                        piece_noun,
                        basis.as_str()
                    ],
                )
                .map_err(|e| e.to_string())?;
            if n == 0 {
                return Err(format!("custom food {existing} is not in your foods"));
            }
            tx.execute(
                "DELETE FROM custom_food_nutrients WHERE food_id = ?1",
                [existing],
            )
            .map_err(|e| e.to_string())?;
            existing.to_string()
        }
        None => {
            let new = new_id(tx)?;
            tx.execute(
                "INSERT INTO custom_foods
                   (id, name, brand, overrides_fdc_id, serving_g, serving_label,
                    ingredients, barcode, photo_label, photo_ingredients, import_only,
                    created_at, updated_at, serving_ml, serving_pieces, piece_noun, dv_basis)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?12,?13,?14,?15,?16)",
                rusqlite::params![
                    new,
                    name,
                    brand,
                    f.overrides_fdc_id,
                    serving_g,
                    serving_label,
                    ingredients,
                    barcode,
                    f.photo_label,
                    f.photo_ingredients,
                    f.import_only as i64,
                    now,
                    f.serving_ml,
                    f.serving_pieces,
                    piece_noun,
                    basis.as_str()
                ],
            )
            .map_err(|e| e.to_string())?;
            new
        }
    };

    for n in &nutrients {
        let nid = new_id(tx)?;
        tx.execute(
            "INSERT INTO custom_food_nutrients
               (id, food_id, nutrient_id, kind, amount, upper, printed_pct, label_form)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
            rusqlite::params![
                nid,
                food_id,
                n.nutrient_id,
                n.kind,
                n.amount,
                n.upper,
                n.printed_pct,
                n.label_form
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(food_id)
}

/// For the picker and search: soft-deleted foods excluded, because you should
/// not be able to log a food you have deleted.
pub fn get_custom_food(conn: &Connection, id: &str) -> Result<CustomFood, String> {
    get_custom_food_inner(conn, id, false)
}

/// To expand a log entry that ALREADY references one, including a food since
/// deleted.
///
/// Deleting a food today must not break a day logged last week — the same
/// hazard `get_recipe_for_history` exists for. Without this, the day's totals
/// would fail to load and history would disappear because of an edit made now.
pub fn get_custom_food_for_history(conn: &Connection, id: &str) -> Result<CustomFood, String> {
    get_custom_food_inner(conn, id, true)
}

fn get_custom_food_inner(
    conn: &Connection,
    id: &str,
    include_deleted: bool,
) -> Result<CustomFood, String> {
    let sql = if include_deleted {
        "SELECT name, brand, overrides_fdc_id, serving_g, serving_label,
                ingredients, barcode, photo_label, photo_ingredients, import_only, serving_ml,
                serving_pieces, piece_noun, dv_basis
         FROM custom_foods WHERE id = ?1"
    } else {
        "SELECT name, brand, overrides_fdc_id, serving_g, serving_label,
                ingredients, barcode, photo_label, photo_ingredients, import_only, serving_ml,
                serving_pieces, piece_noun, dv_basis
         FROM custom_foods WHERE id = ?1 AND deleted_at IS NULL"
    };
    let mut food = conn
        .query_row(sql, [id], |r| {
            Ok(CustomFood {
                id: id.to_string(),
                name: r.get(0)?,
                brand: r.get(1)?,
                overrides_fdc_id: r.get(2)?,
                serving_g: r.get(3)?,
                serving_ml: r.get(10)?,
                serving_pieces: r.get(11)?,
                piece_noun: r.get(12)?,
                serving_label: r.get(4)?,
                ingredients: r.get(5)?,
                barcode: r.get(6)?,
                photo_label: r.get(7)?,
                photo_ingredients: r.get(8)?,
                nutrients: Vec::new(),
                import_only: r.get::<_, i64>(9)? != 0,
                dv_basis: r.get(13)?,
            })
        })
        .map_err(|e| format!("custom food {id}: {e}"))?;

    let mut stmt = conn
        .prepare(
            // In the order they were saved, which is the order the pack prints
            // them: the editor lists them that way, so a pack is checked against
            // the form by reading down both at once.
            "SELECT nutrient_id, kind, amount, upper, printed_pct, label_form
             FROM custom_food_nutrients WHERE food_id = ?1 ORDER BY rowid",
        )
        .map_err(|e| e.to_string())?;
    food.nutrients = stmt
        .query_map([id], |r| {
            Ok(CustomNutrient {
                nutrient_id: r.get(0)?,
                kind: r.get(1)?,
                amount: r.get(2)?,
                upper: r.get(3)?,
                printed_pct: r.get(4)?,
                label_form: r.get(5)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(food)
}

pub fn list_custom_foods(conn: &Connection) -> Result<Vec<CustomFood>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id FROM custom_foods
             WHERE deleted_at IS NULL AND import_only = 0 ORDER BY name",
        )
        .map_err(|e| e.to_string())?;
    let ids = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    ids.iter().map(|i| get_custom_food(conn, i)).collect()
}

pub fn delete_custom_food(conn: &Connection, id: &str) -> Result<(), String> {
    let now = now_iso(conn)?;
    // Soft, matching recipes and vessels: a day logged against this food still
    // has to expand, and a future sync has to see the deletion rather than
    // watch the row reappear from another device. The food's photos are left on
    // disk rather than unlinked, so that nothing a past day resolves through
    // depends on a file this delete removed. Note no screen displays them once
    // the food is deleted — the promise to the user is the VALUES a day was
    // logged with, and that is what the confirmation says.
    conn.execute(
        "UPDATE custom_foods SET deleted_at = ?2, updated_at = ?2 WHERE id = ?1",
        rusqlite::params![id, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// The one folding a search query and a stored name both pass through.
///
/// Whitespace-insensitive — "  hershey   bar " matches "Hershey bar" — and case
/// folded by Rust's `to_lowercase`, which is full Unicode.
///
/// Folding here rather than in SQL is the whole point. SQLite's `lower()` and
/// its LIKE are ASCII-only, so a query folded in Rust and a column folded in SQL
/// disagreed on every accented capital: a pack transcribed as printed —
/// "CAFÉ BUSTELO", "NESTLÉ CRUNCH", "Éclair" — could not be found by typing its
/// own name. Both sides now go through this function, so they cannot disagree.
fn folded(s: &str) -> String {
    s.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// [`folded`] for a search, which reads punctuation as a space and an
/// apostrophe as nothing: "stir-fried" finds "Stir fried okra", and "haldirams"
/// finds "Haldiram's", its apostrophe straight or curly.
pub(crate) fn searched(s: &str) -> String {
    folded(&crate::db::spaced(&s.replace(['\'', '’'], "")))
}

/// Name/brand/barcode match over the user's own foods, best first.
///
/// A few hundred rows, so scoring them in memory is right here — an FTS table
/// would be another migration for no gain, and the reference database's FTS
/// index is what this deliberately outranks rather than joins. Scoring in Rust
/// also means one case-folding implementation rather than two: see [`searched`].
pub fn search_custom_foods(
    conn: &Connection,
    query: &str,
    limit: u32,
    dishes: bool,
) -> Result<Vec<CustomFood>, String> {
    let q = searched(query);
    if q.is_empty() {
        return Ok(Vec::new());
    }

    // Estimates are offered only when logging a dish again. Keep both home
    // and restaurant estimates out of the recipe ingredient picker.
    let sql = format!(
        "SELECT id, name, COALESCE(brand,''), COALESCE(barcode,''), {}
           FROM custom_foods f
          WHERE deleted_at IS NULL AND {}",
        estimated_dish("f"),
        if dishes { offered_again("f") } else { "f.import_only = 0".to_string() },
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, bool>(4)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    // One dish per name and place, as the paste that stands for it (see
    // `estimated_dishes`): five pastes of one biryani would be noise, not
    // choice, and a dish with no live entry left is not offered.
    let stands_for: std::collections::HashSet<String> = if dishes {
        estimated_dishes(conn)?.1.into_values().collect()
    } else {
        Default::default()
    };
    let rows = rows
        .into_iter()
        .filter(|(id, _, _, _, dish)| !*dish || stands_for.contains(id))
        .map(|(id, name, brand, barcode, _)| (id, name, brand, barcode));

    // A word prefix: "milk" should find "Hershey's milk chocolate". Bounded by a
    // space rather than any non-letter, which is what a food name separates on.
    let inner_word = format!(" {q}");
    let mut scored: Vec<(u8, usize, String, String)> = rows
        .filter_map(|(id, name, brand, barcode)| {
            let n = searched(&name);
            let b = searched(&brand);
            let c = searched(&barcode);
            let score = if n == q {
                0
            } else if c == q {
                1
            } else if n.starts_with(&q) {
                2
            } else if n.contains(&inner_word) {
                3
            } else if b.starts_with(&q) {
                4
            } else if n.contains(&q) {
                5
            } else if b.contains(&q) || c.contains(&q) {
                6
            } else {
                return None;
            };
            // Shortest name first within a score: it is the one that says least
            // beyond what was typed. A `%` or a `_` typed into the box is
            // punctuation, not a pattern — there is no pattern language left to
            // escape.
            Some((score, name.chars().count(), name, id))
        })
        .collect();
    scored.sort();

    scored
        .iter()
        .take(limit as usize)
        .map(|(_, _, _, id)| get_custom_food(conn, id))
        .collect()
}

/// One of the user's own foods, as the thing that REPLACES a bundled entry.
///
/// Only the identifying columns: this exists to build a search hit, which
/// carries no nutrients.
#[derive(Debug, Clone)]
pub struct OverridingFood {
    pub id: String,
    pub name: String,
    pub brand: Option<String>,
}

/// The live food that replaces one bundled entry, if any does.
///
/// Search needs the replacement itself and not merely the fact that one exists.
/// A query can match the generic entry's description and not the pack's own name
/// — "candies" against a bar called "Hershey's", "milk" against "Amul Taaza" —
/// and dropping the generic row without offering its replacement would leave the
/// food less findable after being overridden than before.
///
/// Two foods may name the same entry; the first by name wins, so the choice does
/// not change between searches.
pub fn custom_food_overriding(
    conn: &Connection,
    fdc_id: i64,
) -> Result<Option<OverridingFood>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, name, brand FROM custom_foods
             WHERE deleted_at IS NULL AND import_only = 0 AND overrides_fdc_id = ?1
             ORDER BY name LIMIT 1",
        )
        .map_err(|e| e.to_string())?;
    let mut rows = stmt
        .query_map([fdc_id], |r| {
            Ok(OverridingFood {
                id: r.get(0)?,
                name: r.get(1)?,
                brand: r.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?;
    match rows.next() {
        Some(row) => Ok(Some(row.map_err(|e| e.to_string())?)),
        None => Ok(None),
    }
}

/// fdc_ids that a live custom food replaces, so reference search can drop them.
/// A deleted food overrides nothing: its generic entry has to come back, or the
/// user is left unable to log the food at all.
pub fn overridden_fdc_ids(conn: &Connection) -> Result<Vec<i64>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT DISTINCT overrides_fdc_id FROM custom_foods
             WHERE deleted_at IS NULL AND import_only = 0 AND overrides_fdc_id IS NOT NULL",
        )
        .map_err(|e| e.to_string())?;
    let ids = stmt
        .query_map([], |r| r.get::<_, i64>(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(ids)
}

/// The reference foods this user has chosen, and when — newest per `fdc_id`.
pub struct FdcChoices {
    /// When each was last logged. A logged entry is the one choice made at the
    /// scale, so the food opens on the form logged last, and on nothing else.
    pub logged: HashMap<i64, String>,
    /// When each was last chosen anywhere: logged, or put into a recipe or a
    /// pot that still exists.
    pub used: HashMap<i64, String>,
}

/// What search reads to honour a choice already made. A food USDA files in
/// several forms opens on the form this user last logged rather than asking
/// again; a kitchen-salted twin that is normally folded away stays on offer to
/// someone who has picked it anywhere before; and of the same food filed under
/// several fdc_ids, the one they chose stands for the rest. A deleted entry,
/// recipe or pot is not a choice that stood, so it does not count.
///
/// A recipe line is dated by the recipe's `created_at` and a pot's by its
/// `cooked_at`, never by `updated_at`: renaming a recipe or marking a pot
/// empty chooses no food, and dating its lines by that edit would make every
/// ingredient in it look like the newest choice. Ingredients are weighed raw,
/// so they never say which form someone eats, which is why only `logged`
/// decides what the Food screen opens on.
pub fn fdc_choices(conn: &Connection) -> Result<FdcChoices, String> {
    let mut stmt = conn
        .prepare(
            "SELECT fdc_id, MAX(CASE WHEN logged THEN at END), MAX(at) FROM (
               SELECT fdc_id, created_at AS at, 1 AS logged FROM log_entries
                WHERE deleted_at IS NULL AND fdc_id IS NOT NULL
               UNION ALL
               SELECT ri.fdc_id, r.created_at, 0 FROM recipe_ingredients ri
                 JOIN recipes r ON r.id = ri.recipe_id
                WHERE r.deleted_at IS NULL AND ri.fdc_id IS NOT NULL
               UNION ALL
               SELECT ci.fdc_id, c.cooked_at, 0 FROM cook_ingredients ci
                 JOIN cooks c ON c.id = ci.cook_id
                WHERE c.deleted_at IS NULL AND ci.fdc_id IS NOT NULL
             ) GROUP BY fdc_id",
        )
        .map_err(|e| e.to_string())?;
    let mut out = FdcChoices {
        logged: HashMap::new(),
        used: HashMap::new(),
    };
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, String>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    for row in rows {
        let (fdc, logged, used) = row.map_err(|e| e.to_string())?;
        if let Some(at) = logged {
            out.logged.insert(fdc, at);
        }
        out.used.insert(fdc, used);
    }
    Ok(out)
}

/// Which of the given dates already carry at least one import-only entry —
/// so a second import over the same file, or an overlapping one, can be
/// caught before it silently doubles those days' totals.
pub fn dates_with_existing_imports(
    conn: &Connection,
    dates: &[String],
) -> Result<Vec<String>, String> {
    if dates.is_empty() {
        return Ok(Vec::new());
    }
    // Placeholders built to match `dates.len()` exactly — a date is untrusted
    // input from a file the user picked, so it goes in as a bound parameter,
    // never formatted into the SQL text.
    let placeholders = std::iter::repeat("?")
        .take(dates.len())
        .collect::<Vec<_>>()
        .join(",");
    let sql = format!(
        "SELECT DISTINCT le.logged_on
         FROM log_entries le
         JOIN custom_foods cf ON cf.id = le.custom_food_id
         WHERE le.source_kind = 'custom' AND le.deleted_at IS NULL
           AND cf.import_only = 1
           AND NOT {}
           AND le.logged_on IN ({placeholders})",
        estimated_dish("cf"),
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let found = stmt
        .query_map(rusqlite::params_from_iter(dates.iter()), |r| {
            r.get::<_, String>(0)
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(found)
}

pub fn remove(conn: &Connection, id: &str) -> Result<(), String> {
    let now = now_iso(conn)?;
    // Soft delete, so a future sync can propagate the deletion rather than
    // seeing the row simply reappear from another device.
    conn.execute(
        "UPDATE log_entries SET deleted_at = ?2, updated_at = ?2 WHERE id = ?1",
        rusqlite::params![id, now],
    )
    .map_err(|e| e.to_string())?;
    // Deleting a helping puts the food back, which is the whole reason what is
    // left in a pot is derived rather than counted. Tombstoning rather than
    // deleting the draw is what lets the household learn that it went.
    //
    // Unconditional: the entry may or may not have come out of a pot, and
    // asking first would be a second read to save an UPDATE that matches
    // nothing.
    conn.execute(
        "UPDATE cook_draws SET deleted_at = ?2, updated_at = ?2 WHERE entry_id = ?1",
        rusqlite::params![id, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// How long after a remove the entry can still be brought back, in seconds.
///
/// Long enough to notice a wrong tap and press Undo, or to step away from the
/// screen and come back to it; short enough that nobody restores a helping
/// from last week into a pot that has since been finished, or into a day whose
/// totals they have already read and moved on from. Past it, the way back is
/// to log the food again — a new entry, valued as the data stands then, which
/// is what it would honestly be.
pub const RESTORE_WINDOW_SECS: i64 = 600;

/// Undo a [`remove`]: the same entry, with the same id, comes back.
///
/// The inverse of `remove` and nothing more. The entry keeps its id, its
/// `created_at` (so it returns to its own place in the day, not the end of
/// it), and above all its frozen snapshot — `remove` never touched
/// `entry_snapshots`, and nothing here does either. Logging it afresh instead
/// would value it against today's data, which is exactly the rewrite of
/// history the freeze exists to prevent: a food edited in the minute between
/// the remove and the undo would come back worth something it never was.
///
/// One transaction, because the entry and its draw on a pot are one fact
/// recorded in two tables. An entry restored without its draw is a helping
/// eaten and still in the pot; a draw restored without its entry drains a pot
/// of food nobody logged. The draw's `updated_at` moves, which is what the
/// `trg_ver_cook_draws_upd` trigger keys the household feed on, so a peer that
/// already saw the helping go learns it came back.
///
/// Refused, with a sentence, for an entry that was never removed — there is
/// nothing to undo, and clearing a NULL would still stamp `updated_at` — and
/// for one removed longer ago than [`RESTORE_WINDOW_SECS`].
pub fn restore(conn: &mut Connection, id: &str) -> Result<(), String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let found = tx.query_row(
        "SELECT deleted_at IS NOT NULL,
                deleted_at >= strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?2)
           FROM log_entries WHERE id = ?1",
        rusqlite::params![id, format!("-{RESTORE_WINDOW_SECS} seconds")],
        |r| Ok((r.get::<_, bool>(0)?, r.get::<_, Option<bool>>(1)?)),
    );
    let (removed, recent) = match found {
        Ok(row) => row,
        Err(rusqlite::Error::QueryReturnedNoRows) => {
            return Err("that entry is not in the log, so there is nothing to bring back".into())
        }
        Err(e) => return Err(e.to_string()),
    };
    if !removed {
        return Err("that entry was never removed, so there is nothing to undo".into());
    }
    if recent != Some(true) {
        return Err(
            "that entry was removed more than ten minutes ago, which is too long ago to undo — \
             log it again instead"
                .into(),
        );
    }
    let now = now_iso(&tx)?;
    tx.execute(
        "UPDATE log_entries SET deleted_at = NULL, updated_at = ?2 WHERE id = ?1",
        rusqlite::params![id, now],
    )
    .map_err(|e| e.to_string())?;
    // Matches nothing for an entry that never came out of a pot, which is
    // every entry but a cook's — the same unconditional shape `remove` uses.
    tx.execute(
        "UPDATE cook_draws SET deleted_at = NULL, updated_at = ?2
          WHERE entry_id = ?1 AND deleted_at IS NOT NULL",
        rusqlite::params![id, now],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}

/// Today, History and exports use the entered volume verbatim. Only a bottle
/// needs calibration. Missing historical bottles still have no known volume.
fn water_volume(
    ml: Option<f64>,
    grams: f64,
    empty_g: Option<f64>,
    full_g: Option<f64>,
    volume_ml: Option<f64>,
) -> Option<trackit_core::water::Volume> {
    if let Some(ml) = ml {
        return Some(trackit_core::water::Volume::Measured { ml });
    }
    full_g.map(|full| trackit_core::water::volume_of(grams, empty_g, full, volume_ml))
}

pub fn day(conn: &Connection, logged_on: &str) -> Result<Vec<LogEntry>, String> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT e.id, e.logged_on, e.meal, e.source_kind, e.fdc_id, e.recipe_id,
                    e.custom_food_id, e.description, e.grams, e.gross_g, e.tare_g, e.tare_note,
                    e.supplement_id, e.units, e.origin, e.cuisine, e.bottle_id, e.cook_id,
                    b.empty_g, b.full_g, b.volume_ml, e.ml, e.pieces, e.piece_noun, {}, {}
             FROM log_entries e
             LEFT JOIN bottles b ON b.id = e.bottle_id
             LEFT JOIN custom_foods cf ON cf.id = e.custom_food_id
             WHERE e.logged_on = ?1 AND e.deleted_at IS NULL
             -- Arranged by hand first, in that order; then as logged.
             ORDER BY e.position IS NULL, e.position, e.created_at, e.rowid",
            custom_origin_columns(),
            nominal_weight("cf"),
        ))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([logged_on], |r| {
            let source_kind: String = r.get(3)?;
            let ml: Option<f64> = r.get(21)?;
            let water = if source_kind == "water" {
                water_volume(ml, r.get(8)?, r.get(18)?, r.get(19)?, r.get(20)?)
            } else {
                None
            };
            Ok(LogEntry {
                id: r.get(0)?,
                water,
                logged_on: r.get(1)?,
                meal: r.get(2)?,
                implied_origin: implied_origin(&source_kind, r.get(24)?, r.get(25)?).map(str::to_string),
                source_kind,
                fdc_id: r.get(4)?,
                recipe_id: r.get(5)?,
                custom_food_id: r.get(6)?,
                description: r.get(7)?,
                name: None,
                // Reads as Option because a supplement row stores no mass here.
                // As `f64` this would be an InvalidColumnType that fails the
                // WHOLE day rather than the one entry.
                grams: r.get(8)?,
                nominal_g: r.get(26)?,
                gross_g: r.get(9)?,
                tare_g: r.get(10)?,
                tare_note: r.get(11)?,
                supplement_id: r.get(12)?,
                units: r.get(13)?,
                ml,
                pieces: r.get(22)?,
                piece_noun: r.get(23)?,
                origin: r.get(14)?,
                cuisine: r.get(15)?,
                bottle_id: r.get(16)?,
                cook_id: r.get(17)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

/// Every date on or after `since` that has at least one entry — used to mark
/// the date strip so the user can see which days the record holds something on.
///
/// Bounded by a DATE rather than by a row count, and the difference is not
/// cosmetic. This used to take `LIMIT 60`, which meant the answer described
/// "the sixty most recent days somebody logged" while the caller was drawing a
/// window of the calendar: a sparse logger's sixtieth-most-recent logged day
/// can be a year back, and a strip reaching further than the limit would print
/// an unmarked day that in fact holds food — a dot's absence reading as "you
/// logged nothing", which is the same class of falsehood as a nutrient rendered
/// as 0. The caller passes the first day it will draw, so the mark and the
/// strip cannot disagree about what they cover.
pub fn logged_dates(conn: &Connection, since: &str) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT DISTINCT logged_on FROM log_entries
             WHERE deleted_at IS NULL AND logged_on >= ?1
             ORDER BY logged_on DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([since], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

/// What the user wrote about one day, or `None` when they wrote nothing.
///
/// `None` and an empty string are not two spellings of the same state here,
/// because `set_day_note` never stores the second: a cleared note is a row that
/// is gone. So a caller can treat this as "is there a note" without a string
/// test, and the screen can keep silence silent.
pub fn day_note(conn: &Connection, logged_on: &str) -> Result<Option<String>, String> {
    use rusqlite::OptionalExtension;
    conn.query_row(
        "SELECT body FROM day_notes WHERE logged_on = ?1",
        [logged_on],
        |r| r.get::<_, String>(0),
    )
    .optional()
    .map_err(|e| e.to_string())
}

/// Write the day's note, or remove it when nothing is left after trimming.
///
/// The trim happens HERE rather than in the webview, and that placement is what
/// keeps `day_notes`' own CHECK from ever being the thing the user meets. A
/// note of one space is a cleared note, not a constraint violation, and the
/// table is the wrong place to explain that to somebody.
///
/// Nothing about a note is history in the sense `entry_snapshots` protects:
/// rewriting what you said about Tuesday changes no figure Tuesday recorded.
/// So this is an upsert and not an append, and `created_at` survives an edit —
/// when the note was first written is worth keeping, and it is the only thing
/// here that a later edit cannot recover.
pub fn set_day_note(conn: &Connection, logged_on: &str, body: &str) -> Result<(), String> {
    let body = body.trim();
    if body.is_empty() {
        conn.execute("DELETE FROM day_notes WHERE logged_on = ?1", [logged_on])
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    let now = now_iso(conn)?;
    conn.execute(
        "INSERT INTO day_notes (logged_on, body, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?3)
         ON CONFLICT (logged_on) DO UPDATE SET body = ?2, updated_at = ?3",
        rusqlite::params![logged_on, body, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// The person's allergens, in the order they were added.
pub fn list_allergens(conn: &Connection) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare("SELECT name FROM allergens ORDER BY created_at, rowid")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| r.get(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<String>, _>>()
        .map_err(|e| e.to_string());
    rows
}

/// Replace the list wholesale. A name kept keeps its place; a repeat in any
/// case is one allergen.
pub fn set_allergens(conn: &mut Connection, names: &[String]) -> Result<(), String> {
    if names.len() > 60 {
        return Err("sixty allergens is the most this keeps".into());
    }
    for n in names {
        let n = n.trim();
        if n.is_empty() || n.chars().count() > 60 {
            return Err("an allergen is a word or two, up to 60 characters".into());
        }
    }
    let now = now_iso(conn)?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut keep: Vec<String> = Vec::new();
    for n in names.iter().map(|n| n.trim()) {
        if !keep.iter().any(|k| k.eq_ignore_ascii_case(n)) {
            keep.push(n.to_string());
        }
    }
    let kept: Vec<String> = {
        let mut stmt = tx.prepare("SELECT name FROM allergens").map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        rows
    };
    for old in kept.iter().filter(|o| !keep.iter().any(|k| k.eq_ignore_ascii_case(o))) {
        tx.execute("DELETE FROM allergens WHERE name = ?1", [old])
            .map_err(|e| e.to_string())?;
    }
    for n in &keep {
        tx.execute(
            "INSERT OR IGNORE INTO allergens (name, created_at) VALUES (?1, ?2)",
            rusqlite::params![n, now],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())
}

pub fn had_reaction(conn: &Connection, logged_on: &str) -> Result<bool, String> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM reaction_days WHERE logged_on = ?1)",
        [logged_on],
        |r| r.get(0),
    )
    .map_err(|e| e.to_string())
}

pub fn set_reaction(conn: &Connection, logged_on: &str, had: bool) -> Result<(), String> {
    if had {
        let now = now_iso(conn)?;
        conn.execute(
            "INSERT OR IGNORE INTO reaction_days (logged_on, created_at) VALUES (?1, ?2)",
            rusqlite::params![logged_on, now],
        )
    } else {
        conn.execute("DELETE FROM reaction_days WHERE logged_on = ?1", [logged_on])
    }
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// One day's food as names and printed ingredient lists, for comparing
/// reaction days with the rest (src/lib/allergens.ts).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct IngredientDay {
    pub date: String,
    pub reaction: bool,
    /// What each entry was, frozen when it was logged: a pot's lines, a pack's name.
    pub names: Vec<String>,
    /// The printed lists of the packs and supplements eaten, and of packs that went
    /// into a pot. shortcut: read as they stand now, not frozen at log time; a
    /// reformulated pack shows its new list. Freeze them if that ever matters.
    pub lists: Vec<String>,
}

/// Every day in the range with something eaten or a reaction marked.
pub fn ingredient_days(conn: &Connection, from: &str, to: &str) -> Result<Vec<IngredientDay>, String> {
    use std::collections::BTreeMap;
    fn day(days: &mut BTreeMap<String, IngredientDay>, date: String) -> &mut IngredientDay {
        days.entry(date.clone()).or_insert_with(|| IngredientDay {
            date,
            reaction: false,
            names: Vec::new(),
            lists: Vec::new(),
        })
    }
    let mut days: BTreeMap<String, IngredientDay> = BTreeMap::new();
    let live = "e.deleted_at IS NULL AND e.source_kind <> 'water' AND e.logged_on BETWEEN ?1 AND ?2";
    let pairs = |sql: &str| -> Result<Vec<(String, String)>, String> {
        let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([from, to], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string());
        rows
    };

    for (date, name) in pairs(&format!(
        "SELECT e.logged_on, COALESCE(c.description, e.description)
         FROM log_entries e LEFT JOIN entry_components c ON c.entry_id = e.id
         WHERE {live} ORDER BY e.logged_on, e.created_at, e.rowid, c.ordinal"
    ))? {
        day(&mut days, date).names.push(name);
    }
    // Printed lists are optional. Keep the names above even when there is
    // no list, and skip NULLs before pairs reads the second column as text.
    for (date, list) in pairs(&format!(
        "SELECT e.logged_on, f.ingredients FROM log_entries e
           JOIN custom_foods f ON f.id = e.custom_food_id
           WHERE {live} AND f.ingredients IS NOT NULL
         UNION ALL
         SELECT e.logged_on, s.other_ingredients FROM log_entries e
           JOIN supplements s ON s.id = e.supplement_id
           WHERE {live} AND s.other_ingredients IS NOT NULL
         UNION ALL
         SELECT e.logged_on, f.ingredients FROM log_entries e
           JOIN cook_ingredients ci ON ci.cook_id = e.cook_id
           JOIN custom_foods f ON f.id = ci.custom_food_id
           WHERE {live} AND f.ingredients IS NOT NULL"
    ))?
    .into_iter()
    .filter(|(_, l)| !l.trim().is_empty())
    {
        day(&mut days, date).lists.push(list);
    }
    for (date, _) in pairs(
        "SELECT logged_on, logged_on FROM reaction_days WHERE logged_on BETWEEN ?1 AND ?2",
    )? {
        day(&mut days, date).reaction = true;
    }
    Ok(days.into_values().collect())
}

/// Dates in a range that have at least one entry, with a cheap per-day count.
/// Days with nothing logged are deliberately ABSENT rather than present with a
/// zero — the calendar must show them as blank, and a period average must not
/// divide by them.
/// One day's shape, before its nutrients are resolved.
pub struct LoggedDay {
    pub date: String,
    pub items: i64,
    /// Mass of FOOD logged. A supplement contributes none because it carries
    /// no mass at all, and water is subtracted out on purpose even though it
    /// does — a bottle is not a dish, so this stays the mass of what was
    /// eaten, not of everything that was weighed. An imported row with no
    /// weight adds none, rather than its placeholder.
    pub grams: f64,
    /// Entries that were an actual dish: food, a recipe, or a custom food.
    /// Zero means the day holds only supplements and/or water, which is a
    /// different thing from a day with nothing on it and must not be
    /// averaged as if food had been recorded — a bottle finished on an
    /// otherwise-unlogged day is not a claim that nothing was eaten.
    pub food_items: i64,
    pub supplement_items: i64,
    pub water_items: i64,
}

/// Water drunk on each day of a range, in millilitres, keyed by date.
///
/// Include both direct amounts and bottle readings. Omit days without a
/// recorded volume so an unlogged day is distinct from zero.
pub fn water_ml_between(
    conn: &Connection,
    from: &str,
    to: &str,
) -> Result<HashMap<String, f64>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT e.logged_on, e.grams, b.empty_g, b.full_g, b.volume_ml, e.ml
             FROM log_entries e LEFT JOIN bottles b ON b.id = e.bottle_id
             WHERE e.source_kind = 'water' AND e.deleted_at IS NULL
               AND e.logged_on BETWEEN ?1 AND ?2",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(rusqlite::params![from, to], |r| {
            Ok((
                r.get::<_, String>(0)?,
                water_volume(r.get(5)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?),
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    let mut out: HashMap<String, f64> = HashMap::new();
    for (day, volume) in rows {
        if let Some(v) = volume {
            *out.entry(day).or_insert(0.0) += v.ml();
        }
    }
    Ok(out)
}

pub fn logged_days_between(
    conn: &Connection,
    from: &str,
    to: &str,
) -> Result<Vec<LoggedDay>, String> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT e.logged_on,
                    COUNT(*),
                    COALESCE(SUM(CASE WHEN e.source_kind = 'water' OR {} THEN 0.0 ELSE e.grams END), 0.0),
                    SUM(CASE WHEN e.source_kind IN ('supplement','water') THEN 0 ELSE 1 END),
                    SUM(CASE WHEN e.source_kind = 'supplement' THEN 1 ELSE 0 END),
                    SUM(CASE WHEN e.source_kind = 'water' THEN 1 ELSE 0 END)
             FROM log_entries e LEFT JOIN custom_foods cf ON cf.id = e.custom_food_id
             WHERE e.logged_on BETWEEN ?1 AND ?2 AND e.deleted_at IS NULL
             GROUP BY e.logged_on ORDER BY e.logged_on",
            nominal_weight("cf"),
        ))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(rusqlite::params![from, to], |r| {
            Ok(LoggedDay {
                date: r.get(0)?,
                items: r.get(1)?,
                grams: r.get(2)?,
                food_items: r.get(3)?,
                supplement_items: r.get(4)?,
                water_items: r.get(5)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

/// How a period's entries split across origins and cuisines.
///
/// Counted over ENTRIES rather than days or meals: an entry is one dish, which
/// is the unit the user actually tagged, and it is the only count that does not
/// need a rule for what a mixed day or a mixed meal should be called.
/// Supplements and water are excluded — a vitamin or a bottle has no cuisine
/// and is not a dish.
pub struct TagCount {
    /// `None` is the untagged group. It is reported rather than dropped: how
    /// much you have not said is part of what the chart is showing.
    pub key: Option<String>,
    /// The user's own spelling, for a cuisine. Their most recent one wins where
    /// two spellings fold together.
    pub label: Option<String>,
    pub entries: i64,
    pub days: i64,
    pub grams: f64,
}

fn tag_counts(conn: &Connection, column: &str, from: &str, to: &str) -> Result<Vec<TagCount>, String> {
    // `column` is chosen from two literals below, never from user input.
    let key = if column == "cuisine" { "cuisine_key" } else { "origin" };
    let sql = format!(
        "SELECT {key},
                (SELECT {column} FROM log_entries i
                  WHERE i.deleted_at IS NULL AND i.source_kind NOT IN ('supplement','water')
                    AND i.logged_on BETWEEN ?1 AND ?2
                    AND ((i.{key} IS NULL AND o.{key} IS NULL) OR i.{key} = o.{key})
                  ORDER BY i.created_at DESC, i.rowid DESC LIMIT 1),
                COUNT(*), COUNT(DISTINCT logged_on), COALESCE(SUM(grams), 0.0)
         FROM log_entries o
         WHERE logged_on BETWEEN ?1 AND ?2 AND deleted_at IS NULL
           AND source_kind NOT IN ('supplement','water')
         GROUP BY {key}
         ORDER BY COUNT(*) DESC"
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(rusqlite::params![from, to], |r| {
            Ok(TagCount {
                key: r.get(0)?,
                label: r.get(1)?,
                entries: r.get(2)?,
                days: r.get(3)?,
                grams: r.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

pub fn origin_counts(conn: &Connection, from: &str, to: &str) -> Result<Vec<TagCount>, String> {
    tag_counts(conn, "origin", from, to)
}

pub fn cuisine_counts(conn: &Connection, from: &str, to: &str) -> Result<Vec<TagCount>, String> {
    tag_counts(conn, "cuisine", from, to)
}

/// The cuisines this user has actually used, most-used first, for the picker.
///
/// Their own vocabulary and nothing else. A starter list of suggestions lives
/// in the UI and disappears once there are enough of these; it is never written
/// into the database, so it cannot end up in the chart as a cuisine the user
/// never ate.
pub fn list_cuisines(conn: &Connection, limit: u32) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT cuisine FROM log_entries
             WHERE deleted_at IS NULL AND cuisine_key IS NOT NULL
             GROUP BY cuisine_key
             ORDER BY COUNT(*) DESC, MAX(created_at) DESC
             LIMIT ?1",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([limit], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

/// The user's own last answer for this exact food, per dimension.
///
/// Never a guess. Nothing here reads a description, an alias or a food
/// category: an alias says "this USDA row is what 'urad dal' means", not
/// "anything containing urad dal is Indian cuisine", and urad dal is an
/// ingredient in dishes across several cuisines. If the user has not answered
/// for this food before, the answer is `None` and the control stays blank.
///
/// The two dimensions are recalled independently because the last entry may
/// have carried an origin and no cuisine.
pub fn recall_tags(conn: &Connection, source: Source<'_>) -> Result<Tags, String> {
    let column = match source {
        Source::Food(_) => "fdc_id",
        Source::Recipe(_) => "recipe_id",
        // A cook recalls against its OWN pot, not against the recipe behind it.
        // Not a shortcut: a cook-backed entry carries no `recipe_id` at all —
        // the biconditionals forbid it — so a lookup through the recipe would
        // see only the entries logged straight off the written batch and miss
        // every pot ever cooked. What covers a brand-new pot instead is the
        // origin and cuisine copied onto it from the recipe when the cook sheet
        // opened, which is why those columns are on `cooks`.
        Source::Cook(_) => "cook_id",
        Source::Custom(_) => "custom_food_id",
        // Neither a supplement nor a bottle is a dish, and neither carries tags.
        Source::Supplement(_) | Source::Water(_) | Source::DirectWater => return Ok(Tags::default()),
    };
    let mut out = Tags::default();
    // `created_at` is accurate only to the second, and logging two dishes
    // inside one second is ordinary. Without the rowid tiebreak below, the
    // "last answer" is whichever row SQLite reaches first — which is the
    // OLDEST one, the exact opposite of what this function means.
    for field in ["origin", "cuisine"] {
        let sql = format!(
            "SELECT {field} FROM log_entries
             WHERE {column} = ?1 AND deleted_at IS NULL AND {field} IS NOT NULL
             ORDER BY created_at DESC, rowid DESC LIMIT 1"
        );
        let found: Option<String> = match source {
            Source::Food(id) => conn
                .query_row(&sql, rusqlite::params![id], |r| r.get(0))
                .ok(),
            Source::Recipe(id) | Source::Cook(id) | Source::Custom(id) => conn
                .query_row(&sql, rusqlite::params![id], |r| r.get(0))
                .ok(),
            Source::Supplement(_) | Source::Water(_) | Source::DirectWater => None,
        };
        match field {
            "origin" => out.origin = found,
            _ => out.cuisine = found,
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Quick add
// ---------------------------------------------------------------------------

/// How far back the quick-add list looks.
///
/// Ninety days, and NOT a caller's parameter. The section prints a sentence
/// naming this window, so a caller that could pass a different one would make
/// that sentence a lie. A window rather than a decay curve for the same
/// reason: a half-life is a tuning constant nobody can see, nobody can audit
/// and nobody can write down on the screen, whereas "these past three months"
/// is one sentence — and it answers the food-eaten-forty-times-two-years-ago
/// case by construction rather than by arithmetic.
pub const FREQUENT_WINDOW_DAYS: u32 = 90;

/// One row of the quick-add list: something logged often enough lately to be
/// worth a shortcut, with enough beside it to open the amount step already
/// filled in.
///
/// Note what it is NOT. It carries no count, no rank and no score, and that
/// absence is the design rather than an omission. A tally beside a food name
/// is a leaderboard of the user's own habits — a streak under another name —
/// and the ordering's basis is explained ONCE in the section's own line of
/// prose instead. What each row prints is the fact that actually helps you
/// pick: the last amount. That is a fact about the food, not a score for the
/// person.
///
/// Shaped for two readers, not one. The other is the Android home-screen
/// widget, which is `RemoteViews` and can draw nothing but pre-formatted
/// strings, so the amount arrives written out rather than as a number the
/// caller must know how to spell.
#[derive(Debug, Clone, Serialize)]
pub struct FrequentFood {
    /// "food" or "custom" in the whole list. A sitting's list also carries
    /// "recipe", "cook" (a helping from the open pot of a recipe) and
    /// "supplement": see [`frequent_foods_at`].
    pub source_kind: String,
    /// "food:16033" / "custom:<uuid>". One stable string, because the callers
    /// that have to name a row — a React key, and the widget's deep link —
    /// cannot both carry a two-field identity.
    pub key: String,
    pub fdc_id: Option<i64>,
    pub custom_food_id: Option<String>,
    /// The recipe a "recipe" row logs as written.
    pub recipe_id: Option<String>,
    /// The open pot a "cook" row takes its helping from.
    pub cook_id: Option<String>,
    pub supplement_id: Option<String>,
    /// For a custom food, its name AS IT STANDS NOW. The asymmetry with the
    /// log's own frozen description is deliberate: tapping this row logs the
    /// CURRENT food, so a pack shown under the name it was logged with and
    /// written under the name it now has would say one thing and do another.
    /// That name can also change without this user touching anything —
    /// `custom_foods` is one of the sync-shared kitchen tables (see the
    /// `sync_control` comment), so a rename on another household device
    /// arrives here — which is another reason to read it live.
    ///
    /// For a reference food this is what the log denormalised, because this
    /// module cannot see the reference database. The command layer, which
    /// holds both locks, replaces it with the reference database's current
    /// description and drops the row entirely if the dataset no longer has
    /// one — see `frequent_foods` in lib.rs.
    pub description: String,
    /// For a reference food, the short name search gives it ("Mungo beans,
    /// boiled"), filled in by the command layer beside the current
    /// description, which is still what a tap logs. `None` for the user's own
    /// foods, whose name is already their own.
    pub name: Option<String>,
    /// The pack's brand. Always `None` for a reference food.
    pub brand: Option<String>,
    /// The net weight of the most recent entry, to open the amount step on as
    /// an editable default. Never null, and never to be read as `0`: the
    /// biconditionals on `log_entries` make a supplement the only kind that
    /// may omit `grams`. For a supplement row this is 0 and means nothing:
    /// its amount is `last_units`.
    pub last_grams: f64,
    /// The dose last taken, for a supplement row. `None` for everything else.
    pub last_units: Option<f64>,
    /// The volume of the most recent entry, where it was measured in ml — one
    /// of the user's own foods whose pack is per ml. A repeat logs this, not
    /// `last_grams`, so it comes back as the volume it was.
    pub last_ml: Option<f64>,
    /// How many pieces the most recent entry was, where it was counted — one
    /// of the user's own foods whose pack counts its serving. A repeat logs
    /// these, so three figs come back as three figs.
    pub last_pieces: Option<f64>,
    /// The last amount already written out — "150 g", "330 ml", or "3 figs"
    /// where it was counted. Pre-formatted because the home-screen widget is
    /// Kotlin and has no `fmtAmount`.
    pub last_amount_label: String,
    /// Where a restaurant dish came from, when the user named the place —
    /// "Paradise" — and `None` for everything else: a pack's brand is its
    /// maker and is not shown on a one-tap chip, while a dish's place is part
    /// of which dish it is. See [`recent_restaurant_dishes`].
    pub place: Option<String>,
    /// True for a restaurant dish pasted in from an estimate, place or not:
    /// counted by the portion, shown with its place, and kept apart from a
    /// pack or reference food that happens to share its name.
    pub restaurant: bool,
}

/// A whole number of grams, written the way the rest of the app writes it.
///
/// Grouped in threes rather than printed bare. `fmtAmount` on the TypeScript
/// side goes through `toLocaleString`, so it prints "1,200 g" where a plain
/// `{}` prints "1200 g", and this string is drawn beside figures that came
/// from that function — in the widget, it is drawn INSTEAD of them. Two
/// spellings of the same weight in one interface reads as two applications.
/// It is grouping in threes and not a locale: there is no locale data on this
/// side of the boundary, and a food weight never reaches the digit counts
/// where the Indian grouping would part company with it.
fn grams_label(grams: f64) -> String {
    format!("{} g", grouped(grams))
}

/// A volume as the screens write one: millilitres up to a litre and litres
/// past it, the rule `describeVolume` follows on the TypeScript side and
/// `water::describe` here — "330 ml", "1.5 L".
fn ml_label(ml: f64) -> String {
    if ml >= 1000.0 {
        format!("{:.1} L", ml / 1000.0)
    } else {
        format!("{} ml", grouped(ml))
    }
}

/// So many pieces, said the way a person says them: "1 fig", "3 figs",
/// "1.5 biscuits". The rule `pieceText` follows on the TypeScript side.
pub fn pieces_label(n: f64, noun: &str) -> String {
    let count = if (n - n.round()).abs() < 1e-9 {
        format!("{}", n.round() as i64)
    } else {
        format!("{}", (n * 100.0).round() / 100.0)
    };
    let said = if (n - 1.0).abs() < 1e-9 { noun.to_string() } else { plural_noun(noun) };
    format!("{count} {said}")
}

/// A piece's name made plural by the plain English rules, on its last word:
/// "fig" -> "figs", "candy" -> "candies", "glass" -> "glasses", "fig bar" ->
/// "fig bars". Irregular nouns are rare among the things a pack counts, and
/// the editor shows the plural as it is typed, so a wrong one is seen.
pub fn plural_noun(noun: &str) -> String {
    let n = noun.trim();
    let lower = n.to_lowercase();
    let vowel_before_y = lower
        .chars()
        .rev()
        .nth(1)
        .is_some_and(|c| "aeiou".contains(c));
    if lower.ends_with('y') && !vowel_before_y && lower.len() > 1 {
        format!("{}ies", &n[..n.len() - 1])
    } else if ["s", "x", "z", "ch", "sh"].iter().any(|e| lower.ends_with(e)) {
        format!("{n}es")
    } else {
        format!("{n}s")
    }
}

/// A whole number grouped in threes, for the reason `grams_label` gives.
fn grouped(n: f64) -> String {
    let whole = n.round().max(0.0) as u64;
    let digits = whole.to_string();
    let mut out = String::with_capacity(digits.len() + 2);
    for (i, ch) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

/// Stable serving label for an import-only home estimate. A spreadsheet
/// import leaves it NULL, and a restaurant estimate has a counted serving.
pub(crate) const HOME_ESTIMATE: &str = "Home estimate";

impl CustomFood {
    pub(crate) fn is_home_estimate(&self) -> bool {
        self.import_only && self.serving_pieces.is_none()
            && self.serving_label.as_deref() == Some(HOME_ESTIMATE)
    }
}

fn home_estimate(alias: &str) -> String {
    // IS gives a definite false for NULL, including in the importer's NOT.
    format!("({alias}.import_only IS 1 AND {alias}.serving_pieces IS NULL AND {alias}.serving_label IS '{HOME_ESTIMATE}')")
}

/// The mass a food is given when nobody said what it weighed, so that figures
/// kept per 100 g come out as they were typed.
pub(crate) const NOMINAL_G: f64 = 100.0;

/// A spreadsheet row, whose mass is [`NOMINAL_G`] because the file gave none.
/// A restaurant dish is counted by the portion and a home estimate is weighed,
/// so neither is one. False for a missing food, as `IS` gives for NULL.
fn nominal_weight(alias: &str) -> String {
    format!("({alias}.import_only IS 1 AND {alias}.serving_pieces IS NULL AND {alias}.serving_label IS NULL AND {alias}.serving_g IS {NOMINAL_G:.1})")
}

fn estimated_dish(alias: &str) -> String {
    format!("({} OR {})", restaurant_dish(alias), home_estimate(alias))
}

/// Only transcribed packs and pasted estimates belong in search and repeats.
pub(crate) fn offered_again(alias: &str) -> String {
    format!("({alias}.import_only = 0 OR {})", estimated_dish(alias))
}

/// The same, for a restaurant dish alone: pasted in, counted by the portion.
pub(crate) fn restaurant_dish(alias: &str) -> String {
    format!("({alias}.import_only = 1 AND {alias}.serving_pieces IS NOT NULL)")
}

/// Even with no recorded restaurant name, its dish stays separate from
/// the user's home estimate of the same name.
fn dish_key(name: &str, place: Option<&str>, home: bool) -> String {
    format!("{home}:{}\u{1}{}", folded(name), place.map(folded).unwrap_or_default())
}

/// Every estimated dish, and which of its pastes stands for it.
///
/// Each paste writes a food of its own, so one dish can be several foods. The
/// one offered — on a one-tap row, in "Usually at", in search — is the paste
/// most recently LOGGED, by a live entry: the estimate the user last relied
/// on, and the same food wherever the dish appears. A dish none of whose
/// entries is live is not offered at all: removing the only entry of a paste
/// takes it back out of sight, which is the only way to undo one.
///
/// Returns, for every undeleted dish food, its dish key; and for every dish
/// with a live entry, the id of the paste that stands for it.
fn estimated_dishes(
    conn: &Connection,
) -> Result<(HashMap<String, String>, HashMap<String, String>), String> {
    let sql = format!(
        "SELECT id, name, brand, serving_pieces IS NULL FROM custom_foods f
         WHERE deleted_at IS NULL AND {}",
        estimated_dish("f"),
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let key_of: HashMap<String, String> = stmt
        .query_map([], |r| {
            let (id, name, brand): (String, String, Option<String>) =
                (r.get(0)?, r.get(1)?, r.get(2)?);
            Ok((id, dish_key(&name, brand.as_deref(), r.get(3)?)))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<_, _>>()
        .map_err(|e| e.to_string())?;

    let sql = format!(
        "SELECT e.custom_food_id
           FROM log_entries e
           JOIN custom_foods f ON f.id = e.custom_food_id
          WHERE e.deleted_at IS NULL AND e.source_kind = 'custom'
            AND f.deleted_at IS NULL AND {}
          ORDER BY e.logged_on DESC, e.created_at DESC, e.rowid DESC",
        estimated_dish("f"),
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let ids = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let mut stands_for = HashMap::new();
    for id in ids {
        if let Some(key) = key_of.get(&id) {
            stands_for.entry(key.clone()).or_insert(id);
        }
    }
    Ok((key_of, stands_for))
}

/// The foods this person has actually been logging, most days first.
///
/// `since` is a date, inclusive, and the caller gets it from [`days_ago_iso`]
/// rather than this function computing it — passed in so a test can build a
/// window without freezing a clock.
///
/// Ordered by the number of DAYS a food appears on and not by the number of
/// entries: three helpings of the same dal on one Sunday is one habit, and
/// counting entries would let a single heavy day outrank a food eaten on a
/// dozen separate ones. `tag_counts` already keeps those two apart, and for
/// the same reason.
///
/// Ties break on the most recent day, then on `created_at`, then on `rowid`,
/// and all three are load-bearing rather than belt and braces. For anyone who
/// has been logging for a fortnight nearly every candidate is tied at one day
/// each, so the tiebreak is not the rare case — it is the ordinary one, and
/// with none of it SQLite returns whichever rows the group scan reaches first,
/// which can change after a VACUUM or a new index. `created_at` is accurate
/// only to the second, so `rowid` is what actually resolves two foods logged
/// in the same breath. See the `recall_tags` comment.
///
/// Only 'food' and 'custom' are considered, and the exclusions are the point
/// rather than an oversight. A cook is a pot that gets finished, so its row
/// would become a link to food that no longer exists. A supplement is taken
/// every day by construction and would hold every row of a six-row list
/// forever, and it has no portion step of the kind this list promises — it is
/// counted in its own unit noun. Water carries no meal at all, and its
/// "amount" is a bottle reading subtracted from a registered full weight, not
/// a portion.
///
/// A custom food that has been deleted, or that exists only as a container for
/// a spreadsheet import, is dropped: the first cannot be logged again, and the
/// second was never a food anybody would look for. A single import writes one
/// of those per row along with the entry, so without that filter one
/// afternoon's import of three hundred rows would BE the list. A restaurant
/// dish pasted in is import-only too, but it is ordered again, so it stays —
/// see [`offered_again`], which `search_custom_foods` applies as well.
///
/// No index is added for this. `idx_log_day` already covers the window
/// predicate, and one person's ninety days is not a scan worth an index — and
/// an index that mentions any newer column would have to be created at the end
/// of `migrate` rather than in `SCHEMA`, for the reason `idx_log_cuisine` is.
/// The absence is a decision, not an oversight.
pub fn frequent_foods(
    conn: &Connection,
    since: &str,
    limit: u32,
) -> Result<Vec<FrequentFood>, String> {
    frequent_foods_at(conn, since, limit, None)
}

/// [`frequent_foods`], narrowed to one sitting when `meal` is given.
///
/// Both halves are narrowed, not only the ranking. A food counts towards a
/// meal's list only on the days it was logged TO that meal, and the amount its
/// row opens on is the last helping logged to that meal — otherwise the
/// breakfast list would rank the curd eaten at dinner and open it on the
/// dinner bowl's weight. `None` is the unfiltered list, exactly as it was
/// before this existed: the `IS NULL` arm makes the predicate vanish
/// rather than match a NULL meal, which no food entry has anyway.
///
/// A sitting's list also asks for a habit, which the whole list does not: a
/// food counts only once it has been had at that sitting on at least two
/// days. Today offers these under the one word "Usually", and a dish logged to
/// dinner once is not what is usually had at dinner — the word would be the
/// app claiming a pattern the log does not show. The unfiltered list keeps its
/// old rule, because the widget and Add say only that a food was had before.
///
/// The caller is trusted to have checked `meal` against the four sittings; a
/// value outside them matches nothing and returns an empty list, which is
/// truthful about the log but unhelpful, so the command layer refuses it first.
pub fn frequent_foods_at(
    conn: &Connection,
    since: &str,
    limit: u32,
    meal: Option<&str>,
) -> Result<Vec<FrequentFood>, String> {
    let ranked = sitting_tallies(conn, since, meal)?;
    let mut out = Vec::with_capacity(ranked.len().min(limit as usize));
    // A supplement is taken every day by construction, so in a ranking it
    // would hold the top of a two-chip list for good. It does not compete: a
    // sitting's foods fill the limit, and its supplements follow them, two at
    // most.
    let (pills, foods): (Vec<&Tally>, Vec<&Tally>) =
        ranked.iter().partition(|t| t.source_kind == "supplement");
    for t in foods {
        if out.len() >= limit as usize {
            break;
        }
        if let Some(row) = tally_row(conn, t, meal)? {
            out.push(row);
        }
    }
    for t in pills.into_iter().take(USUAL_SUPPLEMENTS) {
        if let Some(row) = tally_row(conn, t, meal)? {
            out.push(row);
        }
    }
    Ok(out)
}

/// Search offers all recent foods, including those logged just once. Prefer
/// the last helping at the chosen meal within the same window, then fall back
/// to the latest helping at any meal. Widget and habit rankings stay separate.
pub fn search_portions(
    conn: &Connection,
    since: &str,
    limit: u32,
    meal: &str,
) -> Result<Vec<FrequentFood>, String> {
    let mut out = Vec::new();
    for t in sitting_tallies(conn, since, None)?.into_iter().take(limit as usize) {
        if let Some(row) = frequent_row(
            conn, t.source_kind, t.fdc_id, t.custom_food_id, Some(meal), Some(since),
        )? {
            out.push(row);
        }
    }
    Ok(out)
}

/// How many supplements follow a sitting's usual foods.
pub const USUAL_SUPPLEMENTS: usize = 2;

/// How many things a set had together may hold.
const TOGETHER_MAX: usize = 6;

/// What is usually had TOGETHER at a sitting: the sitting's most usual thing,
/// and whatever was on the plate with it on at least two days and at least
/// half the days it was had. Empty when nothing keeps it company that often.
///
/// Read off the log, like the list it is built from: nobody saves a meal.
/// Supplements are left out, since one taken daily would be "with" everything.
pub fn usual_together(
    conn: &Connection,
    since: &str,
    meal: &str,
) -> Result<Vec<FrequentFood>, String> {
    let ranked: Vec<Tally> = sitting_tallies(conn, since, Some(meal))?
        .into_iter()
        .filter(|t| t.source_kind != "supplement")
        .collect();
    let Some(anchor) = ranked.first() else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    for t in &ranked {
        let shared = t.days.intersection(&anchor.days).count();
        if shared >= 2 && shared * 2 >= anchor.days.len() && out.len() < TOGETHER_MAX {
            if let Some(row) = tally_row(conn, t, Some(meal))? {
                out.push(row);
            }
        }
    }
    Ok(if out.len() >= 2 { out } else { Vec::new() })
}

/// One thing had at a sitting, counted over the window.
struct Tally {
    source_kind: String,
    fdc_id: Option<i64>,
    custom_food_id: Option<String>,
    /// The recipe of a "recipe" row, and of the pots behind a "cook" row.
    recipe_id: Option<String>,
    supplement_id: Option<String>,
    dish: bool,
    days: std::collections::HashSet<String>,
    last_day: String,
    last_created: String,
    last_rowid: i64,
}

/// What the window holds, tallied by thing and ranked: see [`frequent_foods`]
/// for the order and [`frequent_foods_at`] for what a sitting adds.
///
/// A sitting's list carries three kinds the whole list does not, because the
/// user asked for them there. A recipe is logged as written. A pot is not a
/// thing that can be had again once it is finished, so helpings from pots
/// count towards the RECIPE they were cooked from, and the row is offered only
/// while a pot of it is open (`tally_row`). A supplement is counted by the
/// dose. The whole list, which the home-screen widget reads, stays food only.
fn sitting_tallies(
    conn: &Connection,
    since: &str,
    meal: Option<&str>,
) -> Result<Vec<Tally>, String> {
    let sql = format!(
        "SELECT e.source_kind, e.fdc_id, e.custom_food_id, e.logged_on, e.created_at, e.rowid,
                e.recipe_id, e.supplement_id,
                (SELECT c.recipe_id FROM cooks c WHERE c.id = e.cook_id)
           FROM log_entries e
          WHERE e.deleted_at IS NULL
            AND (e.source_kind IN ('food','custom')
                 OR (?2 IS NOT NULL AND e.source_kind IN ('recipe','cook','supplement')))
            AND e.logged_on >= ?1
            AND (?2 IS NULL OR e.meal = ?2)
            AND (e.custom_food_id IS NULL
                 OR EXISTS (SELECT 1 FROM custom_foods f
                             WHERE f.id = e.custom_food_id
                               AND f.deleted_at IS NULL
                               AND {}))
            AND (e.recipe_id IS NULL
                 OR EXISTS (SELECT 1 FROM recipes r
                             WHERE r.id = e.recipe_id AND r.deleted_at IS NULL))
            AND (e.supplement_id IS NULL
                 OR EXISTS (SELECT 1 FROM supplements s
                             WHERE s.id = e.supplement_id AND s.deleted_at IS NULL))",
        offered_again("f"),
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    type Row = (
        String,
        Option<i64>,
        Option<String>,
        String,
        String,
        i64,
        Option<String>,
        Option<String>,
        Option<String>,
    );
    let rows: Vec<Row> = stmt
        .query_map(rusqlite::params![since, meal], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
                r.get(7)?,
                r.get(8)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<_, _>>()
        .map_err(|e| e.to_string())?;

    // Tallied here rather than grouped in SQL, because a pasted dish is
    // several foods — one per paste — and its days count together: two
    // dinners with the same biryani is a habit even when each was a paste of
    // its own. Every other food is grouped by its id, exactly as before.
    let (dish_of, stands_for) = estimated_dishes(conn)?;
    let mut tallies: HashMap<String, Tally> = HashMap::new();
    for (source_kind, fdc_id, custom_food_id, day, created, rowid, recipe_id, supplement_id, pot_recipe) in rows {
        let dish = custom_food_id.as_ref().and_then(|id| dish_of.get(id));
        let mut recipe = None;
        let (key, custom_food_id) = match source_kind.as_str() {
            "recipe" => match recipe_id {
                Some(id) => {
                    recipe = Some(id.clone());
                    (format!("recipe:{id}"), None)
                }
                None => continue,
            },
            // A pot made without a recipe is had once and gone.
            "cook" => match pot_recipe {
                Some(id) => {
                    recipe = Some(id.clone());
                    (format!("pot:{id}"), None)
                }
                None => continue,
            },
            "supplement" => match &supplement_id {
                Some(id) => (format!("supplement:{id}"), None),
                None => continue,
            },
            _ => match (dish, &custom_food_id, fdc_id) {
                (Some(k), _, _) => (format!("dish:{k}"), stands_for.get(k).cloned()),
                (None, Some(id), _) => (format!("custom:{id}"), Some(id.clone())),
                (None, None, Some(id)) => (format!("food:{id}"), None),
                (None, None, None) => continue,
            },
        };
        let t = tallies.entry(key).or_insert_with(|| Tally {
            source_kind: source_kind.clone(),
            fdc_id,
            custom_food_id,
            recipe_id: recipe,
            supplement_id: supplement_id.clone(),
            dish: dish.is_some(),
            days: Default::default(),
            last_day: String::new(),
            last_created: String::new(),
            last_rowid: i64::MIN,
        });
        t.days.insert(day.clone());
        t.last_day = t.last_day.clone().max(day);
        t.last_created = t.last_created.clone().max(created);
        t.last_rowid = t.last_rowid.max(rowid);
    }

    // A sitting's list asks for a habit: two days at that sitting. Ordered by
    // days, then the most recent day, then `created_at`, then `rowid` — the
    // tiebreak the ranking has always had, for the reasons given above.
    let mut ranked: Vec<Tally> = tallies
        .into_values()
        .filter(|t| meal.is_none() || t.days.len() >= 2)
        .collect();
    ranked.sort_by(|a, b| {
        b.days
            .len()
            .cmp(&a.days.len())
            .then_with(|| b.last_day.cmp(&a.last_day))
            .then_with(|| b.last_created.cmp(&a.last_created))
            .then_with(|| b.last_rowid.cmp(&a.last_rowid))
    });
    Ok(ranked)
}

/// The one-tap row a tally stands for, or `None` when there is nothing to tap:
/// a pot row with no pot of its recipe open.
fn tally_row(conn: &Connection, t: &Tally, meal: Option<&str>) -> Result<Option<FrequentFood>, String> {
    let blank = |source_kind: &str, key: String, description: String, label: String| FrequentFood {
        source_kind: source_kind.to_string(),
        key,
        fdc_id: None,
        custom_food_id: None,
        recipe_id: None,
        cook_id: None,
        supplement_id: None,
        description,
        name: None,
        brand: None,
        last_grams: 0.0,
        last_units: None,
        last_ml: None,
        last_pieces: None,
        last_amount_label: label,
        place: None,
        restaurant: false,
    };
    const LAST: &str = "ORDER BY e.logged_on DESC, e.created_at DESC, e.rowid DESC LIMIT 1";
    match (t.source_kind.as_str(), &t.recipe_id, &t.supplement_id) {
        ("recipe", Some(id), _) => {
            let grams: f64 = conn
                .query_row(
                    &format!(
                        "SELECT e.grams FROM log_entries e
                          WHERE e.deleted_at IS NULL AND e.recipe_id = ?1
                            AND (?2 IS NULL OR e.meal = ?2) {LAST}"
                    ),
                    rusqlite::params![id, meal],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            let name: String = conn
                .query_row("SELECT name FROM recipes WHERE id = ?1", [id], |r| r.get(0))
                .map_err(|e| e.to_string())?;
            let mut row = blank("recipe", format!("recipe:{id}"), name, grams_label(grams));
            row.recipe_id = Some(id.clone());
            row.last_grams = grams;
            Ok(Some(row))
        }
        ("cook", Some(id), _) => {
            // The newest pot of it with food still in it. Without one there is
            // nothing to take a helping from, and the row is not offered.
            let pot = conn.query_row(
                "SELECT id, name FROM cooks
                  WHERE recipe_id = ?1 AND deleted_at IS NULL AND finished_at IS NULL
                  ORDER BY cooked_at DESC LIMIT 1",
                [id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            );
            let (pot_id, name) = match pot {
                Ok(p) => p,
                Err(rusqlite::Error::QueryReturnedNoRows) => return Ok(None),
                Err(e) => return Err(e.to_string()),
            };
            let grams: f64 = conn
                .query_row(
                    &format!(
                        "SELECT e.grams FROM log_entries e JOIN cooks c ON c.id = e.cook_id
                          WHERE e.deleted_at IS NULL AND c.recipe_id = ?1
                            AND (?2 IS NULL OR e.meal = ?2) {LAST}"
                    ),
                    rusqlite::params![id, meal],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            let mut row = blank("cook", format!("pot:{id}"), name, grams_label(grams));
            row.cook_id = Some(pot_id);
            row.last_grams = grams;
            Ok(Some(row))
        }
        ("supplement", _, Some(id)) => {
            let units: f64 = conn
                .query_row(
                    &format!(
                        "SELECT e.units FROM log_entries e
                          WHERE e.deleted_at IS NULL AND e.supplement_id = ?1
                            AND (?2 IS NULL OR e.meal = ?2) {LAST}"
                    ),
                    rusqlite::params![id, meal],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            let (name, brand, noun): (String, Option<String>, String) = conn
                .query_row(
                    "SELECT name, brand, unit_noun FROM supplements WHERE id = ?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .map_err(|e| e.to_string())?;
            let mut row = blank("supplement", format!("supplement:{id}"), name, pieces_label(units, &noun));
            row.supplement_id = Some(id.clone());
            row.brand = brand;
            row.last_units = Some(units);
            Ok(Some(row))
        }
        _ => {
            // The latest paste may have been logged at a different sitting.
            let at = if t.dish { None } else { meal };
            frequent_row(conn, t.source_kind.clone(), t.fdc_id, t.custom_food_id.clone(), at, None)
        }
    }
}

/// One row of a one-tap list: the food as it stands now, and the helping it
/// was last had in (at `meal`, when the list is one sitting's). `None` for a
/// row with no identity, which the log's own constraints make unreachable.
fn frequent_row(
    conn: &Connection,
    source_kind: String,
    fdc_id: Option<i64>,
    custom_food_id: Option<String>,
    meal: Option<&str>,
    fallback_since: Option<&str>,
) -> Result<Option<FrequentFood>, String> {
    // Deliberately a second query per surviving row rather than a window
    // function over the whole log. There are at most `limit` of them, and
    // this way the "most recent entry" rule is written once, in the same
    // order clause `recall_tags` uses, instead of being reconstructed
    // inside a grouped SELECT where SQLite would be free to hand back a
    // bare column from some other row of the group.
    let (description, last_grams, last_ml, last_pieces) = conn
        .query_row(
            "SELECT description, grams, ml, pieces FROM log_entries
              WHERE deleted_at IS NULL AND source_kind = ?1
                AND (?2 IS NULL OR fdc_id = ?2)
                AND (?3 IS NULL OR custom_food_id = ?3)
                AND (?4 IS NULL OR meal = ?4 OR ?5 IS NOT NULL)
                AND (?5 IS NULL OR logged_on >= ?5)
              ORDER BY (meal = ?4) DESC, logged_on DESC, created_at DESC, rowid DESC
              LIMIT 1",
            rusqlite::params![source_kind, fdc_id, custom_food_id, meal, fallback_since],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, f64>(1)?,
                    r.get::<_, Option<f64>>(2)?,
                    r.get::<_, Option<f64>>(3)?,
                ))
            },
        )
        .map_err(|e| e.to_string())?;

    // The live name for one of the user's own foods. The group query has
    // already established the row is there and undeleted, so a missing one
    // here is a database that changed underneath us rather than an
    // ordinary case, and the plumbing breadcrumb is the honest answer.
    //
    // Whether it is measured by volume, or counted in pieces, is read live
    // too, for the reason the name is: the repeat logs the food as it
    // stands. A pack switched back to grams since its last helping cannot
    // take a volume or a count, so that helping is repeated by the mass it
    // was valued at instead — and a count is said with the piece's name as
    // it is now, because that is what the repeat will write.
    let (description, brand, by_volume, noun, dish) = match custom_food_id.as_deref() {
        Some(id) => conn
            .query_row(
                &format!(
                    "SELECT name, brand, serving_ml IS NOT NULL, piece_noun, {}
                       FROM custom_foods f WHERE id = ?1",
                    restaurant_dish("f"),
                ),
                [id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, bool>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, bool>(4)?,
                    ))
                },
            )
            .map_err(|e| format!("reading the name of a quick-add food: {e}"))?,
        None => (description, None, false, None, false),
    };
    let place = if dish { brand.clone() } else { None };
    let last_ml = last_ml.filter(|_| by_volume);
    let last_pieces = last_pieces.filter(|_| noun.is_some());

    let key = match (fdc_id, custom_food_id.as_deref()) {
        (Some(id), _) => format!("food:{id}"),
        (None, Some(id)) => format!("custom:{id}"),
        // Unreachable through the biconditionals on `log_entries`, which
        // make each source_kind name exactly one id. Answered rather than
        // panicked on, because a row with no identity is a row nothing can
        // open and dropping the whole list for it would be worse.
        (None, None) => return Ok(None),
    };

    Ok(Some(FrequentFood {
        source_kind,
        key,
        fdc_id,
        custom_food_id,
        recipe_id: None,
        cook_id: None,
        supplement_id: None,
        description,
        name: None,
        brand,
        last_grams,
        last_units: None,
        last_ml,
        last_pieces,
        last_amount_label: match (last_pieces, noun.as_deref(), last_ml) {
            (Some(n), Some(noun), _) => pieces_label(n, noun),
            (_, _, Some(v)) => ml_label(v),
            _ => grams_label(last_grams),
        },
        place,
        restaurant: dish,
    }))
}

/// The restaurant dishes this person has had lately, the most recent first —
/// the Food screen's "From restaurants", for having one again in a tap.
///
/// Not a habit list like [`frequent_foods_at`]: a dish ordered once is worth
/// offering the next time it is ordered, which is the whole point, so one day
/// is enough and recency is the order. Every sitting's, too, because a dish had
/// at lunch is as likely at dinner.
///
/// One row per dish and place. Each paste writes a food of its own, so the
/// same biryani from the same place pasted twice is two foods, and only the
/// one had most recently is offered. A biryani from somewhere else is a
/// different dish — a different portion, a different recipe, its own
/// estimate — and is offered on its own. The place is the food's `brand`.
pub fn recent_restaurant_dishes(
    conn: &Connection,
    since: &str,
    limit: u32,
) -> Result<Vec<FrequentFood>, String> {
    let (dish_of, stands_for) = estimated_dishes(conn)?;
    let sql = format!(
        "SELECT e.custom_food_id
           FROM log_entries e
           JOIN custom_foods f ON f.id = e.custom_food_id
          WHERE e.deleted_at IS NULL
            AND e.source_kind = 'custom'
            AND e.logged_on >= ?1
            AND f.deleted_at IS NULL
            AND {}
          ORDER BY e.logged_on DESC, e.created_at DESC, e.rowid DESC",
        restaurant_dish("f"),
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let ids = stmt
        .query_map([since], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for id in ids {
        if out.len() >= limit as usize {
            break;
        }
        let Some(key) = dish_of.get(&id) else { continue };
        if !seen.insert(key.clone()) {
            continue;
        }
        let Some(rep) = stands_for.get(key) else { continue };
        if let Some(row) = frequent_row(conn, "custom".into(), None, Some(rep.clone()), None, None)? {
            out.push(row);
        }
    }
    Ok(out)
}

/// The per-100 g AI/home-estimated dishes logged lately, most recent first and
/// one per dish name/place. Mirrors `recent_restaurant_dishes` for `HOME_ESTIMATE`
/// foods so saved dishes can be reused with bowls, plates, and ladles in two taps.
pub fn recent_home_dishes(
    conn: &Connection,
    since: &str,
    limit: u32,
) -> Result<Vec<FrequentFood>, String> {
    let (dish_of, stands_for) = estimated_dishes(conn)?;
    let sql = format!(
        "SELECT e.custom_food_id
           FROM log_entries e
           JOIN custom_foods f ON f.id = e.custom_food_id
          WHERE e.deleted_at IS NULL
            AND e.source_kind = 'custom'
            AND e.logged_on >= ?1
            AND f.deleted_at IS NULL
            AND {}
          ORDER BY e.logged_on DESC, e.created_at DESC, e.rowid DESC",
        home_estimate("f"),
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let ids = stmt
        .query_map([since], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for id in ids {
        if out.len() >= limit as usize {
            break;
        }
        let Some(key) = dish_of.get(&id) else { continue };
        if !seen.insert(key.clone()) {
            continue;
        }
        let Some(rep) = stands_for.get(key) else { continue };
        if let Some(row) = frequent_row(conn, "custom".into(), None, Some(rep.clone()), None, None)? {
            out.push(row);
        }
    }
    Ok(out)
}

/// Retag one entry, or clear a tag. Used from the day view, where a dish that
/// was logged in a hurry gets its origin added afterwards.
pub fn set_tags(conn: &Connection, id: &str, tags: &Tags) -> Result<(), String> {
    check_origin(tags.origin.as_deref())?;
    use rusqlite::OptionalExtension;
    // An origin the entry has by what it is stays, whatever is sent.
    let (kind, custom): (String, Option<String>) = conn
        .query_row(
            "SELECT source_kind, custom_food_id FROM log_entries
              WHERE id = ?1 AND deleted_at IS NULL",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or("that entry is not in the log")?;
    let origin = source_origin(conn, &kind, custom.as_deref())?.or(tags.origin.as_deref());
    let cuisine = if origin == Some("packaged") { None } else { opt_trim(tags.cuisine.as_ref()) };
    let cuisine_key = cuisine.as_deref().map(folded);
    let now = now_iso(conn)?;
    let n = conn
        .execute(
            "UPDATE log_entries
                SET origin = ?2, cuisine = ?3, cuisine_key = ?4, updated_at = ?5
              WHERE id = ?1 AND deleted_at IS NULL",
            rusqlite::params![id, origin, cuisine, cuisine_key, now],
        )
        .map_err(|e| e.to_string())?;
    if n == 0 {
        return Err("that entry is not in the log".into());
    }
    Ok(())
}

/// Insert when `id` is None, replace in place when it is Some — one entry point
/// for adding a supplement and for correcting a transcription. The nutrient
/// rows are replaced wholesale, so deleting a line here really deletes it.
pub fn save_supplement(
    conn: &mut Connection,
    id: Option<&str>,
    sup: &Supplement,
) -> Result<String, String> {
    if sup.name.trim().is_empty() {
        return Err("a supplement needs a name".into());
    }
    if sup.unit_noun.trim().is_empty() {
        return Err("say what one of these is called — a tablet, a capsule, a gummy".into());
    }
    if !(sup.serving_units.is_finite() && sup.serving_units > 0.0) {
        return Err(
            "a serving must be a positive number of units: the panel's figures are per serving"
                .into(),
        );
    }
    if let Some(d) = sup.default_units {
        if !(d.is_finite() && d > 0.0) {
            return Err("the usual dose must be a positive number of units".into());
        }
    }
    if !["us", "other"].contains(&sup.regime.as_str()) {
        return Err(format!("{} is not a labelling regime this app knows", sup.regime));
    }

    let mut seen: Vec<i64> = Vec::with_capacity(sup.nutrients.len());
    for n in &sup.nutrients {
        check_supplement_nutrient(n)?;
        if seen.contains(&n.nutrient_id) {
            return Err(format!(
                "nutrient {} is listed twice; a panel prints each line once",
                n.nutrient_id
            ));
        }
        seen.push(n.nutrient_id);
    }
    let mut named: Vec<String> = Vec::with_capacity(sup.actives.len());
    for a in &sup.actives {
        let key = a.name.trim().to_lowercase();
        if key.is_empty() {
            return Err("an ingredient line needs the name the pack prints".into());
        }
        match (a.label_amount, a.label_unit.as_deref()) {
            (None, None) => {}
            (Some(x), Some(u)) if x.is_finite() && x > 0.0 && ["g", "mg", "ug"].contains(&u) => {}
            _ => {
                return Err(format!(
                    "{} needs a positive amount in g, mg or mcg, or no amount at all",
                    a.name.trim()
                ))
            }
        }
        if named.contains(&key) {
            return Err(format!("{} is listed twice; a panel prints each line once", a.name.trim()));
        }
        named.push(key);
    }

    let name = sup.name.trim().to_string();
    let brand = opt_trim(sup.brand.as_ref());
    let unit_noun = sup.unit_noun.trim().to_string();
    let serving_label = opt_trim(sup.serving_label.as_ref());
    let other_ingredients = opt_trim(sup.other_ingredients.as_ref());
    let barcode = opt_trim(sup.barcode.as_ref());

    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let now = now_iso(&tx)?;
    let sid = match id {
        Some(existing) => {
            let n = tx
                .execute(
                    "UPDATE supplements
                       SET name = ?2, brand = ?3, unit_noun = ?4, serving_units = ?5,
                           serving_label = ?6, default_units = ?7, regime = ?8,
                           panel_complete = ?9, other_ingredients = ?10, barcode = ?11,
                           photo_panel = ?12, photo_ingredients = ?13, updated_at = ?14
                     WHERE id = ?1 AND deleted_at IS NULL",
                    rusqlite::params![
                        existing,
                        name,
                        brand,
                        unit_noun,
                        sup.serving_units,
                        serving_label,
                        sup.default_units,
                        sup.regime,
                        sup.panel_complete as i64,
                        other_ingredients,
                        barcode,
                        sup.photo_panel,
                        sup.photo_ingredients,
                        now
                    ],
                )
                .map_err(|e| e.to_string())?;
            if n == 0 {
                return Err(format!("supplement {existing} is not in your supplements"));
            }
            tx.execute(
                "DELETE FROM supplement_nutrients WHERE supplement_id = ?1",
                [existing],
            )
            .map_err(|e| e.to_string())?;
            tx.execute(
                "DELETE FROM supplement_actives WHERE supplement_id = ?1",
                [existing],
            )
            .map_err(|e| e.to_string())?;
            existing.to_string()
        }
        None => {
            let new = new_id(&tx)?;
            tx.execute(
                "INSERT INTO supplements
                   (id,name,brand,unit_noun,serving_units,serving_label,default_units,
                    regime,panel_complete,other_ingredients,barcode,photo_panel,
                    photo_ingredients,created_at,updated_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?14)",
                rusqlite::params![
                    new,
                    name,
                    brand,
                    unit_noun,
                    sup.serving_units,
                    serving_label,
                    sup.default_units,
                    sup.regime,
                    sup.panel_complete as i64,
                    other_ingredients,
                    barcode,
                    sup.photo_panel,
                    sup.photo_ingredients,
                    now
                ],
            )
            .map_err(|e| e.to_string())?;
            new
        }
    };

    for (i, n) in sup.nutrients.iter().enumerate() {
        let rid = new_id(&tx)?;
        tx.execute(
            "INSERT INTO supplement_nutrients
               (id,supplement_id,position,nutrient_id,label_amount,label_unit,label_form,
                kind,amount,upper,convert_note)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
            rusqlite::params![
                rid,
                sid,
                i as i64,
                n.nutrient_id,
                n.label_amount,
                n.label_unit,
                n.label_form,
                n.kind,
                n.amount,
                n.upper,
                n.convert_note
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    for (i, a) in sup.actives.iter().enumerate() {
        let rid = new_id(&tx)?;
        tx.execute(
            "INSERT INTO supplement_actives
               (id,supplement_id,position,name,label_amount,label_unit)
             VALUES (?1,?2,?3,?4,?5,?6)",
            rusqlite::params![rid, sid, i as i64, a.name.trim(), a.label_amount, a.label_unit],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(sid)
}

/// The kinds a `supplement_nutrients` row may carry, mirroring the table's
/// CHECK so a bad row is refused with a sentence rather than a constraint code.
const SUPPLEMENT_KINDS: [&str; 5] = [
    "measured",
    "label_zero",
    "below_loq",
    "trace",
    "not_converted",
];

fn check_supplement_nutrient(n: &SupplementNutrient) -> Result<(), String> {
    if !SUPPLEMENT_KINDS.contains(&n.kind.as_str()) {
        return Err(format!("{} is not a kind a panel line can be", n.kind));
    }
    if !(n.label_amount.is_finite() && n.label_amount >= 0.0) {
        return Err("a printed amount must be a number, zero or more".into());
    }
    match n.kind.as_str() {
        "measured" => {
            let Some(a) = n.amount else {
                return Err("a measured line needs an amount".into());
            };
            if !(a.is_finite() && a >= 0.0) {
                return Err("a measured amount must be a number, zero or more".into());
            }
            if n.upper.is_some() {
                return Err("a measured line is a point, not a bound".into());
            }
        }
        "not_converted" => {
            if n.amount.is_some() || n.upper.is_some() {
                return Err(
                    "a line this app could not convert carries no amount on its own basis".into(),
                );
            }
            if n.convert_note.is_none() {
                return Err("say why the figure could not be converted".into());
            }
        }
        _ => {
            let Some(u) = n.upper else {
                return Err("a bounded line needs its bound".into());
            };
            if !(u.is_finite() && u > 0.0) {
                return Err("a bound must be a positive number".into());
            }
            if n.amount.is_some() {
                return Err("a bounded line is an interval, not a point".into());
            }
        }
    }
    Ok(())
}

pub fn get_supplement(conn: &Connection, id: &str) -> Result<Supplement, String> {
    get_supplement_inner(conn, id, false)
}

/// Deliberately reads deleted supplements too: removing one today must not stop
/// a day that already took it from opening.
pub fn get_supplement_for_history(conn: &Connection, id: &str) -> Result<Supplement, String> {
    get_supplement_inner(conn, id, true)
}

fn get_supplement_inner(
    conn: &Connection,
    id: &str,
    include_deleted: bool,
) -> Result<Supplement, String> {
    let sql = if include_deleted {
        "SELECT name,brand,unit_noun,serving_units,serving_label,default_units,regime,
                panel_complete,other_ingredients,barcode,photo_panel,photo_ingredients
         FROM supplements WHERE id = ?1"
    } else {
        "SELECT name,brand,unit_noun,serving_units,serving_label,default_units,regime,
                panel_complete,other_ingredients,barcode,photo_panel,photo_ingredients
         FROM supplements WHERE id = ?1 AND deleted_at IS NULL"
    };
    let mut sup = conn
        .query_row(sql, [id], |r| {
            Ok(Supplement {
                id: id.to_string(),
                name: r.get(0)?,
                brand: r.get(1)?,
                unit_noun: r.get(2)?,
                serving_units: r.get(3)?,
                serving_label: r.get(4)?,
                default_units: r.get(5)?,
                regime: r.get(6)?,
                panel_complete: r.get::<_, i64>(7)? != 0,
                other_ingredients: r.get(8)?,
                barcode: r.get(9)?,
                photo_panel: r.get(10)?,
                photo_ingredients: r.get(11)?,
                nutrients: Vec::new(),
                actives: Vec::new(),
            })
        })
        .map_err(|e| format!("supplement {id}: {e}"))?;

    let mut stmt = conn
        .prepare(
            "SELECT nutrient_id,position,label_amount,label_unit,label_form,
                    kind,amount,upper,convert_note
             FROM supplement_nutrients WHERE supplement_id = ?1 ORDER BY position",
        )
        .map_err(|e| e.to_string())?;
    sup.nutrients = stmt
        .query_map([id], |r| {
            Ok(SupplementNutrient {
                nutrient_id: r.get(0)?,
                position: r.get(1)?,
                label_amount: r.get(2)?,
                label_unit: r.get(3)?,
                label_form: r.get(4)?,
                kind: r.get(5)?,
                amount: r.get(6)?,
                upper: r.get(7)?,
                convert_note: r.get(8)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    let mut stmt = conn
        .prepare(
            "SELECT name,label_amount,label_unit
             FROM supplement_actives WHERE supplement_id = ?1 ORDER BY position",
        )
        .map_err(|e| e.to_string())?;
    sup.actives = stmt
        .query_map([id], |r| {
            Ok(SupplementActive {
                name: r.get(0)?,
                label_amount: r.get(1)?,
                label_unit: r.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(sup)
}

pub fn list_supplements(conn: &Connection) -> Result<Vec<Supplement>, String> {
    let mut stmt = conn
        .prepare("SELECT id FROM supplements WHERE deleted_at IS NULL ORDER BY name")
        .map_err(|e| e.to_string())?;
    let ids = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    ids.iter().map(|i| get_supplement(conn, i)).collect()
}

/// Soft delete. Days that already took this supplement keep the values they
/// were logged with, and its rows stay readable through
/// `get_supplement_for_history`.
pub fn delete_supplement(conn: &Connection, id: &str) -> Result<(), String> {
    let now = now_iso(conn)?;
    let n = conn
        .execute(
            "UPDATE supplements SET deleted_at = ?2, updated_at = ?2
             WHERE id = ?1 AND deleted_at IS NULL",
            rusqlite::params![id, now],
        )
        .map_err(|e| e.to_string())?;
    if n == 0 {
        return Err(format!("supplement {id} is not in your supplements"));
    }
    Ok(())
}

/// Who the targets are for. Every field optional; see the table comment.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Profile {
    pub sex: Option<String>,
    pub birth_year: Option<i64>,
    pub height_cm: Option<f64>,
    pub weight_kg: Option<f64>,
    pub activity: Option<String>,
    pub life_stage: String,
    /// The user's own energy figure. `None` means "estimate it from the body".
    pub energy_kcal: Option<f64>,
    /// Flag non-vegetarian ingredients when a pack is read. Eggs count as vegetarian.
    #[serde(default)]
    pub vegetarian_only: bool,
}

/// One target the user set for themselves.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NutrientTarget {
    pub nutrient_id: i64,
    pub amount: f64,
    pub note: Option<String>,
}

const ACTIVITIES: [&str; 5] = [
    "sedentary",
    "light",
    "moderate",
    "very_active",
    "extra_active",
];
const LIFE_STAGES: [&str; 3] = ["standard", "pregnant", "lactating"];

/// The profile, or an all-empty one when none has been saved.
///
/// Never `None`: "no profile yet" and "a profile with nothing filled in" mean
/// the same thing to every caller — the tables cannot place this person — and
/// making them one shape keeps that from being decided twice.
pub fn get_profile(conn: &Connection) -> Result<Profile, String> {
    let found = conn
        .query_row(
            "SELECT sex, birth_year, height_cm, weight_kg, activity, life_stage, energy_kcal,
                    vegetarian_only
             FROM profile WHERE id = 1",
            [],
            |r| {
                Ok(Profile {
                    sex: r.get(0)?,
                    birth_year: r.get(1)?,
                    height_cm: r.get(2)?,
                    weight_kg: r.get(3)?,
                    activity: r.get(4)?,
                    life_stage: r.get(5)?,
                    energy_kcal: r.get(6)?,
                    vegetarian_only: r.get(7)?,
                })
            },
        )
        .ok();
    Ok(found.unwrap_or(Profile {
        life_stage: "standard".into(),
        ..Default::default()
    }))
}

/// Replace the profile wholesale.
///
/// Every field is sent every time, so clearing one really clears it. A partial
/// update would make "leave my height alone" and "I no longer want to say how
/// tall I am" indistinguishable, and the second has to stay expressible — it is
/// what turns the energy estimate back off.
pub fn save_profile(conn: &Connection, p: &Profile) -> Result<(), String> {
    if let Some(sex) = p.sex.as_deref() {
        if !["female", "male"].contains(&sex) {
            return Err(format!("{sex} is not one of the two columns the tables have"));
        }
    }
    if let Some(a) = p.activity.as_deref() {
        if !ACTIVITIES.contains(&a) {
            return Err(format!("{a} is not an activity level this app knows"));
        }
    }
    if !LIFE_STAGES.contains(&p.life_stage.as_str()) {
        return Err(format!("{} is not a life stage this app knows", p.life_stage));
    }
    if let Some(y) = p.birth_year {
        if !(1900..=2200).contains(&y) {
            return Err("that birth year is not a year someone was born in".into());
        }
    }
    for (label, v) in [
        ("height", p.height_cm),
        ("weight", p.weight_kg),
        ("energy target", p.energy_kcal),
    ] {
        if let Some(v) = v {
            if !(v.is_finite() && v > 0.0) {
                return Err(format!("{label} must be a positive number, or left blank"));
            }
        }
    }

    let now = now_iso(conn)?;
    conn.execute(
        "INSERT INTO profile
           (id, sex, birth_year, height_cm, weight_kg, activity, life_stage, energy_kcal,
            vegetarian_only, updated_at)
         VALUES (1,?1,?2,?3,?4,?5,?6,?7,?8,?9)
         ON CONFLICT(id) DO UPDATE SET
           sex = ?1, birth_year = ?2, height_cm = ?3, weight_kg = ?4,
           activity = ?5, life_stage = ?6, energy_kcal = ?7, vegetarian_only = ?8,
           updated_at = ?9",
        rusqlite::params![
            p.sex,
            p.birth_year,
            p.height_cm,
            p.weight_kg,
            p.activity,
            p.life_stage,
            p.energy_kcal,
            p.vegetarian_only,
            now
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn list_targets(conn: &Connection) -> Result<Vec<NutrientTarget>, String> {
    let mut stmt = conn
        .prepare("SELECT nutrient_id, amount, note FROM nutrient_targets ORDER BY nutrient_id")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(NutrientTarget {
                nutrient_id: r.get(0)?,
                amount: r.get(1)?,
                note: r.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

/// Set one target, or clear it by passing `None` for the amount.
///
/// Clearing is a return to whichever published figure applies, not a deletion:
/// the nutrient keeps a target, it just stops being this one.
pub fn set_target(
    conn: &Connection,
    nutrient_id: i64,
    amount: Option<f64>,
    note: Option<&str>,
) -> Result<(), String> {
    let Some(amount) = amount else {
        conn.execute(
            "DELETE FROM nutrient_targets WHERE nutrient_id = ?1",
            [nutrient_id],
        )
        .map_err(|e| e.to_string())?;
        return Ok(());
    };
    if !(amount.is_finite() && amount > 0.0) {
        return Err("a target must be a positive number".into());
    }
    let now = now_iso(conn)?;
    conn.execute(
        "INSERT INTO nutrient_targets (nutrient_id, amount, note, created_at, updated_at)
         VALUES (?1,?2,?3,?4,?4)
         ON CONFLICT(nutrient_id) DO UPDATE SET amount = ?2, note = ?3, updated_at = ?4",
        rusqlite::params![nutrient_id, amount, note, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub(crate) fn new_id(conn: &Connection) -> Result<String, String> {
    conn.query_row(
        "SELECT lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||
                substr(hex(randomblob(2)),2)||'-'||
                substr('89ab',abs(random())%4+1,1)||substr(hex(randomblob(2)),2)||'-'||
                hex(randomblob(6)))",
        [],
        |r| r.get(0),
    )
    .map_err(|e| e.to_string())
}

/// What to call this device on the pairing screen until the user says otherwise.
///
/// The platform, not the hostname. A hostname is a fact about a network — often
/// a serial number, sometimes the previous owner's name — and the household
/// screen is a list of things in a house. "Mac" and "Phone" are wrong often
/// enough to be edited, which is the point: an obviously provisional name gets
/// corrected, while a plausible wrong one gets kept.
fn default_device_name() -> &'static str {
    if cfg!(target_os = "android") {
        "Phone"
    } else if cfg!(target_os = "macos") {
        "Mac"
    } else {
        "This device"
    }
}

/// This device, as the rest of the household sees it.
#[derive(Debug, Clone, Serialize)]
pub struct ThisDevice {
    pub device_id: String,
    pub name: String,
}

/// Another device in the household.
#[derive(Debug, Clone, Serialize)]
pub struct Peer {
    pub device_id: String,
    pub name: String,
    pub paired_at: String,
    /// `None` for a device paired but never yet synced with — which is a
    /// different state from a long-ago instant, and the screen says which.
    pub last_seen_at: Option<String>,
}

/// How one attempt to sync with one device went.
#[derive(Debug, Clone, Serialize)]
pub struct SyncOutcome {
    pub at: String,
    pub peer_name: String,
    pub ok: bool,
    pub detail: String,
}

/// How much of this device's kitchen the household would see.
///
/// Real counts of the user's own rows, not a list of feature names. The claim
/// "your recipes are shared" is a promise; "12 recipes" is this kitchen, and
/// the difference is what makes the boundary checkable rather than asserted.
///
/// There is deliberately no counterpart for the private side. What was eaten,
/// the profile and the targets are not counted anywhere in this struct,
/// because counting them here would be the first step towards publishing them.
#[derive(Debug, Clone, Serialize)]
pub struct SharedCounts {
    pub pots: i64,
    pub recipes: i64,
    pub foods: i64,
    pub supplements: i64,
    pub vessels_and_bottles: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct HouseholdView {
    pub device: ThisDevice,
    pub peers: Vec<Peer>,
    pub last: Vec<SyncOutcome>,
    pub queued: i64,
    pub shared: SharedCounts,
}

/// Count what is live in each shared table.
///
/// Open pots only — a pot marked finished has left the Available list and is
/// not food anyone can take, so counting it would overstate the fridge.
/// Everything else counts what has not been deleted.
pub fn shared_counts(conn: &Connection) -> Result<SharedCounts, String> {
    let one = |sql: &str| -> Result<i64, String> {
        conn.query_row(sql, [], |r| r.get(0)).map_err(|e| e.to_string())
    };
    Ok(SharedCounts {
        pots: one(
            "SELECT COUNT(*) FROM cooks WHERE deleted_at IS NULL AND finished_at IS NULL",
        )?,
        recipes: one("SELECT COUNT(*) FROM recipes WHERE deleted_at IS NULL")?,
        foods: one("SELECT COUNT(*) FROM custom_foods WHERE deleted_at IS NULL")?,
        supplements: one("SELECT COUNT(*) FROM supplements WHERE deleted_at IS NULL")?,
        vessels_and_bottles: one(
            "SELECT (SELECT COUNT(*) FROM vessels WHERE deleted_at IS NULL)
                  + (SELECT COUNT(*) FROM bottles WHERE deleted_at IS NULL)",
        )?,
    })
}

pub fn this_device(conn: &Connection) -> Result<ThisDevice, String> {
    conn.query_row(
        "SELECT device_id, name FROM this_device WHERE id = 1",
        [],
        |r| Ok(ThisDevice { device_id: r.get(0)?, name: r.get(1)? }),
    )
    .map_err(|e| format!("this device has no identity yet: {e}"))
}

pub fn rename_device(conn: &Connection, name: &str) -> Result<(), String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("give this device a name the rest of the house will recognise".into());
    }
    let n = conn
        .execute("UPDATE this_device SET name = ?1 WHERE id = 1", [name])
        .map_err(|e| e.to_string())?;
    if n == 0 {
        return Err("this device has no identity to rename".into());
    }
    Ok(())
}

pub fn list_peers(conn: &Connection) -> Result<Vec<Peer>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT device_id, name, paired_at, last_synced_at FROM peers
              WHERE deleted_at IS NULL ORDER BY paired_at",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(Peer {
                device_id: r.get(0)?,
                name: r.get(1)?,
                paired_at: r.get(2)?,
                last_seen_at: r.get(3)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

/// Unpair a device. Soft, like every other deletion here.
///
/// Local only, and the screen says so: it stops this device syncing with that
/// one and cannot reach back into the copy that device already holds. Soft
/// rather than hard because a device that comes back has to be recognised as
/// the same one that was removed rather than re-admitted as a stranger.
pub fn unpair(conn: &Connection, device_id: &str) -> Result<(), String> {
    let now = now_iso(conn)?;
    conn.execute(
        "UPDATE peers SET deleted_at = ?2 WHERE device_id = ?1 AND deleted_at IS NULL",
        rusqlite::params![device_id, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// How many shared rows have not yet reached every paired device.
///
/// Zero when there is nobody to send to — not the size of the feed. A count of
/// everything in the kitchen, shown as "waiting to go out" on a device paired
/// with nothing, would report a backlog that does not exist.
///
/// `acked_through` and not `applied_through`, and the difference is the whole
/// point of there being two columns. `applied_through` counts the PEER'S feed
/// in the PEER'S numbering; `row_version.seq` counts ours in ours. Comparing
/// them was arithmetic on two unrelated counters — it happened to read zero
/// only because nothing could yet write a non-zero `applied_through`, and it
/// would have printed nonsense on the Household screen the day the transport
/// landed.
pub fn queued_for_peers(conn: &Connection) -> Result<i64, String> {
    conn.query_row(
        "SELECT CASE
                  WHEN NOT EXISTS (SELECT 1 FROM peers WHERE deleted_at IS NULL) THEN 0
                  ELSE (SELECT COUNT(*) FROM row_version
                         WHERE seq > (SELECT MIN(acked_through) FROM peers
                                       WHERE deleted_at IS NULL))
                END",
        [],
        |r| r.get(0),
    )
    .map_err(|e| e.to_string())
}

pub fn household(conn: &Connection) -> Result<HouseholdView, String> {
    Ok(HouseholdView {
        device: this_device(conn)?,
        peers: list_peers(conn)?,
        // How the last run went is a fact about THIS SESSION rather than about
        // the kitchen, so it lives in memory beside the pairing state and is
        // laid on top of this view by the command. Persisting it would put a
        // green tick from Tuesday over a fridge that has been wrong since
        // Wednesday. An empty list renders as no card at all, which is the
        // honest answer before anything has been attempted.
        last: Vec::new(),
        queued: queued_for_peers(conn)?,
        shared: shared_counts(conn)?,
    })
}

/// Give this installation an identity if it has none yet.
///
/// Returns whether one was minted, which the v13 migration uses as its guard:
/// there is no new column on any existing table to test for, so "has this
/// device been introduced to itself" is the structural question that stands in
/// for one.
///
/// Separate from `migrate` because the inline tests build a database from
/// `SCHEMA` alone and never call `open`. Without an identity every trigger
/// writes a NULL `device_id` and every cook-sourced helping fails its NOT NULL
/// — so this is not a test convenience, it is the same bootstrap both paths
/// genuinely need.
pub fn ensure_device_identity(conn: &Connection) -> Result<bool, String> {
    let known: bool = conn
        .query_row("SELECT EXISTS (SELECT 1 FROM this_device)", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if known {
        return Ok(false);
    }
    let id = new_id(conn)?;
    let now = now_iso(conn)?;
    conn.execute(
        "INSERT INTO this_device (id, device_id, name, created_at) VALUES (1, ?1, ?2, ?3)",
        rusqlite::params![id, default_device_name(), now],
    )
    .map_err(|e| format!("minting device identity: {e}"))?;
    Ok(true)
}

/// This device's own id, minted once by the v13 migration and never rewritten.
pub fn device_id(conn: &Connection) -> Result<String, String> {
    conn.query_row("SELECT device_id FROM this_device WHERE id = 1", [], |r| r.get(0))
        .map_err(|e| format!("this device has no identity yet: {e}"))
}

pub fn now_iso(conn: &Connection) -> Result<String, String> {
    conn.query_row("SELECT strftime('%Y-%m-%dT%H:%M:%SZ','now')", [], |r| {
        r.get(0)
    })
    .map_err(|e| e.to_string())
}

/// Today's date on the machine's own clock.
///
/// `localtime`, not UTC. West of UTC an evening's cooking is already tomorrow
/// in UTC, and a pot made at dinner would be filed under the wrong day.
pub fn today_iso(conn: &Connection) -> Result<String, String> {
    conn.query_row("SELECT date('now','localtime')", [], |r| r.get(0))
        .map_err(|e| e.to_string())
}

/// The date that many days before today, on the machine's own clock.
///
/// `localtime` and SQLite's own clock for the reason [`today_iso`] gives, and
/// the reason is sharper here than it looks. A window computed from a Rust
/// clock crate and compared against `logged_on`, which SQLite wrote in local
/// time, would be off by a day for anyone west of UTC through most of an
/// evening — so the quick-add list would quietly forget a food on the wrong
/// day, and the test suite would be measuring a different window from the app.
pub fn days_ago_iso(conn: &Connection, days: u32) -> Result<String, String> {
    conn.query_row(
        "SELECT date('now','localtime',?1)",
        [format!("-{days} days")],
        |r| r.get(0),
    )
    .map_err(|e| format!("reading the date {days} days ago: {e}"))
}

/// A date so many days either side of another.
///
/// Asked of SQLite rather than worked out in Rust, for the same reason
/// [`today_iso`] and [`now_iso`] are: every other date in this database was
/// produced by this calendar, and a period whose start came from a different one
/// would quietly select a different set of days across a daylight-saving
/// boundary. `days` is negative to go backwards.
///
/// Compiled everywhere so the tests below run on the Mac, and used only by the
/// Android widget snapshots, hence the `allow`.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub fn shift_iso(conn: &Connection, iso: &str, days: i64) -> Result<String, String> {
    conn.query_row(
        "SELECT date(?1, ?2 || ' days')",
        rusqlite::params![iso, days],
        |r| r.get(0),
    )
    .map_err(|e| format!("shifting {iso} by {days} days: {e}"))
}

/// The wall-clock moment, as `YYYY-MM-DD HH:MM` on the machine's own clock.
///
/// Separate from [`now_iso`], which is the UTC stamp every stored row carries.
/// This one exists to be READ by a person off a home screen, so it is local and
/// it stops at the minute — a widget saying which second it was written is
/// precision nobody asked for.
///
/// Compiled everywhere so the tests below run on the Mac, and used only by the
/// Android widget snapshots, hence the `allow`.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub fn local_stamp(conn: &Connection) -> Result<String, String> {
    conn.query_row("SELECT strftime('%Y-%m-%d %H:%M','now','localtime')", [], |r| {
        r.get(0)
    })
    .map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// Frozen history
// ---------------------------------------------------------------------------

/// How much of a component was eaten, in the only two units a contribution can
/// have. Keeping them apart in the type is what stops a tablet count from being
/// added to a mass: grams and doses are not commensurable, and the day's
/// coverage figure is a fraction of mass.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum SnapQuantity {
    Grams(f64),
    Servings(f64),
}

/// Whether a snapshot was taken when the entry was written, or reconstructed
/// afterwards.
///
/// The distinction is worth carrying because only one of them is a record of
/// what was actually believed at the time. A backfilled snapshot froze whatever
/// the app could still work out later, which for an entry logged before this
/// feature existed is the best available answer and not the true one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SnapBasis {
    Logged,
    Backfilled,
    /// The user changed these values on purpose, after the fact.
    Corrected,
}

impl SnapBasis {
    fn as_str(self) -> &'static str {
        match self {
            SnapBasis::Logged => "logged",
            SnapBasis::Backfilled => "backfilled",
            SnapBasis::Corrected => "corrected",
        }
    }

    fn parse(s: &str) -> Self {
        // An unrecognised value is treated as backfilled rather than logged.
        // Overstating how well a past day is known is the error that matters.
        match s {
            "logged" => SnapBasis::Logged,
            "corrected" => SnapBasis::Corrected,
            _ => SnapBasis::Backfilled,
        }
    }
}

/// A recipe entry's identity, frozen. The recipe row it came from may since
/// have been renamed, re-portioned or deleted.
#[derive(Debug, Clone, PartialEq)]
pub struct SnapRecipe {
    pub name: String,
    pub yield_g: f64,
    /// Only ever present on an entry logged while the recipe carried a count.
    /// Kept so a past day still reads the way it did when it was written, and
    /// never backfilled: an entry frozen without one was never told a number.
    pub servings: Option<f64>,
    /// For a portion of a pot, whether `yield_g` was the pot weighed or the
    /// recipe's expected yield standing in for a weighing nobody made. Frozen
    /// beside the yield it describes, so weighing the pot later cannot change
    /// how an earlier portion reads. `None` for a recipe, which has no pot,
    /// and for a portion frozen before this was kept whose pot the v20
    /// migration could not match back up.
    pub yield_weighed: Option<bool>,
}

/// One frozen contribution: what it was, how much of it, and what it contained.
#[derive(Debug, Clone, PartialEq)]
pub struct SnapComponent {
    pub description: String,
    pub fdc_id: Option<i64>,
    pub quantity: SnapQuantity,
    pub has_data: bool,
    /// Per 100 g for a weighed component, per label serving for a dose — the
    /// same bases the live resolution produces. [`NutrientValue::Absent`] is
    /// never included: absence is stored as the absence of a row.
    pub values: Vec<(i64, NutrientValue)>,
}

/// Everything a day needs about one entry, without consulting any other table.
#[derive(Debug, Clone, PartialEq)]
pub struct Snapshot {
    pub basis: SnapBasis,
    /// When this entry was first valued. Unchanged by a later correction.
    pub frozen_at: String,
    /// When the user last corrected it, if they ever did.
    pub corrected_at: Option<String>,
    pub recipe: Option<SnapRecipe>,
    pub components: Vec<SnapComponent>,
}

/// Write one entry's frozen contribution. The caller supplies the connection so
/// this can join a transaction that also inserts the entry itself — a row with
/// no snapshot would be read as a day with a hole in it.
pub(crate) fn write_snapshot(conn: &Connection, entry_id: &str, snap: &Snapshot) -> Result<(), String> {
    conn.execute(
        "INSERT OR REPLACE INTO entry_snapshots
           (entry_id, frozen_at, basis, corrected_at,
            recipe_name, recipe_yield_g, recipe_servings, recipe_yield_weighed)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        rusqlite::params![
            entry_id,
            snap.frozen_at,
            snap.basis.as_str(),
            snap.corrected_at,
            snap.recipe.as_ref().map(|r| r.name.as_str()),
            snap.recipe.as_ref().map(|r| r.yield_g),
            snap.recipe.as_ref().and_then(|r| r.servings),
            snap.recipe.as_ref().and_then(|r| r.yield_weighed).map(i64::from),
        ],
    )
    .map_err(|e| format!("freezing entry {entry_id}: {e}"))?;

    // REPLACE above does not cascade to children on its own in every SQLite
    // configuration, so the old rows are cleared explicitly. Re-freezing is
    // otherwise the one way a snapshot could silently accumulate duplicates.
    conn.execute(
        "DELETE FROM entry_components WHERE entry_id = ?1",
        [entry_id],
    )
    .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM entry_nutrients WHERE entry_id = ?1", [entry_id])
        .map_err(|e| e.to_string())?;

    for (ordinal, c) in snap.components.iter().enumerate() {
        let (grams, servings) = match c.quantity {
            SnapQuantity::Grams(g) => {
                if !(g.is_finite() && g > 0.0) {
                    return Err(format!(
                        "entry {entry_id} component {ordinal} has no usable weight"
                    ));
                }
                (Some(g), None)
            }
            SnapQuantity::Servings(u) => {
                if !(u.is_finite() && u > 0.0) {
                    return Err(format!(
                        "entry {entry_id} component {ordinal} has no usable dose"
                    ));
                }
                (None, Some(u))
            }
        };
        conn.execute(
            "INSERT INTO entry_components
               (entry_id, ordinal, description, fdc_id, grams, servings, has_data)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![
                entry_id,
                ordinal as i64,
                c.description,
                c.fdc_id,
                grams,
                servings,
                if c.has_data { 1 } else { 0 },
            ],
        )
        .map_err(|e| format!("freezing entry {entry_id} component {ordinal}: {e}"))?;

        let mut stmt = conn
            .prepare_cached(
                "INSERT INTO entry_nutrients
                   (entry_id, ordinal, nutrient_id, value_kind, amount, upper_bound)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            )
            .map_err(|e| e.to_string())?;
        for (nutrient_id, value) in &c.values {
            // `Absent` yields None and is skipped, so the stored shape matches
            // food_nutrients: a nutrient nothing knew about has no row.
            let Some((kind, amount, upper)) = value.to_db() else {
                continue;
            };
            stmt.execute(rusqlite::params![
                entry_id,
                ordinal as i64,
                nutrient_id,
                kind,
                amount,
                upper
            ])
            .map_err(|e| format!("freezing entry {entry_id} nutrient {nutrient_id}: {e}"))?;
        }
    }
    Ok(())
}

/// Add an entry and freeze what it contributed, both or neither.
///
/// The snapshot is resolved by the caller, because working out what an entry
/// contains needs the reference database and this module deliberately has no
/// connection to it.
#[allow(clippy::too_many_arguments)]
pub fn add_with_snapshot(
    conn: &mut Connection,
    logged_on: &str,
    meal: Option<&str>,
    source: Source<'_>,
    description: &str,
    quantity: Quantity,
    tare: Option<&Tare>,
    tags: &Tags,
    snap: &Snapshot,
) -> Result<String, String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let id = add(&tx, logged_on, meal, source, description, quantity, tare, tags)?;
    write_snapshot(&tx, &id, snap)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(id)
}

/// Log water from a bottle with no scale reading, and freeze it: a whole
/// bottle, or a share of one judged by eye.
///
/// `add_with_snapshot` for water with one difference: the entry carries
/// `note` — [`WHOLE_BOTTLE_NOTE`] or [`PART_BOTTLE_NOTE`] — in `tare_note` and
/// nothing in `gross_g` or `tare_g`.
/// `add` has no way to write a note without a reading — a `Tare` IS a
/// reading — and widening it would put a "note but no scale" case in front
/// of every caller that weighs food. So the note is set here, inside the same
/// transaction as the insert and the snapshot: the entry is never visible
/// without it. The schema allows this shape and always has: the checks on
/// `gross_g` and `tare_g` tie those two to each other, never to the note.
pub fn add_unweighed_bottle(
    conn: &mut Connection,
    logged_on: &str,
    bottle_id: &str,
    description: &str,
    grams: f64,
    note: &str,
    snap: &Snapshot,
) -> Result<String, String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let id = add(
        &tx,
        logged_on,
        None,
        Source::Water(bottle_id),
        description,
        Quantity::Grams(grams),
        None,
        &Tags::default(),
    )?;
    tx.execute(
        "UPDATE log_entries SET tare_note = ?2 WHERE id = ?1",
        rusqlite::params![id, note],
    )
    .map_err(|e| e.to_string())?;
    write_snapshot(&tx, &id, snap)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(id)
}

/// Freeze an entry that already exists — the backfill path, and the repair path
/// if an entry is ever found without a snapshot.
pub fn freeze_entry(
    conn: &mut Connection,
    entry_id: &str,
    snap: &Snapshot,
) -> Result<(), String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    write_snapshot(&tx, entry_id, snap)?;
    tx.commit().map_err(|e| e.to_string())
}

/// Every frozen entry for one day, keyed by entry id.
///
/// Read in three statements rather than three per entry: a day with a dozen
/// entries and a fifteen-ingredient curry would otherwise issue hundreds.
pub fn day_snapshots(conn: &Connection, logged_on: &str) -> Result<HashMap<String, Snapshot>, String> {
    let mut out: HashMap<String, Snapshot> = HashMap::new();

    let mut stmt = conn
        .prepare(
            "SELECT s.entry_id, s.frozen_at, s.basis, s.corrected_at,
                    s.recipe_name, s.recipe_yield_g, s.recipe_servings,
                    s.recipe_yield_weighed
             FROM entry_snapshots s
             JOIN log_entries e ON e.id = s.entry_id
             WHERE e.logged_on = ?1 AND e.deleted_at IS NULL",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([logged_on], |r| {
            let id: String = r.get(0)?;
            let frozen_at: String = r.get(1)?;
            let basis: String = r.get(2)?;
            let corrected_at: Option<String> = r.get(3)?;
            let name: Option<String> = r.get(4)?;
            let yield_g: Option<f64> = r.get(5)?;
            let servings: Option<f64> = r.get(6)?;
            let weighed: Option<i64> = r.get(7)?;
            Ok((id, frozen_at, basis, corrected_at, name, yield_g, servings, weighed))
        })
        .map_err(|e| e.to_string())?;
    for row in rows {
        let (id, frozen_at, basis, corrected_at, name, yield_g, servings, weighed) =
            row.map_err(|e| e.to_string())?;
        // Name and yield are what make this a recipe entry, and they are
        // written together or not at all; requiring both means a half-written
        // row degrades to "not a recipe" rather than to a division by a missing
        // yield. `servings` is deliberately NOT part of that test — since v9 a
        // recipe need not carry one, so demanding it here would have made every
        // entry logged afterwards read as an ordinary food and lose its
        // breakdown heading.
        let recipe = match (name, yield_g) {
            (Some(name), Some(yield_g)) => Some(SnapRecipe {
                name,
                yield_g,
                servings,
                yield_weighed: weighed.map(|w| w != 0),
            }),
            _ => None,
        };
        out.insert(
            id,
            Snapshot {
                basis: SnapBasis::parse(&basis),
                frozen_at,
                corrected_at,
                recipe,
                components: Vec::new(),
            },
        );
    }
    if out.is_empty() {
        return Ok(out);
    }

    // Components arrive in ordinal order, so pushing preserves display order.
    let mut stmt = conn
        .prepare(
            "SELECT c.entry_id, c.ordinal, c.description, c.fdc_id,
                    c.grams, c.servings, c.has_data
             FROM entry_components c
             JOIN log_entries e ON e.id = c.entry_id
             WHERE e.logged_on = ?1 AND e.deleted_at IS NULL
             ORDER BY c.entry_id, c.ordinal",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([logged_on], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<i64>>(3)?,
                r.get::<_, Option<f64>>(4)?,
                r.get::<_, Option<f64>>(5)?,
                r.get::<_, i64>(6)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    // Ordinal -> position in the component vector, per entry, so the nutrient
    // pass below can find its component without a linear search.
    let mut slot: HashMap<(String, i64), usize> = HashMap::new();
    for row in rows {
        let (id, ordinal, description, fdc_id, grams, servings, has_data) =
            row.map_err(|e| e.to_string())?;
        let Some(snap) = out.get_mut(&id) else {
            continue;
        };
        let quantity = match (grams, servings) {
            (Some(g), None) => SnapQuantity::Grams(g),
            (None, Some(u)) => SnapQuantity::Servings(u),
            // The table's CHECK forbids this. Reaching it means the file was
            // edited outside the app, and guessing a unit would put a tablet
            // count into a mass total.
            _ => {
                return Err(format!(
                    "frozen entry {id} component {ordinal} records neither a weight nor a dose"
                ))
            }
        };
        slot.insert((id.clone(), ordinal), snap.components.len());
        snap.components.push(SnapComponent {
            description,
            fdc_id,
            quantity,
            has_data: has_data != 0,
            values: Vec::new(),
        });
    }

    let mut stmt = conn
        .prepare(
            "SELECT n.entry_id, n.ordinal, n.nutrient_id, n.value_kind, n.amount, n.upper_bound
             FROM entry_nutrients n
             JOIN log_entries e ON e.id = n.entry_id
             WHERE e.logged_on = ?1 AND e.deleted_at IS NULL",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([logged_on], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Option<f64>>(4)?,
                r.get::<_, Option<f64>>(5)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    for row in rows {
        let (id, ordinal, nutrient_id, kind, amount, upper) = row.map_err(|e| e.to_string())?;
        let Some(&pos) = slot.get(&(id.clone(), ordinal)) else {
            continue;
        };
        if let Some(snap) = out.get_mut(&id) {
            snap.components[pos]
                .values
                .push((nutrient_id, NutrientValue::from_db(&kind, amount, upper)));
        }
    }

    Ok(out)
}

/// Live entries that carry no frozen snapshot, oldest first.
///
/// Non-empty only for entries logged before freezing existed, or written by a
/// build that failed to freeze one. Either way the fix is the same, so this
/// makes no distinction between them.
pub fn entries_missing_snapshots(conn: &Connection) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT e.id FROM log_entries e
             LEFT JOIN entry_snapshots s ON s.entry_id = e.id
             WHERE e.deleted_at IS NULL AND s.entry_id IS NULL
             ORDER BY e.logged_on, e.created_at",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

/// One entry by id, whether or not it is still live. Backfill needs a row it
/// can resolve, and a soft-deleted entry is still part of a past day's history.
pub fn entry_by_id(conn: &Connection, id: &str) -> Result<LogEntry, String> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT e.id, e.logged_on, e.meal, e.source_kind, e.fdc_id, e.recipe_id, e.custom_food_id,
                    e.description, e.grams, e.gross_g, e.tare_g, e.tare_note,
                    e.supplement_id, e.units, e.origin, e.cuisine, e.bottle_id, e.cook_id,
                    e.ml, e.pieces, e.piece_noun, {}, {}
             FROM log_entries e LEFT JOIN custom_foods cf ON cf.id = e.custom_food_id
             WHERE e.id = ?1",
            custom_origin_columns(),
            nominal_weight("cf"),
        ))
        .map_err(|e| e.to_string())?;
    stmt.query_row([id], |r| {
        Ok(LogEntry {
            id: r.get(0)?,
            // This read serves the backfill and corrections, which work in the
            // mass the entry was logged in. The volume is a presentation of
            // that mass and is filled in where a day is drawn.
            water: None,
            logged_on: r.get(1)?,
            meal: r.get(2)?,
            source_kind: r.get(3)?,
            fdc_id: r.get(4)?,
            recipe_id: r.get(5)?,
            custom_food_id: r.get(6)?,
            description: r.get(7)?,
            name: None,
            grams: r.get(8)?,
            nominal_g: r.get(23)?,
            gross_g: r.get(9)?,
            tare_g: r.get(10)?,
            tare_note: r.get(11)?,
            supplement_id: r.get(12)?,
            units: r.get(13)?,
            ml: r.get(18)?,
            pieces: r.get(19)?,
            piece_noun: r.get(20)?,
            origin: r.get(14)?,
            cuisine: r.get(15)?,
            implied_origin: implied_origin(&r.get::<_, String>(3)?, r.get(21)?, r.get(22)?)
                .map(str::to_string),
            bottle_id: r.get(16)?,
            cook_id: r.get(17)?,
        })
    })
    .map_err(|_| format!("log entry {id} is not in your history"))
}


/// One entry's frozen values, for showing and correcting.
pub fn snapshot_of(conn: &Connection, entry_id: &str) -> Result<Option<Snapshot>, String> {
    let entry = entry_by_id(conn, entry_id)?;
    Ok(day_snapshots(conn, &entry.logged_on)?.remove(entry_id))
}

/// Record that the user changed a snapshot on purpose.
///
/// `frozen_at` is deliberately left alone: when the entry was first valued and
/// when it was corrected are two different facts, and overwriting one with the
/// other would lose the only evidence that a correction happened at all.
fn mark_corrected(conn: &Connection, entry_id: &str) -> Result<(), String> {
    let now = now_iso(conn)?;
    let n = conn
        .execute(
            "UPDATE entry_snapshots SET basis = 'corrected', corrected_at = ?2
             WHERE entry_id = ?1",
            rusqlite::params![entry_id, now],
        )
        .map_err(|e| e.to_string())?;
    if n == 0 {
        return Err(format!("log entry {entry_id} has no stored nutrition to correct"));
    }
    Ok(())
}

/// Correct how much was eaten, keeping what it was made of.
///
/// The frozen per-100 g values do not change — the pack has not changed, only
/// the reading of the scale — so every component is rescaled by the same ratio.
/// Re-resolving here instead would quietly pull in today's recipe and today's
/// reference data, which is the behaviour freezing exists to prevent.
pub fn correct_amount(
    conn: &mut Connection,
    entry_id: &str,
    quantity: Quantity,
) -> Result<(), String> {
    let entry = entry_by_id(conn, entry_id)?;
    let Some(snap) = snapshot_of(conn, entry_id)? else {
        return Err(format!("log entry {entry_id} has no stored nutrition to correct"));
    };

    // What the entry was had in decides what a correction may say: a weight
    // for a weighing, a dose for a dose, a volume for a drink and a count for
    // pieces. The mass beside a volume or a count moves with it by the same
    // ratio, so the entry keeps the grams per ml, or per piece, it was valued at.
    enum Was {
        Grams(f64),
        Units(f64),
        Volume(f64, f64),
        Count(f64, f64),
    }
    let was = match (entry.ml, entry.pieces, entry.units, entry.grams) {
        (Some(v), _, _, Some(g)) => Was::Volume(v, g),
        (_, Some(n), _, Some(g)) => Was::Count(n, g),
        (_, _, Some(u), _) => Was::Units(u),
        (_, _, _, Some(g)) => Was::Grams(g),
        _ => return Err(format!("log entry {entry_id} records no amount to correct from")),
    };
    let positive = |x: f64, what: &str| -> Result<(), String> {
        if x.is_finite() && x > 0.0 {
            Ok(())
        } else {
            Err(format!("a corrected {what} must be a positive number"))
        }
    };
    let (old, new, grams, units, ml, pieces) = match (quantity, was) {
        (Quantity::Grams(g), Was::Grams(w)) => {
            positive(g, "weight")?;
            (w, g, Some(g), None, None, None)
        }
        (Quantity::Units(u), Was::Units(w)) => {
            positive(u, "dose")?;
            (w, u, None, Some(u), None, None)
        }
        (Quantity::Millilitres(v), Was::Volume(w, wg)) => {
            positive(v, "volume")?;
            (w, v, Some(wg * v / w), None, Some(v), None)
        }
        (Quantity::Pieces(n), Was::Count(w, wg)) => {
            positive(n, "count")?;
            (w, n, Some(wg * n / w), None, None, Some(n))
        }
        (Quantity::Units(_), Was::Grams(_)) => {
            return Err("this entry was weighed; correct its weight, not a count".into())
        }
        (_, Was::Grams(_)) => {
            return Err("this entry was weighed; correct its weight".into())
        }
        (Quantity::Grams(_), Was::Units(_)) => {
            return Err("this entry is a dose; correct the number taken, not a weight".into())
        }
        (_, Was::Units(_)) => {
            return Err("this entry is a dose; correct the number taken".into())
        }
        (_, Was::Volume(..)) => {
            return Err(
                "this entry was measured in millilitres; correct the volume, not a weight or a count"
                    .into(),
            )
        }
        (_, Was::Count(..)) => {
            return Err("this entry was counted in pieces; correct how many, not a weight".into())
        }
    };
    if !(old.is_finite() && old > 0.0) {
        return Err(format!("log entry {entry_id} records no amount to correct from"));
    }
    let ratio = new / old;

    let mut corrected = snap;
    for c in &mut corrected.components {
        c.quantity = match c.quantity {
            SnapQuantity::Grams(g) => SnapQuantity::Grams(g * ratio),
            SnapQuantity::Servings(u) => SnapQuantity::Servings(u * ratio),
        };
    }
    corrected.basis = SnapBasis::Corrected;

    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let now = now_iso(&tx)?;
    // The scale reading and the vessels that produced the old number no longer
    // explain the new one. Keeping them would leave the entry asserting a
    // provenance that is no longer true, which is worse than having none.
    tx.execute(
        "UPDATE log_entries
            SET grams = ?2, units = ?3, gross_g = NULL, tare_g = NULL, tare_note = NULL,
                updated_at = ?4, ml = ?5, pieces = ?6
          WHERE id = ?1",
        rusqlite::params![entry_id, grams, units, now, ml, pieces],
    )
    .map_err(|e| e.to_string())?;
    // The pot has to hear about it too. Correcting 200 g to 250 g means 50 g
    // more came out of the dal than the fridge currently believes, and a draw
    // left at the old figure would leave this device's own Available list
    // disagreeing with its own log — and the household's copy disagreeing
    // permanently, since nothing later would touch it.
    //
    // Matched on `entry_id`, so this is a no-op for an entry that came from
    // anywhere but a pot.
    tx.execute(
        "UPDATE cook_draws SET grams = ?2, updated_at = ?3 WHERE entry_id = ?1",
        rusqlite::params![entry_id, grams, now],
    )
    .map_err(|e| e.to_string())?;
    corrected.corrected_at = Some(now);
    write_snapshot(&tx, entry_id, &corrected)?;
    tx.commit().map_err(|e| e.to_string())
}

/// Correct one frozen nutrient value on one component.
///
/// `value` of `None` — or [`NutrientValue::Absent`] — removes the row, which is
/// how the user says "nothing actually knew this". That is a different claim
/// from zero, and the day reports it differently.
pub fn correct_value(
    conn: &mut Connection,
    entry_id: &str,
    ordinal: i64,
    nutrient_id: i64,
    value: Option<NutrientValue>,
) -> Result<(), String> {
    let exists: i64 = conn
        .query_row(
            "SELECT count(*) FROM entry_components WHERE entry_id = ?1 AND ordinal = ?2",
            rusqlite::params![entry_id, ordinal],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if exists == 0 {
        return Err(format!(
            "log entry {entry_id} has no part {ordinal} to correct"
        ));
    }

    let tx = conn.transaction().map_err(|e| e.to_string())?;
    tx.execute(
        "DELETE FROM entry_nutrients
         WHERE entry_id = ?1 AND ordinal = ?2 AND nutrient_id = ?3",
        rusqlite::params![entry_id, ordinal, nutrient_id],
    )
    .map_err(|e| e.to_string())?;
    if let Some((kind, amount, upper)) = value.as_ref().and_then(|v| v.to_db()) {
        tx.execute(
            "INSERT INTO entry_nutrients
               (entry_id, ordinal, nutrient_id, value_kind, amount, upper_bound)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            rusqlite::params![entry_id, ordinal, nutrient_id, kind, amount, upper],
        )
        .map_err(|e| e.to_string())?;
    }
    mark_corrected(&tx, entry_id)?;
    tx.commit().map_err(|e| e.to_string())
}

/// Replace an entry's whole snapshot with one the caller has re-resolved.
///
/// The deliberate "value this again from what I know now" action, for when the
/// user has since fixed the food or recipe it came from and wants that applied
/// to a day already logged. It is marked as a correction, because that is what
/// it is — nothing here ever happens on its own.
pub fn recorrect_entry(
    conn: &mut Connection,
    entry_id: &str,
    mut snap: Snapshot,
) -> Result<(), String> {
    // Keep the original freeze time if there is one: this entry was first
    // valued then, and re-valuing it does not change when that happened.
    if let Some(existing) = snapshot_of(conn, entry_id)? {
        snap.frozen_at = existing.frozen_at;
    }
    snap.basis = SnapBasis::Corrected;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    snap.corrected_at = Some(now_iso(&tx)?);
    write_snapshot(&tx, entry_id, &snap)?;
    tx.commit().map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// The household feed, and applying a peer's half of it
// ---------------------------------------------------------------------------

/// The tables the household shares, in the order a batch works through them.
///
/// This list and `row_version`'s `table_name` CHECK are two spellings of one
/// definition, and two definitions drift. The drift would be silent — a table
/// added to the CHECK and not here is a table that never syncs and never
/// errors — so `the_shared_table_list_and_the_row_version_check_agree` asks the
/// database, on a real schema, whether the two still say the same thing. That
/// is the assertion; this is only the list.
///
/// Reading the CHECK back out of the database at apply time was considered and
/// rejected: the only way to run the real predicate is to attempt a real
/// insert, and `row_version` also carries five NOT NULLs, a `version > 0` CHECK
/// and a primary key. Any of those failing would have read as "this table does
/// not replicate", which is a silent discard of valid data — the very failure
/// the mechanism was reached for to avoid.
const SHARED: [&str; 7] = [
    "recipes",
    "cooks",
    "custom_foods",
    "supplements",
    "vessels",
    "bottles",
    "cook_draws",
];

/// Columns that stay on the device that wrote them, though their table travels.
///
/// The rule is stated once on the `trg_ver_vessels_upd` comment in
/// [`SYNC_TRIGGERS`]: a column whose value is a HANDLE INTO ONE DEVICE is not a
/// fact about the kitchen. `last_used_at` is a statement about a person riding
/// on a shared object, and the photo columns hold filenames in this device's own
/// photos directory — replicated verbatim they would name a file the peer does
/// not have, and `read_food_photo` would answer `read <name>: No such file` on
/// a screen.
///
/// Excluded in BOTH directions, and the second half is the one that is easy to
/// miss: an aggregate arriving without a photo name must not erase the name
/// already here, or a peer that edits a food and syncs it back would silently
/// strip the photograph off the device that took it. `replace_aggregate` never
/// writes a column in this list, which is what gives that for free.
const NOT_PORTABLE: &[(&str, &str)] = &[
    ("vessels", "last_used_at"),
    ("bottles", "last_used_at"),
    ("custom_foods", "photo_label"),
    ("custom_foods", "photo_ingredients"),
    ("supplements", "photo_panel"),
    ("supplements", "photo_ingredients"),
];

/// Which children travel inside which parent, and the column that ties them.
///
/// A parent with no children is listed anyway, so a reader can see that the set
/// is closed rather than having to prove an absence.
const CHILDREN: &[(&str, &[(&str, &str)])] = &[
    (
        "recipes",
        &[
            ("recipe_ingredients", "recipe_id"),
            ("recipe_servings", "recipe_id"),
        ],
    ),
    ("cooks", &[("cook_ingredients", "cook_id")]),
    ("custom_foods", &[("custom_food_nutrients", "food_id")]),
    (
        "supplements",
        &[
            ("supplement_nutrients", "supplement_id"),
            ("supplement_actives", "supplement_id"),
        ],
    ),
    ("vessels", &[]),
    ("bottles", &[]),
    ("cook_draws", &[]),
];

/// The primary key column, which is `entry_id` for exactly one shared table.
///
/// `cook_draws` borrows the authoring device's `log_entries.id` as its
/// identity, so the same helping re-sent is the same row. See that table's own
/// comment for why it is a borrowed id and not a pointer.
fn key_column(table: &str) -> &'static str {
    if table == "cook_draws" {
        "entry_id"
    } else {
        "id"
    }
}

fn children_of(table: &str) -> &'static [(&'static str, &'static str)] {
    CHILDREN
        .iter()
        .find(|(t, _)| *t == table)
        .map(|(_, c)| *c)
        .unwrap_or(&[])
}

fn is_portable(table: &str, column: &str) -> bool {
    !NOT_PORTABLE
        .iter()
        .any(|(t, c)| *t == table && *c == column)
}

/// One SQLite value as JSON, for a wire body that follows the schema rather
/// than a hand-written struct per table.
///
/// A BLOB is refused rather than encoded. No shared table has one today, and a
/// column that quietly became base64 on the wire is a shape nobody chose — the
/// refusal is what makes adding one a decision.
fn json_of_sql(
    table: &str,
    column: &str,
    v: rusqlite::types::ValueRef<'_>,
) -> Result<serde_json::Value, String> {
    use rusqlite::types::ValueRef;
    Ok(match v {
        ValueRef::Null => serde_json::Value::Null,
        ValueRef::Integer(i) => serde_json::Value::from(i),
        ValueRef::Real(f) => serde_json::Number::from_f64(f)
            .map(serde_json::Value::Number)
            .ok_or_else(|| format!("{table}.{column} is not a finite number"))?,
        ValueRef::Text(t) => serde_json::Value::from(
            std::str::from_utf8(t).map_err(|e| format!("{table}.{column} is not text: {e}"))?,
        ),
        ValueRef::Blob(_) => {
            return Err(format!(
                "{table}.{column} holds bytes, and the household feed has no shape for those"
            ))
        }
    })
}

/// One JSON value as something SQLite can bind.
fn sql_of_json(
    table: &str,
    column: &str,
    j: &serde_json::Value,
) -> Result<rusqlite::types::Value, String> {
    use rusqlite::types::Value;
    Ok(match j {
        serde_json::Value::Null => Value::Null,
        // A schema that stores a flag as 0/1 and a peer that sent `true` mean
        // the same thing, and the CHECKs are written against the integers.
        serde_json::Value::Bool(b) => Value::Integer(i64::from(*b)),
        serde_json::Value::Number(n) => match n.as_i64() {
            Some(i) => Value::Integer(i),
            None => Value::Real(n.as_f64().ok_or_else(|| {
                format!("{table}.{column} is not a number this build can store")
            })?),
        },
        serde_json::Value::String(s) => Value::Text(s.clone()),
        serde_json::Value::Array(_) | serde_json::Value::Object(_) => {
            return Err(format!(
                "{table}.{column} arrived as a structure where a single value belongs"
            ))
        }
    })
}

/// One shared row and every child that travels inside it.
///
/// The unit of replication is a PARENT ROW AND ALL OF ITS CHILDREN, versioned
/// once on the parent — the rule stated at the top of the Household sync block
/// in [`SCHEMA`]. `body` is a JSON object keyed by table name: one object for
/// the parent, one array per child table. So an aggregate is one thing to send,
/// one thing to hold in `sync_pending`, and one thing to apply.
#[derive(Debug, Clone, Serialize)]
pub struct FeedRow {
    pub table: String,
    pub id: String,
    pub version: i64,
    pub device_id: String,
    pub seq: i64,
    pub changed_at: String,
    pub body: serde_json::Value,
}

/// Read one row of one table into a JSON object, dropping what does not travel.
fn row_object(
    conn: &Connection,
    table: &str,
    key: &str,
    id: &str,
) -> Result<Option<serde_json::Value>, String> {
    let mut stmt = conn
        .prepare(&format!("SELECT * FROM {table} WHERE {key} = ?1"))
        .map_err(|e| e.to_string())?;
    let names: Vec<String> = stmt.column_names().into_iter().map(String::from).collect();
    let mut rows = stmt.query([id]).map_err(|e| e.to_string())?;
    let Some(r) = rows.next().map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let mut out = serde_json::Map::new();
    for (i, name) in names.iter().enumerate() {
        if !is_portable(table, name) {
            continue;
        }
        let v = r.get_ref(i).map_err(|e| e.to_string())?;
        out.insert(name.clone(), json_of_sql(table, name, v)?);
    }
    Ok(Some(serde_json::Value::Object(out)))
}

/// Read every child row of one parent into a JSON array, in a fixed order so
/// two devices build the same array from the same rows.
fn child_array(
    conn: &Connection,
    child: &str,
    fk: &str,
    parent_id: &str,
) -> Result<serde_json::Value, String> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT * FROM {child} WHERE {fk} = ?1 ORDER BY rowid"
        ))
        .map_err(|e| e.to_string())?;
    let names: Vec<String> = stmt.column_names().into_iter().map(String::from).collect();
    let mut rows = stmt.query([parent_id]).map_err(|e| e.to_string())?;
    let mut out: Vec<serde_json::Value> = Vec::new();
    while let Some(r) = rows.next().map_err(|e| e.to_string())? {
        let mut obj = serde_json::Map::new();
        for (i, name) in names.iter().enumerate() {
            if !is_portable(child, name) {
                continue;
            }
            let v = r.get_ref(i).map_err(|e| e.to_string())?;
            obj.insert(name.clone(), json_of_sql(child, name, v)?);
        }
        out.push(serde_json::Value::Object(obj));
    }
    Ok(serde_json::Value::Array(out))
}

/// Everything this device has that a peer at watermark `since` has not.
///
/// Returns `(rows, upto, more)`. `upto` is the highest `seq` in the batch and
/// is what the peer's `applied_through` becomes once it has COMMITTED them;
/// `more` says whether another frame follows. Capped by `max_rows` because a
/// Noise message carries at most 65,519 bytes of plaintext and the first sync
/// of a year-old kitchen is not one frame.
///
/// The scan is `seq > ?1 ORDER BY seq`, which `idx_rowver_feed` covers. It is
/// cheap for the same reason the register is a register: one row per tracked
/// row, self-compacting, so the feed does not grow with edits.
///
/// A `row_version` row naming a parent that is not in the database is not
/// skipped. Nothing in this app hard-deletes a shared row — every deletion is
/// `deleted_at` — so it cannot happen without corruption, and quietly leaving
/// it out would publish a kitchen with a hole in it and never say so.
pub fn feed_since(
    conn: &Connection,
    since: i64,
    max_rows: usize,
) -> Result<(Vec<FeedRow>, i64, bool), String> {
    let mut stmt = conn
        .prepare(
            "SELECT table_name, row_id, version, device_id, seq, changed_at
               FROM row_version WHERE seq > ?1 ORDER BY seq LIMIT ?2",
        )
        .map_err(|e| e.to_string())?;
    // One more than asked for, so "is there another frame after this one" is
    // answered by what the database returned rather than by a second query
    // against a feed that may have moved in between.
    let want = max_rows.saturating_add(1) as i64;
    let mut heads: Vec<(String, String, i64, String, i64, String)> = stmt
        .query_map(rusqlite::params![since, want], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let more = heads.len() > max_rows;
    heads.truncate(max_rows);

    let mut out = Vec::with_capacity(heads.len());
    let mut upto = since;
    for (table, id, version, device_id, seq, changed_at) in heads {
        let key = key_column(&table);
        let Some(parent) = row_object(conn, &table, key, &id)? else {
            return Err(format!(
                "the feed names {table} {id}, which is not in this database"
            ));
        };
        let mut body = serde_json::Map::new();
        body.insert(table.clone(), parent);
        for (child, fk) in children_of(&table) {
            body.insert((*child).to_string(), child_array(conn, child, fk, &id)?);
        }
        upto = upto.max(seq);
        out.push(FeedRow {
            table,
            id,
            version,
            device_id,
            seq,
            changed_at,
            body: serde_json::Value::Object(body),
        });
    }
    Ok((out, upto, more))
}

/// One aggregate as a peer sent it.
///
/// `raw` is the envelope's own JSON text, kept because `sync_pending.payload`
/// is documented to hold the peer's own bytes: a retry then re-decides from
/// what arrived rather than from something this device has already interpreted.
#[derive(Debug, Clone)]
pub struct Incoming {
    pub table: String,
    pub id: String,
    pub version: i64,
    pub device_id: String,
    pub changed_at: String,
    pub body: serde_json::Value,
    pub raw: String,
}

impl Incoming {
    /// Read one envelope back out of its own bytes.
    ///
    /// Used by the transport for a row off the wire and by the drain for a row
    /// out of `sync_pending`, which is those same bytes read back — so there is
    /// one parse and one set of refusals rather than two that could disagree.
    pub fn from_envelope(text: &str) -> Result<Incoming, String> {
        #[derive(Deserialize)]
        struct Wire {
            table: String,
            id: String,
            version: i64,
            device_id: String,
            changed_at: String,
            body: serde_json::Value,
        }
        let w: Wire = serde_json::from_str(text)
            .map_err(|e| format!("reading an aggregate a peer sent: {e}"))?;
        Ok(Incoming {
            table: w.table,
            id: w.id,
            version: w.version,
            device_id: w.device_id,
            changed_at: w.changed_at,
            body: w.body,
            raw: text.to_string(),
        })
    }
}

/// What one batch did, in counts the screen can turn into a sentence.
#[derive(Debug, Clone, Default)]
pub struct Applied {
    /// Rows where the peer's version won and was written.
    pub taken: usize,
    /// Rows where the local version won and the peer's was discarded.
    pub kept: usize,
    /// Aggregates parked in `sync_pending` because something they depend on is
    /// not here yet.
    pub held: usize,
    /// Aggregates that came back out of `sync_pending` this pass.
    pub released: usize,
    /// What is still in `sync_pending` after the drain. Non-zero means the sync
    /// is NOT finished, and `SyncOutcome.detail` has to say so — a green line
    /// over a fridge that is missing a pot is the same failure as a nutrient bar
    /// drawn at zero because nobody measured it.
    pub still_held: usize,
    /// What it wrote, as spans of OUR `row_version.seq`: after the first, up to
    /// and including the second. The peer gave us these, so it has them.
    pub given: Vec<(i64, i64)>,
}

/// Whether a row at `seq` is one a peer gave us. See [`Applied::given`].
pub fn was_given(given: &[(i64, i64)], seq: i64) -> bool {
    given.iter().any(|&(after, upto)| seq > after && seq <= upto)
}

impl Applied {
    /// Fold one frame's counts into a whole session's.
    ///
    /// `still_held` is taken rather than added: it is a reading of the table as
    /// it stands after the last frame, not a tally of events, and adding two
    /// readings of one number would report a backlog several times its size.
    pub fn add(&mut self, other: &Applied) {
        self.taken += other.taken;
        self.kept += other.kept;
        self.held += other.held;
        self.released += other.released;
        self.still_held = other.still_held;
        self.given.extend_from_slice(&other.given);
    }
}

/// Does the peer's row win?
///
/// Higher `version` wins. At equal version the lexicographically greater
/// `device_id` wins. Both halves are decided identically on every device, which
/// is what makes the merge CONVERGE rather than merely stop: two devices that
/// saw the same pair of edits end on the same row without having talked about
/// it. `updated_at` is deliberately not an input — two household clocks
/// disagree and `now_iso` is accurate only to the second, so a wall-clock
/// comparison decides real conflicts by whose phone runs fast.
fn peer_wins(incoming: (i64, &str), local: Option<(i64, &str)>) -> bool {
    match local {
        None => true,
        Some((lv, ld)) => incoming.0 > lv || (incoming.0 == lv && incoming.1 > ld),
    }
}

/// What this aggregate is waiting for, or `None` if it can be applied.
///
/// Exactly two cross-aggregate foreign keys exist among the seven shared
/// tables: `cooks.recipe_id -> recipes(id)` and `cook_draws.cook_id ->
/// cooks(id)`. Every other foreign key among them is a child pointing at its
/// own parent, which travels in the same envelope. So this function is short on
/// purpose and its remit is closed.
fn missing_dependency(tx: &rusqlite::Transaction, r: &Incoming) -> Result<Option<String>, String> {
    let need = |table: &str, column: &str, waiting: &str| -> Result<Option<String>, String> {
        let Some(parent) = r.body.get(&r.table) else {
            return Err(format!("the {} a peer sent has no row in it", r.table));
        };
        let Some(v) = parent.get(column).and_then(|v| v.as_str()) else {
            return Ok(None);
        };
        let here: bool = tx
            .query_row(
                &format!("SELECT EXISTS (SELECT 1 FROM {table} WHERE id = ?1)"),
                [v],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        Ok((!here).then(|| waiting.to_string()))
    };

    // The same test, but for a dependency that lives on a CHILD row rather than
    // on the parent. A recipe's ingredients may name one of the author's own
    // foods, and that food is a shared row of its own that may not have arrived
    // yet — so the dish has to wait for it.
    //
    // Without this the child INSERT would fail its foreign key, abort the whole
    // apply batch, and stick the sync on one row for ever: `replace_aggregate`
    // explains at length why that is unrecoverable rather than merely annoying.
    let need_child = |child: &str, column: &str, parent: &str, waiting: &str|
     -> Result<Option<String>, String> {
        let Some(rows) = r.body.get(child).and_then(|v| v.as_array()) else {
            return Ok(None);
        };
        for row in rows {
            let Some(v) = row.get(column).and_then(|v| v.as_str()) else {
                continue;
            };
            let here: bool = tx
                .query_row(
                    &format!("SELECT EXISTS (SELECT 1 FROM {parent} WHERE id = ?1)"),
                    [v],
                    |row| row.get(0),
                )
                .map_err(|e| e.to_string())?;
            if !here {
                return Ok(Some(waiting.to_string()));
            }
        }
        Ok(None)
    };

    match r.table.as_str() {
        "recipes" => need_child(
            "recipe_ingredients",
            "custom_food_id",
            "custom_foods",
            "waiting for one of your household's own foods that this recipe is built on",
        ),
        "cooks" => {
            if let Some(reason) = need(
                "recipes",
                "recipe_id",
                "waiting for the recipe this pot was cooked from",
            )? {
                return Ok(Some(reason));
            }
            need_child(
                "cook_ingredients",
                "custom_food_id",
                "custom_foods",
                "waiting for one of your household's own foods that went into this pot",
            )
        }
        "cook_draws" => need(
            "cooks",
            "cook_id",
            "waiting for the pot this helping came out of",
        ),
        _ => Ok(None),
    }
}

/// Replace the parent and every child, whole.
///
/// Never a partial apply. `save_cook` deletes and reinserts every
/// `cook_ingredients` row with fresh ids on each save, so merging children
/// individually would UNION two edits of one pot rather than choosing between
/// them: eleven ingredient lines where there were five, a summed yield twice
/// what the pot holds, and every helping logged afterwards frozen at half its
/// real nutrition.
///
/// The parent is written in place and NEVER deleted and reinserted, and that is
/// not a style preference. `foreign_keys` is ON and `log_entries.recipe_id`,
/// `cook_id`, `custom_food_id`, `supplement_id` and `bottle_id`, plus
/// `cooks.recipe_id` and `cook_draws.cook_id`, all reference these parents with
/// NO ACTION. Deleting a recipe you have cooked from, or a food you have eaten,
/// would return `FOREIGN KEY constraint failed`, abort the whole batch, and
/// leave the sync permanently stuck on one row with a sentence nobody could act
/// on. Making those keys CASCADE to get around it is the obvious wrong fix and
/// is forbidden: it would reach back into frozen history, which is the one
/// thing this app promises never to do. Children may be deleted, and only
/// because nothing references them.
///
/// Columns are the intersection of what arrived with what this build's table
/// actually has, minus [`NOT_PORTABLE`]. A column this build does not know is
/// dropped, and a column the peer did not send is left ALONE rather than
/// nulled — which is what lets a Mac one release ahead of the phone keep
/// syncing, and what stops an older peer erasing a field it has never heard of.
///
/// A row already here is UPDATEd and one that is not is INSERTed, rather than
/// both going through one `ON CONFLICT DO UPDATE`. An upsert looks tidier and
/// is wrong here: SQLite checks the inserted row's NOT NULL constraints BEFORE
/// it resolves the conflict, so an edit that legitimately omitted `grams`
/// failed on `vessels.grams` even though the row it was about to update already
/// had one. Two statements, and the "left alone" rule above actually holds.
fn replace_aggregate(tx: &rusqlite::Transaction, r: &Incoming) -> Result<(), String> {
    let key = key_column(&r.table);
    let Some(parent) = r.body.get(&r.table).and_then(|v| v.as_object()) else {
        return Err(format!("the {} a peer sent has no row in it", r.table));
    };
    let local = columns(tx, &r.table)?;

    let mut names: Vec<&str> = Vec::new();
    let mut values: Vec<rusqlite::types::Value> = Vec::new();
    for name in &local {
        if !is_portable(&r.table, name) {
            continue;
        }
        let Some(v) = parent.get(name) else { continue };
        names.push(name);
        values.push(sql_of_json(&r.table, name, v)?);
    }
    if !names.contains(&key) {
        return Err(format!("the {} a peer sent has no {key}", r.table));
    }

    let here: bool = tx
        .query_row(
            &format!(
                "SELECT EXISTS (SELECT 1 FROM {} WHERE {key} = ?1)",
                r.table
            ),
            [&r.id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if here {
        let sets = names
            .iter()
            .enumerate()
            .filter(|(_, n)| **n != key)
            .map(|(i, n)| format!("{n} = ?{}", i + 1))
            .collect::<Vec<_>>()
            .join(", ");
        if !sets.is_empty() {
            let mut binds = values.clone();
            binds.push(rusqlite::types::Value::Text(r.id.clone()));
            let at = binds.len();
            tx.execute(
                &format!("UPDATE {} SET {sets} WHERE {key} = ?{at}", r.table),
                rusqlite::params_from_iter(binds.iter()),
            )
            .map_err(|e| format!("applying {} {}: {e}", r.table, r.id))?;
        }
    } else {
        let holes = (1..=names.len())
            .map(|i| format!("?{i}"))
            .collect::<Vec<_>>()
            .join(",");
        tx.execute(
            &format!(
                "INSERT INTO {} ({}) VALUES ({holes})",
                r.table,
                names.join(",")
            ),
            rusqlite::params_from_iter(values.iter()),
        )
        .map_err(|e| format!("applying {} {}: {e}", r.table, r.id))?;
    }

    // Children after the parent, because every one of them has a foreign key
    // pointing at it and the parent may be arriving here for the first time.
    for (child, fk) in children_of(&r.table) {
        // Every build sends each child table it knows, empty or not, so a
        // missing one is a peer older than the table: left alone, as a column
        // it has never heard of is.
        let Some(arr) = r.body.get(*child).and_then(|v| v.as_array()) else {
            continue;
        };
        tx.execute(&format!("DELETE FROM {child} WHERE {fk} = ?1"), [&r.id])
            .map_err(|e| format!("clearing {child} of {} {}: {e}", r.table, r.id))?;
        let child_local = columns(tx, child)?;
        for row in arr {
            let Some(obj) = row.as_object() else {
                return Err(format!("a {child} line a peer sent is not a row"));
            };
            let mut cn: Vec<&str> = Vec::new();
            let mut cv: Vec<rusqlite::types::Value> = Vec::new();
            for name in &child_local {
                if !is_portable(child, name) {
                    continue;
                }
                let Some(v) = obj.get(name) else { continue };
                cn.push(name);
                cv.push(sql_of_json(child, name, v)?);
            }
            if cn.is_empty() {
                return Err(format!(
                    "a {child} line a peer sent has no columns this build knows"
                ));
            }
            let ch = (1..=cn.len())
                .map(|i| format!("?{i}"))
                .collect::<Vec<_>>()
                .join(",");
            tx.execute(
                &format!("INSERT INTO {child} ({}) VALUES ({ch})", cn.join(",")),
                rusqlite::params_from_iter(cv.iter()),
            )
            .map_err(|e| format!("applying a {child} line of {} {}: {e}", r.table, r.id))?;
        }
    }
    Ok(())
}

/// Move `row_version` to the head of OUR feed while adopting THEIR version.
///
/// The fact travelled; the write did not happen again. So `version` and
/// `device_id` are the peer's, unchanged, and `seq` is a fresh local one — so a
/// third device can learn the row from us. See the `row_version.seq` comment.
fn adopt_row_version(tx: &rusqlite::Transaction, r: &Incoming) -> Result<(), String> {
    tx.execute(
        "INSERT INTO row_version (table_name, row_id, version, device_id, seq, changed_at)
         VALUES (?1, ?2, ?3, ?4, (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version), ?5)
         ON CONFLICT (table_name, row_id) DO UPDATE SET
           version = excluded.version,
           device_id = excluded.device_id,
           seq = (SELECT COALESCE(MAX(seq), 0) + 1 FROM row_version),
           changed_at = excluded.changed_at",
        rusqlite::params![r.table, r.id, r.version, r.device_id, r.changed_at],
    )
    .map_err(|e| format!("recording the version of {} {}: {e}", r.table, r.id))?;
    Ok(())
}

/// What happened to one aggregate.
///
/// Three outcomes and none of them is a failure, which is why this is an enum
/// and not a `Result<bool, String>`: "the local row won" and "this is waiting
/// for a pot" are decisions the merge makes on purpose, and folding either into
/// an error string would put them on the same footing as a schema this build
/// cannot honour.
#[derive(Debug, Clone, PartialEq)]
enum Took {
    /// Written, and the version register moved.
    Applied,
    /// The local row won on version, or on device id at equal version.
    Kept,
    /// Parked in `sync_pending`, with the sentence saying what for.
    Held(String),
}

/// Try one aggregate: apply it, hold it, or discard it as already beaten.
fn take_one(
    tx: &rusqlite::Transaction,
    r: &Incoming,
    from_hold: bool,
) -> Result<Took, String> {
    if !SHARED.contains(&r.table.as_str()) {
        return Err(format!(
            "“{}” is not one of the tables a household shares",
            r.table
        ));
    }
    // The envelope says which row this is; the body carries the row's own key
    // column. They have to be the same string, and nothing until this line
    // checked that they were.
    //
    // What the disagreement costs is out of all proportion to how ordinary it
    // looks. `replace_aggregate` builds its INSERT from the LOCAL schema and
    // takes every value out of the body, key column included, so the row lands
    // under the BODY's id — while `adopt_row_version` writes the register entry
    // under the ENVELOPE's. From that moment this device's own feed names a row
    // it does not have, `feed_since` refuses rather than skipping it, and
    // because `stream_rows` reads the feed before anything else, this device
    // can never send a row to any peer again, in either direction. Nothing in
    // the app deletes from `row_version`, and the sending peer's watermark has
    // already moved past the row, so there is no way back: the Household screen
    // simply reports the same sentence for ever.
    //
    // A null key is the same defect by a quieter route. SQLite does not enforce
    // NOT NULL on a TEXT PRIMARY KEY in a non-rowid table, so a body carrying
    // `"id": null` would insert a row with no id at all under a named register
    // entry. Requiring the exact string covers both.
    let key = key_column(&r.table);
    let claimed = r.body.get(&r.table).and_then(|t| t.get(key));
    if claimed != Some(&serde_json::Value::String(r.id.clone())) {
        return Err(format!(
            "a peer sent {} {} whose own {key} says something else, so it was not applied",
            r.table, r.id
        ));
    }
    let local: Option<(i64, String)> = tx
        .query_row(
            "SELECT version, device_id FROM row_version WHERE table_name = ?1 AND row_id = ?2",
            rusqlite::params![r.table, r.id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .ok();
    if !peer_wins(
        (r.version, &r.device_id),
        local.as_ref().map(|(v, d)| (*v, d.as_str())),
    ) {
        // A row that was being held for a dependency, and has since been beaten
        // by a local edit, stops being worth holding — so it goes rather than
        // sitting in `sync_pending` for ever, reported as unfinished work.
        if from_hold {
            drop_hold(tx, &r.table, &r.id)?;
        }
        return Ok(Took::Kept);
    }
    if let Some(reason) = missing_dependency(tx, r)? {
        hold(tx, r, &reason)?;
        return Ok(Took::Held(reason));
    }
    replace_aggregate(tx, r)?;
    adopt_row_version(tx, r)?;
    drop_hold(tx, &r.table, &r.id)?;
    Ok(Took::Applied)
}

/// Park an aggregate until what it depends on arrives.
///
/// `ON CONFLICT DO UPDATE`, because a peer may edit the same held row again
/// before its dependency turns up. Without it the second copy collides on
/// `sync_pending`'s primary key, the apply transaction aborts — and since the
/// watermark has already moved past the first copy, and the feed is
/// self-compacting, the row would afterwards be unreachable from either side.
fn hold(tx: &rusqlite::Transaction, r: &Incoming, reason: &str) -> Result<(), String> {
    let now = now_iso(tx)?;
    tx.execute(
        "INSERT INTO sync_pending (table_name, row_id, payload, reason, received_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (table_name, row_id) DO UPDATE SET
           payload = excluded.payload,
           reason = excluded.reason,
           received_at = excluded.received_at",
        rusqlite::params![r.table, r.id, r.raw, reason, now],
    )
    .map_err(|e| format!("holding {} {}: {e}", r.table, r.id))?;
    Ok(())
}

fn drop_hold(tx: &rusqlite::Transaction, table: &str, id: &str) -> Result<(), String> {
    tx.execute(
        "DELETE FROM sync_pending WHERE table_name = ?1 AND row_id = ?2",
        rusqlite::params![table, id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Work `sync_pending` until a pass releases nothing, and report what is left.
///
/// A loop rather than a single pass because the dependencies chain: a recipe
/// releases a pot, and that pot releases the helpings taken out of it. One pass
/// in arrival order would leave the helpings parked until the next sync.
///
/// A payload that cannot be parsed at all is left where it is and counted as
/// still held. It can never be released, so erroring here would wedge every
/// future drain on one bad row; leaving it means `Applied.still_held` stays
/// non-zero and the screen keeps saying the sync is not finished, which is true.
///
/// Returns `(released, beaten, still)`. Three numbers rather than two, because a
/// held row that a local edit has since overtaken LEAVES the hold without ever
/// arriving: counting it as released would have put it in the "came back" figure
/// on the Household screen, which is a small lie in a sentence whose whole job
/// is not to be one. It is still progress as far as the loop is concerned, which
/// is why the loop counts both and the caller is told them apart.
fn drain_in(tx: &rusqlite::Transaction) -> Result<(usize, usize, usize), String> {
    let mut released = 0usize;
    let mut beaten = 0usize;
    loop {
        let mut stmt = tx
            .prepare("SELECT payload FROM sync_pending ORDER BY received_at, table_name, row_id")
            .map_err(|e| e.to_string())?;
        let held: Vec<String> = stmt
            .query_map([], |r| r.get(0))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        drop(stmt);
        let mut moved = 0usize;
        for payload in &held {
            let Ok(r) = Incoming::from_envelope(payload) else {
                continue;
            };
            match take_one(tx, &r, true)? {
                Took::Applied => {
                    released += 1;
                    moved += 1;
                }
                Took::Kept => {
                    beaten += 1;
                    moved += 1;
                }
                Took::Held(_) => {}
            }
        }
        if moved == 0 {
            break;
        }
    }
    let still: i64 = tx
        .query_row("SELECT COUNT(*) FROM sync_pending", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    Ok((released, beaten, still as usize))
}

/// Release anything held whose dependency has since arrived.
///
/// Called from `open`, so a pot that turns up later from a THIRD device
/// unblocks the helpings that were waiting for it without anybody pressing
/// anything.
///
/// An empty `sync_pending` returns before opening a transaction at all. Nothing
/// held is the state almost every launch is in, and `open`'s own comments are
/// about how little the app may do before the first screen — a write
/// transaction and a raised `applying` flag for a table with no rows in it is
/// exactly the kind of cost that adds up to a launch nobody can account for.
pub fn drain_pending(conn: &mut Connection) -> Result<usize, String> {
    let anything: bool = conn
        .query_row("SELECT EXISTS (SELECT 1 FROM sync_pending)", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if !anything {
        return Ok(0);
    }
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    tx.execute("UPDATE sync_control SET applying = 1", [])
        .map_err(|e| e.to_string())?;
    let (released, _beaten, _still) = drain_in(&tx)?;
    tx.execute("UPDATE sync_control SET applying = 0", [])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(released)
}

/// Apply one frame of a peer's feed, in one transaction.
///
/// `BEGIN IMMEDIATE` rather than a deferred transaction, for the reason `open`
/// records: under WAL a deferred transaction that reads and then writes after
/// another connection committed gets SQLITE_BUSY_SNAPSHOT, and the busy handler
/// is not invoked for it at all.
///
/// `sync_control.applying` goes to 1 first and back to 0 before commit. While
/// it is up the fourteen change-tracking triggers stand down and this function
/// writes `row_version` itself, because the version to record is the PEER'S and
/// a trigger cannot know it — recording a fresh local version there would make
/// an applied row look locally authored and win itself straight back. A rollback
/// restores the flag by itself, which is why the flag is a real table.
///
/// `upto` reaches `peers.applied_through` only as `MAX(applied_through, upto)`,
/// and only inside this transaction. Advancing it on RECEIPT instead of on
/// COMMIT loses rows to a crash with no way to notice afterwards: the feed is
/// self-compacting, so the row has already moved under the watermark and will
/// never be sent again.
///
/// `seen_at` is where this peer answered from and the port it says it listens
/// on, remembered so the next sync can dial it instead of sweeping. A hint and
/// not an identity — the handshake against `static_pk` is what said who this is.
pub fn apply_batch(
    conn: &mut Connection,
    peer_device_id: &str,
    rows: &[Incoming],
    upto: i64,
    seen_at: Option<(&str, u16)>,
) -> Result<Applied, String> {
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    tx.execute("UPDATE sync_control SET applying = 1", [])
        .map_err(|e| e.to_string())?;

    let head = |tx: &Connection| -> Result<i64, String> {
        tx.query_row("SELECT COALESCE(MAX(seq), 0) FROM row_version", [], |r| r.get(0))
            .map_err(|e| e.to_string())
    };
    let before = head(&tx)?;

    let mut out = Applied::default();
    for r in rows {
        match take_one(&tx, r, false)? {
            Took::Applied => out.taken += 1,
            Took::Kept => out.kept += 1,
            Took::Held(_) => out.held += 1,
        }
    }

    let (released, beaten, still) = drain_in(&tx)?;
    out.released = released;
    // A row that came out of the hold because a local edit had overtaken it was
    // discarded, not delivered, so it belongs with the rest of the rows the
    // local copy won rather than in the figure the screen calls "came back".
    out.kept += beaten;
    out.still_held = still;
    let after = head(&tx)?;
    if after > before {
        out.given.push((before, after));
    }

    let now = now_iso(&tx)?;
    tx.execute(
        "UPDATE peers SET applied_through = MAX(applied_through, ?2), last_synced_at = ?3
          WHERE device_id = ?1",
        rusqlite::params![peer_device_id, upto, now],
    )
    .map_err(|e| e.to_string())?;
    if let Some((addr, port)) = seen_at {
        // Port 0 is what a device that is not listening announces, and
        // `last_port`'s CHECK refuses it. Remembering an address with no port
        // would be remembering half a way back.
        if port > 0 {
            tx.execute(
                "UPDATE peers SET last_addr = ?2, last_port = ?3, last_addr_at = ?4
                  WHERE device_id = ?1",
                rusqlite::params![peer_device_id, addr, port, now],
            )
            .map_err(|e| e.to_string())?;
        }
    }

    tx.execute("UPDATE sync_control SET applying = 0", [])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(out)
}

/// Record how far this peer says it has got through OUR feed.
///
/// Monotonic: `acked_through = MAX(acked_through, ?2)`. An ack that went
/// backwards would make `queued_for_peers` invent a backlog that has already
/// been delivered.
///
/// `given` is what the peer sent in the same session. Applying a row puts it at
/// the head of our feed, past anything the peer could have acknowledged, so
/// without this the changes it had just given us were counted as ones it was
/// still waiting for. The mark moves over those rows and stops at the first it
/// did not give. Nothing decides what to send by this mark, only what to count.
pub fn note_ack(
    conn: &Connection,
    peer_device_id: &str,
    acked_through: i64,
    given: &[(i64, i64)],
) -> Result<(), String> {
    let mut reached = acked_through;
    if !given.is_empty() {
        let mut stmt = conn
            .prepare("SELECT seq FROM row_version WHERE seq > ?1 ORDER BY seq")
            .map_err(|e| e.to_string())?;
        let mut rows = stmt.query([acked_through]).map_err(|e| e.to_string())?;
        while let Some(r) = rows.next().map_err(|e| e.to_string())? {
            let seq = r.get(0).map_err(|e| e.to_string())?;
            if !was_given(given, seq) {
                break;
            }
            reached = seq;
        }
    }
    conn.execute(
        "UPDATE peers SET acked_through = MAX(acked_through, ?2) WHERE device_id = ?1",
        rusqlite::params![peer_device_id, reached],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// This device's own Noise static keypair, or `None` if it has not been minted
/// yet. Never read a `None` here as an empty key.
pub fn static_keypair(conn: &Connection) -> Result<Option<(Vec<u8>, Vec<u8>)>, String> {
    let got: Option<(Option<Vec<u8>>, Option<Vec<u8>>)> = conn
        .query_row(
            "SELECT static_pk, static_sk FROM this_device WHERE id = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok();
    Ok(match got {
        Some((Some(pk), Some(sk))) => Some((pk, sk)),
        _ => None,
    })
}

/// Write this device's keypair, once.
///
/// Refuses if one is already there, because every `peers.static_pk` row on
/// every other device in the house points at the first one.
pub fn set_static_keypair(conn: &Connection, pk: &[u8], sk: &[u8]) -> Result<(), String> {
    if static_keypair(conn)?.is_some() {
        return Err("this device already has a household key, and replacing it would make \
                    every device it is paired with treat it as a stranger"
            .into());
    }
    let n = conn
        .execute(
            "UPDATE this_device SET static_pk = ?1, static_sk = ?2 WHERE id = 1",
            rusqlite::params![pk, sk],
        )
        .map_err(|e| format!("minting this device's household key: {e}"))?;
    if n == 0 {
        return Err("this device has no identity to attach a household key to".into());
    }
    Ok(())
}

/// Give up this installation's household identity, so the next launch mints a
/// fresh one and the household has to be joined again.
///
/// There is exactly one caller and it is a restore from a sealed backup. The
/// sealed file is `user.db` whole, which means it carries the identity of the
/// phone that sealed it — `this_device`, its keypair, and every `peers` row.
/// Restoring it therefore hands a SECOND installation the first one's name in
/// the household, and `cook_draws`' own comment names the consequence: two
/// devices answering to one id is "the first restored backup that duplicated a
/// device id", which counts every local helping twice and drains every pot at
/// double speed, in silence. Silence is the part that matters — nothing on any
/// screen would say the fridge had begun disagreeing with itself.
///
/// The alternative was to keep the identity, which is tempting because the
/// ordinary restore is onto a replacement for a phone that is gone, and keeping
/// it would mean the Mac recognised the new phone and nothing had to be paired
/// again. It is rejected because the case it quietly breaks — the old phone
/// still switched on somewhere — corrupts a quantity rather than inconveniencing
/// anybody, and a household you have to join again is one visible step.
///
/// `row_version` is deliberately left alone. Those rows record who authored a
/// write, which is a fact about the past and true whoever holds the id now;
/// rewriting them is what the `device_id` comment forbids, and the merge still
/// converges because a tiebreak only needs both sides to compare the same two
/// strings.
pub fn forget_household_identity(conn: &Connection) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("giving up the restored device identity: {e}"))?;
    tx.execute_batch("DELETE FROM peers; DELETE FROM this_device;")
        .map_err(|e| format!("giving up the restored device identity: {e}"))?;

    /*
      And immediately mint a new one, in the SAME transaction.

      Leaving `this_device` empty is not a resting state this database has —
      it is a broken one. `ensure_device_identity` says why in its own doc:
      "without an identity every trigger writes a NULL `device_id` and every
      cook-sourced helping fails its NOT NULL". All fourteen change-tracking
      triggers read `(SELECT device_id FROM this_device)`, and `row_version`
      declares `device_id TEXT NOT NULL`, so with the table empty every write
      to a recipe, cook, custom food, supplement, vessel or bottle fails a
      constraint. Nothing re-mints afterwards either: the only other production
      mint is inside the v12 -> v13 migration arm, which never runs again once
      `user_version` has passed 13.

      What this function is FOR is giving up the household — the pairings, and
      the sealing phone's claim to be this phone. That is served by a fresh id:
      this installation is a stranger to the old household and has to be paired
      again, which is the one visible step the doc above argues for, and it can
      still write to its own kitchen in the meantime.
    */
    let minted = ensure_device_identity(&tx)?;
    debug_assert!(minted, "the row was just deleted, so one must have been minted");

    tx.commit()
        .map_err(|e| format!("giving up the restored device identity: {e}"))
}

/// A peer as the dialler needs it.
#[derive(Debug, Clone)]
pub struct PeerDial {
    pub device_id: String,
    pub name: String,
    pub static_pk: Vec<u8>,
    pub last_addr: Option<String>,
    pub last_port: Option<u16>,
    /// How far through THEIR feed this device has got, which is what a pull
    /// addressed to them has to carry.
    pub applied_through: i64,
    /// How far through OUR feed they are known to have got.
    pub acked_through: i64,
}

fn peer_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<PeerDial> {
    Ok(PeerDial {
        device_id: r.get(0)?,
        name: r.get(1)?,
        static_pk: r.get(2)?,
        last_addr: r.get(3)?,
        last_port: r.get::<_, Option<i64>>(4)?.map(|p| p as u16),
        applied_through: r.get(5)?,
        acked_through: r.get(6)?,
    })
}

const PEER_DIAL_COLS: &str =
    "device_id, name, static_pk, last_addr, last_port, applied_through, acked_through";

/// Every device this one should try to reach, in a stable order.
///
/// Forgotten devices are excluded here rather than by the caller. `unpair` only
/// sets `deleted_at`, and the Household screen promises that forgetting a device
/// stops this one syncing with it — so the filter belongs where every dialler
/// and every answerer will pass through it.
pub fn peers_to_dial(conn: &Connection) -> Result<Vec<PeerDial>, String> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {PEER_DIAL_COLS} FROM peers WHERE deleted_at IS NULL ORDER BY paired_at"
        ))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], peer_row)
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

/// Who this is, by the key the handshake authenticated.
///
/// Identity comes from the key and never from anything the peer announced about
/// itself. A forgotten device is `None`, which is what makes the promise on the
/// Household screen true on the inbound path as well as the outbound one.
pub fn peer_by_static_pk(conn: &Connection, pk: &[u8]) -> Result<Option<PeerDial>, String> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {PEER_DIAL_COLS} FROM peers WHERE static_pk = ?1 AND deleted_at IS NULL"
        ))
        .map_err(|e| e.to_string())?;
    let mut rows = stmt.query([pk]).map_err(|e| e.to_string())?;
    let got = match rows.next().map_err(|e| e.to_string())? {
        Some(r) => Some(peer_row(r).map_err(|e| e.to_string())?),
        None => None,
    };
    Ok(got)
}

/// Write a device into the household, or bring a forgotten one back.
///
/// UPSERT on `device_id`, clearing `deleted_at`: a device that was removed and
/// pairs again is the same device, and re-admitting it as a stranger would give
/// the household two rows for one phone and two watermarks for one feed.
///
/// A `static_pk` already in the household under a DIFFERENT `device_id` is
/// refused with a sentence rather than a constraint code, because it has a real
/// cause worth naming.
pub fn pair_peer(
    conn: &Connection,
    device_id: &str,
    name: &str,
    static_pk: &[u8],
    addr: Option<(&str, u16)>,
) -> Result<(), String> {
    if static_pk.len() != 32 {
        return Err("that device did not present a household key this app can use".into());
    }
    let clash: Option<String> = conn
        .query_row(
            "SELECT device_id FROM peers WHERE static_pk = ?1",
            [static_pk],
            |r| r.get(0),
        )
        .ok();
    if let Some(other) = clash {
        if other != device_id {
            return Err("another device in this household already uses that key — this looks \
                        like a copy of an app data folder rather than a second device"
                .into());
        }
    }
    let now = now_iso(conn)?;
    conn.execute(
        "INSERT INTO peers (device_id, name, static_pk, paired_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (device_id) DO UPDATE SET
           name = excluded.name,
           static_pk = excluded.static_pk,
           deleted_at = NULL",
        rusqlite::params![device_id, name, static_pk, now],
    )
    .map_err(|e| format!("writing {name} into the household: {e}"))?;
    if let Some((a, p)) = addr {
        note_seen(conn, device_id, a, p)?;
    }
    Ok(())
}

/// Remember where a peer answered from, without touching any watermark.
///
/// The port is the one the peer ANNOUNCED it listens on, never the ephemeral
/// source port a connection arrived from — dialling that would miss every time,
/// costing a connect timeout plus a whole subnet sweep on every sync. A device
/// that is not listening announces 0, and there is nothing to remember about
/// that, so it is quietly not written rather than refused.
pub fn note_seen(conn: &Connection, device_id: &str, addr: &str, port: u16) -> Result<(), String> {
    if port == 0 {
        return Ok(());
    }
    let now = now_iso(conn)?;
    conn.execute(
        "UPDATE peers SET last_addr = ?2, last_port = ?3, last_addr_at = ?4 WHERE device_id = ?1",
        rusqlite::params![device_id, addr, port, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Say that a session with this peer completed.
///
/// Without this a wholly successful sync still leaves a grey pip and "paired,
/// not synced yet" on the Household screen, because `list_peers` reads
/// `last_synced_at` and nothing else would ever have written it.
pub fn note_synced(conn: &Connection, device_id: &str) -> Result<(), String> {
    let now = now_iso(conn)?;
    conn.execute(
        "UPDATE peers SET last_synced_at = ?2 WHERE device_id = ?1",
        rusqlite::params![device_id, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A plain one-tablet multivitamin: one panel line, in the app's own units.
    fn multivit() -> Supplement {
        Supplement {
            id: String::new(),
            name: "Multivitamin".into(),
            brand: None,
            unit_noun: "tablet".into(),
            serving_units: 1.0,
            serving_label: Some("1 tablet".into()),
            default_units: Some(1.0),
            regime: "us".into(),
            panel_complete: false,
            other_ingredients: None,
            barcode: None,
            photo_panel: None,
            photo_ingredients: None,
            actives: vec![],
            nutrients: vec![SupplementNutrient {
                nutrient_id: 1178, // vitamin B12
                position: 0,
                label_amount: 1000.0,
                label_unit: "ug".into(),
                label_form: "unspecified".into(),
                kind: "measured".into(),
                amount: Some(1000.0),
                upper: None,
                convert_note: None,
            }],
        }
    }

    fn db() -> Connection {
        db_for(SCHEMA, SCHEMA_VERSION)
    }

    fn db_for(schema: &str, version: i64) -> Connection {
        let c = Connection::open_in_memory().unwrap();
        // Match production: foreign keys on, so a log entry cannot point at a
        // recipe that does not exist.
        c.pragma_update(None, "foreign_keys", "ON").unwrap();
        c.execute_batch(schema).unwrap();
        // Also match production: `open` mints an identity and installs the
        // change-tracking triggers, and `SCHEMA` does neither. Without them a
        // helping out of a pot fails its NOT NULL and nothing is ever tracked
        // — so a test would be measuring a database the app is never in.
        ensure_device_identity(&c).unwrap();
        install_sync_triggers(&c).unwrap();
        c.pragma_update(None, "user_version", version).unwrap();
        c
    }

    fn db_v28() -> Connection {
        // v28 had the same columns but required a bottle for every drink of
        // water. Earlier fixtures that drop ml also need that older CHECK.
        let mut sql = SCHEMA.to_owned();
        let start = sql.find("CONSTRAINT water_source CHECK").unwrap();
        let end = start + sql[start..].find("\n  ),").unwrap() + "\n  )".len();
        sql.replace_range(start..end, "CHECK ((source_kind = 'water') = (bottle_id IS NOT NULL))");
        let c = db_for(&sql, 28);
        c.execute_batch(
            "CREATE INDEX idx_log_cuisine ON log_entries(cuisine_key)
               WHERE deleted_at IS NULL AND cuisine_key IS NOT NULL;
             CREATE INDEX idx_log_cook ON log_entries(cook_id)
               WHERE deleted_at IS NULL AND cook_id IS NOT NULL;",
        ).unwrap();
        c
    }

    fn ing(desc: &str, fdc: Option<i64>, raw: f64) -> RecipeIngredient {
        RecipeIngredient {
            id: String::new(),
            position: 0,
            fdc_id: fdc,
            custom_food_id: None,
            description: desc.into(),
            raw_g: raw,
            optional: false,
            to_taste: false,
        }
    }

    /// The shape shipped before recipes existed.
    const SCHEMA_V0: &str = r#"
    CREATE TABLE log_entries (
      id TEXT PRIMARY KEY, logged_on TEXT NOT NULL, meal TEXT NOT NULL,
      fdc_id INTEGER NOT NULL, description TEXT NOT NULL,
      grams REAL NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      deleted_at TEXT
    );"#;

    fn measured(id: i64, amount: f64) -> CustomNutrient {
        CustomNutrient {
            nutrient_id: id,
            kind: "measured".into(),
            amount: Some(amount),
            upper: None,
            printed_pct: None, label_form: None,
        }
    }

    fn bounded(id: i64, kind: &str, upper: f64) -> CustomNutrient {
        CustomNutrient {
            nutrient_id: id,
            kind: kind.into(),
            amount: None,
            upper: Some(upper),
            printed_pct: None, label_form: None,
        }
    }

    /// A food as transcribed off a pack: everything the label does not print is
    /// simply not in `nutrients`.
    fn pack(name: &str, serving_g: f64, nutrients: Vec<CustomNutrient>) -> CustomFood {
        CustomFood {
            id: String::new(),
            name: name.into(),
            brand: None,
            overrides_fdc_id: None,
            serving_g,
            serving_ml: None,
            serving_pieces: None,
            piece_noun: None,
            serving_label: None,
            ingredients: None,
            barcode: None,
            photo_label: None,
            photo_ingredients: None,
            nutrients,
            import_only: false,
            dv_basis: "current".into(),
        }
    }

    /// The shape shipped before vessels existed: recipes, but no tare columns.
    const SCHEMA_V1: &str = r#"
    CREATE TABLE recipes (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, yield_g REAL NOT NULL,
      servings REAL NOT NULL, notes TEXT, created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL, deleted_at TEXT
    );
    CREATE TABLE log_entries (
      id TEXT PRIMARY KEY, logged_on TEXT NOT NULL,
      meal TEXT NOT NULL CHECK (meal IN ('breakfast','lunch','dinner','snack')),
      source_kind TEXT NOT NULL DEFAULT 'food' CHECK (source_kind IN ('food','recipe')),
      fdc_id INTEGER, recipe_id TEXT REFERENCES recipes(id),
      description TEXT NOT NULL, grams REAL NOT NULL CHECK (grams > 0),
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
      CHECK ((source_kind = 'food')   = (fdc_id    IS NOT NULL)),
      CHECK ((source_kind = 'recipe') = (recipe_id IS NOT NULL))
    );"#;

    /// The shape shipped before custom foods existed: recipes and tares, but
    /// only two kinds of source.
    const SCHEMA_V2: &str = r#"
    CREATE TABLE recipes (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, yield_g REAL NOT NULL,
      servings REAL NOT NULL, notes TEXT, created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL, deleted_at TEXT
    );
    CREATE TABLE log_entries (
      id TEXT PRIMARY KEY, logged_on TEXT NOT NULL,
      meal TEXT NOT NULL CHECK (meal IN ('breakfast','lunch','dinner','snack')),
      source_kind TEXT NOT NULL DEFAULT 'food' CHECK (source_kind IN ('food','recipe')),
      fdc_id INTEGER, recipe_id TEXT REFERENCES recipes(id),
      description TEXT NOT NULL, grams REAL NOT NULL CHECK (grams > 0),
      gross_g REAL, tare_g REAL, tare_note TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
      CHECK ((source_kind = 'food')   = (fdc_id    IS NOT NULL)),
      CHECK ((source_kind = 'recipe') = (recipe_id IS NOT NULL)),
      CHECK ((gross_g IS NULL) = (tare_g IS NULL)),
      CHECK (gross_g IS NULL OR gross_g > tare_g)
    );"#;

    /// The shape currently shipped, and therefore the upgrade path every
    /// existing user will actually take. The other three fixtures cover
    /// databases that may no longer exist in the wild; this one certainly does.
    const SCHEMA_V3: &str = r#"
    CREATE TABLE recipes (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, yield_g REAL NOT NULL,
      servings REAL NOT NULL, notes TEXT, created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL, deleted_at TEXT
    );
    CREATE TABLE custom_foods (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, brand TEXT, overrides_fdc_id INTEGER,
      serving_g REAL NOT NULL CHECK (serving_g > 0), serving_label TEXT,
      ingredients TEXT, barcode TEXT, photo_label TEXT, photo_ingredients TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
    );
    -- A real v3 database already has this index, built by the SCHEMA that
    -- shipped at the time. It matters here: SCHEMA now defines idx_cf_live
    -- with a WHERE clause over import_only, and `CREATE INDEX IF NOT EXISTS`
    -- only skips column resolution when an index of that name is already
    -- found — so without this, the fixture would not exercise what an actual
    -- upgrade sees, and would instead hit a "no such column" error that a real
    -- v3 database never would.
    CREATE INDEX idx_cf_live ON custom_foods(name) WHERE deleted_at IS NULL;
    CREATE TABLE log_entries (
      id TEXT PRIMARY KEY, logged_on TEXT NOT NULL,
      meal TEXT NOT NULL CHECK (meal IN ('breakfast','lunch','dinner','snack')),
      source_kind TEXT NOT NULL DEFAULT 'food'
        CHECK (source_kind IN ('food','recipe','custom')),
      fdc_id INTEGER, recipe_id TEXT REFERENCES recipes(id),
      custom_food_id TEXT REFERENCES custom_foods(id),
      description TEXT NOT NULL, grams REAL NOT NULL CHECK (grams > 0),
      gross_g REAL, tare_g REAL, tare_note TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
      CHECK ((source_kind = 'food')   = (fdc_id    IS NOT NULL)),
      CHECK ((source_kind = 'recipe') = (recipe_id IS NOT NULL)),
      CHECK ((source_kind = 'custom') = (custom_food_id IS NOT NULL)),
      CHECK ((gross_g IS NULL) = (tare_g IS NULL)),
      CHECK (gross_g IS NULL OR gross_g > tare_g)
    );"#;

    #[test]
    fn migrates_a_v0_database_straight_to_v5_without_losing_a_single_entry() {
        let mut c = Connection::open_in_memory().unwrap();
        c.execute_batch(SCHEMA_V0).unwrap();
        for (i, d) in ["Cheddar", "Broccoli", "Idli"].iter().enumerate() {
            c.execute(
                "INSERT INTO log_entries
                   (id,logged_on,meal,fdc_id,description,grams,created_at,updated_at)
                 VALUES (?1,'2026-09-04','lunch',?2,?3,100.0,'t','t')",
                rusqlite::params![format!("e{i}"), 1000 + i as i64, d],
            )
            .unwrap();
        }
        // A soft-deleted row must survive too, or a future sync loses the deletion.
        c.execute("UPDATE log_entries SET deleted_at='t' WHERE id='e2'", []).unwrap();

        c.execute_batch(SCHEMA).unwrap();
        migrate(&mut c).unwrap();

        // All three arms must land in the one pass: v0 knows nothing of
        // recipes, of tares, or of the user's own foods.
        let cols = columns(&c, "log_entries").unwrap();
        assert!(cols.contains(&"source_kind".to_string()));
        assert!(cols.contains(&"recipe_id".to_string()));
        assert!(cols.contains(&"gross_g".to_string()));
        assert!(cols.contains(&"tare_g".to_string()));
        assert!(cols.contains(&"tare_note".to_string()));
        assert!(cols.contains(&"custom_food_id".to_string()));
        assert!(columns(&c, "custom_foods")
            .unwrap()
            .contains(&"import_only".to_string()));

        let n: i64 = c
            .query_row("SELECT COUNT(*) FROM log_entries", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 3, "every row must survive, soft-deleted included");

        let (desc, kind, fdc): (String, String, i64) = c
            .query_row(
                "SELECT description, source_kind, fdc_id FROM log_entries WHERE id='e0'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!((desc.as_str(), kind.as_str(), fdc), ("Cheddar", "food", 1000));

        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);

        // The rebuild must have carried the CHECK constraints across, not just
        // the columns — ALTER TABLE ADD COLUMN could not have done this. Driven
        // through raw SQL rather than `add`, because `Source` now makes a
        // sourceless entry unrepresentable in Rust and the point here is that
        // the TABLE refuses it too.
        assert!(c
            .execute(
                "INSERT INTO log_entries
                   (id,logged_on,meal,source_kind,description,grams,created_at,updated_at)
                 VALUES ('bad','2026-09-04','lunch','food','Neither',10.0,'t','t')",
                [],
            )
            .is_err());
        // The v4 CHECKs specifically: a supplement may not carry a mass, and a
        // food may not be stored without one. The second is the one that would
        // silently stop being enforced if `grams REAL CHECK (grams > 0)` had
        // been left as-is — SQLite passes a CHECK that evaluates to NULL.
        assert!(c
            .execute(
                "INSERT INTO log_entries
                   (id,logged_on,meal,source_kind,supplement_id,description,grams,units,
                    created_at,updated_at)
                 VALUES ('bad2','2026-09-04','lunch','supplement','s1','Pill',1.0,1.0,'t','t')",
                [],
            )
            .is_err());
        assert!(c
            .execute(
                "INSERT INTO log_entries
                   (id,logged_on,meal,source_kind,fdc_id,description,created_at,updated_at)
                 VALUES ('bad3','2026-09-04','lunch','food',1,'No weight','t','t')",
                [],
            )
            .is_err());
        // Including the v2 ones: a net weight without its scale reading is not
        // a representable row.
        assert!(c
            .execute(
                "UPDATE log_entries SET gross_g = 400.0 WHERE id = 'e0'",
                []
            )
            .is_err());
    }

    #[test]
    fn migrates_a_v15_pot_keeping_the_divisor_it_was_already_portioned_by() {
        // The upgrade that takes the cooked weight off every ingredient. What
        // must not move is what a portion divides by: before this, an unweighed
        // pot was divided by the sum of its lines' cooked weights, and that sum
        // has to survive the column it was made of being dropped.
        let mut c = Connection::open_in_memory().unwrap();
        c.pragma_update(None, "foreign_keys", "ON").unwrap();
        c.execute_batch(SCHEMA).unwrap();
        // Put the two tables back in their v15 shape. `SCHEMA` has just built
        // them without `cooked_g`, which is exactly the mixed state the split
        // guards exist for -- `cooks` is already new while these are old.
        c.execute_batch(
            r#"
            DROP TABLE cook_ingredients;
            CREATE TABLE cook_ingredients (
              id TEXT PRIMARY KEY,
              cook_id TEXT NOT NULL REFERENCES cooks(id) ON DELETE CASCADE,
              position INTEGER NOT NULL, fdc_id INTEGER, description TEXT NOT NULL,
              planned_g REAL NOT NULL, raw_g REAL NOT NULL, cooked_g REAL NOT NULL,
              substituted_for TEXT
            );
            DROP TABLE recipe_ingredients;
            CREATE TABLE recipe_ingredients (
              id TEXT PRIMARY KEY,
              recipe_id TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
              position INTEGER NOT NULL, fdc_id INTEGER, description TEXT NOT NULL,
              raw_g REAL NOT NULL, cooked_g REAL NOT NULL,
              optional INTEGER NOT NULL DEFAULT 0
            );
            ALTER TABLE cooks DROP COLUMN expected_yield_g;

            INSERT INTO recipes (id,name,yield_g,notes,created_at,updated_at)
              VALUES ('r1','Rajma',900,NULL,'t','t');
            INSERT INTO recipe_ingredients
              (id,recipe_id,position,fdc_id,description,raw_g,cooked_g,optional)
              VALUES ('ri1','r1',0,16033,'Kidney beans, dry',300,900,0);

            INSERT INTO cooks (id,recipe_id,name,cooked_on,cooked_at,scale,created_at,updated_at)
              VALUES ('c1','r1','Rajma','2026-09-04','t',1,'t','t');
            INSERT INTO cook_ingredients
              (id,cook_id,position,fdc_id,description,planned_g,raw_g,cooked_g,substituted_for)
              VALUES ('ci1','c1',0,16033,'Kidney beans, dry',900,300,900,NULL);
            "#,
        )
        .unwrap();
        c.pragma_update(None, "user_version", 15).unwrap();

        migrate(&mut c).unwrap();
        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);

        let pot = get_cook(&c, "c1").unwrap();
        assert_eq!(
            pot.ingredients[0].planned_g, 300.0,
            "`planned_g` was a cooked figure and is now a raw one, so it is \
             converted by the line's own ratio rather than copied across — \
             900 g of cooked rajma was 300 g of dry bean"
        );
        assert_eq!(
            pot.yield_g, 900.0,
            "an unweighed pot divided by 900 g before the migration and must \
             divide by 900 g after it"
        );
        assert_eq!(pot.expected_yield_g, 900.0);
        assert_eq!(
            pot.ingredients[0].raw_g, 300.0,
            "the weight that survives is the one that was actually weighed"
        );

        let r = get_recipe(&c, "r1").unwrap();
        assert_eq!(r.ingredients[0].raw_g, 300.0);
        assert_eq!(
            r.yield_g, 900.0,
            "`recipes.yield_g` already held the cooked batch weight, so it is \
             not touched"
        );

        // And the shape is genuinely gone, not merely unread.
        assert!(!columns(&c, "recipe_ingredients")
            .unwrap()
            .iter()
            .any(|x| x == "cooked_g"));
        assert!(!columns(&c, "cook_ingredients")
            .unwrap()
            .iter()
            .any(|x| x == "cooked_g"));
    }

    #[test]
    fn a_portion_is_valued_on_what_went_in_raw_not_on_what_the_pot_weighs() {
        // The arithmetic the whole change rests on. 300 g of dry rajma swells to
        // a 900 g pot; a third of that pot is a third of the beans, which is
        // 100 g of DRY bean -- not 300 g of anything.
        //
        // Reading the 300 g helping as 300 g of dry bean is the threefold error
        // this app exists to avoid, and it is what a per-line cooked weight
        // invited every time someone guessed one.
        let mut c = db();
        let rid = save_recipe(
            &mut c, "Rajma", 900.0, None, None,
            &[ing("Kidney beans, dry", Some(16033), 300.0)], &[], &Tags::default(),
        )
        .unwrap();
        let cid = save_cook(
            &mut c,
            None,
            &CookInput {
                recipe_id: Some(rid),
                name: "Rajma".into(),
                cooked_on: "2026-09-04".into(),
                scale: 1.0,
                gross_g: None,
                vessel_ids: Vec::new(),
                weighed_yield_g: None,
                expected_yield_g: 900.0,
                notes: None,
                defaults: Tags::default(),
                ingredients: vec![CookIngredient {
                    id: String::new(),
                    position: 0,
                    fdc_id: Some(16033),
                    custom_food_id: None,
                    description: "Kidney beans, dry".into(),
                    planned_g: 300.0,
                    raw_g: 300.0,
                    substituted_for: None,
                    to_taste: false,
                    taste_factor: None,
                }],
            },
        )
        .unwrap();

        let pot = get_cook(&c, &cid).unwrap();
        assert_eq!(pot.yield_g, 900.0, "the recipe says the dish comes out at 900 g");
        assert_eq!(
            pot.ingredients.iter().map(|i| i.raw_g).sum::<f64>(),
            300.0,
            "and the lines still add to the 300 g of dry bean that went in"
        );
    }

    #[test]
    fn a_recipe_line_may_be_one_of_the_users_own_foods() {
        // The generic reference data does not stock everybody's kitchen. USDA
        // has forty-two rows matching "tofu" and none of them is the block this
        // user actually buys, so a recipe has to be able to name the pack they
        // transcribed themselves.
        let mut c = db();
        let tofu = save_custom_food(
            &mut c,
            None,
            &pack("Costco extra-firm tofu", 85.0, vec![measured(1008, 90.0)]),
        )
        .unwrap();

        let rid = save_recipe(
            &mut c, "Tofu bhurji", 600.0, None, None,
            &[
                RecipeIngredient {
                    id: String::new(), position: 0, fdc_id: None,
                    custom_food_id: Some(tofu.clone()),
                    description: "Costco extra-firm tofu".into(),
                    raw_g: 400.0, optional: false,
                    to_taste: false,
                },
                ing("Onions, raw", Some(170000), 120.0),
            ],
            &[], &Tags::default(),
        )
        .unwrap();

        let r = get_recipe(&c, &rid).unwrap();
        assert_eq!(r.ingredients[0].custom_food_id.as_deref(), Some(&tofu[..]));
        assert_eq!(
            r.ingredients[0].fdc_id, None,
            "a line is one kind of food or the other, never both at once"
        );
        assert_eq!(
            r.ingredients[1].custom_food_id, None,
            "and a reference line is untouched by the new column"
        );
    }

    #[test]
    fn an_ingredient_naming_both_kinds_of_food_is_refused_with_the_line_named() {
        // Two answers for what a line is made of, and nothing downstream could
        // choose between them. Refused in Rust as well as by the column CHECK,
        // so the message says which line rather than quoting a constraint.
        let mut c = db();
        let own = save_custom_food(&mut c, None, &pack("Costco extra-firm tofu", 85.0, vec![]))
            .unwrap();
        let both = RecipeIngredient {
            id: String::new(), position: 0, fdc_id: Some(170000),
            custom_food_id: Some(own.clone()),
            description: "Tofu".into(), raw_g: 400.0, optional: false,
            to_taste: false,
        };
        let err = save_recipe(
            &mut c, "Confused", 600.0, None, None, &[both.clone()], &[], &Tags::default(),
        )
        .unwrap_err();
        assert!(err.contains("Tofu"), "the message must name the line: {err}");

        // And the same on a pot, which takes its lines by a different path.
        let err = save_cook(
            &mut c,
            None,
            &CookInput {
                recipe_id: None, name: "Confused".into(), cooked_on: "2026-09-12".into(),
                scale: 1.0, gross_g: None, vessel_ids: Vec::new(), weighed_yield_g: None,
                expected_yield_g: 600.0, notes: None, defaults: Tags::default(),
                ingredients: vec![CookIngredient {
                    id: String::new(), position: 0, fdc_id: Some(170000),
                    custom_food_id: Some(own),
                    description: "Tofu".into(), planned_g: 400.0, raw_g: 400.0,
                    substituted_for: None,
                    to_taste: false,
                    taste_factor: None,
                }],
            },
        )
        .unwrap_err();
        assert!(err.contains("Tofu"), "the message must name the line: {err}");
    }

    /// v19 -> v20 writes beside each portion already taken from a pot whether
    /// the pot had been weighed — only where the pot still shows it without
    /// doubt, and never a figure.
    #[test]
    fn migrates_a_v19_portion_saying_whether_its_pot_was_weighed() {
        let mut c = db();
        c.execute_batch(
            r#"
            DROP TABLE entry_snapshots;
            CREATE TABLE entry_snapshots (
              entry_id   TEXT PRIMARY KEY REFERENCES log_entries(id) ON DELETE CASCADE,
              frozen_at  TEXT NOT NULL,
              basis      TEXT NOT NULL CHECK (basis IN ('logged','backfilled','corrected')),
              corrected_at TEXT,
              recipe_name     TEXT,
              recipe_yield_g  REAL CHECK (recipe_yield_g IS NULL OR recipe_yield_g > 0),
              recipe_servings REAL CHECK (recipe_servings IS NULL OR recipe_servings > 0)
            );
            INSERT INTO cooks (id,name,cooked_on,cooked_at,scale,expected_yield_g,weighed_yield_g,
                               created_at,updated_at)
              VALUES ('weighed','Dal','2026-09-01','t',1,1680,1500,'t','t'),
                     ('never','Rajma','2026-09-01','t',1,1680,NULL,'t','t'),
                     ('later','Sambar','2026-09-01','t',1,1680,1500,'t','t'),
                     ('replanned','Kadhi','2026-09-01','t',1,1680,NULL,'t','t');
            "#,
        )
        .unwrap();
        // What each portion was divided by when it was frozen. The third pot
        // was weighed only after its portion had been divided by the estimate;
        // the fourth was re-planned after its portion was taken.
        let mut ids = Vec::new();
        for (pot, divisor) in [("weighed", 1500.0), ("never", 1680.0), ("later", 1680.0), ("replanned", 1600.0)] {
            let id = add(
                &c, "2026-09-02", Some("lunch"), Source::Cook(pot), pot,
                Quantity::Grams(210.0), None, &Tags::default(),
            )
            .unwrap();
            c.execute(
                "INSERT INTO entry_snapshots (entry_id, frozen_at, basis, recipe_name, recipe_yield_g)
                 VALUES (?1, 't', 'logged', ?2, ?3)",
                rusqlite::params![id, pot, divisor],
            )
            .unwrap();
            ids.push(id);
        }
        c.pragma_update(None, "user_version", 19).unwrap();

        migrate(&mut c).unwrap();
        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);

        let snaps = day_snapshots(&c, "2026-09-02").unwrap();
        let read = |id: &str| snaps[id].recipe.clone().unwrap();
        assert_eq!(read(&ids[0]).yield_weighed, Some(true), "divided by the weighing the pot carries");
        assert_eq!(read(&ids[1]).yield_weighed, Some(false), "divided by the estimate of a pot never weighed");
        assert_eq!(
            read(&ids[2]).yield_weighed,
            Some(false),
            "divided by the estimate, so taken before the weighing, whatever the pot says now"
        );
        assert_eq!(read(&ids[3]).yield_weighed, None, "matches neither, so it is not guessed at");
        for (id, divisor) in ids.iter().zip([1500.0, 1680.0, 1680.0, 1600.0]) {
            assert_eq!(read(id).yield_g, divisor, "a label is written; no figure moves");
        }
    }

    #[test]
    fn migrates_a_v16_recipe_and_leaves_every_line_the_reference_food_it_was() {
        // Nothing existing moves: every line written before own foods could be
        // ingredients is a reference food and stays one.
        let mut c = Connection::open_in_memory().unwrap();
        c.pragma_update(None, "foreign_keys", "ON").unwrap();
        c.execute_batch(SCHEMA).unwrap();
        c.execute_batch(
            r#"
            DROP TABLE recipe_ingredients;
            CREATE TABLE recipe_ingredients (
              id TEXT PRIMARY KEY,
              recipe_id TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
              position INTEGER NOT NULL, fdc_id INTEGER, description TEXT NOT NULL,
              raw_g REAL NOT NULL, optional INTEGER NOT NULL DEFAULT 0
            );
            DROP TABLE cook_ingredients;
            CREATE TABLE cook_ingredients (
              id TEXT PRIMARY KEY,
              cook_id TEXT NOT NULL REFERENCES cooks(id) ON DELETE CASCADE,
              position INTEGER NOT NULL, fdc_id INTEGER, description TEXT NOT NULL,
              planned_g REAL NOT NULL, raw_g REAL NOT NULL, substituted_for TEXT
            );
            INSERT INTO recipes (id,name,yield_g,notes,created_at,updated_at)
              VALUES ('r1','Rajma',900,NULL,'t','t');
            INSERT INTO recipe_ingredients
              (id,recipe_id,position,fdc_id,description,raw_g,optional)
              VALUES ('ri1','r1',0,16033,'Kidney beans, dry',300,0);
            INSERT INTO cooks
              (id,recipe_id,name,cooked_on,cooked_at,scale,expected_yield_g,created_at,updated_at)
              VALUES ('c1','r1','Rajma','2026-09-04','t',1,900,'t','t');
            INSERT INTO cook_ingredients
              (id,cook_id,position,fdc_id,description,planned_g,raw_g,substituted_for)
              VALUES ('ci1','c1',0,16033,'Kidney beans, dry',300,300,NULL);
            "#,
        )
        .unwrap();
        c.pragma_update(None, "user_version", 16).unwrap();

        migrate(&mut c).unwrap();
        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);

        let r = get_recipe(&c, "r1").unwrap();
        assert_eq!(r.ingredients[0].fdc_id, Some(16033));
        assert_eq!(r.ingredients[0].custom_food_id, None);
        assert_eq!(r.ingredients[0].raw_g, 300.0);
        let pot = get_cook(&c, "c1").unwrap();
        assert_eq!(pot.ingredients[0].fdc_id, Some(16033));
        assert_eq!(pot.ingredients[0].custom_food_id, None);

        // And the pairing is enforced from here on, not merely declared.
        assert!(
            c.execute(
                "INSERT INTO recipe_ingredients
                   (id,recipe_id,position,fdc_id,custom_food_id,description,raw_g,optional)
                 VALUES ('ri2','r1',1,16033,'whatever','Both',10,0)",
                [],
            )
            .is_err(),
            "a line naming both kinds of food must be unrepresentable"
        );
    }

    #[test]
    fn deleting_a_recipe_does_not_break_days_that_already_used_it() {
        let mut c = db();
        let rid = save_recipe(
            &mut c, "Rajma chawal", 1212.0, Some(4.0), None,
            &[ing("Kidney beans, dry", Some(16033), 128.0)], &[],
            &Tags::default(),
        )
        .unwrap();
        add(&c, "2026-08-16", Some("lunch"), Source::Recipe(&rid), "Rajma chawal",
            Quantity::Grams(303.0), None, &Tags::default()).unwrap();
        delete_recipe(&c, &rid).unwrap();

        // Gone from the picker...
        assert!(list_recipes(&c).unwrap().is_empty());
        assert!(get_recipe(&c, &rid).is_err());
        // ...but a day that already used it must still resolve, or history
        // vanishes because of an edit made today.
        let r = get_recipe_for_history(&c, &rid).expect("past days must still expand");
        assert_eq!(r.name, "Rajma chawal");
        assert_eq!(r.ingredients.len(), 1);
        assert_eq!(day(&c, "2026-08-16").unwrap().len(), 1);
    }

    #[test]
    fn migrates_a_v3_database_and_only_then_accepts_a_dose() {
        // The upgrade every existing user takes. Before it, a supplement row is
        // impossible; after it, one is storable and every weighed entry still
        // reads exactly as it did.
        let mut c = Connection::open_in_memory().unwrap();
        c.pragma_update(None, "foreign_keys", "ON").unwrap();
        c.execute_batch(SCHEMA_V3).unwrap();
        c.execute(
            "INSERT INTO log_entries
               (id,logged_on,meal,source_kind,fdc_id,description,grams,
                gross_g,tare_g,tare_note,created_at,updated_at)
             VALUES ('e0','2026-09-04','lunch','food',1000,'Rajma',300.0,
                     420.0,120.0,'steel katori','t','t')",
            [],
        )
        .unwrap();

        c.execute_batch(SCHEMA).unwrap();
        migrate(&mut c).unwrap();

        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);

        // The weighed entry survived with its provenance intact.
        let e = &day(&c, "2026-09-04").unwrap()[0];
        assert_eq!(e.grams, Some(300.0));
        assert_eq!(e.gross_g, Some(420.0));
        assert_eq!(e.tare_note.as_deref(), Some("steel katori"));
        // ...and gained the new fields as "not recorded" rather than as a value.
        assert_eq!(e.units, None);
        assert_eq!(e.origin, None);
        assert_eq!(e.cuisine, None);

        // The point of the migration: a dose is now representable.
        let sid = save_supplement(&mut c, None, &multivit()).unwrap();
        add(
            &c, "2026-09-04", Some("snack"), Source::Supplement(&sid), "Multivitamin",
            Quantity::Units(2.0), None, &Tags::default(),
        )
        .unwrap();
        let entries = day(&c, "2026-09-04").unwrap();
        let pill = entries.iter().find(|e| e.source_kind == "supplement").unwrap();
        assert_eq!(pill.units, Some(2.0));
        assert_eq!(pill.grams, None, "a dose carries no mass, not a zero mass");
    }

    /// The shape shipped before bulk import existed: custom_foods with no
    /// `import_only` column. Minimal on purpose — this migration touches only
    /// this one table, and every other table SCHEMA creates fresh (`CREATE
    /// TABLE IF NOT EXISTS`) already carries the current, already-migrated
    /// shape.
    const SCHEMA_V4: &str = r#"
    CREATE TABLE custom_foods (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, brand TEXT, overrides_fdc_id INTEGER,
      serving_g REAL NOT NULL CHECK (serving_g > 0), serving_label TEXT,
      ingredients TEXT, barcode TEXT, photo_label TEXT, photo_ingredients TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
    );
    -- See the identical comment on SCHEMA_V3's own idx_cf_live: a real v4
    -- database already has this index, and only its presence lets
    -- `CREATE INDEX IF NOT EXISTS` in the current SCHEMA skip past a WHERE
    -- clause this table cannot yet satisfy.
    CREATE INDEX idx_cf_live ON custom_foods(name) WHERE deleted_at IS NULL;"#;

    #[test]
    fn migrates_a_v4_database_and_only_then_hides_an_imported_food() {
        // The upgrade every existing user takes for bulk import. Before it,
        // `import_only` does not exist at all; after it, an old row reads back
        // as a normal, visible food, and a new import-only one hides itself
        // from search and "My foods" without needing a second migration.
        let mut c = Connection::open_in_memory().unwrap();
        c.execute_batch(SCHEMA_V4).unwrap();
        c.execute(
            "INSERT INTO custom_foods (id,name,serving_g,created_at,updated_at)
             VALUES ('f0','Homemade granola',100.0,'t','t')",
            [],
        )
        .unwrap();

        c.execute_batch(SCHEMA).unwrap();
        migrate(&mut c).unwrap();

        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);
        assert!(columns(&c, "custom_foods")
            .unwrap()
            .contains(&"import_only".to_string()));

        // The pre-existing row survived and defaulted to visible.
        let foods = list_custom_foods(&c).unwrap();
        assert_eq!(foods.len(), 1);
        assert_eq!(foods[0].name, "Homemade granola");
        assert!(!foods[0].import_only);

        // The point of the migration: an imported row can now say so, and
        // doing so hides it from the same list.
        let mut imported = pack("Imported — 2024-01-15", 100.0, vec![]);
        imported.import_only = true;
        save_custom_food(&mut c, None, &imported).unwrap();
        let names: Vec<String> = list_custom_foods(&c).unwrap().into_iter().map(|f| f.name).collect();
        assert_eq!(
            names,
            vec!["Homemade granola"],
            "an import-only food must not clutter My foods"
        );
    }

    /// `log_entries` as it stood at v10: five sources, no `cook_id`.
    ///
    /// Only the columns the migration reads. The FK targets are omitted so the
    /// fixture needs no other tables — with `foreign_keys` OFF during a rebuild
    /// this is exactly what the real arm sees.
    const SCHEMA_V10_LOG: &str = r#"
    CREATE TABLE log_entries (
      id TEXT PRIMARY KEY, logged_on TEXT NOT NULL,
      meal TEXT NOT NULL CHECK (meal IN ('breakfast','lunch','dinner','snack')),
      source_kind TEXT NOT NULL DEFAULT 'food'
        CHECK (source_kind IN ('food','recipe','custom','supplement','water')),
      fdc_id INTEGER, recipe_id TEXT, custom_food_id TEXT, supplement_id TEXT,
      bottle_id TEXT,
      description TEXT NOT NULL, grams REAL, units REAL,
      gross_g REAL, tare_g REAL, tare_note TEXT,
      origin TEXT CHECK (origin IS NULL OR
        origin IN ('home','ordered_in','eaten_out','packaged')),
      cuisine TEXT, cuisine_key TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
      CHECK ((source_kind = 'food')   = (fdc_id    IS NOT NULL)),
      CHECK ((source_kind = 'recipe') = (recipe_id IS NOT NULL)),
      CHECK ((source_kind = 'custom') = (custom_food_id IS NOT NULL)),
      CHECK ((source_kind = 'supplement') = (supplement_id IS NOT NULL)),
      CHECK ((source_kind = 'water') = (bottle_id IS NOT NULL)),
      CHECK ((source_kind = 'supplement') = (grams IS NULL)),
      CHECK ((source_kind = 'supplement') = (units IS NOT NULL)),
      CHECK (grams IS NULL OR grams > 0),
      CHECK (units IS NULL OR units > 0),
      CHECK (grams IS NOT NULL OR gross_g IS NULL),
      CHECK ((gross_g IS NULL) = (tare_g IS NULL)),
      CHECK (gross_g IS NULL OR gross_g > tare_g),
      CHECK ((cuisine IS NULL) = (cuisine_key IS NULL))
    );
    -- A real v10 database already has both, built by the SCHEMA that shipped at
    -- the time. Their presence is what lets `CREATE INDEX IF NOT EXISTS` in the
    -- current SCHEMA skip past a column this table does not have yet.
    CREATE INDEX idx_log_day ON log_entries(logged_on) WHERE deleted_at IS NULL;
    CREATE INDEX idx_log_cuisine ON log_entries(cuisine_key)
      WHERE deleted_at IS NULL AND cuisine_key IS NOT NULL;"#;

    #[test]
    fn migrates_a_v10_database_without_losing_an_entry_and_only_then_accepts_a_pot() {
        // The upgrade that makes a cooked pot loggable. Before it there is no
        // `cook_id` at all; after it, every older entry reads back untouched and
        // a portion of a pot can be stored — while an entry claiming to be a
        // cook without naming one is still refused by the new biconditional.
        let mut c = Connection::open_in_memory().unwrap();
        c.execute_batch(SCHEMA_V10_LOG).unwrap();
        c.execute(
            "INSERT INTO log_entries
               (id,logged_on,meal,source_kind,fdc_id,description,grams,
                origin,cuisine,cuisine_key,created_at,updated_at)
             VALUES ('e0','2026-09-04','lunch','food',1,'Cheddar',30.0,
                     'home','South Indian','south indian','t','t')",
            [],
        )
        .unwrap();

        c.execute_batch(SCHEMA).unwrap();
        migrate(&mut c).unwrap();

        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);
        assert!(columns(&c, "log_entries")
            .unwrap()
            .contains(&"cook_id".to_string()));

        // The pre-existing entry survived whole — every column, not just its id.
        let entries = day(&c, "2026-09-04").unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].description, "Cheddar");
        assert_eq!(entries[0].grams, Some(30.0));
        assert_eq!(entries[0].origin.as_deref(), Some("home"));
        assert_eq!(entries[0].cuisine.as_deref(), Some("South Indian"));
        assert_eq!(entries[0].cook_id, None, "it was never a pot");

        // The bottle column the water feature added is still there: this
        // rebuild carries every other feature's columns forward, which is why
        // there is one arm per version and not one arm per feature.
        assert!(columns(&c, "log_entries")
            .unwrap()
            .contains(&"bottle_id".to_string()));

        // And the point of the migration.
        let cid = save_cook(
            &mut c,
            None,
            &CookInput {
                recipe_id: None,
                name: "Rajma".into(),
                cooked_on: "2026-09-04".into(),
                scale: 1.0,
                gross_g: None,
                vessel_ids: Vec::new(),
                weighed_yield_g: Some(900.0),
                expected_yield_g: 900.0,
                notes: None,
                defaults: Tags::default(),
                ingredients: vec![CookIngredient {
                    id: String::new(),
                    position: 0,
                    fdc_id: Some(16033),
                    custom_food_id: None,
                    description: "kidney beans".into(),
                    planned_g: 900.0,
                    raw_g: 300.0,
                    substituted_for: None,
                    to_taste: false,
                    taste_factor: None,
                }],
            },
        )
        .unwrap();
        add(
            &c, "2026-09-04", Some("dinner"), Source::Cook(&cid), "Rajma",
            Quantity::Grams(300.0), None, &Tags::default(),
        )
        .unwrap();
        let after = day(&c, "2026-09-04").unwrap();
        assert_eq!(after.len(), 2);
        let pot = after.iter().find(|e| e.source_kind == "cook").unwrap();
        assert_eq!(pot.cook_id.as_deref(), Some(cid.as_str()));
        assert_eq!(pot.recipe_id, None, "a cook entry names a pot, not a recipe");

        // A row claiming to be a cook and naming none is unrepresentable, not
        // merely discouraged — the same guarantee the other five sources have.
        assert!(
            c.execute(
                "INSERT INTO log_entries
                   (id,logged_on,meal,source_kind,description,grams,created_at,updated_at)
                 VALUES ('bad','2026-09-04','lunch','cook','nothing',10.0,'t','t')",
                [],
            )
            .is_err(),
            "a cook entry must name a cook"
        );
    }

    /// The recipe tables as they stood at v8: `servings` demanded, and no way
    /// to say an ingredient could be skipped.
    const SCHEMA_V8_RECIPES: &str = r#"
    CREATE TABLE recipes (
      id TEXT PRIMARY KEY, name TEXT NOT NULL,
      yield_g REAL NOT NULL CHECK (yield_g > 0),
      servings REAL NOT NULL CHECK (servings > 0),
      notes TEXT, default_origin TEXT, default_cuisine TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
    );
    CREATE TABLE recipe_ingredients (
      id TEXT PRIMARY KEY,
      recipe_id TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
      position INTEGER NOT NULL, fdc_id INTEGER, description TEXT NOT NULL,
      raw_g REAL NOT NULL CHECK (raw_g > 0),
      cooked_g REAL NOT NULL CHECK (cooked_g > 0)
    );
    CREATE INDEX idx_ri_recipe ON recipe_ingredients(recipe_id, position);
    CREATE TABLE recipe_servings (
      id TEXT PRIMARY KEY,
      recipe_id TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
      label TEXT NOT NULL, grams REAL NOT NULL CHECK (grams > 0)
    );"#;

    #[test]
    fn migrates_a_v8_recipe_without_discarding_the_servings_it_was_given() {
        // The upgrade that turns a recipe from a batch into a set of
        // proportions. The count stops being demanded, but a user who already
        // answered must keep their answer: the app no longer asking is not a
        // reason to delete something they said.
        let mut c = Connection::open_in_memory().unwrap();
        c.execute_batch(SCHEMA_V8_RECIPES).unwrap();
        c.execute(
            "INSERT INTO recipes (id,name,yield_g,servings,notes,created_at,updated_at)
             VALUES ('r0','Rajma chawal',1212.0,4.0,NULL,'t','t')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO recipe_ingredients
               (id,recipe_id,position,fdc_id,description,raw_g,cooked_g)
             VALUES ('i0','r0',0,16033,'Kidney beans, dry',128.0,384.0)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO recipe_servings (id,recipe_id,label,grams)
             VALUES ('s0','r0','1 katori',303.0)",
            [],
        )
        .unwrap();

        c.execute_batch(SCHEMA).unwrap();
        migrate(&mut c).unwrap();

        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);
        assert!(
            !column_is_not_null(&c, "recipes", "servings").unwrap(),
            "servings must have stopped being mandatory"
        );

        let r = get_recipe(&c, "r0").unwrap();
        assert_eq!(r.name, "Rajma chawal");
        assert_eq!(
            r.servings,
            Some(4.0),
            "an answer the user already gave survives the migration"
        );
        assert_eq!(r.yield_g, 1212.0);
        assert_eq!(r.ingredients.len(), 1);
        assert_eq!(r.ingredients[0].description, "Kidney beans, dry");
        assert_eq!(
            r.ingredients[0].raw_g, 128.0,
            "the weight that survives every migration is the raw one — it is the \
             only one anybody ever measured"
        );
        assert!(
            !r.ingredients[0].optional,
            "a recipe written before the flag existed said nothing about which \
             lines could be skipped, so every one of them stays required"
        );
        assert_eq!(r.serving_options.len(), 1, "named portions are untouched");

        // And the point of the migration: a recipe need not answer at all.
        let id = save_recipe(
            &mut c,
            "Sambar",
            600.0,
            None,
            None,
            &[ing("Toor dal", Some(16101), 100.0)],
            &[],
            &Tags::default(),
        )
        .unwrap();
        assert_eq!(get_recipe(&c, &id).unwrap().servings, None);
    }

    /// The shape log_entries had at v9: exactly the v3→v4 rebuild, unchanged
    /// since — nothing between v4 and v9 touched this table.
    const SCHEMA_V9: &str = r#"
    CREATE TABLE log_entries (
      id          TEXT PRIMARY KEY,
      logged_on   TEXT NOT NULL,
      meal        TEXT NOT NULL CHECK (meal IN ('breakfast','lunch','dinner','snack')),
      source_kind TEXT NOT NULL DEFAULT 'food'
                    CHECK (source_kind IN ('food','recipe','custom','supplement')),
      fdc_id      INTEGER,
      recipe_id   TEXT REFERENCES recipes(id),
      custom_food_id TEXT REFERENCES custom_foods(id),
      supplement_id  TEXT REFERENCES supplements(id),
      description TEXT NOT NULL,
      grams       REAL,
      units       REAL,
      gross_g     REAL,
      tare_g      REAL,
      tare_note   TEXT,
      origin      TEXT CHECK (origin IS NULL OR
                    origin IN ('home','ordered_in','eaten_out','packaged')),
      cuisine     TEXT,
      cuisine_key TEXT,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL,
      deleted_at  TEXT,
      CHECK ((source_kind = 'food')   = (fdc_id    IS NOT NULL)),
      CHECK ((source_kind = 'recipe') = (recipe_id IS NOT NULL)),
      CHECK ((source_kind = 'custom') = (custom_food_id IS NOT NULL)),
      CHECK ((source_kind = 'supplement') = (supplement_id IS NOT NULL)),
      CHECK ((source_kind = 'supplement') = (grams IS NULL)),
      CHECK ((source_kind = 'supplement') = (units IS NOT NULL)),
      CHECK (grams IS NULL OR grams > 0),
      CHECK (units IS NULL OR units > 0),
      CHECK (grams IS NOT NULL OR gross_g IS NULL),
      CHECK ((gross_g IS NULL) = (tare_g IS NULL)),
      CHECK (gross_g IS NULL OR gross_g > tare_g),
      CHECK ((cuisine IS NULL) = (cuisine_key IS NULL))
    );
    CREATE INDEX idx_log_day ON log_entries(logged_on) WHERE deleted_at IS NULL;
    CREATE INDEX idx_log_cuisine ON log_entries(cuisine_key)
      WHERE deleted_at IS NULL AND cuisine_key IS NOT NULL;"#;

    #[test]
    fn migrates_a_v9_database_and_only_then_accepts_water() {
        // The upgrade every existing user takes for this feature. Before it, a
        // water row is impossible; after it, one is storable and an entry that
        // predates the feature still reads exactly as it did.
        // Foreign keys stay off for the setup: `log_entries` at this shape
        // still references `recipes`/`custom_foods`/`supplements`, which this
        // minimal fixture does not create, and this app only ever turns
        // enforcement on once the real schema is in place.
        let mut c = Connection::open_in_memory().unwrap();
        c.pragma_update(None, "foreign_keys", "OFF").unwrap();
        c.execute_batch(SCHEMA_V9).unwrap();
        c.execute(
            "INSERT INTO log_entries
               (id,logged_on,meal,source_kind,fdc_id,description,grams,
                gross_g,tare_g,tare_note,origin,cuisine,cuisine_key,created_at,updated_at)
             VALUES ('e0','2026-09-04','lunch','food',1000,'Rajma',300.0,
                     420.0,120.0,'steel katori','home','North Indian','north indian','t','t')",
            [],
        )
        .unwrap();

        c.execute_batch(SCHEMA).unwrap();
        migrate(&mut c).unwrap();

        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);

        // The pre-existing entry survived with its provenance intact.
        let e = &day(&c, "2026-09-04").unwrap()[0];
        assert_eq!(e.grams, Some(300.0));
        assert_eq!(e.gross_g, Some(420.0));
        assert_eq!(e.tare_note.as_deref(), Some("steel katori"));
        assert_eq!(e.origin.as_deref(), Some("home"));
        assert_eq!(e.cuisine.as_deref(), Some("North Indian"));
        // ...and gained the new field as "not recorded" rather than as a value.
        assert_eq!(e.bottle_id, None);

        // The point of the migration: water is now representable.
        let bid = save_bottle(&c, None, "1L steel bottle", 1050.0, None, None).unwrap();
        add(
            &c, "2026-09-04", None, Source::Water(&bid), "1L steel bottle",
            Quantity::Grams(650.0), None, &Tags::default(),
        )
        .unwrap();
        let entries = day(&c, "2026-09-04").unwrap();
        let water = entries.iter().find(|e| e.source_kind == "water").unwrap();
        assert_eq!(water.grams, Some(650.0));
        assert_eq!(water.bottle_id.as_deref(), Some(bid.as_str()));
    }

    /// The shape every existing water user's database is actually in: meal
    /// NOT NULL, bottles already loggable, and no rule tying the two.
    const SCHEMA_V11_LOG: &str = r#"
    CREATE TABLE log_entries (
      id          TEXT PRIMARY KEY,
      logged_on   TEXT NOT NULL,
      meal        TEXT NOT NULL CHECK (meal IN ('breakfast','lunch','dinner','snack')),
      source_kind TEXT NOT NULL DEFAULT 'food'
                    CHECK (source_kind IN ('food','recipe','cook','custom','supplement','water')),
      fdc_id      INTEGER,
      recipe_id   TEXT,
      cook_id     TEXT,
      custom_food_id TEXT,
      supplement_id  TEXT,
      bottle_id      TEXT,
      description TEXT NOT NULL,
      grams       REAL,
      units       REAL,
      gross_g     REAL,
      tare_g      REAL,
      tare_note   TEXT,
      origin      TEXT CHECK (origin IS NULL OR
                    origin IN ('home','ordered_in','eaten_out','packaged')),
      cuisine     TEXT,
      cuisine_key TEXT,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL,
      deleted_at  TEXT,
      CHECK ((source_kind = 'food')   = (fdc_id    IS NOT NULL)),
      CHECK ((source_kind = 'water')  = (bottle_id IS NOT NULL)),
      CHECK (grams IS NULL OR grams > 0)
    );
    "#;

    #[test]
    fn migrating_to_v12_clears_the_meal_a_bottle_never_had_and_keeps_what_it_held() {
        // v11 logged water through the food screen, meal picker included, so
        // every bottle already on disk carries whatever sitting the clock had
        // defaulted that picker to. It was the form's answer, never the user's.
        //
        // What must survive the upgrade is everything about the drink itself:
        // the mass, the bottle, and the full/remaining readings it was derived
        // from. Only the invented field goes — and the dish logged beside it
        // must keep the sitting it really was part of.
        let mut c = Connection::open_in_memory().unwrap();
        c.pragma_update(None, "foreign_keys", "OFF").unwrap();
        c.execute_batch(SCHEMA_V11_LOG).unwrap();
        c.execute(
            "INSERT INTO log_entries
               (id,logged_on,meal,source_kind,bottle_id,description,grams,
                gross_g,tare_g,tare_note,created_at,updated_at)
             VALUES ('w1','2026-09-04','breakfast','water','b1','Steel flask',650.0,
                     1050.0,400.0,'','t','t')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO log_entries
               (id,logged_on,meal,source_kind,fdc_id,description,grams,origin,created_at,updated_at)
             VALUES ('e1','2026-09-04','lunch','food',1000,'Rajma',300.0,'home','t','t')",
            [],
        )
        .unwrap();
        assert!(column_is_not_null(&c, "log_entries", "meal").unwrap());

        c.execute_batch(SCHEMA).unwrap();
        migrate(&mut c).unwrap();

        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);
        assert!(!column_is_not_null(&c, "log_entries", "meal").unwrap());

        let entries = day(&c, "2026-09-04").unwrap();

        let water = entries.iter().find(|e| e.source_kind == "water").unwrap();
        assert_eq!(water.meal, None, "the sitting a bottle never had is gone");
        assert_eq!(water.grams, Some(650.0), "what was drunk is untouched");
        assert_eq!(water.gross_g, Some(1050.0));
        assert_eq!(water.tare_g, Some(400.0));
        assert_eq!(water.bottle_id.as_deref(), Some("b1"));

        let dish = entries.iter().find(|e| e.source_kind == "food").unwrap();
        assert_eq!(
            dish.meal.as_deref(),
            Some("lunch"),
            "a dish really was had at a sitting, and keeps it",
        );
        assert_eq!(dish.grams, Some(300.0));
        assert_eq!(dish.origin.as_deref(), Some("home"));
    }

    #[test]
    fn a_meal_is_refused_for_water_and_required_for_everything_else() {
        // Both directions, because the constraint is a biconditional. Letting
        // a meal through for water would store a fact nobody supplied;
        // letting one be omitted for a dish would lose one that was.
        let c = db();
        let bid = save_bottle(&c, None, "Steel flask", 1050.0, None, None).unwrap();

        let with_meal = add(
            &c, "2026-09-04", Some("breakfast"), Source::Water(&bid), "Steel flask",
            Quantity::Grams(650.0), None, &Tags::default(),
        );
        assert!(
            with_meal.unwrap_err().contains("across the day"),
            "water logged against a sitting has to be refused, and say why",
        );

        let without_meal = add(
            &c, "2026-09-04", None, Source::Food(1), "Rajma",
            Quantity::Grams(300.0), None, &Tags::default(),
        );
        assert!(
            without_meal.unwrap_err().contains("which meal"),
            "a dish with no sitting has to be refused",
        );

        // And the pair that is actually allowed.
        add(
            &c, "2026-09-04", None, Source::Water(&bid), "Steel flask",
            Quantity::Grams(650.0), None, &Tags::default(),
        )
        .unwrap();
        add(
            &c, "2026-09-04", Some("lunch"), Source::Food(1), "Rajma",
            Quantity::Grams(300.0), None, &Tags::default(),
        )
        .unwrap();
    }

    #[test]
    fn an_optional_ingredient_is_remembered_as_optional() {
        // The flag is a note to the person at the stove and changes nothing
        // about the recipe's own weights — but it has to round-trip, because
        // it is what the cook sheet reads to offer "leave this out".
        let mut c = db();
        let mut hing = ing("Asafoetida", None, 1.0);
        hing.optional = true;
        let id = save_recipe(
            &mut c,
            "Dal tadka",
            900.0,
            None,
            None,
            &[ing("Toor dal", Some(16101), 200.0), hing],
            &[],
            &Tags::default(),
        )
        .unwrap();

        let r = get_recipe(&c, &id).unwrap();
        assert!(!r.ingredients[0].optional);
        assert!(r.ingredients[1].optional);
        assert_eq!(r.yield_g, 900.0, "the flag moves no weight");
    }

    #[test]
    fn a_supplement_round_trips_and_an_edit_replaces_its_panel() {
        let mut c = db();
        let id = save_supplement(&mut c, None, &multivit()).unwrap();
        let got = get_supplement(&c, &id).unwrap();
        assert_eq!(got.name, "Multivitamin");
        assert_eq!(got.unit_noun, "tablet");
        assert_eq!(got.serving_units, 1.0);
        assert!(!got.panel_complete);
        assert_eq!(got.nutrients.len(), 1);
        assert_eq!(got.nutrients[0].nutrient_id, 1178);
        assert_eq!(got.nutrients[0].label_amount, 1000.0);

        // Editing replaces the panel wholesale, so removing a line removes it.
        let mut edited = multivit();
        edited.panel_complete = true;
        edited.nutrients = vec![SupplementNutrient {
            nutrient_id: 1114, // vitamin D instead
            position: 0,
            label_amount: 1000.0,
            label_unit: "IU".into(),
            label_form: "vitamin_d".into(),
            kind: "measured".into(),
            amount: Some(25.0),
            upper: None,
            convert_note: None,
        }];
        save_supplement(&mut c, Some(&id), &edited).unwrap();
        let got = get_supplement(&c, &id).unwrap();
        assert!(got.panel_complete);
        assert_eq!(got.nutrients.len(), 1);
        assert_eq!(got.nutrients[0].nutrient_id, 1114);
    }

    #[test]
    fn a_line_this_app_cannot_convert_is_stored_with_its_reason_not_dropped() {
        // 400 IU of vitamin E with no form named. The pack said something; the
        // app cannot say what it means here, and losing the row would make the
        // panel look silent on a nutrient it actually declares.
        let mut c = db();
        let mut sup = multivit();
        sup.nutrients = vec![SupplementNutrient {
            nutrient_id: 1109,
            position: 0,
            label_amount: 400.0,
            label_unit: "IU".into(),
            label_form: "unspecified".into(),
            kind: "not_converted".into(),
            amount: None,
            upper: None,
            convert_note: Some("the pack does not say whether it is d- or dl-".into()),
        }];
        let id = save_supplement(&mut c, None, &sup).unwrap();
        let got = get_supplement(&c, &id).unwrap();
        assert_eq!(got.nutrients[0].label_amount, 400.0);
        assert_eq!(got.nutrients[0].label_unit, "IU");
        assert!(got.nutrients[0].amount.is_none());
        assert!(got.nutrients[0].convert_note.is_some());

        // And such a row must not be storable without its reason.
        let mut silent = sup.clone();
        silent.nutrients[0].convert_note = None;
        assert!(save_supplement(&mut c, None, &silent).is_err());
    }

    fn active(name: &str, amount: Option<f64>, unit: Option<&str>) -> SupplementActive {
        SupplementActive {
            name: name.into(),
            label_amount: amount,
            label_unit: unit.map(String::from),
        }
    }

    #[test]
    fn a_herb_that_names_no_nutrient_is_kept_as_printed_and_can_be_taken() {
        let mut c = db();
        let mut sup = multivit();
        sup.name = "Ashwagandha".into();
        sup.unit_noun = "capsule".into();
        sup.nutrients = vec![];
        sup.actives = vec![
            active("  Ashwagandha root extract ", Some(600.0), Some("mg")),
            // A blend's part, named without an amount.
            active("Black pepper", None, None),
        ];
        let id = save_supplement(&mut c, None, &sup).unwrap();
        let got = get_supplement(&c, &id).unwrap();
        assert!(got.nutrients.is_empty());
        assert_eq!(got.actives.len(), 2);
        assert_eq!(got.actives[0].name, "Ashwagandha root extract");
        assert_eq!(got.actives[0].label_amount, Some(600.0));
        assert_eq!(got.actives[0].label_unit.as_deref(), Some("mg"));
        assert_eq!(got.actives[1].label_amount, None);

        // Edits replace the lines wholesale, as the nutrient lines are.
        sup.actives = vec![active("Panax ginseng", Some(0.2), Some("g"))];
        save_supplement(&mut c, Some(&id), &sup).unwrap();
        let got = get_supplement(&c, &id).unwrap();
        assert_eq!(got.actives.len(), 1);
        assert_eq!(got.actives[0].name, "Panax ginseng");

        assert!(add(&c, "2026-10-17", Some("snack"), Source::Supplement(&id), "Ashwagandha",
            Quantity::Units(1.0), None, &Tags::default()).is_ok());

        for bad in [
            active(" ", Some(600.0), Some("mg")),
            active("Ashwagandha", Some(600.0), None),
            active("Ashwagandha", None, Some("mg")),
            active("Ashwagandha", Some(0.0), Some("mg")),
            // An IU is a basis, not a mass, and nothing here could convert it.
            active("Ashwagandha", Some(600.0), Some("IU")),
        ] {
            sup.actives = vec![bad];
            assert!(save_supplement(&mut c, None, &sup).is_err());
        }
        sup.actives = vec![active("Ginseng", None, None), active("ginseng ", None, None)];
        assert!(save_supplement(&mut c, None, &sup).is_err(), "a panel prints each line once");
    }

    #[test]
    fn deleting_a_supplement_does_not_break_a_day_that_already_took_it() {
        let mut c = db();
        let id = save_supplement(&mut c, None, &multivit()).unwrap();
        add(
            &c, "2026-09-04", Some("breakfast"), Source::Supplement(&id), "Multivitamin",
            Quantity::Units(1.0), None, &Tags::default(),
        )
        .unwrap();
        delete_supplement(&c, &id).unwrap();

        assert!(get_supplement(&c, &id).is_err(), "gone from the live list");
        assert!(
            get_supplement_for_history(&c, &id).is_ok(),
            "but a day that took it must still resolve"
        );
        assert_eq!(day(&c, "2026-09-04").unwrap().len(), 1);
    }

    // ── origin and cuisine ──────────────────────────────────────────────

    #[test]
    fn a_dish_records_the_users_own_answer_and_nothing_when_they_have_not_given_one() {
        let c = db();
        add(
            &c, "2026-09-04", Some("lunch"), Source::Food(1), "Dal",
            Quantity::Grams(200.0), None,
            &Tags { origin: Some("home".into()), cuisine: Some("South Indian".into()) },
        )
        .unwrap();
        add(
            &c, "2026-09-04", Some("dinner"), Source::Food(2), "Noodles",
            Quantity::Grams(300.0), None, &Tags::default(),
        )
        .unwrap();

        let entries = day(&c, "2026-09-04").unwrap();
        assert_eq!(entries[0].origin.as_deref(), Some("home"));
        assert_eq!(entries[0].cuisine.as_deref(), Some("South Indian"));
        // Not recorded stays not recorded. Nothing may fill it in.
        assert_eq!(entries[1].origin, None);
        assert_eq!(entries[1].cuisine, None);
    }

    #[test]
    fn an_origin_the_app_does_not_record_is_refused_with_a_sentence() {
        let c = db();
        let bad = Tags { origin: Some("takeaway".into()), cuisine: None };
        let err = add(
            &c, "2026-09-04", Some("lunch"), Source::Food(1), "Dal",
            Quantity::Grams(200.0), None, &bad,
        )
        .unwrap_err();
        assert!(err.contains("takeaway"), "the message names the bad value: {err}");
    }

    #[test]
    fn spellings_of_one_cuisine_fold_into_one_group() {
        // "South Indian", "south indian" and "SOUTH  Indian" are one bar, not
        // three, and the label shown is the user's own most recent spelling.
        let c = db();
        for (i, spelling) in ["South Indian", "south indian", "SOUTH  Indian"]
            .iter()
            .enumerate()
        {
            add(
                &c, "2026-09-04", Some("lunch"), Source::Food(i as i64 + 1), "Dish",
                Quantity::Grams(100.0), None,
                &Tags { origin: None, cuisine: Some((*spelling).into()) },
            )
            .unwrap();
        }
        let counts = cuisine_counts(&c, "2026-09-01", "2026-09-30").unwrap();
        assert_eq!(counts.len(), 1, "one cuisine, however it was spelled");
        assert_eq!(counts[0].entries, 3);
        assert_eq!(counts[0].days, 1);

        let cuisines = list_cuisines(&c, 10).unwrap();
        assert_eq!(cuisines.len(), 1);
    }

    #[test]
    fn the_untagged_group_is_reported_rather_than_hidden() {
        // How much you have not said is part of what the chart is showing.
        let c = db();
        add(
            &c, "2026-09-04", Some("lunch"), Source::Food(1), "Dal",
            Quantity::Grams(200.0), None,
            &Tags { origin: Some("home".into()), cuisine: None },
        )
        .unwrap();
        add(
            &c, "2026-09-04", Some("dinner"), Source::Food(2), "Noodles",
            Quantity::Grams(300.0), None, &Tags::default(),
        )
        .unwrap();

        let origins = origin_counts(&c, "2026-09-01", "2026-09-30").unwrap();
        let untagged = origins.iter().find(|o| o.key.is_none()).expect("untagged group");
        assert_eq!(untagged.entries, 1);
        let home = origins.iter().find(|o| o.key.as_deref() == Some("home")).unwrap();
        assert_eq!(home.entries, 1);
    }

    #[test]
    fn a_supplement_is_not_a_dish_and_never_appears_in_the_cuisine_chart() {
        let mut c = db();
        let sid = save_supplement(&mut c, None, &multivit()).unwrap();
        add(
            &c, "2026-09-04", Some("breakfast"), Source::Supplement(&sid), "Multivitamin",
            Quantity::Units(1.0), None, &Tags::default(),
        )
        .unwrap();
        // Counting it as untagged would invent a gap that is not there.
        assert!(cuisine_counts(&c, "2026-09-01", "2026-09-30").unwrap().is_empty());
        assert!(origin_counts(&c, "2026-09-01", "2026-09-30").unwrap().is_empty());
    }

    #[test]
    fn a_supplement_only_day_is_not_counted_as_a_day_of_food() {
        // The divisor for a period average must not include a day on which
        // nothing was eaten, or the average understates intake — the same
        // reasoning that makes it days-logged rather than calendar length.
        let mut c = db();
        let sid = save_supplement(&mut c, None, &multivit()).unwrap();
        add(
            &c, "2026-09-04", Some("breakfast"), Source::Supplement(&sid), "Multivitamin",
            Quantity::Units(1.0), None, &Tags::default(),
        )
        .unwrap();
        add(
            &c, "2026-09-05", Some("lunch"), Source::Food(1), "Dal",
            Quantity::Grams(200.0), None, &Tags::default(),
        )
        .unwrap();

        let days = logged_days_between(&c, "2026-09-01", "2026-09-30").unwrap();
        assert_eq!(days.len(), 2, "both days hold something");
        let pill_day = days.iter().find(|d| d.date == "2026-09-04").unwrap();
        assert_eq!(pill_day.food_items, 0);
        assert_eq!(pill_day.supplement_items, 1);
        assert_eq!(pill_day.grams, 0.0);
        let food_day = days.iter().find(|d| d.date == "2026-09-05").unwrap();
        assert_eq!(food_day.food_items, 1);
        assert_eq!(food_day.supplement_items, 0);
    }

    #[test]
    fn a_water_entry_is_not_a_dish_and_never_appears_in_the_cuisine_chart() {
        let c = db();
        let bid = save_bottle(&c, None, "Steel bottle", 1050.0, None, None).unwrap();
        add(
            &c, "2026-09-04", None, Source::Water(&bid), "Steel bottle",
            Quantity::Grams(650.0), None, &Tags::default(),
        )
        .unwrap();
        // Counting it as untagged would invent a gap that is not there.
        assert!(cuisine_counts(&c, "2026-09-01", "2026-09-30").unwrap().is_empty());
        assert!(origin_counts(&c, "2026-09-01", "2026-09-30").unwrap().is_empty());
    }

    #[test]
    fn a_water_only_day_is_not_counted_as_a_day_of_food() {
        // Finishing a bottle is not a claim about what, or whether, anything
        // was eaten — the same reasoning that excludes a supplement-only day
        // from the divisor a period average uses.
        let c = db();
        let bid = save_bottle(&c, None, "Steel bottle", 1050.0, None, None).unwrap();
        add(
            &c, "2026-09-04", None, Source::Water(&bid), "Steel bottle",
            Quantity::Grams(650.0), None, &Tags::default(),
        )
        .unwrap();
        add(
            &c, "2026-09-05", Some("lunch"), Source::Food(1), "Dal",
            Quantity::Grams(200.0), None, &Tags::default(),
        )
        .unwrap();

        let days = logged_days_between(&c, "2026-09-01", "2026-09-30").unwrap();
        assert_eq!(days.len(), 2, "both days hold something");
        let water_day = days.iter().find(|d| d.date == "2026-09-04").unwrap();
        assert_eq!(water_day.food_items, 0);
        assert_eq!(water_day.water_items, 1);
        assert_eq!(
            water_day.grams, 0.0,
            "a bottle's mass is not the mass of food eaten"
        );
        let food_day = days.iter().find(|d| d.date == "2026-09-05").unwrap();
        assert_eq!(food_day.food_items, 1);
        assert_eq!(food_day.water_items, 0);
        assert_eq!(food_day.grams, 200.0);
    }

    #[test]
    fn a_tag_is_recalled_from_the_users_own_last_answer_and_never_from_a_name() {
        let c = db();
        add(
            &c, "2026-09-01", Some("lunch"), Source::Food(16033), "Rajma",
            Quantity::Grams(200.0), None,
            &Tags { origin: Some("home".into()), cuisine: Some("North Indian".into()) },
        )
        .unwrap();

        let recalled = recall_tags(&c, Source::Food(16033)).unwrap();
        assert_eq!(recalled.origin.as_deref(), Some("home"));
        assert_eq!(recalled.cuisine.as_deref(), Some("North Indian"));

        // A food they have never tagged gets nothing. There is no inference
        // from the description, and no default.
        let unknown = recall_tags(&c, Source::Food(99999)).unwrap();
        assert_eq!(unknown.origin, None);
        assert_eq!(unknown.cuisine, None);
    }

    #[test]
    fn the_two_tags_are_recalled_independently() {
        // The last entry may have carried an origin and no cuisine; recalling
        // them together would lose the older cuisine answer.
        let c = db();
        add(
            &c, "2026-09-01", Some("lunch"), Source::Food(1), "Dal",
            Quantity::Grams(200.0), None,
            &Tags { origin: Some("home".into()), cuisine: Some("Gujarati".into()) },
        )
        .unwrap();
        add(
            &c, "2026-09-02", Some("lunch"), Source::Food(1), "Dal",
            Quantity::Grams(200.0), None,
            &Tags { origin: Some("ordered_in".into()), cuisine: None },
        )
        .unwrap();

        let r = recall_tags(&c, Source::Food(1)).unwrap();
        assert_eq!(r.origin.as_deref(), Some("ordered_in"), "the newer answer");
        assert_eq!(r.cuisine.as_deref(), Some("Gujarati"), "the older one survives");
    }

    #[test]
    fn an_entry_can_be_retagged_afterwards_and_cleared_again() {
        let c = db();
        let id = add(
            &c, "2026-09-04", Some("lunch"), Source::Food(1), "Dal",
            Quantity::Grams(200.0), None, &Tags::default(),
        )
        .unwrap();
        set_tags(
            &c, &id,
            &Tags { origin: Some("eaten_out".into()), cuisine: Some("Indo-Chinese".into()) },
        )
        .unwrap();
        let e = &day(&c, "2026-09-04").unwrap()[0];
        assert_eq!(e.origin.as_deref(), Some("eaten_out"));
        assert_eq!(e.cuisine.as_deref(), Some("Indo-Chinese"));

        // Clearing puts it back to "not recorded", not to a blank string.
        set_tags(&c, &id, &Tags::default()).unwrap();
        let e = &day(&c, "2026-09-04").unwrap()[0];
        assert_eq!(e.origin, None);
        assert_eq!(e.cuisine, None);
    }

    #[test]
    fn an_absent_profile_reads_as_an_empty_one_rather_than_failing() {
        // "No profile yet" and "a profile with nothing in it" mean the same
        // thing to every caller, so they are one shape.
        let c = db();
        let p = get_profile(&c).unwrap();
        assert_eq!(p.sex, None);
        assert_eq!(p.birth_year, None);
        assert_eq!(p.life_stage, "standard");
        assert_eq!(p.energy_kcal, None);
    }

    #[test]
    fn a_profile_round_trips_and_saving_again_replaces_it_wholesale() {
        let c = db();
        save_profile(
            &c,
            &Profile {
                sex: Some("female".into()),
                birth_year: Some(1990),
                height_cm: Some(165.0),
                weight_kg: Some(60.0),
                activity: Some("moderate".into()),
                life_stage: "pregnant".into(),
                energy_kcal: Some(2100.0),
                vegetarian_only: true,
            },
        )
        .unwrap();
        let p = get_profile(&c).unwrap();
        assert!(p.vegetarian_only);
        assert_eq!(p.sex.as_deref(), Some("female"));
        assert_eq!(p.height_cm, Some(165.0));
        assert_eq!(p.life_stage, "pregnant");
        assert_eq!(p.energy_kcal, Some(2100.0));

        // Clearing a field really clears it. A partial update would make "leave
        // my height alone" and "I no longer want to say" the same request, and
        // the second is what turns the energy estimate back off.
        save_profile(
            &c,
            &Profile {
                sex: Some("female".into()),
                birth_year: Some(1990),
                height_cm: None,
                weight_kg: None,
                activity: None,
                life_stage: "standard".into(),
                energy_kcal: None,
                vegetarian_only: false,
            },
        )
        .unwrap();
        let p = get_profile(&c).unwrap();
        assert!(!p.vegetarian_only);
        assert_eq!(p.height_cm, None);
        assert_eq!(p.weight_kg, None);
        assert_eq!(p.activity, None);
        assert_eq!(p.energy_kcal, None);
        assert_eq!(p.life_stage, "standard");
        // ...and there is still exactly one row.
        let n: i64 = c
            .query_row("SELECT COUNT(*) FROM profile", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 1);
    }

    #[test]
    fn a_profile_field_the_app_does_not_know_is_refused_with_a_sentence() {
        let c = db();
        let bad = |p: Profile| save_profile(&c, &p).unwrap_err();
        let base = Profile {
            life_stage: "standard".into(),
            ..Default::default()
        };
        assert!(bad(Profile { sex: Some("other".into()), ..base.clone() }).contains("other"));
        assert!(bad(Profile { activity: Some("olympian".into()), ..base.clone() }).contains("olympian"));
        assert!(bad(Profile { life_stage: "menopausal".into(), ..base.clone() }).contains("menopausal"));
        assert!(bad(Profile { height_cm: Some(-5.0), ..base.clone() }).contains("height"));
        assert!(bad(Profile { weight_kg: Some(0.0), ..base.clone() }).contains("weight"));
        assert!(bad(Profile { birth_year: Some(3000), ..base.clone() }).contains("birth year"));
    }

    #[test]
    fn a_target_is_set_changed_and_cleared() {
        let c = db();
        assert!(list_targets(&c).unwrap().is_empty());

        set_target(&c, 1089, Some(25.0), Some("what my haematologist said")).unwrap();
        let t = list_targets(&c).unwrap();
        assert_eq!(t.len(), 1);
        assert_eq!(t[0].nutrient_id, 1089);
        assert_eq!(t[0].amount, 25.0);
        assert_eq!(t[0].note.as_deref(), Some("what my haematologist said"));

        // Setting it again replaces rather than duplicating.
        set_target(&c, 1089, Some(30.0), None).unwrap();
        let t = list_targets(&c).unwrap();
        assert_eq!(t.len(), 1);
        assert_eq!(t[0].amount, 30.0);
        assert_eq!(t[0].note, None);

        // Clearing removes the row, which returns the nutrient to whichever
        // published figure applies.
        set_target(&c, 1089, None, None).unwrap();
        assert!(list_targets(&c).unwrap().is_empty());
    }

    #[test]
    fn a_target_that_is_not_a_positive_number_is_refused() {
        let c = db();
        for bad in [0.0, -1.0, f64::NAN, f64::INFINITY] {
            assert!(set_target(&c, 1089, Some(bad), None).is_err(), "{bad} was accepted");
        }
        assert!(list_targets(&c).unwrap().is_empty());
    }

    #[test]
    fn migrates_a_v5_profile_without_losing_what_was_already_in_it() {
        // The profile table shipped in every earlier version but nothing ever
        // wrote to it. The migration still has to carry a row across, because
        // "in practice empty" is not the same as "guaranteed empty".
        let mut c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE profile (
               id INTEGER PRIMARY KEY CHECK (id = 1),
               sex TEXT CHECK (sex IN ('female','male')),
               birth_year INTEGER,
               height_cm REAL,
               updated_at TEXT
             );
             INSERT INTO profile (id,sex,birth_year,height_cm,updated_at)
             VALUES (1,'male',1985,180.0,'t');",
        )
        .unwrap();
        c.execute_batch(SCHEMA).unwrap();
        migrate(&mut c).unwrap();

        let p = get_profile(&c).unwrap();
        assert_eq!(p.sex.as_deref(), Some("male"));
        assert_eq!(p.birth_year, Some(1985));
        assert_eq!(p.height_cm, Some(180.0));
        // The new fields arrive as "not said", not as a value.
        assert_eq!(p.weight_kg, None);
        assert_eq!(p.activity, None);
        assert_eq!(p.energy_kcal, None);
        assert_eq!(p.life_stage, "standard");
        assert!(!p.vegetarian_only);

        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);
    }

    #[test]
    fn migrates_a_v24_profile_to_not_vegetarian_only_keeping_the_rest() {
        let mut c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE profile (
               id INTEGER PRIMARY KEY CHECK (id = 1),
               sex TEXT, birth_year INTEGER, height_cm REAL, weight_kg REAL, activity TEXT,
               life_stage TEXT NOT NULL DEFAULT 'standard', energy_kcal REAL, updated_at TEXT
             );
             INSERT INTO profile (id,sex,birth_year,height_cm,weight_kg,activity,life_stage,energy_kcal)
             VALUES (1,'female',1990,160.0,55.0,'light','standard',1900.0);
             PRAGMA user_version = 24;",
        )
        .unwrap();
        c.execute_batch(SCHEMA).unwrap();
        migrate(&mut c).unwrap();

        let p = get_profile(&c).unwrap();
        assert_eq!(p.weight_kg, Some(55.0));
        assert_eq!(p.energy_kcal, Some(1900.0));
        assert!(!p.vegetarian_only);
        save_profile(&c, &Profile { vegetarian_only: true, ..p }).unwrap();
        assert!(get_profile(&c).unwrap().vegetarian_only);
    }

    #[test]
    fn allergens_are_one_list_without_repeats_in_any_case() {
        let mut c = db();
        set_allergens(&mut c, &["peanut".into(), " Mango ".into(), "PEANUT".into()]).unwrap();
        assert_eq!(list_allergens(&c).unwrap(), vec!["peanut", "Mango"]);
        set_allergens(&mut c, &["Mango".into(), "sesame".into()]).unwrap();
        assert_eq!(list_allergens(&c).unwrap(), vec!["Mango", "sesame"]);
        assert!(set_allergens(&mut c, &["  ".into()]).is_err());
        assert_eq!(list_allergens(&c).unwrap(), vec!["Mango", "sesame"], "a refused list changes nothing");
    }

    #[test]
    fn ingredient_days_read_names_lists_and_reactions_and_skip_what_was_removed() {
        let mut c = db();
        let mut bar = pack("Fruit bar", 40.0, vec![]);
        bar.ingredients = Some("Kiwi, oats, salt".into());
        let bar = save_custom_food(&mut c, None, &bar).unwrap();
        let mut caps = multivit();
        caps.other_ingredients = Some("Gelatin, glycerin".into());
        let caps = save_supplement(&mut c, None, &caps).unwrap();
        add(&c, "2026-10-02", Some("snack"), Source::Custom(&bar), "Fruit bar",
            Quantity::Grams(40.0), None, &Tags::default()).unwrap();
        add(&c, "2026-10-02", Some("breakfast"), Source::Supplement(&caps), "Multivitamin",
            Quantity::Units(1.0), None, &Tags::default()).unwrap();
        let gone = logged(&c, 170000, "2026-10-02", 50.0);
        c.execute("UPDATE log_entries SET deleted_at = '2026-10-02T10:00:00Z' WHERE id = ?1", [&gone])
            .unwrap();
        logged(&c, 170000, "2026-10-03", 50.0);
        set_reaction(&c, "2026-10-02", true).unwrap();
        // Nothing logged that day is still a reaction day, and marking it twice is once.
        set_reaction(&c, "2026-10-04", true).unwrap();
        set_reaction(&c, "2026-10-04", true).unwrap();

        let day = |date: &str, reaction, names: &[&str], lists: &[&str]| IngredientDay {
            date: date.into(),
            reaction,
            names: names.iter().map(|s| s.to_string()).collect(),
            lists: lists.iter().map(|s| s.to_string()).collect(),
        };
        assert_eq!(
            ingredient_days(&c, "2026-10-01", "2026-10-31").unwrap(),
            vec![
                day("2026-10-02", true, &["Fruit bar", "Multivitamin"], &["Kiwi, oats, salt", "Gelatin, glycerin"]),
                day("2026-10-03", false, &["as it was called then"], &[]),
                day("2026-10-04", true, &[], &[]),
            ]
        );

        set_reaction(&c, "2026-10-04", false).unwrap();
        assert!(!had_reaction(&c, "2026-10-04").unwrap());
        assert!(ingredient_days(&c, "2026-10-04", "2026-10-31").unwrap().is_empty());
    }

    #[test]
    fn ingredient_days_keep_names_and_reactions_when_labels_are_missing() {
        let mut c = db();
        let food = save_custom_food(&mut c, None, &pack("Toor dal", 100.0, vec![])).unwrap();
        let caps = save_supplement(&mut c, None, &multivit()).unwrap();
        let cook = pot(&mut c, "Dal", 500.0);
        c.execute(
            "UPDATE cook_ingredients SET custom_food_id = ?1 WHERE cook_id = ?2",
            [&food, &cook],
        ).unwrap();
        let mut bar = pack("Fruit bar", 40.0, vec![]);
        bar.ingredients = Some("Oats, almonds".into());
        let bar = save_custom_food(&mut c, None, &bar).unwrap();

        let date = "2026-09-04";
        let next = "2026-09-05";
        add(&c, date, Some("lunch"), Source::Custom(&food), "Toor dal",
            Quantity::Grams(50.0), None, &Tags::default()).unwrap();
        add(&c, date, Some("lunch"), Source::Supplement(&caps), "Multivitamin",
            Quantity::Units(1.0), None, &Tags::default()).unwrap();
        set_reaction(&c, date, true).unwrap();
        add(&c, next, Some("lunch"), Source::Cook(&cook), "Dal",
            Quantity::Grams(100.0), None, &Tags::default()).unwrap();
        add(&c, next, Some("snack"), Source::Custom(&bar), "Fruit bar",
            Quantity::Grams(40.0), None, &Tags::default()).unwrap();

        let days = ingredient_days(&c, date, next).unwrap();
        assert_eq!(days.len(), 2);
        assert_eq!(days[0].names, ["Toor dal", "Multivitamin"]);
        assert!(days[0].reaction);
        assert!(days[0].lists.is_empty());
        assert_eq!(days[1].names, ["Dal", "Fruit bar"]);
        assert_eq!(days[1].lists, ["Oats, almonds"]);
    }

    #[test]
    fn migrating_twice_is_a_no_op() {
        // Starting from v0 so the arms actually run the first time round; a
        // second pass over the same file must change nothing.
        let mut c = Connection::open_in_memory().unwrap();
        c.execute_batch(SCHEMA_V0).unwrap();
        c.execute(
            "INSERT INTO log_entries
               (id,logged_on,meal,fdc_id,description,grams,created_at,updated_at)
             VALUES ('e0','2026-09-04','lunch',1000,'Cheddar',30.0,'t','t')",
            [],
        )
        .unwrap();
        c.execute_batch(SCHEMA).unwrap();
        migrate(&mut c).unwrap();
        let before = columns(&c, "log_entries").unwrap();
        let n_before: i64 = c
            .query_row("SELECT COUNT(*) FROM log_entries", [], |r| r.get(0))
            .unwrap();

        migrate(&mut c).unwrap();
        let after = columns(&c, "log_entries").unwrap();
        let n_after: i64 = c
            .query_row("SELECT COUNT(*) FROM log_entries", [], |r| r.get(0))
            .unwrap();
        assert_eq!(before, after);
        assert_eq!(n_before, n_after);
        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);
    }

    #[test]
    fn migrates_a_v1_database_keeping_recipe_backed_entries_intact() {
        // The realistic upgrade path: a user already on recipes.
        let mut c = Connection::open_in_memory().unwrap();
        c.execute_batch(SCHEMA_V1).unwrap();
        c.execute(
            "INSERT INTO recipes (id,name,yield_g,servings,created_at,updated_at)
             VALUES ('r0','Rajma chawal',1212.0,4.0,'t','t')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO log_entries
               (id,logged_on,meal,source_kind,fdc_id,recipe_id,description,grams,
                created_at,updated_at,deleted_at)
             VALUES ('e0','2026-08-16','lunch','recipe',NULL,'r0','Rajma chawal',303.0,
                     't','t',NULL),
                    ('e1','2026-08-16','dinner','food',1000,NULL,'Cheddar',30.0,'t','t','t')",
            [],
        )
        .unwrap();

        c.execute_batch(SCHEMA).unwrap();
        migrate(&mut c).unwrap();

        let n: i64 = c
            .query_row("SELECT COUNT(*) FROM log_entries", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 2, "the soft-deleted row must survive too");
        let (kind, rid): (String, String) = c
            .query_row(
                "SELECT source_kind, recipe_id FROM log_entries WHERE id='e0'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!((kind.as_str(), rid.as_str()), ("recipe", "r0"));
        // Pre-v2 rows were all typed in by hand, so they carry no provenance.
        let entries = day(&c, "2026-08-16").unwrap();
        assert_eq!(entries.len(), 1);
        assert!(entries[0].gross_g.is_none() && entries[0].tare_note.is_none());
    }

    #[test]
    fn a_vessel_is_saved_then_re_weighed_under_the_same_id() {
        let c = db();
        let id = save_vessel(&c, None, "Steel katori", 118.0).unwrap();
        // Re-weighing is the same entry point, so the object keeps its identity
        // and the days that used it keep pointing at something real.
        let same = save_vessel(&c, Some(&id), "Steel katori (small)", 121.5).unwrap();
        assert_eq!(same, id);

        let vs = list_vessels(&c).unwrap();
        assert_eq!(vs.len(), 1, "an update must not insert a second row");
        assert_eq!(vs[0].name, "Steel katori (small)");
        assert_eq!(vs[0].grams, 121.5);
        assert!(vs[0].last_used_at.is_none());
    }

    #[test]
    fn rejects_a_vessel_that_cannot_be_tared_with() {
        let c = db();
        assert!(save_vessel(&c, None, "   ", 118.0).is_err());
        assert!(save_vessel(&c, None, "Katori", 0.0).is_err());
        assert!(save_vessel(&c, None, "Katori", -118.0).is_err());
        assert!(save_vessel(&c, None, "Katori", f64::NAN).is_err());
        assert!(save_vessel(&c, Some("nope"), "Katori", 118.0).is_err());
        assert!(list_vessels(&c).unwrap().is_empty());
    }

    #[test]
    fn the_vessel_you_used_last_comes_first_and_a_deleted_one_is_gone() {
        let c = db();
        save_vessel(&c, None, "Steel thali", 612.0).unwrap();
        let katori = save_vessel(&c, None, "Steel katori", 118.0).unwrap();
        let bowl = save_vessel(&c, None, "Glass bowl", 240.0).unwrap();

        touch_vessels(&c, &[katori.clone()]).unwrap();
        let names: Vec<String> = list_vessels(&c).unwrap().into_iter().map(|v| v.name).collect();
        // Used first, then the never-used ones alphabetically.
        assert_eq!(names, vec!["Steel katori", "Glass bowl", "Steel thali"]);

        delete_vessel(&c, &bowl).unwrap();
        let names: Vec<String> = list_vessels(&c).unwrap().into_iter().map(|v| v.name).collect();
        assert_eq!(names, vec!["Steel katori", "Steel thali"]);
        let still_there: i64 = c
            .query_row("SELECT COUNT(*) FROM vessels WHERE id = ?1", [&bowl], |r| r.get(0))
            .unwrap();
        assert_eq!(still_there, 1, "the row must survive for sync to see the deletion");
    }

    #[test]
    fn vessels_by_id_keeps_the_order_and_refuses_an_id_it_cannot_resolve() {
        let c = db();
        let thali = save_vessel(&c, None, "Steel thali", 612.0).unwrap();
        let katori = save_vessel(&c, None, "Steel katori", 118.0).unwrap();

        // Order is the caller's, because the note reads in the order ticked.
        let vs = vessels_by_id(&c, &[katori.clone(), thali.clone()]).unwrap();
        assert_eq!(
            vs.iter().map(|v| v.name.as_str()).collect::<Vec<_>>(),
            vec!["Steel katori", "Steel thali"]
        );
        let total: f64 = vs.iter().map(|v| v.grams).sum();
        assert_eq!(total, 730.0, "a katori on a thali tares as both");

        assert!(vessels_by_id(&c, &["nope".to_string()]).is_err());
        // A client holding a deleted vessel must fail loudly rather than log a
        // weight with that vessel silently left in it.
        delete_vessel(&c, &thali).unwrap();
        assert!(vessels_by_id(&c, &[katori, thali]).is_err());
    }

    #[test]
    fn a_bottle_is_saved_then_re_weighed_under_the_same_id() {
        let c = db();
        let id = save_bottle(&c, None, "1L steel bottle", 1050.0, None, None).unwrap();
        // Re-weighing is the same entry point, so the object keeps its
        // identity and the days that used it keep pointing at something real.
        let same = save_bottle(&c, Some(&id), "1L steel bottle (dented)", 1030.0, None, None).unwrap();
        assert_eq!(same, id);

        let bs = list_bottles(&c).unwrap();
        assert_eq!(bs.len(), 1, "an update must not insert a second row");
        assert_eq!(bs[0].name, "1L steel bottle (dented)");
        assert_eq!(bs[0].full_g, 1030.0);
        assert!(bs[0].last_used_at.is_none());
    }

    #[test]
    fn rejects_a_bottle_that_cannot_be_registered() {
        let c = db();
        assert!(save_bottle(&c, None, "   ", 1050.0, None, None).is_err());
        assert!(save_bottle(&c, None, "Bottle", 0.0, None, None).is_err());
        assert!(save_bottle(&c, None, "Bottle", -1050.0, None, None).is_err());
        assert!(save_bottle(&c, None, "Bottle", f64::NAN, None, None).is_err());
        assert!(save_bottle(&c, Some("nope"), "Bottle", 1050.0, None, None).is_err());
        assert!(list_bottles(&c).unwrap().is_empty());
    }

    #[test]
    fn the_bottle_you_used_last_comes_first_and_a_deleted_one_is_gone() {
        let c = db();
        save_bottle(&c, None, "Kitchen jug", 2100.0, None, None).unwrap();
        let steel = save_bottle(&c, None, "Steel bottle", 1050.0, None, None).unwrap();
        let sipper = save_bottle(&c, None, "Gym sipper", 750.0, None, None).unwrap();

        touch_bottle(&c, &steel).unwrap();
        let names: Vec<String> = list_bottles(&c).unwrap().into_iter().map(|b| b.name).collect();
        // Used first, then the never-used ones alphabetically.
        assert_eq!(names, vec!["Steel bottle", "Gym sipper", "Kitchen jug"]);

        delete_bottle(&c, &sipper).unwrap();
        let names: Vec<String> = list_bottles(&c).unwrap().into_iter().map(|b| b.name).collect();
        assert_eq!(names, vec!["Steel bottle", "Kitchen jug"]);
        let still_there: i64 = c
            .query_row("SELECT COUNT(*) FROM bottles WHERE id = ?1", [&sipper], |r| r.get(0))
            .unwrap();
        assert_eq!(still_there, 1, "the row must survive for sync to see the deletion");
    }

    #[test]
    fn get_bottle_refuses_an_unknown_or_deleted_id() {
        let c = db();
        let id = save_bottle(&c, None, "Steel bottle", 1050.0, None, None).unwrap();
        assert_eq!(get_bottle(&c, &id).unwrap().full_g, 1050.0);

        assert!(get_bottle(&c, "nope").is_err());
        // A client holding a deleted bottle must fail loudly rather than log
        // against a full weight the library no longer stands behind.
        delete_bottle(&c, &id).unwrap();
        assert!(get_bottle(&c, &id).is_err());
    }

    /// The strip asks for a span and gets the whole span, not a page of it.
    ///
    /// The old signature took `LIMIT 60`, which answered a different question:
    /// "the sixty most recent days somebody logged". For a person who logs
    /// every other day that is four months of calendar, and for a person who
    /// logs twice a day it is still sixty days — so the caller could not know
    /// what it had been given. A dot missing from a day that holds food reads
    /// as "you logged nothing", and that is the failure this guards.
    #[test]
    fn logged_dates_answers_for_the_span_the_caller_names() {
        let c = db();
        for iso in ["2026-06-01", "2026-08-30", "2026-09-04", "2026-09-04", "2026-09-06"] {
            add(&c, iso, Some("lunch"), Source::Food(1), "Rajma",
                Quantity::Grams(120.0), None, &Tags::default()).unwrap();
        }

        // Distinct, newest first, and nothing before the bound.
        assert_eq!(
            logged_dates(&c, "2026-09-01").unwrap(),
            vec!["2026-09-06", "2026-09-04"],
        );
        assert_eq!(
            logged_dates(&c, "2026-01-01").unwrap(),
            vec!["2026-09-06", "2026-09-04", "2026-08-30", "2026-06-01"],
        );
        // The bound is inclusive: a strip drawing the 4th must be told the 4th
        // holds something, and an off-by-one here is a blank day that is not.
        assert!(logged_dates(&c, "2026-09-04").unwrap().contains(&"2026-09-04".to_string()));

        // A deleted day stops being a day the record holds something on.
        let id = day(&c, "2026-09-06").unwrap()[0].id.clone();
        remove(&c, &id).unwrap();
        assert_eq!(logged_dates(&c, "2026-09-01").unwrap(), vec!["2026-09-04"]);
    }

    /// A note is the user's own text, so it is overwritten in place — and it is
    /// keyed to a date, so it cannot land on the wrong day.
    #[test]
    fn a_days_note_is_written_read_back_and_kept_per_day() {
        let c = db();
        assert_eq!(day_note(&c, "2026-09-04").unwrap(), None);

        set_day_note(&c, "2026-09-04", "Ate out, could not weigh the sambar.").unwrap();
        set_day_note(&c, "2026-09-05", "Fasting.").unwrap();
        assert_eq!(
            day_note(&c, "2026-09-04").unwrap().as_deref(),
            Some("Ate out, could not weigh the sambar."),
        );
        assert_eq!(day_note(&c, "2026-09-05").unwrap().as_deref(), Some("Fasting."));

        // An edit replaces, and leaves the other day alone. One row per day is
        // the primary key's job; this is the check that the upsert uses it.
        set_day_note(&c, "2026-09-04", "Ate out. Guessed the portions.").unwrap();
        assert_eq!(
            day_note(&c, "2026-09-04").unwrap().as_deref(),
            Some("Ate out. Guessed the portions."),
        );
        assert_eq!(day_note(&c, "2026-09-05").unwrap().as_deref(), Some("Fasting."));
        let rows: i64 = c
            .query_row("SELECT COUNT(*) FROM day_notes", [], |r| r.get(0))
            .unwrap();
        assert_eq!(rows, 2, "an edit is not a second note");

        // `created_at` survives an edit. When a thing was first written down is
        // the one fact about a note that a later edit cannot recover.
        let (created, updated): (String, String) = c
            .query_row(
                "SELECT created_at, updated_at FROM day_notes WHERE logged_on = '2026-09-04'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert!(created <= updated);
    }

    /// Nothing but whitespace is a cleared note, and never a row.
    ///
    /// The table's `CHECK (TRIM(body) <> '')` is what makes a blank note
    /// unrepresentable, and this is the check that the user can never be the one
    /// to meet it: typing a space and losing focus is an ordinary thing to do on
    /// a phone, and it must read as "there is no note" rather than as an error.
    #[test]
    fn a_blank_note_clears_the_day_rather_than_storing_nothing() {
        let c = db();
        set_day_note(&c, "2026-09-04", "   Ate late.  ").unwrap();
        assert_eq!(day_note(&c, "2026-09-04").unwrap().as_deref(), Some("Ate late."),
            "the ends are trimmed before the write, not on the way out");

        for blank in ["", "   ", "\n\t "] {
            set_day_note(&c, "2026-09-04", blank).unwrap();
            assert_eq!(day_note(&c, "2026-09-04").unwrap(), None);
            let rows: i64 = c
                .query_row("SELECT COUNT(*) FROM day_notes", [], |r| r.get(0))
                .unwrap();
            assert_eq!(rows, 0, "a cleared note is a row that is gone, not an empty string");
            set_day_note(&c, "2026-09-04", "Back again.").unwrap();
        }
        // Clearing a day that has no note is not an error either.
        assert!(set_day_note(&c, "2026-12-25", "").is_ok());
    }

    /// A note is not nutrition, and the day cannot see it.
    ///
    /// The point of having somewhere to write freely is that writing there is
    /// safe. If a note could reach the arithmetic it would stop being safe, so
    /// the separation is asserted rather than left to the fact that nobody
    /// joined the table.
    #[test]
    fn a_note_changes_nothing_the_day_reports() {
        let c = db();
        add(&c, "2026-09-04", Some("lunch"), Source::Food(1), "Rajma",
            Quantity::Grams(120.0), None, &Tags::default()).unwrap();
        let before = day(&c, "2026-09-04").unwrap();

        set_day_note(&c, "2026-09-04", "Guessed this one entirely.").unwrap();
        let after = day(&c, "2026-09-04").unwrap();

        assert_eq!(before.len(), after.len());
        assert_eq!(before[0].id, after[0].id);
        assert_eq!(before[0].grams, after[0].grams);
        assert_eq!(before[0].description, after[0].description);
        // And a note alone is not a logged day: the strip's marks say the
        // record holds FOOD, and a day nobody ate on must stay blank there.
        set_day_note(&c, "2026-09-09", "Away.").unwrap();
        assert!(!logged_dates(&c, "2026-09-01").unwrap().contains(&"2026-09-09".to_string()));
    }

    #[test]
    fn a_tare_whose_arithmetic_does_not_agree_with_the_net_is_refused() {
        let c = db();
        let ok = Tare { gross_g: 850.0, tare_g: 730.0, note: "Steel katori + Steel thali".into() };
        let id = add(&c, "2026-09-04", Some("lunch"), Source::Food(1), "Rajma",
            Quantity::Grams(120.0), Some(&ok), &Tags::default()).unwrap();
        // Within the 0.05 g slack a scale's own rounding produces.
        let rounded = Tare { gross_g: 850.0, tare_g: 730.0, note: "Steel katori".into() };
        assert!(add(&c, "2026-09-04", Some("lunch"), Source::Food(1), "Rajma",
            Quantity::Grams(120.04), Some(&rounded), &Tags::default()).is_ok());
        // Outside it, the row is not written: the invariant lives here, not
        // only in the UI that did the subtraction.
        let wrong = Tare { gross_g: 850.0, tare_g: 730.0, note: "Steel katori".into() };
        assert!(add(&c, "2026-09-04", Some("lunch"), Source::Food(1), "Rajma",
            Quantity::Grams(300.0), Some(&wrong), &Tags::default()).is_err());
        let inverted = Tare { gross_g: 100.0, tare_g: 730.0, note: "Steel thali".into() };
        assert!(add(&c, "2026-09-04", Some("lunch"), Source::Food(1), "Rajma",
            Quantity::Grams(-630.0), Some(&inverted), &Tags::default()).is_err());

        assert_eq!(day(&c, "2026-09-04").unwrap().len(), 2, "only the two valid rows landed");
        let e = day(&c, "2026-09-04").unwrap().into_iter().find(|e| e.id == id).unwrap();
        assert_eq!(e.gross_g, Some(850.0));
        assert_eq!(e.tare_g, Some(730.0));
        assert_eq!(e.tare_note.as_deref(), Some("Steel katori + Steel thali"));
    }

    #[test]
    fn deleting_a_vessel_does_not_change_a_day_that_used_it() {
        let c = db();
        let katori = save_vessel(&c, None, "Steel katori", 118.0).unwrap();
        let vs = vessels_by_id(&c, &[katori.clone()]).unwrap();
        let tare = Tare {
            gross_g: 418.0,
            tare_g: vs[0].grams,
            note: vs[0].name.clone(),
        };
        add(&c, "2026-09-04", Some("lunch"), Source::Food(1), "Rajma",
            Quantity::Grams(300.0), Some(&tare), &Tags::default()).unwrap();
        touch_vessels(&c, &[katori.clone()]).unwrap();

        delete_vessel(&c, &katori).unwrap();
        // The note is denormalised for exactly this: the day still says what
        // was under the food, and the weight it was logged with is unchanged.
        let entries = day(&c, "2026-09-04").unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].grams, Some(300.0));
        assert_eq!(entries[0].tare_g, Some(118.0));
        assert_eq!(entries[0].tare_note.as_deref(), Some("Steel katori"));
    }

    #[test]
    fn recipe_round_trips_with_ingredients_and_servings() {
        let mut c = db();
        let id = save_recipe(
            &mut c,
            "Rajma chawal",
            1212.0,
            Some(4.0),
            None,
            &[
                ing("Kidney beans, dry", Some(16033), 128.0),
                ing("Rice, dry", Some(20044), 210.0),
                ing("Garam masala", None, 8.0),
            ],
            &[RecipeServing { id: String::new(), label: "1 katori + 1 cup".into(), grams: 303.0 }],
            &Tags::default(),
        )
        .unwrap();

        let r = get_recipe(&c, &id).unwrap();
        assert_eq!(r.name, "Rajma chawal");
        assert_eq!(r.ingredients.len(), 3);
        assert_eq!(r.serving_options.len(), 1);
        // Order must survive, since a recipe reads as a list.
        assert_eq!(r.ingredients[0].description, "Kidney beans, dry");
        assert_eq!(r.ingredients[2].position, 2);
    }

    #[test]
    fn recipe_edit_changes_only_future_helpings_and_copies_are_independent() {
        let mut c = db();
        // A line with no measured nutrients exercises the real freeze and
        // portioning paths without requiring the reference bundle in CI.
        let reference = Connection::open_in_memory().unwrap();
        let id = save_recipe(
            &mut c, "Dal", 800.0, Some(4.0), Some("soak"),
            &[ing("Dal mix", None, 200.0)],
            &[RecipeServing { id: String::new(), label: "Bowl".into(), grams: 200.0 }],
            &Tags::default(),
        ).unwrap();
        let original = get_recipe(&c, &id).unwrap();
        let serving = |c: &mut Connection, name| {
            crate::add_frozen(
                &reference, c, "2026-09-04", Some("lunch"), Source::Recipe(&id), name,
                Quantity::Grams(200.0), None, &Tags::default(),
            ).unwrap()
        };
        let old = serving(&mut c, &original.name);
        let before = snapshot_of(&c, &old).unwrap().unwrap();
        let copy = write_recipe(
            &mut c, None, "Dal (copy)", original.yield_g, original.servings, original.notes.as_deref(),
            &original.ingredients, &original.serving_options, &Tags::default(),
        ).unwrap();
        let edit = RecipeEdit { id: id.clone(), revision: original.revision };
        let saved = write_recipe(
            &mut c, Some(&edit), "Thicker dal", 600.0, original.servings, original.notes.as_deref(),
            &[ing("Dal mix", None, 300.0)], &[], &Tags::default(),
        ).unwrap();
        assert_eq!(saved, id);
        assert_eq!(list_recipes(&c).unwrap().len(), 2);
        let new = serving(&mut c, "Thicker dal");
        assert_eq!(before, snapshot_of(&c, &old).unwrap().unwrap());
        assert_eq!(before.components[0].quantity, SnapQuantity::Grams(50.0));
        let after = snapshot_of(&c, &new).unwrap().unwrap();
        assert_eq!(after.components[0].quantity, SnapQuantity::Grams(100.0));
        assert_eq!(after.recipe.unwrap().name, "Thicker dal");
        assert!(get_recipe(&c, &id).unwrap().serving_options.is_empty());
        let copy = get_recipe(&c, &copy).unwrap();
        assert_ne!(copy.ingredients[0].id, original.ingredients[0].id);
        assert_ne!(copy.serving_options[0].id, original.serving_options[0].id);
        assert_eq!(copy.ingredients[0].raw_g, 200.0);
        assert_eq!(copy.notes, original.notes);
        assert_eq!(copy.servings, original.servings);
    }

    #[test]
    fn recipe_edit_is_atomic_and_rejects_stale_or_deleted_drafts() {
        let mut c = db();
        let (id, _) = kitchen(&mut c);
        let original = get_recipe(&c, &id).unwrap();
        let mut edit = RecipeEdit { id: id.clone(), revision: original.revision };
        let change = |c: &mut Connection, edit: &RecipeEdit, lines: &[RecipeIngredient]| {
            write_recipe(c, Some(edit), "Changed", 600.0, None, None, lines, &[], &Tags::default())
        };
        let missing = RecipeIngredient {
            custom_food_id: Some("not-there".into()), ..ing("Missing pack", None, 25.0)
        };
        assert!(change(&mut c, &edit, &[missing]).is_err());
        let intact = get_recipe(&c, &id).unwrap();
        assert_eq!(intact.revision, original.revision);
        assert_eq!(intact.name, original.name);
        assert_eq!(intact.ingredients[0].id, original.ingredients[0].id);
        assert_eq!(intact.serving_options[0].id, original.serving_options[0].id);
        change(&mut c, &edit, &original.ingredients).unwrap();
        assert!(change(&mut c, &edit, &original.ingredients).is_err());
        edit.revision = get_recipe(&c, &id).unwrap().revision;
        delete_recipe(&c, &id).unwrap();
        assert!(change(&mut c, &edit, &original.ingredients).is_err());
        assert!(list_recipes(&c).unwrap().is_empty());
    }

    #[test]
    fn an_ingredient_without_composition_data_is_kept_not_dropped() {
        // The gap has to stay visible. Dropping the row would make the recipe
        // look fully measured and silently overstate confidence in the day.
        let mut c = db();
        let id = save_recipe(
            &mut c, "Sambar", 600.0, Some(4.0), None,
            &[ing("Toor dal", Some(16101), 100.0), ing("Sambar powder", None, 6.0)],
            &[],
            &Tags::default(),
        )
        .unwrap();
        let r = get_recipe(&c, &id).unwrap();
        assert_eq!(r.ingredients.len(), 2);
        assert!(r.ingredients.iter().any(|i| i.fdc_id.is_none()));
    }

    #[test]
    fn a_log_entry_references_exactly_one_source() {
        let mut c = db();
        let rid = save_recipe(
            &mut c, "Rajma chawal", 1212.0, Some(4.0), None,
            &[ing("Kidney beans, dry", Some(16033), 128.0)], &[], &Tags::default(),
        )
        .unwrap();

        let cid = save_custom_food(&mut c, None, &pack("Hershey's milk chocolate", 43.0, vec![]))
            .unwrap();
        let sid = save_supplement(&mut c, None, &multivit()).unwrap();

        assert!(add(&c, "2026-09-04", Some("lunch"), Source::Food(1), "Cheddar",
            Quantity::Grams(30.0), None, &Tags::default()).is_ok());
        assert!(add(&c, "2026-09-04", Some("lunch"), Source::Recipe(&rid), "Rajma",
            Quantity::Grams(303.0), None, &Tags::default()).is_ok());
        assert!(add(&c, "2026-09-04", Some("snack"), Source::Custom(&cid), "Hershey's",
            Quantity::Grams(43.0), None, &Tags::default()).is_ok());
        // Counted, not weighed — and the only kind of entry that may be.
        assert!(add(&c, "2026-09-04", Some("snack"), Source::Supplement(&sid), "Multivitamin",
            Quantity::Units(1.0), None, &Tags::default()).is_ok());
        // The two halves of that rule, both refused with a sentence rather than
        // a constraint code.
        assert!(add(&c, "2026-09-04", Some("snack"), Source::Supplement(&sid), "Multivitamin",
            Quantity::Grams(1.2), None, &Tags::default()).is_err());
        assert!(add(&c, "2026-09-04", Some("lunch"), Source::Food(1), "Cheddar",
            Quantity::Units(2.0), None, &Tags::default()).is_err());
        // "No source" and "more than one source" used to be runtime errors
        // here. `Source` is an enum, so they are now unrepresentable — the
        // compiler refuses what this test used to assert at runtime, which is
        // strictly the stronger guarantee. The table still enforces it
        // independently; `migrates_a_v0_database_...` drives that through raw
        // SQL, which is the only way left to write the malformed row.
        // And an id that does not exist must be refused, not stored.
        assert!(add(&c, "2026-09-04", Some("lunch"), Source::Recipe("nope"), "Ghost",
            Quantity::Grams(10.0), None, &Tags::default()).is_err());
        assert!(add(&c, "2026-09-04", Some("lunch"), Source::Custom("nope"), "Ghost",
            Quantity::Grams(10.0), None, &Tags::default()).is_err());

        let kinds: Vec<String> = day(&c, "2026-09-04")
            .unwrap()
            .into_iter()
            .map(|e| e.source_kind)
            .collect();
        assert_eq!(kinds, vec!["food", "recipe", "custom", "supplement"]);
    }

    #[test]
    fn a_water_entry_requires_a_real_bottle_and_a_weight() {
        let c = db();
        let bid = save_bottle(&c, None, "Steel bottle", 1050.0, None, None).unwrap();

        assert!(add(&c, "2026-09-04", None, Source::Water(&bid), "Steel bottle",
            Quantity::Grams(650.0), None, &Tags::default()).is_ok());
        // A bottle is weighed, not counted — the same rule a supplement gets
        // in the other direction.
        assert!(add(&c, "2026-09-04", None, Source::Water(&bid), "Steel bottle",
            Quantity::Units(1.0), None, &Tags::default()).is_err());
        // An id that does not exist must be refused, not stored.
        assert!(add(&c, "2026-09-04", None, Source::Water("nope"), "Ghost bottle",
            Quantity::Grams(650.0), None, &Tags::default()).is_err());

        let entries = day(&c, "2026-09-04").unwrap();
        let water: Vec<&LogEntry> = entries.iter().filter(|e| e.source_kind == "water").collect();
        assert_eq!(water.len(), 1, "only the valid entry must have been stored");
        assert_eq!(water[0].bottle_id.as_deref(), Some(bid.as_str()));
        assert_eq!(water[0].grams, Some(650.0));
    }

    #[test]
    fn rejects_a_recipe_that_cannot_be_scaled() {
        let mut c = db();
        assert!(save_recipe(&mut c, "x", 0.0, Some(4.0), None, &[ing("a", Some(1), 1.0)], &[], &Tags::default()).is_err());
        // A count the user did offer still has to be usable. NULL is fine and
        // is tested a line below; zero is a number that would divide something.
        assert!(save_recipe(&mut c, "x", 100.0, Some(0.0), None, &[ing("a", Some(1), 1.0)], &[], &Tags::default()).is_err());
        assert!(save_recipe(&mut c, "x", 100.0, None, None, &[ing("a", Some(1), 1.0)], &[], &Tags::default()).is_ok());
        assert!(save_recipe(&mut c, "  ", 100.0, Some(4.0), None, &[ing("a", Some(1), 1.0)], &[], &Tags::default()).is_err());
        assert!(save_recipe(&mut c, "x", 100.0, Some(4.0), None, &[], &[], &Tags::default()).is_err());
    }

    #[test]
    fn deleting_a_recipe_is_soft_so_a_future_sync_can_propagate_it() {
        let mut c = db();
        let id = save_recipe(&mut c, "x", 100.0, None, None, &[ing("a", Some(1), 1.0)], &[], &Tags::default()).unwrap();
        delete_recipe(&c, &id).unwrap();
        assert!(list_recipes(&c).unwrap().is_empty());
        let still_there: i64 = c
            .query_row("SELECT COUNT(*) FROM recipes WHERE id = ?1", [&id], |r| r.get(0))
            .unwrap();
        assert_eq!(still_there, 1, "the row must survive for sync to see the deletion");
    }

    #[test]
    fn migrates_a_v2_database_keeping_the_provenance_of_a_weighed_entry() {
        // The realistic upgrade path for anyone already tareing on a scale.
        let mut c = Connection::open_in_memory().unwrap();
        c.execute_batch(SCHEMA_V2).unwrap();
        c.execute(
            "INSERT INTO log_entries
               (id,logged_on,meal,source_kind,fdc_id,recipe_id,description,grams,
                gross_g,tare_g,tare_note,created_at,updated_at,deleted_at)
             VALUES ('e0','2026-08-16','lunch','food',1000,NULL,'Rajma',300.0,
                     418.0,118.0,'Steel katori','t','t',NULL),
                    ('e1','2026-08-16','dinner','food',1001,NULL,'Cheddar',30.0,
                     NULL,NULL,NULL,'t','t','t')",
            [],
        )
        .unwrap();

        c.execute_batch(SCHEMA).unwrap();
        migrate(&mut c).unwrap();

        assert!(columns(&c, "log_entries")
            .unwrap()
            .contains(&"custom_food_id".to_string()));
        let n: i64 = c
            .query_row("SELECT COUNT(*) FROM log_entries", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 2, "the soft-deleted row must survive too");

        // The whole point of the rebuild: what was under the food is still
        // recorded, and the entry still knows it came off a scale.
        let entries = day(&c, "2026-08-16").unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].gross_g, Some(418.0));
        assert_eq!(entries[0].tare_g, Some(118.0));
        assert_eq!(entries[0].tare_note.as_deref(), Some("Steel katori"));
        assert!(entries[0].custom_food_id.is_none());

        // And the third polymorphism CHECK came across with the columns, not
        // just the column itself — ALTER TABLE ADD COLUMN could not have.
        assert!(c
            .execute(
                "INSERT INTO log_entries
                   (id,logged_on,meal,source_kind,fdc_id,recipe_id,custom_food_id,
                    description,grams,created_at,updated_at)
                 VALUES ('bad','2026-09-04','lunch','custom',1000,NULL,'x','Both',10.0,'t','t')",
                []
            )
            .is_err());
        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);
    }

    #[test]
    fn a_food_keeps_its_lines_in_the_order_the_pack_prints_them() {
        let mut c = db();
        // An Indian pack: energy, protein, carbohydrate, then fat.
        let f = pack(
            "Roasted chana",
            30.0,
            vec![measured(1008, 120.0), measured(1003, 6.0), measured(1005, 18.0), measured(1004, 2.0)],
        );
        let id = save_custom_food(&mut c, None, &f).unwrap();
        let order: Vec<i64> = get_custom_food(&c, &id).unwrap().nutrients.iter().map(|n| n.nutrient_id).collect();
        assert_eq!(order, vec![1008, 1003, 1005, 1004]);

        // Edited and saved again in a new order, it reads back in that one.
        let mut again = get_custom_food(&c, &id).unwrap();
        again.nutrients.reverse();
        save_custom_food(&mut c, Some(&id), &again).unwrap();
        let order: Vec<i64> = get_custom_food(&c, &id).unwrap().nutrients.iter().map(|n| n.nutrient_id).collect();
        assert_eq!(order, vec![1004, 1005, 1003, 1008]);
    }

    #[test]
    fn a_pack_with_a_barcode_is_packaged_whatever_is_sent() {
        let mut c = db();
        let mut coded = pack("Granola bar", 40.0, vec![measured(1008, 190.0)]);
        coded.barcode = Some("034000002405".into());
        let coded = save_custom_food(&mut c, None, &coded).unwrap();
        let plain = save_custom_food(&mut c, None, &pack("Dosa batter", 100.0, vec![])).unwrap();
        let said = |o: &str| Tags { origin: Some(o.into()), cuisine: Some("American".into()) };
        let log = |c: &Connection, id: &str, tags: &Tags| {
            add(c, "2026-10-08", Some("lunch"), Source::Custom(id), "x",
                Quantity::Grams(40.0), None, tags).unwrap()
        };
        let a = log(&c, &coded, &Tags::default());
        let b = log(&c, &coded, &said("home"));
        let d = log(&c, &plain, &said("home"));
        // Retagging cannot move it off packaged either.
        set_tags(&c, &a, &said("ordered_in")).unwrap();

        let entries = day(&c, "2026-10-08").unwrap();
        let of = |id: &str| entries.iter().find(|e| e.id == id).unwrap();
        for id in [&a, &b] {
            assert_eq!(of(id).origin.as_deref(), Some("packaged"));
            assert_eq!(of(id).implied_origin.as_deref(), Some("packaged"));
            // and a pack keeps no cuisine.
            assert_eq!(of(id).cuisine, None);
        }
        // Without a barcode it is the user's to say.
        assert_eq!(of(&d).origin.as_deref(), Some("home"));
        assert_eq!(of(&d).cuisine.as_deref(), Some("American"));
        assert_eq!(of(&d).implied_origin, None);
        assert_eq!(entry_by_id(&c, &a).unwrap().implied_origin.as_deref(), Some("packaged"));
    }

    #[test]
    fn only_recipes_pots_home_estimates_and_barcoded_packs_have_implied_origins() {
        assert_eq!(implied_origin("recipe", false, false), Some("home"));
        assert_eq!(implied_origin("cook", false, false), Some("home"));
        assert_eq!(implied_origin("custom", false, true), Some("home"));
        assert_eq!(implied_origin("custom", true, false), Some("packaged"));
        assert_eq!(implied_origin("custom", false, false), None);
        assert_eq!(implied_origin("food", false, false), None);
        assert_eq!(implied_origin("supplement", false, false), None);
    }

    #[test]
    fn a_home_estimate_keeps_its_origin_on_a_snack_repeat_and_retag() {
        let mut c = db();
        let mut estimate = pack("Dal", 500.0, vec![measured(1008, 800.0)]);
        estimate.import_only = true;
        estimate.serving_label = Some(HOME_ESTIMATE.into());
        let food = save_custom_food(&mut c, None, &estimate).unwrap();
        let id = add(&c, "2026-10-08", Some("snack"), Source::Custom(&food),
                     "Dal", Quantity::Grams(125.0), None, &Tags::default()).unwrap();
        let entry = entry_by_id(&c, &id).unwrap();
        assert_eq!(entry.origin.as_deref(), Some("home"));
        assert_eq!(entry.implied_origin.as_deref(), Some("home"));
        set_tags(&c, &id, &Tags {
            origin: Some("ordered_in".into()),
            cuisine: Some("Indian".into()),
        }).unwrap();
        let entry = &day(&c, "2026-10-08").unwrap()[0];
        assert_eq!(entry.origin.as_deref(), Some("home"));
        assert_eq!(entry.implied_origin.as_deref(), Some("home"));
        assert_eq!(entry.cuisine.as_deref(), Some("Indian"));
    }

    #[test]
    fn a_custom_food_round_trips_and_an_edit_replaces_its_nutrient_rows() {
        let mut c = db();
        let mut f = pack(
            "Milk chocolate bar",
            43.0,
            vec![
                measured(1008, 210.0),
                measured(1004, 13.0),
                measured(1258, 8.0),
                bounded(1257, "label_zero", 0.5),
                measured(1003, 3.0),
            ],
        );
        f.brand = Some("  Hershey's  ".into());
        f.overrides_fdc_id = Some(19120);
        f.serving_label = Some("1 bar (43 g)".into());
        f.barcode = Some("034000002405".into());
        f.ingredients = Some("Sugar, milk, chocolate, cocoa butter".into());
        f.photo_label = Some("aa.jpg".into());

        let id = save_custom_food(&mut c, None, &f).unwrap();
        let got = get_custom_food(&c, &id).unwrap();
        assert_eq!(got.name, "Milk chocolate bar");
        assert_eq!(got.brand.as_deref(), Some("Hershey's"), "trimmed, not padded");
        assert_eq!(got.overrides_fdc_id, Some(19120));
        assert_eq!(got.serving_g, 43.0);
        assert_eq!(got.serving_label.as_deref(), Some("1 bar (43 g)"));
        assert_eq!(got.photo_label.as_deref(), Some("aa.jpg"));
        assert_eq!(got.nutrients.len(), 5);
        // Stored exactly as the pack prints them, per serving. Converting to the
        // app's per-100 g basis is the panel's job, not the table's — storing the
        // converted figure would lose what the label actually said.
        let energy = got.nutrients.iter().find(|n| n.nutrient_id == 1008).unwrap();
        assert_eq!(energy.amount, Some(210.0));

        // An edit that drops a line must really drop it, not leave a row behind
        // still asserting a value the pack no longer says.
        let mut edited = got.clone();
        edited.nutrients = vec![measured(1008, 220.0), measured(1093, 35.0)];
        let same = save_custom_food(&mut c, Some(&id), &edited).unwrap();
        assert_eq!(same, id, "editing keeps the food's identity");

        let after = get_custom_food(&c, &id).unwrap();
        assert_eq!(after.nutrients.len(), 2);
        assert!(after.nutrients.iter().all(|n| n.nutrient_id != 1258));
        assert_eq!(
            after.nutrients.iter().find(|n| n.nutrient_id == 1008).unwrap().amount,
            Some(220.0)
        );
        assert_eq!(list_custom_foods(&c).unwrap().len(), 1, "an edit is not a second food");
    }

    #[test]
    fn rejects_a_custom_food_no_pack_could_have_described() {
        let mut c = db();
        assert!(save_custom_food(&mut c, None, &pack("   ", 43.0, vec![])).is_err());
        // Without a serving weight every transcribed figure is unscalable, so
        // the food is not storable at all.
        assert!(save_custom_food(&mut c, None, &pack("Bar", 0.0, vec![])).is_err());
        assert!(save_custom_food(&mut c, None, &pack("Bar", -43.0, vec![])).is_err());
        assert!(save_custom_food(&mut c, None, &pack("Bar", f64::NAN, vec![])).is_err());

        // A pack cannot assert a true zero, so that kind is not offered.
        assert!(save_custom_food(
            &mut c,
            None,
            &pack("Bar", 43.0, vec![bounded(1004, "measured_zero", 0.5)])
        )
        .is_err());
        assert!(save_custom_food(
            &mut c,
            None,
            &pack("Bar", 43.0, vec![measured(1004, -1.0)])
        )
        .is_err());
        // A label prints each line once; two rows for one nutrient means one of
        // them is wrong and nothing here can tell which.
        assert!(save_custom_food(
            &mut c,
            None,
            &pack("Bar", 43.0, vec![measured(1004, 13.0), measured(1004, 12.0)])
        )
        .is_err());
        assert!(save_custom_food(&mut c, Some("nope"), &pack("Bar", 43.0, vec![])).is_err());

        assert!(list_custom_foods(&c).unwrap().is_empty(), "nothing partial landed");
        let orphans: i64 = c
            .query_row("SELECT COUNT(*) FROM custom_food_nutrients", [], |r| r.get(0))
            .unwrap();
        assert_eq!(orphans, 0, "a rejected save must roll its nutrient rows back");
    }

    #[test]
    fn a_declared_zero_is_stored_as_a_bound_never_as_a_measured_zero() {
        // 21 CFR 101.9 lets a pack print "0 g" of fat for anything under 0.5 g.
        // Reading that back as a measurement of absence is the exact laundering
        // this app exists to prevent.
        let mut c = db();
        let id = save_custom_food(
            &mut c,
            None,
            &pack(
                "Milk chocolate bar",
                43.0,
                vec![bounded(1257, "label_zero", 0.5), bounded(1079, "trace", 0.5)],
            ),
        )
        .unwrap();

        let got = get_custom_food(&c, &id).unwrap();
        let trans = got.nutrients.iter().find(|n| n.nutrient_id == 1257).unwrap();
        assert_eq!(trans.kind, "label_zero");
        assert_eq!(trans.amount, None);
        assert_eq!(trans.upper, Some(0.5));

        match trackit_core::NutrientValue::from_db(&trans.kind, trans.amount, trans.upper) {
            trackit_core::NutrientValue::LabelZero { upper } => assert_eq!(upper, 0.5),
            other => panic!("a declared zero must read as a bound, got {other:?}"),
        }
        let fiber = got.nutrients.iter().find(|n| n.nutrient_id == 1079).unwrap();
        assert!(matches!(
            trackit_core::NutrientValue::from_db(&fiber.kind, fiber.amount, fiber.upper),
            trackit_core::NutrientValue::Trace { .. }
        ));

        // And the kind cannot be smuggled past the table either.
        assert!(c
            .execute(
                "UPDATE custom_food_nutrients SET kind = 'measured_zero' WHERE nutrient_id = 1257",
                []
            )
            .is_err());
    }

    #[test]
    fn search_ranks_an_exact_name_above_a_prefix_and_a_prefix_above_a_substring() {
        let mut c = db();
        for (name, brand) in [
            ("Chocolate", None),
            ("Chocolate chip cookies", None),
            ("Dark milk chocolate", None),
            ("Malted drink", Some("Chocolate House")),
        ] {
            let mut f = pack(name, 43.0, vec![]);
            f.brand = brand.map(String::from);
            save_custom_food(&mut c, None, &f).unwrap();
        }

        let names: Vec<String> = search_custom_foods(&c, "  CHOCOLATE ", 20, false)
            .unwrap()
            .into_iter()
            .map(|f| f.name)
            .collect();
        assert_eq!(
            names,
            vec![
                "Chocolate",
                "Chocolate chip cookies",
                "Dark milk chocolate",
                "Malted drink",
            ],
            "exact, then name prefix, then word inside the name, then brand"
        );

        // Barcode is how you find a food you never named memorably.
        let mut coded = pack("Bar", 43.0, vec![]);
        coded.barcode = Some("034000002405".into());
        let cid = save_custom_food(&mut c, None, &coded).unwrap();
        let hits = search_custom_foods(&c, "034000002405", 20, false).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, cid);

        // A wildcard typed into the box is punctuation, not a pattern.
        save_custom_food(&mut c, None, &pack("100% cocoa", 10.0, vec![])).unwrap();
        let hits = search_custom_foods(&c, "100%", 20, false).unwrap();
        assert_eq!(
            hits.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(),
            vec!["100% cocoa"]
        );

        assert!(search_custom_foods(&c, "   ", 20, false).unwrap().is_empty());
        assert_eq!(search_custom_foods(&c, "chocolate", 2, false).unwrap().len(), 2);

        // A deleted food is not a food you can log.
        delete_custom_food(&c, &cid).unwrap();
        assert!(search_custom_foods(&c, "034000002405", 20, false).unwrap().is_empty());
    }

    #[test]
    fn your_own_foods_are_found_whatever_their_punctuation() {
        let mut c = db();
        // The second apostrophe is the curly one a pasted name carries.
        for name in ["Stir fried okra", "Coca-Cola", "Haldiram's bhujia", "Domino’s pizza"] {
            save_custom_food(&mut c, None, &pack(name, 40.0, vec![])).unwrap();
        }
        for (typed, name) in [
            ("haldirams", "Haldiram's bhujia"),
            ("haldiram's", "Haldiram's bhujia"),
            ("dominos", "Domino’s pizza"),
            ("domino's", "Domino’s pizza"),
            ("stir-fried", "Stir fried okra"),
            ("stir fried", "Stir fried okra"),
            ("coca cola", "Coca-Cola"),
            ("coca-cola", "Coca-Cola"),
        ] {
            let hits = search_custom_foods(&c, typed, 20, false).unwrap();
            assert_eq!(hits.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(), vec![name], "{typed:?}");
        }
    }

    /// Packs are set in capitals, and an accented capital used to make a food
    /// unfindable by its own name: the query was folded by Rust with full
    /// Unicode and the column by SQLite's ASCII-only `lower()`, so the two never
    /// met on the É.
    #[test]
    fn a_name_with_an_accented_capital_is_found_by_typing_that_name() {
        let mut c = db();
        save_custom_food(&mut c, None, &pack("CAFÉ BUSTELO", 10.0, vec![])).unwrap();
        save_custom_food(&mut c, None, &pack("Éclair", 60.0, vec![])).unwrap();

        for q in ["CAFÉ BUSTELO", "café bustelo", "Café", "Éclair", "éclair"] {
            assert!(
                !search_custom_foods(&c, q, 20, false).unwrap().is_empty(),
                "“{q}” must find the food it names"
            );
        }

        let mut branded = pack("Crunch", 40.0, vec![]);
        branded.brand = Some("NESTLÉ".into());
        save_custom_food(&mut c, None, &branded).unwrap();
        assert_eq!(search_custom_foods(&c, "nestlé", 20, false).unwrap().len(), 1);
    }

    #[test]
    fn overridden_fdc_ids_reports_only_live_overrides() {
        let mut c = db();
        let mut bar = pack("Milk chocolate bar", 43.0, vec![]);
        bar.overrides_fdc_id = Some(19120);
        let bar_id = save_custom_food(&mut c, None, &bar).unwrap();

        let mut plain = pack("Trail mix", 40.0, vec![]);
        plain.overrides_fdc_id = None;
        save_custom_food(&mut c, None, &plain).unwrap();

        assert_eq!(overridden_fdc_ids(&c).unwrap(), vec![19120]);

        // Deleting the custom food must give the generic entry back, or the user
        // is left with no way to log the food at all.
        delete_custom_food(&c, &bar_id).unwrap();
        assert!(overridden_fdc_ids(&c).unwrap().is_empty());
    }

    /// An imported row is never expected to set `overrides_fdc_id` — nothing in
    /// the import flow offers that — but the filter has to hold regardless of
    /// what a row happens to contain, not just for the shapes the importer
    /// itself produces.
    #[test]
    fn the_override_queries_ignore_an_import_only_food_even_if_it_sets_one() {
        let mut c = db();
        let mut imported = pack("Imported — 2024-01-15", 100.0, vec![]);
        imported.import_only = true;
        imported.overrides_fdc_id = Some(19120);
        save_custom_food(&mut c, None, &imported).unwrap();

        assert!(
            overridden_fdc_ids(&c).unwrap().is_empty(),
            "an import-only food must never suppress a generic reference entry"
        );
        assert!(
            custom_food_overriding(&c, 19120).unwrap().is_none(),
            "an import-only food must never stand in as the replacement search shows"
        );
    }

    /// The whole point of `import_only`: a bulk-imported row must not clutter
    /// search or "My foods" (13,694 reference foods and a growing pile of
    /// imported ones would otherwise swarm both), but a day that already
    /// logged one must still be able to expand it.
    #[test]
    fn import_only_foods_are_invisible_to_search_and_the_picker_but_still_resolve_in_history() {
        let mut c = db();
        let mut imported = pack("Imported — 2024-01-15", 100.0, vec![measured(1008, 210.0)]);
        imported.import_only = true;
        let id = save_custom_food(&mut c, None, &imported).unwrap();
        add(&c, "2024-01-15", Some("snack"), Source::Custom(&id), "Imported — 2024-01-15",
            Quantity::Grams(100.0), None, &Tags::default())
            .unwrap();

        assert!(list_custom_foods(&c).unwrap().is_empty(), "must not appear in My foods");
        assert!(
            search_custom_foods(&c, "Imported", 20, false).unwrap().is_empty(),
            "must not appear in search"
        );

        // But the day that already logged it must still expand.
        let f = get_custom_food_for_history(&c, &id)
            .expect("a day that already used an imported entry must still resolve it");
        assert_eq!(f.nutrients.len(), 1);
        assert_eq!(day(&c, "2024-01-15").unwrap().len(), 1);
    }

    /// The departure from the label-import path: a manufacturer's panel cannot
    /// assert a true zero, but a person typing 0 into their own tracking
    /// spreadsheet is asserting exactly that — so it must round-trip as a real,
    /// present measurement, not as absence and not as a rounding bound.
    #[test]
    fn a_measured_zero_round_trips_as_a_real_present_zero() {
        let mut c = db();
        let id = save_custom_food(
            &mut c,
            None,
            &pack("Imported — 2024-02-01", 100.0, vec![measured(1093, 0.0)]), // sodium
        )
        .unwrap();

        let got = get_custom_food(&c, &id).unwrap();
        let sodium = got.nutrients.iter().find(|n| n.nutrient_id == 1093).unwrap();
        assert_eq!(sodium.kind, "measured");
        assert_eq!(sodium.amount, Some(0.0));
        assert_eq!(sodium.upper, None);

        match trackit_core::NutrientValue::from_db(&sodium.kind, sodium.amount, sodium.upper) {
            trackit_core::NutrientValue::Measured { amount } => assert_eq!(amount, 0.0),
            other => panic!("a typed zero must read as a real measurement, got {other:?}"),
        }
    }

    #[test]
    fn dates_with_existing_imports_reports_only_dates_with_a_live_import_only_entry() {
        let mut c = db();

        // An imported entry on 2024-01-15.
        let mut imported = pack("Imported — 2024-01-15", 100.0, vec![]);
        imported.import_only = true;
        let imported_id = save_custom_food(&mut c, None, &imported).unwrap();
        add(&c, "2024-01-15", Some("snack"), Source::Custom(&imported_id), "Imported — 2024-01-15",
            Quantity::Grams(100.0), None, &Tags::default())
            .unwrap();

        // An ordinary (non-import) custom food logged on a different date must
        // not count as "already imported".
        let ordinary_id = save_custom_food(
            &mut c, None, &pack("Milk chocolate bar", 43.0, vec![measured(1008, 210.0)]),
        )
        .unwrap();
        add(&c, "2024-01-16", Some("snack"), Source::Custom(&ordinary_id), "Milk chocolate bar",
            Quantity::Grams(43.0), None, &Tags::default())
            .unwrap();

        // A soft-deleted import entry must not count either — it is no longer
        // part of that day's total.
        let mut deleted = pack("Imported — 2024-01-17", 100.0, vec![]);
        deleted.import_only = true;
        let deleted_food_id = save_custom_food(&mut c, None, &deleted).unwrap();
        add(&c, "2024-01-17", Some("snack"), Source::Custom(&deleted_food_id), "Imported — 2024-01-17",
            Quantity::Grams(100.0), None, &Tags::default())
            .unwrap();
        let deleted_entry_id = day(&c, "2024-01-17").unwrap()[0].id.clone();
        remove(&c, &deleted_entry_id).unwrap();

        let dates = vec![
            "2024-01-15".to_string(),
            "2024-01-16".to_string(),
            "2024-01-17".to_string(),
            "2024-01-18".to_string(), // never logged at all
        ];
        assert_eq!(
            dates_with_existing_imports(&c, &dates).unwrap(),
            vec!["2024-01-15".to_string()]
        );

        assert!(dates_with_existing_imports(&c, &[]).unwrap().is_empty());
    }

    #[test]
    fn deleting_a_custom_food_does_not_break_a_day_that_already_used_it() {
        let mut c = db();
        let id = save_custom_food(
            &mut c,
            None,
            &pack("Milk chocolate bar", 43.0, vec![measured(1008, 210.0)]),
        )
        .unwrap();
        add(&c, "2026-08-16", Some("snack"), Source::Custom(&id), "Milk chocolate bar",
            Quantity::Grams(43.0), None, &Tags::default())
            .unwrap();
        delete_custom_food(&c, &id).unwrap();

        // Gone from the list and the picker...
        assert!(list_custom_foods(&c).unwrap().is_empty());
        assert!(get_custom_food(&c, &id).is_err());
        // ...but a day that already used it must still expand, or history
        // vanishes because of an edit made today.
        let f = get_custom_food_for_history(&c, &id).expect("past days must still expand");
        assert_eq!(f.name, "Milk chocolate bar");
        assert_eq!(f.serving_g, 43.0);
        assert_eq!(f.nutrients.len(), 1, "the pack's figures must come with it");

        let entries = day(&c, "2026-08-16").unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].custom_food_id.as_deref(), Some(id.as_str()));
        assert_eq!(entries[0].grams, Some(43.0));

        let still_there: i64 = c
            .query_row("SELECT COUNT(*) FROM custom_foods WHERE id = ?1", [&id], |r| r.get(0))
            .unwrap();
        assert_eq!(still_there, 1, "the row must survive for sync to see the deletion");
    }

    // -----------------------------------------------------------------------
    // Household sync
    // -----------------------------------------------------------------------

    /// A pot with one ingredient line and a known weight, ready to be eaten
    /// from. Enough to move `remaining_g` and nothing more.
    fn pot(c: &mut Connection, name: &str, weighed_g: f64) -> String {
        save_cook(
            c,
            None,
            &CookInput {
                recipe_id: None,
                name: name.into(),
                cooked_on: "2026-09-04".into(),
                scale: 1.0,
                gross_g: None,
                vessel_ids: Vec::new(),
                weighed_yield_g: Some(weighed_g),
                expected_yield_g: weighed_g,
                notes: None,
                defaults: Tags::default(),
                ingredients: vec![CookIngredient {
                    id: String::new(),
                    position: 0,
                    fdc_id: None,
                    custom_food_id: None,
                    description: "Toor dal".into(),
                    planned_g: weighed_g,
                    raw_g: weighed_g,
                    substituted_for: None,
                    to_taste: false,
                    taste_factor: None,
                }],
            },
        )
        .unwrap()
    }

    #[test]
    fn a_helping_becomes_a_draw_and_deleting_it_puts_the_food_back() {
        // What is left in a pot is derived from the draws, and this is the
        // round trip that has to hold on every device: a helping takes food
        // out, deleting the helping puts it back. Before the household existed
        // this read `log_entries` directly; the behaviour must be identical
        // through the projection, or every fridge in the app just changed.
        let mut c = db();
        let cid = pot(&mut c, "Dal", 900.0);
        let eid = add(
            &c, "2026-09-04", Some("lunch"), Source::Cook(&cid), "Dal",
            Quantity::Grams(250.0), None, &Tags::default(),
        )
        .unwrap();

        assert_eq!(get_cook(&c, &cid).unwrap().remaining_g, 650.0);
        let drawn: f64 = c
            .query_row(
                "SELECT grams FROM cook_draws WHERE entry_id = ?1", [&eid], |r| r.get(0),
            )
            .unwrap();
        assert_eq!(drawn, 250.0, "the helping is projected at the weight eaten");

        remove(&c, &eid).unwrap();
        assert_eq!(get_cook(&c, &cid).unwrap().remaining_g, 900.0);
        let live: i64 = c
            .query_row(
                "SELECT COUNT(*) FROM cook_draws WHERE entry_id = ?1 AND deleted_at IS NULL",
                [&eid],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(live, 0);
        let kept: i64 = c
            .query_row("SELECT COUNT(*) FROM cook_draws WHERE entry_id = ?1", [&eid], |r| r.get(0))
            .unwrap();
        assert_eq!(kept, 1, "the row must survive for the household to see it went");
    }

    // -----------------------------------------------------------------------
    // Undo of a remove
    // -----------------------------------------------------------------------

    /// A snapshot of one weighed component, with a figure that could not have
    /// come from anywhere but this snapshot — so a restore that re-valued the
    /// entry instead of bringing it back would be caught by the number alone.
    fn odd_snapshot() -> Snapshot {
        Snapshot {
            basis: SnapBasis::Logged,
            frozen_at: "2026-09-04T08:00:00Z".into(),
            corrected_at: None,
            recipe: None,
            components: vec![SnapComponent {
                description: "Idli".into(),
                fdc_id: Some(1000),
                quantity: SnapQuantity::Grams(156.0),
                has_data: true,
                values: vec![
                    (1008, NutrientValue::Measured { amount: 146.153 }),
                    (1003, NutrientValue::LabelZero { upper: 0.5 }),
                ],
            }],
        }
    }

    /// Pretend an entry was removed `minutes` ago, on the store's own clock.
    fn removed_minutes_ago(c: &Connection, id: &str, minutes: i64) {
        c.execute(
            "UPDATE log_entries
                SET deleted_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?2)
              WHERE id = ?1",
            rusqlite::params![id, format!("-{minutes} minutes")],
        )
        .unwrap();
    }

    #[test]
    fn restoring_a_removed_entry_brings_back_the_same_entry_and_its_frozen_values() {
        let mut c = db();
        let first = add_with_snapshot(
            &mut c, "2026-09-04", Some("breakfast"), Source::Food(1000), "Idli",
            Quantity::Grams(156.0), None, &Tags::default(), &odd_snapshot(),
        )
        .unwrap();
        // A second entry after it, so "its own place in the day" is a claim
        // the order of the day can actually test.
        add(
            &c, "2026-09-04", Some("breakfast"), Source::Food(1001), "Coffee",
            Quantity::Grams(240.0), None, &Tags::default(),
        )
        .unwrap();
        let before = day_snapshots(&c, "2026-09-04").unwrap()[&first].clone();

        remove(&c, &first).unwrap();
        assert!(
            !day_snapshots(&c, "2026-09-04").unwrap().contains_key(&first),
            "a removed entry is off the day"
        );
        restore(&mut c, &first).unwrap();

        let after = day_snapshots(&c, "2026-09-04").unwrap();
        assert_eq!(after[&first], before, "the snapshot is the one frozen at logging, untouched");
        assert_eq!(after[&first].frozen_at, "2026-09-04T08:00:00Z");
        let order: Vec<String> = day(&c, "2026-09-04").unwrap().into_iter().map(|e| e.id).collect();
        assert_eq!(order[0], first, "it returns to its own place, not to the end of the day");
        assert_eq!(order.len(), 2);
    }

    #[test]
    fn restoring_a_helping_puts_it_back_on_the_pot_and_tells_the_household() {
        let mut c = db();
        let cid = pot(&mut c, "Dal", 900.0);
        let eid = add(
            &c, "2026-09-04", Some("lunch"), Source::Cook(&cid), "Dal",
            Quantity::Grams(250.0), None, &Tags::default(),
        )
        .unwrap();
        remove(&c, &eid).unwrap();
        assert_eq!(get_cook(&c, &cid).unwrap().remaining_g, 900.0);
        let version = |c: &Connection| -> i64 {
            c.query_row(
                "SELECT version FROM row_version WHERE table_name = 'cook_draws' AND row_id = ?1",
                [&eid],
                |r| r.get(0),
            )
            .unwrap()
        };
        let tombstoned_at = version(&c);

        restore(&mut c, &eid).unwrap();
        assert_eq!(
            get_cook(&c, &cid).unwrap().remaining_g,
            650.0,
            "the helping is out of the pot again, by the weight it was"
        );
        let live: i64 = c
            .query_row(
                "SELECT COUNT(*) FROM cook_draws WHERE entry_id = ?1 AND deleted_at IS NULL",
                [&eid],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(live, 1, "the same draw, un-tombstoned, rather than a second one");
        assert!(
            version(&c) > tombstoned_at,
            "the restore has to reach a peer that already saw the helping go"
        );
    }

    #[test]
    fn an_entry_that_was_never_removed_cannot_be_restored() {
        let mut c = db();
        let id = add(
            &c, "2026-09-04", Some("lunch"), Source::Food(1000), "Rice",
            Quantity::Grams(200.0), None, &Tags::default(),
        )
        .unwrap();
        let err = restore(&mut c, &id).unwrap_err();
        assert!(err.contains("never removed"), "{err}");
        let err = restore(&mut c, "no-such-entry").unwrap_err();
        assert!(err.contains("not in the log"), "{err}");
    }

    #[test]
    fn an_entry_removed_more_than_ten_minutes_ago_stays_removed() {
        let mut c = db();
        let cid = pot(&mut c, "Dal", 900.0);
        let old = add(
            &c, "2026-09-04", Some("lunch"), Source::Cook(&cid), "Dal",
            Quantity::Grams(250.0), None, &Tags::default(),
        )
        .unwrap();
        remove(&c, &old).unwrap();
        removed_minutes_ago(&c, &old, 11);

        let err = restore(&mut c, &old).unwrap_err();
        assert!(err.contains("ten minutes"), "{err}");
        assert!(day(&c, "2026-09-04").unwrap().is_empty(), "the refusal changed nothing");
        assert_eq!(
            get_cook(&c, &cid).unwrap().remaining_g,
            900.0,
            "and the pot's draw stays tombstoned with it"
        );

        // Inside the window it still comes back.
        let recent = add(
            &c, "2026-09-04", Some("lunch"), Source::Food(1000), "Rice",
            Quantity::Grams(200.0), None, &Tags::default(),
        )
        .unwrap();
        remove(&c, &recent).unwrap();
        removed_minutes_ago(&c, &recent, 9);
        restore(&mut c, &recent).unwrap();
        assert_eq!(day(&c, "2026-09-04").unwrap().len(), 1);
    }

    // -----------------------------------------------------------------------
    // A whole bottle, not weighed
    // -----------------------------------------------------------------------

    #[test]
    fn a_whole_bottle_holds_its_full_weight_less_its_empty_one() {
        let c = db();
        let cal = save_bottle(&c, None, "Steel", 1050.0, Some(290.0), Some(750.0)).unwrap();
        let plain = save_bottle(&c, None, "Old", 1050.0, None, None).unwrap();

        let held = whole_bottle_g(&get_bottle(&c, &cal).unwrap()).unwrap();
        assert!((held - 760.0).abs() < 1e-9);

        // Never weighed empty: the full weight includes the bottle, so there
        // is no figure to log, and logging the full weight would count the
        // steel as water.
        let err = whole_bottle_g(&get_bottle(&c, &plain).unwrap()).unwrap_err();
        assert!(err.contains("never been weighed empty"), "{err}");
    }

    #[test]
    fn a_whole_bottle_is_logged_with_its_note_and_no_invented_scale_reading() {
        let mut c = db();
        let cal = save_bottle(&c, None, "Steel", 1050.0, Some(290.0), Some(750.0)).unwrap();
        let snap = Snapshot {
            basis: SnapBasis::Logged,
            frozen_at: "2026-09-04T08:00:00Z".into(),
            corrected_at: None,
            recipe: None,
            components: vec![SnapComponent {
                description: "Steel".into(),
                fdc_id: None,
                quantity: SnapQuantity::Grams(760.0),
                has_data: true,
                values: vec![(1051, NutrientValue::Measured { amount: 100.0 })],
            }],
        };
        let id = add_unweighed_bottle(&mut c, "2026-09-04", &cal, "Steel", 760.0, WHOLE_BOTTLE_NOTE, &snap)
            .unwrap();

        let entries = day(&c, "2026-09-04").unwrap();
        let e = entries.iter().find(|e| e.id == id).unwrap();
        assert_eq!(e.meal, None, "water belongs to no sitting");
        assert_eq!(e.grams, Some(760.0));
        assert_eq!(e.tare_note.as_deref(), Some(WHOLE_BOTTLE_NOTE));
        assert_eq!(e.gross_g, None, "nobody read a scale, so no reading is stored");
        assert_eq!(e.tare_g, None);
        let v = e.water.expect("a water entry carries a volume");
        assert!(v.is_measured(), "a calibrated bottle's whole is its stated volume");
        assert!((v.ml() - 750.0).abs() < 0.01);
        assert_eq!(day_snapshots(&c, "2026-09-04").unwrap()[&id], snap);
    }

    /// The note is the only thing that tells a whole bottle from a weighed
    /// one, and the screen matches it as a string it keeps a copy of
    /// (`WHOLE_BOTTLE_NOTE` in src/types.ts). Two copies of one sentence in two
    /// languages drift without a word from either compiler: reword this one and
    /// every whole bottle would quietly lose its "not weighed" on Today and
    /// read like a weighing. So the TypeScript is read here and held to it, the
    /// way keystore.rs holds BackupPlugin.kt to its reply keys.
    #[test]
    fn the_screen_matches_the_whole_bottle_note_word_for_word() {
        let root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let path = root.join("../src/types.ts");
        let ts = std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("reading {}: {e}", path.display()));
        let line = format!("export const WHOLE_BOTTLE_NOTE = \"{WHOLE_BOTTLE_NOTE}\";");
        assert!(
            ts.contains(&line),
            "src/types.ts must carry `{line}` — the screen marks a whole bottle by matching it"
        );
        // Part of a bottle is marked the same way, and would drift the same way.
        let line = format!("export const PART_BOTTLE_NOTE = \"{PART_BOTTLE_NOTE}\";");
        assert!(
            ts.contains(&line),
            "src/types.ts must carry `{line}` — the screen marks part of a bottle by matching it"
        );
    }

    #[test]
    fn a_days_water_comes_back_as_a_volume_and_its_food_does_not() {
        // Water is the one thing here measured in a unit it is not stored in.
        // The log holds the mass off the scale; the bottle turns it into the
        // volume its label puts it in, and the day carries that so a screen
        // does not have to hold the bottles to say what someone drank.
        let c = db();
        // 290 g empty, 1050 g full, sold as 750 ml: 760 g of water is its litre.
        let cal = save_bottle(&c, None, "Steel", 1050.0, Some(290.0), Some(750.0)).unwrap();
        let plain = save_bottle(&c, None, "Old", 1050.0, None, None).unwrap();

        add(&c, "2026-09-04", None, Source::Water(&cal), "Steel",
            Quantity::Grams(760.0), None, &Tags::default()).unwrap();
        add(&c, "2026-09-04", None, Source::Water(&plain), "Old",
            Quantity::Grams(500.0), None, &Tags::default()).unwrap();
        add(&c, "2026-09-04", Some("lunch"), Source::Food(1000), "Cheddar",
            Quantity::Grams(30.0), None, &Tags::default()).unwrap();

        let entries = day(&c, "2026-09-04").unwrap();
        let vols: Vec<_> = entries.iter().map(|e| e.water).collect();

        // The calibrated bottle: a full bottle of water is its stated volume.
        let m = vols[0].expect("a water entry carries a volume");
        assert!(m.is_measured());
        assert!((m.ml() - 750.0).abs() < 0.01);

        // The uncalibrated one converts at the density of water and says so —
        // 500 g of water is a little OVER 500 ml, not a little under.
        let a = vols[1].expect("an uncalibrated bottle still converts");
        assert!(!a.is_measured());
        assert!(a.ml() > 500.0 && a.ml() < 501.0);

        // Food is a mass and stays one. A volume here would be nonsense.
        assert!(vols[2].is_none(), "cheese is not drunk");

        // And the period view totals the day in millilitres.
        let by_day = water_ml_between(&c, "2026-09-01", "2026-09-30").unwrap();
        let total = by_day.get("2026-09-04").copied().expect("the day drank something");
        assert!((total - (750.0 + a.ml())).abs() < 0.01);
        // A day nobody logged a bottle on is absent, not zero: nobody drinks
        // nothing, so a zero would be a claim about the person.
        assert!(!by_day.contains_key("2026-09-05"));
    }

    #[test]
    fn a_bottle_records_what_it_holds_and_refuses_half_a_calibration() {
        let c = db();
        // Both figures, or neither. Half of one would let a read path believe
        // it could convert when it cannot.
        assert!(save_bottle(&c, None, "Steel", 1130.0, Some(140.0), None).is_err());
        assert!(save_bottle(&c, None, "Steel", 1130.0, None, Some(1000.0)).is_err());
        // A full bottle weighs more than an empty one; the reverse would make
        // the capacity zero or negative and the scale factor a division by it.
        assert!(save_bottle(&c, None, "Steel", 1130.0, Some(1130.0), Some(1000.0)).is_err());
        assert!(save_bottle(&c, None, "Steel", 1130.0, Some(1200.0), Some(1000.0)).is_err());

        let id = save_bottle(&c, None, "Steel", 1130.0, Some(140.0), Some(1000.0)).unwrap();
        let b = get_bottle(&c, &id).unwrap();
        assert_eq!((b.empty_g, b.volume_ml), (Some(140.0), Some(1000.0)));

        // A bottle can be left uncalibrated, and clearing it is allowed too —
        // the app reads it at the density of water and says so.
        let plain = save_bottle(&c, None, "Old bottle", 1050.0, None, None).unwrap();
        assert_eq!(get_bottle(&c, &plain).unwrap().empty_g, None);
    }

    #[test]
    fn migrating_a_v13_database_keeps_its_bottles_and_leaves_them_uncalibrated() {
        // The rebuild must carry every bottle across. Nobody has weighed these
        // empty, so they come out with no calibration — which is the honest
        // state, not a defaulted one.
        let mut c = db();
        let id = save_bottle(&c, None, "Steel bottle", 1050.0, None, None).unwrap();
        c.execute_batch(
            "DROP TABLE bottles;
             CREATE TABLE bottles (
               id TEXT PRIMARY KEY, name TEXT NOT NULL,
               full_g REAL NOT NULL CHECK (full_g > 0),
               last_used_at TEXT, created_at TEXT NOT NULL,
               updated_at TEXT NOT NULL, deleted_at TEXT);",
        )
        .unwrap();
        c.execute(
            "INSERT INTO bottles (id,name,full_g,created_at,updated_at)
             VALUES (?1,'Steel bottle',1050.0,'t','t')",
            [&id],
        )
        .unwrap();
        c.pragma_update(None, "user_version", 13).unwrap();

        migrate(&mut c).unwrap();

        assert_eq!(
            c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0)).unwrap(),
            SCHEMA_VERSION
        );
        let b = get_bottle(&c, &id).unwrap();
        assert_eq!(b.name, "Steel bottle");
        assert_eq!(b.full_g, 1050.0);
        assert_eq!((b.empty_g, b.volume_ml), (None, None));
        // And the rebuilt table really carries the new constraints.
        assert!(c
            .execute(
                "INSERT INTO bottles (id,name,full_g,empty_g,created_at,updated_at)
                 VALUES ('bad','Half',1000.0,200.0,'t','t')",
                [],
            )
            .is_err());
    }

    #[test]
    fn a_household_of_one_has_a_name_no_peers_and_nothing_waiting() {
        let c = db();
        let h = household(&c).unwrap();
        assert!(!h.device.device_id.is_empty());
        assert!(!h.device.name.is_empty(), "a device always has something to be called");
        assert!(h.peers.is_empty());
        assert!(h.last.is_empty(), "no sync has run, which is not a successful one");

        // Not the size of the kitchen. A device paired with nothing has no
        // backlog, and reporting one would invent a queue that cannot drain.
        save_vessel(&c, None, "Katori", 48.0).unwrap();
        assert_eq!(household(&c).unwrap().queued, 0);
    }

    #[test]
    fn the_shared_side_counts_this_kitchen_and_a_finished_pot_is_not_in_it() {
        // The counts are the whole argument of the household screen: "your
        // recipes are shared" is a promise, "12 recipes" is this kitchen. They
        // have to be the live rows or the promise is decoration.
        let mut c = db();
        save_vessel(&c, None, "Katori", 48.0).unwrap();
        save_bottle(&c, None, "Steel bottle", 1050.0, None, None).unwrap();
        let open = pot(&mut c, "Dal", 900.0);
        let eaten = pot(&mut c, "Rajma", 400.0);

        let n = shared_counts(&c).unwrap();
        assert_eq!(n.pots, 2);
        assert_eq!(n.vessels_and_bottles, 2, "counted together, as the screen names them");

        // A pot marked empty has left the Available list and is not food
        // anyone can take. Counting it would overstate the fridge.
        finish_cook(&c, &eaten, true).unwrap();
        assert_eq!(shared_counts(&c).unwrap().pots, 1);

        delete_cook(&c, &open).unwrap();
        assert_eq!(shared_counts(&c).unwrap().pots, 0);
    }

    #[test]
    fn renaming_this_device_keeps_its_id() {
        let c = db();
        let before = this_device(&c).unwrap();
        rename_device(&c, "  Kitchen Mac  ").unwrap();
        let after = this_device(&c).unwrap();
        assert_eq!(after.name, "Kitchen Mac", "trimmed, as every other name here is");
        assert_eq!(after.device_id, before.device_id, "renaming is not becoming someone else");
        assert!(rename_device(&c, "   ").is_err(), "a blank name is not a name");
    }

    #[test]
    fn forgetting_a_device_leaves_it_recognisable_rather_than_gone() {
        let c = db();
        c.execute(
            // A real 32-byte key, because `static_pk` now says so: a short key
            // is a handshake that silently never completes rather than an
            // error anybody sees, so the length is a constraint.
            "INSERT INTO peers (device_id, name, static_pk, paired_at)
             VALUES ('her-phone', 'Pixel', ?1, '2026-09-02T18:20:00Z')",
            [vec![7u8; 32]],
        )
        .unwrap();
        assert_eq!(list_peers(&c).unwrap().len(), 1);
        assert_eq!(list_peers(&c).unwrap()[0].last_seen_at, None, "paired, never synced");

        unpair(&c, "her-phone").unwrap();
        assert!(list_peers(&c).unwrap().is_empty());
        // Soft, so a device that comes back is the one that was removed rather
        // than a stranger asking to be let in.
        let kept: i64 = c
            .query_row("SELECT COUNT(*) FROM peers WHERE device_id = 'her-phone'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(kept, 1);
    }

    #[test]
    fn opening_a_database_twice_keeps_one_identity_and_working_triggers() {
        // `open` is the production path and the only one that runs the whole
        // sequence — SCHEMA, migrate, the applying reset, the triggers. Nothing
        // else exercises it, and it is now doing enough that "it compiled" is
        // not evidence it works.
        //
        // Re-opening is the case worth pinning. The identity must NOT be
        // re-minted, because a device that renames itself every launch would
        // make its own past writes look like a stranger's and lose every merge
        // already decided in their favour. The triggers must be re-created
        // regardless, because a later migration's rebuild is exactly what would
        // have dropped them.
        let dir = std::env::temp_dir().join(format!("trackit-open-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("user.db");
        let _ = std::fs::remove_file(&path);

        let first = {
            let c = open(&path).unwrap();
            assert_eq!(
                c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0)).unwrap(),
                SCHEMA_VERSION
            );
            let vid = save_vessel(&c, None, "Katori", 48.0).unwrap();
            let tracked: i64 = c
                .query_row(
                    "SELECT COUNT(*) FROM row_version WHERE table_name='vessels' AND row_id=?1",
                    [&vid],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(tracked, 1, "a write through the real open path is tracked");
            device_id(&c).unwrap()
        };

        let c = open(&path).unwrap();
        assert_eq!(device_id(&c).unwrap(), first, "this device stays itself");
        // The triggers survived the second open, so tracking still works.
        let bid = save_bottle(&c, None, "Steel bottle", 1050.0, None, None).unwrap();
        let tracked: i64 = c
            .query_row(
                "SELECT COUNT(*) FROM row_version WHERE table_name='bottles' AND row_id=?1",
                [&bid],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(tracked, 1);
        assert_eq!(
            c.query_row("SELECT applying FROM sync_control", [], |r| r.get::<_, i64>(0)).unwrap(),
            0
        );

        drop(c);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_household_helping_empties_the_pot_without_appearing_in_your_day() {
        // The guarantee the separate table exists for, and it is structural
        // rather than a filter somebody has to remember: the nutrition arm
        // never joins to `cook_draws`, so a helping that arrived from another
        // device cannot reach a day however the day is read.
        let mut c = db();
        let cid = pot(&mut c, "Sambar", 1000.0);
        // What applying a peer's draw writes: a row this device did not author,
        // naming an entry that is not here and never will be.
        c.execute(
            "INSERT INTO cook_draws
               (entry_id, cook_id, device_id, grams, taken_on, taken_at, created_at, updated_at)
             VALUES ('her-entry', ?1, 'her-phone', 400.0, '2026-09-04',
                     '2026-09-04T12:00:00Z', '2026-09-04T12:00:00Z', '2026-09-04T12:00:00Z')",
            [&cid],
        )
        .unwrap();

        assert_eq!(
            get_cook(&c, &cid).unwrap().remaining_g,
            600.0,
            "her helping has to come off the pot or the fridge disagrees with itself"
        );
        assert!(
            day(&c, "2026-09-04").unwrap().is_empty(),
            "and it must not be in this person's day"
        );
    }

    #[test]
    fn a_local_write_is_versioned_and_queued_for_the_household() {
        let c = db();
        let vid = save_vessel(&c, None, "Katori", 48.0).unwrap();
        let (version, seq): (i64, i64) = c
            .query_row(
                "SELECT version, seq FROM row_version WHERE table_name = 'vessels' AND row_id = ?1",
                [&vid],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(version, 1);
        assert!(seq > 0);

        save_vessel(&c, Some(&vid), "Small katori", 48.0).unwrap();
        let (version2, seq2): (i64, i64) = c
            .query_row(
                "SELECT version, seq FROM row_version WHERE table_name = 'vessels' AND row_id = ?1",
                [&vid],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(version2, 2, "an edit is a second write, not a second row");
        assert!(seq2 > seq, "and it moves to the head of the outgoing feed");
        let rows: i64 = c
            .query_row("SELECT COUNT(*) FROM row_version WHERE row_id = ?1", [&vid], |r| r.get(0))
            .unwrap();
        assert_eq!(rows, 1, "a register, not a journal");
    }

    #[test]
    fn the_vessel_you_reached_for_last_is_not_the_households_business() {
        // `touch_vessels` runs on every weighed helping — the hottest write in
        // the app — and says only which katori this person picked up. Tracking
        // it would put a vessel on the wire for every serving and let one
        // person's habits reorder the other's picker.
        let c = db();
        let vid = save_vessel(&c, None, "Katori", 48.0).unwrap();
        let before: i64 = c
            .query_row(
                "SELECT seq FROM row_version WHERE table_name = 'vessels' AND row_id = ?1",
                [&vid],
                |r| r.get(0),
            )
            .unwrap();

        touch_vessels(&c, &[vid.clone()]).unwrap();

        let after: i64 = c
            .query_row(
                "SELECT seq FROM row_version WHERE table_name = 'vessels' AND row_id = ?1",
                [&vid],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(after, before, "using a vessel is not a change to the vessel");
    }

    #[test]
    fn a_change_being_applied_from_a_peer_is_not_republished_as_ours() {
        // Without this the two devices hand the same row back and forth for
        // ever, each seeing the other's echo as news. The flag is what lets the
        // apply path record the PEER'S version instead of minting a local one
        // that would win the row straight back.
        let c = db();
        let vid = save_vessel(&c, None, "Katori", 48.0).unwrap();
        let (v0, seq0): (i64, i64) = c
            .query_row(
                "SELECT version, seq FROM row_version WHERE table_name = 'vessels' AND row_id = ?1",
                [&vid],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();

        c.execute("UPDATE sync_control SET applying = 1", []).unwrap();
        save_vessel(&c, Some(&vid), "Her katori", 52.0).unwrap();
        c.execute("UPDATE sync_control SET applying = 0", []).unwrap();

        let (v1, seq1): (i64, i64) = c
            .query_row(
                "SELECT version, seq FROM row_version WHERE table_name = 'vessels' AND row_id = ?1",
                [&vid],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!((v1, seq1), (v0, seq0), "the trigger must have stood down");
        // The row itself still changed — only its authorship did not.
        let name: String = c
            .query_row("SELECT name FROM vessels WHERE id = ?1", [&vid], |r| r.get(0))
            .unwrap();
        assert_eq!(name, "Her katori");
    }

    #[test]
    fn a_helping_whose_pot_is_gone_does_not_stop_the_app_starting() {
        // `INSERT OR IGNORE` suppresses a uniqueness clash and does NOT suppress
        // a foreign-key violation, so one log entry naming a `cooks` row that is
        // not there would abort the whole v13 migration — and an aborted
        // migration means the app refuses to start. Ordinary deletion here is
        // soft, but an imported database, or one written before the FK existed,
        // can carry an orphan.
        let mut c = db();
        let cid = pot(&mut c, "Dal", 900.0);
        add(
            &c, "2026-09-04", Some("lunch"), Source::Cook(&cid), "Dal",
            Quantity::Grams(250.0), None, &Tags::default(),
        )
        .unwrap();

        // Orphan the entry the way a real database could have acquired one.
        c.pragma_update(None, "foreign_keys", "OFF").unwrap();
        c.execute("DELETE FROM cooks WHERE id = ?1", [&cid]).unwrap();
        c.pragma_update(None, "foreign_keys", "ON").unwrap();

        c.execute_batch("DELETE FROM cook_draws; DELETE FROM row_version; DELETE FROM this_device;")
            .unwrap();
        c.pragma_update(None, "user_version", 12).unwrap();

        migrate(&mut c).expect("an orphaned helping must not stop the app starting");
        assert_eq!(
            c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0)).unwrap(),
            SCHEMA_VERSION
        );
        // The helping has no pot to come out of, so it is not a draw. Dropping
        // it is correct: there is no fridge for it to be missing from.
        let draws: i64 = c
            .query_row("SELECT COUNT(*) FROM cook_draws", [], |r| r.get(0))
            .unwrap();
        assert_eq!(draws, 0);
    }

    #[test]
    fn a_failed_v13_migration_is_a_retry_and_not_a_one_way_door() {
        // The identity is the guard for the whole arm AND is written by it, so
        // it has to roll back with it. Committed separately, a backfill that
        // failed would leave the guard satisfied: the next launch would skip the
        // arm, stamp v13, and leave every pot reading full for ever.
        //
        // Forced here by making the backfill's target unwritable partway.
        let mut c = db();
        let cid = pot(&mut c, "Dal", 900.0);
        add(
            &c, "2026-09-04", Some("lunch"), Source::Cook(&cid), "Dal",
            Quantity::Grams(250.0), None, &Tags::default(),
        )
        .unwrap();
        c.execute_batch("DELETE FROM cook_draws; DELETE FROM row_version; DELETE FROM this_device;")
            .unwrap();
        c.pragma_update(None, "user_version", 12).unwrap();

        // A CHECK that no real row can satisfy, standing in for any failure in
        // the middle of the arm.
        c.execute_batch(
            "ALTER TABLE cook_draws RENAME TO cook_draws_ok;
             CREATE TABLE cook_draws (
               entry_id TEXT PRIMARY KEY, cook_id TEXT NOT NULL REFERENCES cooks(id),
               device_id TEXT NOT NULL, grams REAL NOT NULL CHECK (grams < 0),
               taken_on TEXT NOT NULL, taken_at TEXT NOT NULL,
               created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);",
        )
        .unwrap();

        assert!(migrate(&mut c).is_err(), "the arm must fail here");
        let identified: i64 = c
            .query_row("SELECT COUNT(*) FROM this_device", [], |r| r.get(0))
            .unwrap();
        assert_eq!(
            identified, 0,
            "the identity must roll back with the work, so the next launch retries"
        );
        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, 12, "and the version must not have been stamped");
    }

    #[test]
    fn migrating_a_v12_database_leaves_every_pot_at_the_level_it_was_left_at() {
        // The worst bug this migration could ship, pinned. `logged_from_cook`
        // now reads draws and only draws, so a database that arrives with none
        // reports every open pot as untouched: every pot in the fridge silently
        // refills itself and "All that's left" offers food eaten months ago.
        //
        // v13 is purely additive, so a v12 database is this one with the new
        // tables emptied and the version wound back — which is exactly the
        // state `open` hands to `migrate`, since `execute_batch(SCHEMA)` has
        // already created them by then.
        let mut c = db();
        let cid = pot(&mut c, "Dal", 900.0);
        let eaten = add(
            &c, "2026-09-04", Some("lunch"), Source::Cook(&cid), "Dal",
            Quantity::Grams(250.0), None, &Tags::default(),
        )
        .unwrap();
        let thrown_out = add(
            &c, "2026-09-04", Some("dinner"), Source::Cook(&cid), "Dal",
            Quantity::Grams(100.0), None, &Tags::default(),
        )
        .unwrap();
        remove(&c, &thrown_out).unwrap();
        assert_eq!(get_cook(&c, &cid).unwrap().remaining_g, 650.0);

        c.execute_batch(
            "DELETE FROM cook_draws;
             DELETE FROM row_version;
             DELETE FROM this_device;",
        )
        .unwrap();
        c.pragma_update(None, "user_version", 12).unwrap();
        assert_eq!(
            get_cook(&c, &cid).unwrap().remaining_g,
            900.0,
            "with no draws the pot reads full — this is the bug being guarded"
        );

        migrate(&mut c).unwrap();

        assert_eq!(
            c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0)).unwrap(),
            SCHEMA_VERSION
        );
        assert_eq!(
            get_cook(&c, &cid).unwrap().remaining_g,
            650.0,
            "the pot must come back at the level the log left it at"
        );
        // The deleted helping is projected too, already tombstoned — that is
        // what makes the filter reproduce the old arithmetic rather than
        // resurrecting food the user threw out.
        let (live, total): (i64, i64) = c
            .query_row(
                "SELECT COUNT(*) FILTER (WHERE deleted_at IS NULL), COUNT(*) FROM cook_draws",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!((live, total), (1, 2));
        let owner: String = c
            .query_row("SELECT device_id FROM cook_draws WHERE entry_id = ?1", [&eaten], |r| r.get(0))
            .unwrap();
        assert_eq!(owner, device_id(&c).unwrap(), "this device ate it");

        // And the kitchen it already had is publishable, or a device that has
        // been in use for months would hand a newly paired phone an empty one.
        let queued: i64 = c
            .query_row("SELECT COUNT(*) FROM row_version WHERE table_name = 'cooks'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(queued, 1);
    }


    // -----------------------------------------------------------------------
    // Household sync: the migration, the feed, the merge
    // -----------------------------------------------------------------------

    /// `this_device` and `peers` as v14 shipped them.
    ///
    /// Only these two, because `SCHEMA` is `CREATE TABLE IF NOT EXISTS` and so
    /// leaves anything already here alone — which is exactly the production
    /// situation the arm has to survive. Creating them first and then running
    /// `SCHEMA` puts the database in the shape an installed v14 build is in.
    const V14_HOUSEHOLD: &str = "
      CREATE TABLE this_device (
        id         INTEGER PRIMARY KEY CHECK (id = 1),
        device_id  TEXT NOT NULL,
        name       TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE peers (
        device_id       TEXT PRIMARY KEY,
        name            TEXT NOT NULL,
        static_pk       BLOB NOT NULL UNIQUE,
        paired_at       TEXT NOT NULL,
        applied_through INTEGER NOT NULL DEFAULT 0 CHECK (applied_through >= 0),
        last_synced_at  TEXT,
        deleted_at      TEXT
      );";

    fn key(fill: u8) -> Vec<u8> {
        vec![fill; 32]
    }

    /// A v14 database with the sync triggers ALREADY ON IT, which is what every
    /// installed build 11 actually has and what no other test here had.
    ///
    /// `install_sync_triggers` is called from `open` AFTER `migrate`, so a test
    /// that builds its fixture in memory and calls `migrate` directly has no
    /// triggers on it and the v15 arms rebuild `this_device` against an empty
    /// schema. A phone does not: build 11 installed those fourteen triggers on
    /// its own first launch and they have been sitting in `sqlite_master` ever
    /// since. `ALTER TABLE ... RENAME TO` re-parses every trigger body in the
    /// schema, and at that moment `this_device` has just been dropped — so the
    /// rename fails with "error in trigger trg_ver_recipes_ins: no such table:
    /// main.this_device" and the app cannot start at all.
    ///
    /// Found by installing the real build-11 APK on an emulator, logging food,
    /// and upgrading in place. The suite could not have found it: the arm's own
    /// comment argued the triggers "resolve the name at fire time, so they keep
    /// working across this arm", which is true of firing and false of renaming.
    #[test]
    fn migrates_a_v14_database_that_already_carries_the_sync_triggers() {
        let mut c = Connection::open_in_memory().unwrap();
        c.execute_batch(V14_HOUSEHOLD).unwrap();
        c.execute_batch(SCHEMA).unwrap();
        // The half a real phone has and the fixtures did not.
        install_sync_triggers(&c).unwrap();
        c.execute(
            "INSERT INTO this_device (id, device_id, name, created_at)
             VALUES (1, 'phone-11', 'Pixel', '2026-09-07T09:00:00Z')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO log_entries (id, logged_on, meal, source_kind, fdc_id, description, grams, created_at, updated_at)
             VALUES ('e1', '2026-09-07', 'lunch', 'food', 2708346, 'Idli', 120.0, '2026-09-07T12:00:00Z', '2026-09-07T12:00:00Z')",
            [],
        )
        .unwrap();
        c.pragma_update(None, "user_version", 14).unwrap();

        migrate(&mut c).unwrap();

        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION, "the database must end up current");
        // The identity survived the rebuild rather than being dropped with the table.
        let id: String = c
            .query_row("SELECT device_id FROM this_device", [], |r| r.get(0))
            .unwrap();
        assert_eq!(id, "phone-11");
        // And the eating is untouched, which is the whole point of the upgrade.
        let n: i64 = c
            .query_row("SELECT COUNT(*) FROM log_entries", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 1, "the log must come through the household migration");
        // The triggers still work afterwards: a write must find this_device.
        c.execute(
            "INSERT INTO recipes (id, name, yield_g, created_at, updated_at)
             VALUES ('r1', 'Sambar', 800.0, '2026-09-07T12:00:00Z', '2026-09-07T12:00:00Z')",
            [],
        )
        .expect("a recipe must be writable once the migration is done");
    }

    #[test]
    fn migrates_a_v14_database_to_a_household_key_and_a_remembered_address() {
        let mut c = Connection::open_in_memory().unwrap();
        c.execute_batch(V14_HOUSEHOLD).unwrap();
        c.execute_batch(SCHEMA).unwrap();
        c.execute(
            "INSERT INTO this_device (id, device_id, name, created_at)
             VALUES (1, 'mac-1', 'Kitchen Mac', '2026-08-01T09:00:00Z')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO peers (device_id, name, static_pk, paired_at, applied_through)
             VALUES ('phone-1', 'Pixel', ?1, '2026-08-02T18:20:00Z', 41)",
            [key(7)],
        )
        .unwrap();
        c.pragma_update(None, "user_version", 14).unwrap();

        migrate(&mut c).unwrap();

        // The identity and the pairing came through whole, provenance included.
        assert_eq!(device_id(&c).unwrap(), "mac-1");
        assert_eq!(this_device(&c).unwrap().name, "Kitchen Mac");
        let peers = peers_to_dial(&c).unwrap();
        assert_eq!(peers.len(), 1);
        assert_eq!(peers[0].name, "Pixel");
        assert_eq!(peers[0].static_pk, key(7));
        assert_eq!(peers[0].applied_through, 41, "their watermark survived");

        // And the new columns read as "not recorded" rather than as a value.
        assert!(
            static_keypair(&c).unwrap().is_none(),
            "a migrated database has an identity and no key yet, and a NULL key \
             must never read as an empty one"
        );
        assert_eq!(peers[0].last_addr, None);
        assert_eq!(peers[0].last_port, None);
        let acked: i64 = c
            .query_row("SELECT acked_through FROM peers", [], |r| r.get(0))
            .unwrap();
        assert_eq!(acked, 0, "nothing has been acknowledged");

        // The capability the arm exists for now works.
        set_static_keypair(&c, &key(1), &key(2)).unwrap();
        assert_eq!(static_keypair(&c).unwrap(), Some((key(1), key(2))));
        note_seen(&c, "phone-1", "192.168.0.31", 51733).unwrap();
        let after = peers_to_dial(&c).unwrap();
        assert_eq!(after[0].last_addr.as_deref(), Some("192.168.0.31"));
        assert_eq!(after[0].last_port, Some(51733));
    }

    #[test]
    fn a_thirty_one_byte_household_key_is_refused_rather_than_stored() {
        let c = db();
        assert!(
            set_static_keypair(&c, &vec![9u8; 31], &key(2)).is_err(),
            "a short key is a handshake that silently never completes, so it \
             must not reach the column at all"
        );
        assert!(
            pair_peer(&c, "phone-1", "Pixel", &vec![9u8; 31], None).is_err(),
            "and the same for a peer's"
        );
    }

    #[test]
    fn a_household_key_is_never_rewritten() {
        let c = db();
        set_static_keypair(&c, &key(1), &key(2)).unwrap();
        let again = set_static_keypair(&c, &key(3), &key(4));
        assert!(again.is_err(), "minting a second key makes this device a stranger");
        assert_eq!(static_keypair(&c).unwrap(), Some((key(1), key(2))));
    }

    #[test]
    fn the_shared_table_list_and_the_row_version_check_agree() {
        // The CHECK is the definition of what the household shares, and SHARED
        // is a second spelling of it. This is the assertion that stops them
        // drifting: a table added to one and not the other would otherwise be a
        // table that never syncs and never errors.
        let c = db();
        let accepted = |table: &str| -> bool {
            c.execute(
                "INSERT INTO row_version (table_name, row_id, version, device_id, seq, changed_at)
                 VALUES (?1, 'probe', 1, 'probe', 1, '2026-09-10T00:00:00Z')",
                [table],
            )
            .is_ok()
        };
        for table in SHARED {
            assert!(accepted(table), "{table} is in SHARED but the CHECK refuses it");
            c.execute("DELETE FROM row_version WHERE row_id = 'probe'", []).unwrap();
        }
        for private in [
            "log_entries",
            "entry_snapshots",
            "entry_components",
            "entry_nutrients",
            "profile",
            "nutrient_targets",
            "recipe_ingredients",
            "cook_ingredients",
        ] {
            assert!(
                !accepted(private),
                "{private} is not in SHARED, so the CHECK must refuse it too"
            );
        }
    }

    /// A kitchen with one of everything in it, and one meal eaten.
    fn kitchen(c: &mut Connection) -> (String, String) {
        let rid = save_recipe(
            c,
            "Rajma",
            900.0,
            Some(4.0),
            Some("soak overnight"),
            &[ing("kidney beans", Some(16033), 300.0)],
            &[RecipeServing { id: String::new(), label: "katori".into(), grams: 200.0 }],
            &Tags { origin: Some("home".into()), cuisine: Some("North Indian".into()) },
        )
        .unwrap();
        let cid = save_cook(
            c,
            None,
            &CookInput {
                recipe_id: Some(rid.clone()),
                name: "Rajma".into(),
                cooked_on: "2026-09-04".into(),
                scale: 1.0,
                gross_g: None,
                vessel_ids: Vec::new(),
                weighed_yield_g: Some(900.0),
                expected_yield_g: 900.0,
                notes: None,
                defaults: Tags::default(),
                ingredients: vec![CookIngredient {
                    id: String::new(),
                    position: 0,
                    fdc_id: Some(16033),
                    custom_food_id: None,
                    description: "kidney beans".into(),
                    planned_g: 900.0,
                    raw_g: 300.0,
                    substituted_for: None,
                    to_taste: false,
                    taste_factor: None,
                }],
            },
        )
        .unwrap();
        save_vessel(c, None, "katori", 42.0).unwrap();
        save_bottle(c, None, "steel flask", 900.0, Some(300.0), Some(600.0)).unwrap();
        save_custom_food(
            c,
            None,
            &CustomFood {
                id: String::new(),
                name: "Milk chocolate bar".into(),
                brand: Some("Hershey's".into()),
                overrides_fdc_id: None,
                serving_g: 43.0,
                serving_ml: None,
                serving_pieces: None,
                piece_noun: None,
                serving_label: Some("1 bar".into()),
                ingredients: Some("sugar, milk".into()),
                barcode: None,
                photo_label: Some("shot-1.jpg".into()),
                photo_ingredients: None,
                import_only: false,
                nutrients: vec![CustomNutrient {
                    nutrient_id: 1004,
                    kind: "measured".into(),
                    amount: Some(13.0),
                    upper: None,
                    printed_pct: None, label_form: None,
                }],
                dv_basis: "current".into(),
            },
        )
        .unwrap();
        save_supplement(c, None, &multivit()).unwrap();
        add(
            c,
            "2026-09-04",
            Some("dinner"),
            Source::Cook(&cid),
            "Rajma",
            Quantity::Grams(300.0),
            None,
            &Tags::default(),
        )
        .unwrap();
        (rid, cid)
    }

    #[test]
    fn the_feed_carries_each_aggregate_with_its_children_inside_it() {
        let mut c = db();
        let (rid, cid) = kitchen(&mut c);
        let (rows, _upto, more) = feed_since(&c, 0, 1000).unwrap();
        assert!(!more, "a kitchen this size is one frame");

        let recipe = rows.iter().find(|r| r.table == "recipes" && r.id == rid).unwrap();
        // The children are INSIDE the parent, not beside it: one aggregate is
        // one thing to send, hold and apply.
        let ings = recipe.body["recipe_ingredients"].as_array().unwrap();
        assert_eq!(ings.len(), 1);
        assert_eq!(ings[0]["description"], "kidney beans");
        let servings = recipe.body["recipe_servings"].as_array().unwrap();
        assert_eq!(servings.len(), 1);
        assert_eq!(servings[0]["label"], "katori");
        assert!(
            !rows.iter().any(|r| r.table == "recipe_ingredients"),
            "a child has no identity of its own in the feed"
        );

        let pot = rows.iter().find(|r| r.table == "cooks" && r.id == cid).unwrap();
        assert_eq!(pot.body["cook_ingredients"].as_array().unwrap().len(), 1);
        assert_eq!(pot.version, 1, "one pot, saved once, versioned once");

        for table in ["custom_foods", "supplements", "vessels", "bottles", "cook_draws"] {
            assert!(
                rows.iter().any(|r| r.table == table),
                "{table} should be in the feed"
            );
        }
    }

    #[test]
    fn a_logged_meal_never_appears_in_the_feed() {
        let mut c = db();
        let (_rid, cid) = kitchen(&mut c);
        save_bottle(&c, None, "bottle", 800.0, Some(200.0), Some(600.0)).unwrap();
        let bid: String = c
            .query_row("SELECT id FROM bottles WHERE name = 'bottle'", [], |r| r.get(0))
            .unwrap();
        add(
            &c,
            "2026-09-04",
            None,
            Source::Water(&bid),
            "water",
            Quantity::Grams(250.0),
            None,
            &Tags::default(),
        )
        .unwrap();
        save_profile(
            &c,
            &Profile {
                sex: Some("female".into()),
                birth_year: Some(1992),
                height_cm: Some(165.0),
                weight_kg: Some(60.0),
                activity: None,
                life_stage: "standard".into(),
                energy_kcal: None,
                vegetarian_only: true,
            },
        )
        .unwrap();

        let (rows, _upto, _more) = feed_since(&c, 0, 1000).unwrap();
        for private in [
            "log_entries",
            "entry_snapshots",
            "entry_components",
            "entry_nutrients",
            "profile",
            "nutrient_targets",
        ] {
            assert!(
                !rows.iter().any(|r| r.table == private),
                "{private} is one person's, and the Household screen says so"
            );
        }
        // And nothing in any body names an entry either, except the one place
        // the schema deliberately does: a helping's borrowed id.
        let draw = rows.iter().find(|r| r.table == "cook_draws").unwrap();
        assert_eq!(draw.body["cook_draws"]["cook_id"], serde_json::json!(cid));
        assert!(draw.body["cook_draws"]["grams"].as_f64().unwrap() > 0.0);
    }

    #[test]
    fn a_handle_into_one_device_does_not_travel() {
        let mut c = db();
        kitchen(&mut c);
        // Touching a vessel is the hottest write in the app, and the column it
        // touches is a statement about a person rather than about the kitchen.
        let vid: String = c
            .query_row("SELECT id FROM vessels WHERE name = 'katori'", [], |r| r.get(0))
            .unwrap();
        touch_vessels(&c, &[vid.clone()]).unwrap();

        let (rows, _upto, _more) = feed_since(&c, 0, 1000).unwrap();
        let vessel = rows.iter().find(|r| r.table == "vessels").unwrap();
        let body = vessel.body["vessels"].as_object().unwrap();
        assert!(body.contains_key("name") && body.contains_key("grams"));
        assert!(
            !body.contains_key("last_used_at"),
            "one household member's katori must not reorder the other's picker"
        );

        let food = rows.iter().find(|r| r.table == "custom_foods").unwrap();
        let fbody = food.body["custom_foods"].as_object().unwrap();
        assert!(
            !fbody.contains_key("photo_label") && !fbody.contains_key("photo_ingredients"),
            "a filename in this device's photos directory names a file the peer \
             does not have"
        );
        assert!(fbody.contains_key("ingredients"), "the transcription does travel");
    }

    #[test]
    fn the_feed_stops_at_max_rows_and_says_there_is_more() {
        let mut c = db();
        kitchen(&mut c);
        let (rows, upto, more) = feed_since(&c, 0, 2).unwrap();
        assert_eq!(rows.len(), 2);
        assert!(more, "there is more, and a caller that believed otherwise would stop early");
        assert_eq!(upto, rows[1].seq);
        let (rest, _upto2, _more2) = feed_since(&c, upto, 1000).unwrap();
        assert!(!rest.iter().any(|r| r.seq <= upto), "a frame never resends itself");
    }

    #[test]
    fn a_feed_row_naming_a_row_that_is_not_there_fails_loudly() {
        let c = db();
        c.execute(
            "INSERT INTO row_version (table_name, row_id, version, device_id, seq, changed_at)
             VALUES ('vessels', 'nobody', 1, 'mac-1', 1, '2026-09-10T00:00:00Z')",
            [],
        )
        .unwrap();
        let err = feed_since(&c, 0, 10).unwrap_err();
        assert!(
            err.contains("not in this database"),
            "publishing a kitchen with a hole in it would be the worse failure: {err}"
        );
    }

    /// Disowning a household must leave this installation able to write.
    ///
    /// `forget_household_identity` used to `DELETE FROM this_device` and stop
    /// there, which is not a state this database has a name for: every one of
    /// the fourteen change-tracking triggers selects `device_id` out of that
    /// table into `row_version.device_id NOT NULL`, so an empty table means the
    /// next write to any shared kitchen table fails a constraint — and nothing
    /// re-mints, because the only other production mint is the v13 arm, which
    /// never runs again.
    #[test]
    fn giving_up_a_household_leaves_this_device_able_to_write() {
        let c = db();
        let before = device_id(&c).expect("a fresh database has an identity");
        save_vessel(&c, None, "katori", 62.0).unwrap();

        forget_household_identity(&c).unwrap();

        let after = device_id(&c).expect("disowning a household must not leave it with none");
        assert_ne!(
            before, after,
            "the point of disowning is to stop answering to the old id"
        );
        // The real assertion: the kitchen still writes. This is what broke.
        save_vessel(&c, None, "tumbler", 88.0)
            .expect("a vessel must still be writable after giving up a household");
        let v: String = c
            .query_row(
                "SELECT device_id FROM row_version WHERE table_name = 'vessels'
                 ORDER BY rowid DESC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(v, after, "the new write is authored by the new identity");
    }

    /// The pairings go, which is the half that was always right.
    #[test]
    fn giving_up_a_household_drops_every_peer() {
        let c = db();
        c.execute(
            "INSERT INTO peers (device_id, name, static_pk, paired_at)
             VALUES ('mac-1', 'Kitchen Mac', ?1, '2026-08-02T18:20:00Z')",
            [vec![9u8; 32]],
        )
        .unwrap();

        forget_household_identity(&c).unwrap();

        let n: i64 = c
            .query_row("SELECT COUNT(*) FROM peers", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 0, "a restored log must not keep the other phone's pairings");
    }

    #[test]
    fn calibrating_a_bottle_travels() {
        // The v13 -> v14 arm added `empty_g` and `volume_ml` and the version
        // trigger's UPDATE OF list was not updated with them, so a bottle
        // weighed empty on the Mac read at the density of water on the phone
        // for ever, in silence.
        let c = db();
        let bid = save_bottle(&c, None, "steel flask", 900.0, None, None).unwrap();
        let before: i64 = c
            .query_row(
                "SELECT version FROM row_version WHERE table_name = 'bottles' AND row_id = ?1",
                [&bid],
                |r| r.get(0),
            )
            .unwrap();
        save_bottle(&c, Some(&bid), "steel flask", 900.0, Some(300.0), Some(600.0)).unwrap();
        let after: i64 = c
            .query_row(
                "SELECT version FROM row_version WHERE table_name = 'bottles' AND row_id = ?1",
                [&bid],
                |r| r.get(0),
            )
            .unwrap();
        assert!(after > before, "a calibration is a fact about the kitchen");
    }

    /// Move every aggregate one database has into another, in one batch.
    fn hand_over(from: &Connection, to: &mut Connection, as_peer: &str) -> Applied {
        let (rows, upto, _more) = feed_since(from, 0, 1000).unwrap();
        let incoming = rows
            .iter()
            .map(|r| {
                let text = serde_json::to_string(&serde_json::json!({
                    "table": r.table,
                    "id": r.id,
                    "version": r.version,
                    "device_id": r.device_id,
                    "seq": r.seq,
                    "changed_at": r.changed_at,
                    "body": r.body,
                }))
                .unwrap();
                Incoming::from_envelope(&text).unwrap()
            })
            .collect::<Vec<_>>();
        apply_batch(to, as_peer, &incoming, upto, None).unwrap()
    }

    /// Two databases that know each other, so an apply has a peer row to move.
    fn paired() -> (Connection, Connection) {
        let a = db();
        let b = db();
        let a_id = device_id(&a).unwrap();
        let b_id = device_id(&b).unwrap();
        pair_peer(&a, &b_id, "B", &key(2), None).unwrap();
        pair_peer(&b, &a_id, "A", &key(1), None).unwrap();
        (a, b)
    }

    /// The tripwire for the spelling that cost the whole encryption feature.
    ///
    /// It pins the SQL rather than the behaviour, which is the most a test on
    /// this platform can do: SQLCipher is compiled for Android only, so on the
    /// Mac a `key` pragma is parsed and ignored and every keyed path passes
    /// while encrypting nothing. What went wrong was one call site writing
    /// `KEY x'…'` bare — a blob literal, which SQLCipher reads as a passphrase
    /// — while every reader used the quoted form. The file was written under a
    /// key nothing could reproduce, and enabling encryption could never
    /// succeed.
    #[test]
    fn the_key_literal_is_quoted() {
        let key = format!("x'{}'", "ab".repeat(32));
        let lit = key_literal(&key);
        assert!(
            lit.starts_with('"') && lit.ends_with('"'),
            "a raw key reaches SQLCipher as a string or not at all: {lit}"
        );
        assert_eq!(lit, format!("\"{key}\""));
        assert!(
            !lit.starts_with("x'"),
            "bare is the spelling that writes a database nothing can reopen"
        );
    }

    #[test]
    fn a_restored_log_gives_up_the_identity_it_arrived_wearing() {
        // A sealed backup is `user.db` whole, so it carries the sealing phone's
        // place in the household. Two installations answering to one id is the
        // case `cook_draws` warns about by name, and its symptom is a pot that
        // empties at twice the rate with nothing on screen to say so.
        let (a, b) = paired();
        let was = device_id(&a).unwrap();
        // `paired` gives each side the OTHER's public key; a real installation
        // also holds its own pair, minted on first use by `sync::ensure_identity`.
        set_static_keypair(&a, &key(9), &key(10)).unwrap();
        assert_eq!(list_peers(&a).unwrap().len(), 1);

        forget_household_identity(&a).unwrap();

        // REPLACED, not merely dropped.
        //
        // This used to assert `device_id(&a).is_err()` and then call
        // `ensure_device_identity` by hand under the comment "the next launch
        // mints a fresh one". No launch did: `ensure_device_identity` has no
        // production caller at all, and the only other mint is the v13
        // migration arm, which never runs again once `user_version` is past 13.
        // So the state this asserted was one the app could not get out of, and
        // in it every write to a shared kitchen table fails
        // `row_version.device_id NOT NULL`. The mint now happens inside
        // `forget_household_identity`, which is what makes the old comment true.
        let now = device_id(&a).expect("disowning a household must not leave it with no id");
        assert_ne!(now, was, "and it is not the id it arrived wearing");
        assert!(static_keypair(&a).unwrap().is_none(), "the key is gone");
        assert!(
            list_peers(&a).unwrap().is_empty(),
            "the inherited pairings go too — they describe a household this \
             installation has not joined"
        );
        // Nothing was done to the other device, which still holds its own.
        assert_eq!(list_peers(&b).unwrap().len(), 1);
    }

    #[test]
    fn a_restored_log_keeps_who_authored_every_past_write() {
        // The other half of the same decision. `row_version.device_id` records
        // who made a write, which stays true whoever holds the id afterwards —
        // and rewriting it is what that column's own comment forbids.
        let (mut a, _) = paired();
        let (rid, _) = kitchen(&mut a);
        let authored: String = a
            .query_row(
                "SELECT device_id FROM row_version WHERE table_name='recipes' AND row_id=?1",
                [&rid],
                |r| r.get(0),
            )
            .unwrap();

        forget_household_identity(&a).unwrap();

        let after: String = a
            .query_row(
                "SELECT device_id FROM row_version WHERE table_name='recipes' AND row_id=?1",
                [&rid],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(after, authored, "the past is not rewritten");
    }

    #[test]
    fn an_envelope_whose_head_and_body_name_different_rows_is_refused() {
        // The register and the table have to end up naming the same row. If
        // they do not, this device's own feed names a row it does not hold,
        // `feed_since` refuses, and — because every session reads the feed
        // before it does anything else — this device can never send a row to
        // anybody again, in either direction. Nothing deletes from
        // `row_version` and the sending peer's watermark has already moved
        // past, so there is no way back out of it.
        let (mut a, mut b) = paired();
        let (rid, _) = kitchen(&mut a);
        let a_id = device_id(&a).unwrap();

        let text = serde_json::to_string(&serde_json::json!({
            "table": "recipes",
            "id": "the-envelope-says-this",
            "version": 9,
            "device_id": a_id,
            "seq": 1,
            "changed_at": "2026-09-10T00:00:00Z",
            "body": { "recipes": { "id": rid, "name": "Rajma" } },
        }))
        .unwrap();
        let row = Incoming::from_envelope(&text).unwrap();
        let err = apply_batch(&mut b, &device_id(&a).unwrap(), &[row], 1, None)
            .expect_err("an envelope that contradicts itself is not applied");
        assert!(
            err.contains("says something else"),
            "the refusal names the disagreement rather than a constraint code: {err}"
        );

        let registered: i64 = b
            .query_row(
                "SELECT COUNT(*) FROM row_version WHERE table_name = 'recipes'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(registered, 0, "nothing was written to the register either");
    }

    #[test]
    fn a_peers_kitchen_arrives_whole() {
        let (mut a, mut b) = paired();
        let (rid, cid) = kitchen(&mut a);
        let b_peer = device_id(&a).unwrap();
        let out = hand_over(&a, &mut b, &b_peer);
        assert!(out.taken >= 7, "seven aggregates and their children");
        assert_eq!(out.still_held, 0, "nothing was waiting for anything");

        let name: String = b
            .query_row("SELECT name FROM recipes WHERE id = ?1", [&rid], |r| r.get(0))
            .unwrap();
        assert_eq!(name, "Rajma");
        let lines: i64 = b
            .query_row(
                "SELECT COUNT(*) FROM recipe_ingredients WHERE recipe_id = ?1",
                [&rid],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(lines, 1, "the children came inside the parent");
        let pots = list_open_cooks(&b).unwrap();
        let pot = pots.iter().find(|p| p.id == cid).unwrap();
        assert_eq!(pot.ingredients.len(), 1);

        // The helping came across as a draw, and the meal did not come at all.
        let draws: i64 = b
            .query_row("SELECT COUNT(*) FROM cook_draws", [], |r| r.get(0))
            .unwrap();
        assert_eq!(draws, 1);
        let entries: i64 = b
            .query_row("SELECT COUNT(*) FROM log_entries", [], |r| r.get(0))
            .unwrap();
        assert_eq!(entries, 0, "the eating is not shared");
        // Which is the whole reason `cook_draws` is its own table: the pot
        // shrinks on the other device without the day being touched.
        assert!(pot.remaining_g < 900.0, "the pot is smaller than it was cooked");
    }

    #[test]
    fn applying_a_peers_row_adopts_their_version_and_takes_a_fresh_local_seq() {
        let (mut a, mut b) = paired();
        kitchen(&mut a);
        let a_id = device_id(&a).unwrap();
        hand_over(&a, &mut b, &a_id);

        let (table, version, owner, seq): (String, i64, String, i64) = b
            .query_row(
                "SELECT table_name, version, device_id, seq FROM row_version
                  WHERE table_name = 'recipes'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(table, "recipes");
        assert_eq!(version, 1, "their write, not a new one");
        assert_eq!(owner, a_id, "the write is still theirs");
        assert!(seq > 0, "and it sits in OUR feed, so a third device learns it from us");
    }

    #[test]
    fn the_same_feed_applied_twice_changes_nothing() {
        let (mut a, mut b) = paired();
        kitchen(&mut a);
        let a_id = device_id(&a).unwrap();
        hand_over(&a, &mut b, &a_id);
        let seqs: Vec<(String, i64)> = {
            let mut s = b
                .prepare("SELECT row_id, seq FROM row_version ORDER BY row_id")
                .unwrap();
            s.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap()
        };
        let again = hand_over(&a, &mut b, &a_id);
        assert_eq!(again.taken, 0, "nothing was newer");
        assert!(again.kept > 0, "and every row was decided rather than skipped");
        let after: Vec<(String, i64)> = {
            let mut s = b
                .prepare("SELECT row_id, seq FROM row_version ORDER BY row_id")
                .unwrap();
            s.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap()
        };
        assert_eq!(seqs, after, "a second pass must not churn the feed");
    }

    #[test]
    fn at_equal_version_the_higher_device_id_wins_on_both_devices() {
        // Convergence rather than mere termination: run the merge in both
        // directions and the same row has to survive on each, without the two
        // devices having talked about which.
        let a = db();
        let b = db();
        let a_id = device_id(&a).unwrap();
        let b_id = device_id(&b).unwrap();
        pair_peer(&a, &b_id, "B", &key(2), None).unwrap();
        pair_peer(&b, &a_id, "A", &key(1), None).unwrap();

        let shared = "same-vessel";
        for (c, name) in [(&a, "A's katori"), (&b, "B's katori")] {
            c.execute(
                "INSERT INTO vessels (id, name, grams, created_at, updated_at)
                 VALUES (?1, ?2, 42.0, '2026-09-04T10:00:00Z', '2026-09-04T10:00:00Z')",
                rusqlite::params![shared, name],
            )
            .unwrap();
        }
        let winner = if a_id > b_id { "A's katori" } else { "B's katori" };

        let mut a = a;
        let mut b = b;
        hand_over(&a, &mut b, &a_id);
        hand_over(&b, &mut a, &b_id);

        for (c, side) in [(&a, "A"), (&b, "B")] {
            let name: String = c
                .query_row("SELECT name FROM vessels WHERE id = ?1", [shared], |r| r.get(0))
                .unwrap();
            assert_eq!(name, winner, "{side} settled on a different row");
        }
    }

    #[test]
    fn a_lower_version_from_a_peer_is_discarded_and_counted_as_kept() {
        let (a, mut b) = paired();
        let a_id = device_id(&a).unwrap();
        let vid = save_vessel(&a, None, "katori", 42.0).unwrap();
        hand_over(&a, &mut b, &a_id);
        // B edits it, so B's version is now higher than anything A can send.
        save_vessel(&b, Some(&vid), "B's katori", 44.0).unwrap();
        let out = hand_over(&a, &mut b, &a_id);
        assert_eq!(out.taken, 0);
        assert_eq!(out.kept, 1);
        let name: String = b
            .query_row("SELECT name FROM vessels WHERE id = ?1", [&vid], |r| r.get(0))
            .unwrap();
        assert_eq!(name, "B's katori");
    }

    #[test]
    fn a_recipe_built_on_one_of_your_own_foods_waits_for_that_food_to_arrive() {
        // An ingredient may now be a food the author transcribed themselves,
        // and that food is a shared row of its own that travels separately. A
        // dish arriving first would insert a child line pointing at a food this
        // device has never seen — a foreign key failure that aborts the whole
        // apply batch and sticks the sync on one row permanently, which is the
        // failure `replace_aggregate` exists to explain.
        let (mut a, mut b) = paired();
        let a_id = device_id(&a).unwrap();
        let tofu = save_custom_food(
            &mut a,
            None,
            &pack("Costco extra-firm tofu", 85.0, vec![measured(1008, 90.0)]),
        )
        .unwrap();
        save_recipe(
            &mut a, "Tofu bhurji", 600.0, None, None,
            &[RecipeIngredient {
                id: String::new(), position: 0, fdc_id: None,
                custom_food_id: Some(tofu.clone()),
                description: "Costco extra-firm tofu".into(),
                raw_g: 400.0, optional: false,
                to_taste: false,
            }],
            &[], &Tags::default(),
        )
        .unwrap();

        // Send the dish and nothing else.
        let (rows, upto, _) = feed_since(&a, 0, 1000).unwrap();
        let dish = rows.iter().find(|r| r.table == "recipes").unwrap();
        let text = serde_json::to_string(&serde_json::json!({
            "table": dish.table, "id": dish.id, "version": dish.version,
            "device_id": dish.device_id, "seq": dish.seq,
            "changed_at": dish.changed_at, "body": dish.body,
        }))
        .unwrap();
        let out = apply_batch(
            &mut b, &a_id, &[Incoming::from_envelope(&text).unwrap()], upto, None,
        )
        .unwrap();

        assert_eq!(out.held, 1);
        assert_eq!(out.taken, 0);
        let dishes: i64 = b
            .query_row("SELECT COUNT(*) FROM recipes", [], |r| r.get(0))
            .unwrap();
        assert_eq!(dishes, 0, "half a recipe is worse than no recipe");
        let reason: String = b
            .query_row("SELECT reason FROM sync_pending", [], |r| r.get(0))
            .unwrap();
        assert!(
            reason.contains("own foods"),
            "the sentence has to say what it is waiting for: {reason}"
        );

        // And now the food turns up.
        let food = rows.iter().find(|r| r.table == "custom_foods").unwrap();
        let text = serde_json::to_string(&serde_json::json!({
            "table": food.table, "id": food.id, "version": food.version,
            "device_id": food.device_id, "seq": food.seq,
            "changed_at": food.changed_at, "body": food.body,
        }))
        .unwrap();
        let out = apply_batch(
            &mut b, &a_id, &[Incoming::from_envelope(&text).unwrap()], upto, None,
        )
        .unwrap();
        assert_eq!(out.still_held, 0, "the dish must be released by the food arriving");
        let r = get_recipe(&b, &dish.id).unwrap();
        assert_eq!(r.ingredients[0].custom_food_id.as_deref(), Some(&tofu[..]));
    }

    #[test]
    fn a_pot_that_arrives_before_its_recipe_is_held_whole_not_applied_in_part() {
        let (mut a, mut b) = paired();
        let (rid, cid) = kitchen(&mut a);
        let a_id = device_id(&a).unwrap();

        // Only the pot, and it names a recipe B has never seen.
        let (rows, upto, _more) = feed_since(&a, 0, 1000).unwrap();
        let pot = rows.iter().find(|r| r.table == "cooks").unwrap();
        let text = serde_json::to_string(&serde_json::json!({
            "table": pot.table, "id": pot.id, "version": pot.version,
            "device_id": pot.device_id, "seq": pot.seq,
            "changed_at": pot.changed_at, "body": pot.body,
        }))
        .unwrap();
        let out = apply_batch(
            &mut b,
            &a_id,
            &[Incoming::from_envelope(&text).unwrap()],
            upto,
            None,
        )
        .unwrap();

        assert_eq!(out.held, 1);
        assert_eq!(out.taken, 0);
        assert_eq!(out.still_held, 1, "and the sync has to say so");
        let pots: i64 = b
            .query_row("SELECT COUNT(*) FROM cooks", [], |r| r.get(0))
            .unwrap();
        assert_eq!(pots, 0, "half a pot is worse than no pot");
        let lines: i64 = b
            .query_row("SELECT COUNT(*) FROM cook_ingredients", [], |r| r.get(0))
            .unwrap();
        assert_eq!(lines, 0);
        let reason: String = b
            .query_row("SELECT reason FROM sync_pending", [], |r| r.get(0))
            .unwrap();
        assert_eq!(reason, "waiting for the recipe this pot was cooked from");

        // The watermark still moved: the row is durably recorded and will be
        // retried, and not advancing would replay the same feed for ever.
        let through: i64 = b
            .query_row("SELECT applied_through FROM peers WHERE device_id = ?1", [&a_id], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(through, upto);

        // And now the recipe arrives from anywhere at all.
        let recipe = rows.iter().find(|r| r.table == "recipes" && r.id == rid).unwrap();
        let rtext = serde_json::to_string(&serde_json::json!({
            "table": recipe.table, "id": recipe.id, "version": recipe.version,
            "device_id": recipe.device_id, "seq": recipe.seq,
            "changed_at": recipe.changed_at, "body": recipe.body,
        }))
        .unwrap();
        let out = apply_batch(
            &mut b,
            &a_id,
            &[Incoming::from_envelope(&rtext).unwrap()],
            upto,
            None,
        )
        .unwrap();
        assert_eq!(out.released, 1, "the held pot came back out");
        assert_eq!(out.still_held, 0);
        let landed: i64 = b
            .query_row("SELECT COUNT(*) FROM cooks WHERE id = ?1", [&cid], |r| r.get(0))
            .unwrap();
        assert_eq!(landed, 1);
        assert_eq!(
            b.query_row::<i64, _, _>("SELECT COUNT(*) FROM cook_ingredients", [], |r| r.get(0))
                .unwrap(),
            1,
            "and whole, not in part"
        );
    }

    #[test]
    fn a_recipe_a_pot_and_a_helping_arriving_out_of_order_all_land_in_one_drain() {
        let (mut a, mut b) = paired();
        let (_rid, cid) = kitchen(&mut a);
        let a_id = device_id(&a).unwrap();
        let (rows, upto, _more) = feed_since(&a, 0, 1000).unwrap();

        // Deliberately the wrong way round: the helping, then the pot, then the
        // recipe. The chained release is what the fixed-point loop exists for.
        let mut order: Vec<&FeedRow> = Vec::new();
        for want in ["cook_draws", "cooks", "recipes"] {
            order.extend(rows.iter().filter(|r| r.table == want));
        }
        let incoming = order
            .iter()
            .map(|r| {
                let text = serde_json::to_string(&serde_json::json!({
                    "table": r.table, "id": r.id, "version": r.version,
                    "device_id": r.device_id, "seq": r.seq,
                    "changed_at": r.changed_at, "body": r.body,
                }))
                .unwrap();
                Incoming::from_envelope(&text).unwrap()
            })
            .collect::<Vec<_>>();
        let out = apply_batch(&mut b, &a_id, &incoming, upto, None).unwrap();
        assert_eq!(out.still_held, 0, "one drain, chained: recipe -> pot -> helping");
        let pots = list_open_cooks(&b).unwrap();
        assert!(pots.iter().any(|p| p.id == cid));
        assert_eq!(
            b.query_row::<i64, _, _>("SELECT COUNT(*) FROM cook_draws", [], |r| r.get(0))
                .unwrap(),
            1
        );
    }

    #[test]
    fn a_held_row_edited_again_before_its_dependency_arrives_does_not_abort_the_batch() {
        // `sync_pending`'s primary key is (table, row) and the watermark has
        // already moved past the first copy. Without an upsert the second copy
        // collides, the batch rolls back, and — the feed being self-compacting
        // — the row is afterwards unreachable from either side.
        let (mut a, mut b) = paired();
        let (_rid, cid) = kitchen(&mut a);
        let a_id = device_id(&a).unwrap();

        let take_pot = |a: &Connection| -> (Incoming, i64) {
            let (rows, upto, _more) = feed_since(a, 0, 1000).unwrap();
            let pot = rows.iter().find(|r| r.table == "cooks").unwrap();
            let text = serde_json::to_string(&serde_json::json!({
                "table": pot.table, "id": pot.id, "version": pot.version,
                "device_id": pot.device_id, "seq": pot.seq,
                "changed_at": pot.changed_at, "body": pot.body,
            }))
            .unwrap();
            (Incoming::from_envelope(&text).unwrap(), upto)
        };

        let (first, upto1) = take_pot(&a);
        apply_batch(&mut b, &a_id, &[first], upto1, None).unwrap();
        // A edits the same pot, still without B having the recipe.
        finish_cook(&a, &cid, true).unwrap();
        let (second, upto2) = take_pot(&a);
        let out = apply_batch(&mut b, &a_id, &[second], upto2, None).unwrap();
        assert_eq!(out.held, 1);
        assert_eq!(
            b.query_row::<i64, _, _>("SELECT COUNT(*) FROM sync_pending", [], |r| r.get(0))
                .unwrap(),
            1,
            "one row held, not two and not an aborted transaction"
        );
    }

    #[test]
    fn a_peers_edit_of_a_recipe_this_device_has_cooked_from_applies() {
        // The parent is an UPSERT and never a delete-and-reinsert. `cooks
        // .recipe_id` and `log_entries.custom_food_id` reference these parents
        // with NO ACTION, so a delete would abort the batch and wedge the sync
        // on one row for good.
        let (mut a, mut b) = paired();
        let (rid, cid) = kitchen(&mut a);
        let a_id = device_id(&a).unwrap();
        hand_over(&a, &mut b, &a_id);

        // B has now cooked from that recipe and eaten a food off a pack, which
        // is what makes both parents un-deletable.
        save_cook(
            &mut b,
            None,
            &CookInput {
                recipe_id: Some(rid.clone()),
                name: "Rajma again".into(),
                cooked_on: "2026-09-05".into(),
                scale: 1.0,
                gross_g: None,
                vessel_ids: Vec::new(),
                weighed_yield_g: Some(600.0),
                expected_yield_g: 600.0,
                notes: None,
                defaults: Tags::default(),
                ingredients: vec![CookIngredient {
                    id: String::new(),
                    position: 0,
                    fdc_id: Some(16033),
                    custom_food_id: None,
                    description: "kidney beans".into(),
                    planned_g: 600.0,
                    raw_g: 200.0,
                    substituted_for: None,
                    to_taste: false,
                    taste_factor: None,
                }],
            },
        )
        .unwrap();
        let fid: String = b
            .query_row("SELECT id FROM custom_foods LIMIT 1", [], |r| r.get(0))
            .unwrap();
        add(
            &b,
            "2026-09-05",
            Some("snack"),
            Source::Custom(&fid),
            "Milk chocolate bar",
            Quantity::Grams(43.0),
            None,
            &Tags::default(),
        )
        .unwrap();

        // A edits both, and both have to land.
        let revision = get_recipe(&a, &rid).unwrap().revision;
        write_recipe(
            &mut a,
            Some(&RecipeEdit { id: rid.clone(), revision }),
            "Rajma, less salt",
            750.0,
            Some(4.0),
            None,
            &[ing("kidney beans", Some(16033), 240.0)],
            &[],
            &Tags::default(),
        )
        .unwrap();
        a.execute(
            "UPDATE custom_foods SET name = 'Dark chocolate bar',
                                     updated_at = '2026-09-06T09:00:00Z'",
            [],
        )
        .unwrap();
        let out = hand_over(&a, &mut b, &a_id);
        assert!(out.taken >= 2, "both edits applied: {out:?}");
        let name: String = b
            .query_row("SELECT name FROM recipes WHERE id = ?1", [&rid], |r| r.get(0))
            .unwrap();
        assert_eq!(name, "Rajma, less salt");
        let edited = get_recipe(&b, &rid).unwrap();
        assert_eq!(edited.ingredients[0].raw_g, 240.0);
        assert!(edited.serving_options.is_empty());
        for conn in [&a, &b] {
            let pot = get_cook(conn, &cid).unwrap();
            assert_eq!(pot.name, "Rajma");
            assert_eq!(pot.expected_yield_g, 900.0);
            assert_eq!(pot.ingredients[0].raw_g, 300.0);
        }
        let food: String = b
            .query_row("SELECT name FROM custom_foods WHERE id = ?1", [&fid], |r| r.get(0))
            .unwrap();
        assert_eq!(food, "Dark chocolate bar");
        // And the history that pointed at them is untouched.
        assert_eq!(
            b.query_row::<i64, _, _>(
                "SELECT COUNT(*) FROM log_entries WHERE custom_food_id = ?1",
                [&fid],
                |r| r.get(0)
            )
            .unwrap(),
            1,
            "an entry keeps the nutrition it had when it was logged"
        );
    }

    #[test]
    fn a_photo_name_already_here_survives_an_aggregate_that_arrives_without_one() {
        let (mut a, mut b) = paired();
        kitchen(&mut a);
        let a_id = device_id(&a).unwrap();
        hand_over(&a, &mut b, &a_id);
        let fid: String = b
            .query_row("SELECT id FROM custom_foods LIMIT 1", [], |r| r.get(0))
            .unwrap();
        b.execute(
            "UPDATE custom_foods SET photo_label = 'b-shot.jpg' WHERE id = ?1",
            [&fid],
        )
        .unwrap();

        // Twice, because B taking its own photograph is a real local edit and
        // bumps B's version too. A has to out-version it to win, which is the
        // merge working rather than the exception being tested.
        for brand in ["Cadbury", "Cadbury Dairy Milk"] {
            a.execute(
                "UPDATE custom_foods SET brand = ?1, updated_at = '2026-09-07T09:00:00Z'",
                [brand],
            )
            .unwrap();
        }
        hand_over(&a, &mut b, &a_id);

        let (brand, photo): (String, Option<String>) = b
            .query_row(
                "SELECT brand, photo_label FROM custom_foods WHERE id = ?1",
                [&fid],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(brand, "Cadbury Dairy Milk", "the edit landed");
        assert_eq!(
            photo.as_deref(),
            Some("b-shot.jpg"),
            "a peer that edits a food must not strip the photograph off the \
             device that took it"
        );
    }

    #[test]
    fn a_column_this_build_does_not_know_is_ignored_and_one_the_peer_omitted_is_left_alone() {
        let (a, mut b) = paired();
        let a_id = device_id(&a).unwrap();
        let vid = save_vessel(&a, None, "katori", 42.0).unwrap();
        hand_over(&a, &mut b, &a_id);

        let (rows, upto, _more) = feed_since(&a, 0, 1000).unwrap();
        let vessel = rows.iter().find(|r| r.table == "vessels").unwrap();
        let mut body = vessel.body.clone();
        // A release ahead of us: a column we have never heard of, and one we do
        // have that this peer no longer sends.
        body["vessels"]["colour"] = serde_json::json!("brass");
        body["vessels"]["name"] = serde_json::json!("A's katori");
        body["vessels"].as_object_mut().unwrap().remove("grams");
        let text = serde_json::to_string(&serde_json::json!({
            "table": "vessels", "id": vid, "version": vessel.version + 1,
            "device_id": a_id, "seq": vessel.seq + 1,
            "changed_at": "2026-09-08T09:00:00Z", "body": body,
        }))
        .unwrap();
        let out = apply_batch(
            &mut b,
            &a_id,
            &[Incoming::from_envelope(&text).unwrap()],
            upto,
            None,
        )
        .unwrap();
        assert_eq!(out.taken, 1, "a household where one device is ahead keeps working");
        let (name, grams): (String, f64) = b
            .query_row("SELECT name, grams FROM vessels WHERE id = ?1", [&vid], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(name, "A's katori");
        assert_eq!(grams, 42.0, "an older peer must not erase what it never sent");
    }

    #[test]
    fn a_supplements_herbs_travel_and_a_peer_older_than_them_leaves_them_alone() {
        let (mut a, mut b) = paired();
        let a_id = device_id(&a).unwrap();
        let mut sup = multivit();
        sup.actives = vec![active("Ashwagandha root extract", Some(600.0), Some("mg"))];
        let sid = save_supplement(&mut a, None, &sup).unwrap();
        hand_over(&a, &mut b, &a_id);
        assert_eq!(get_supplement(&b, &sid).unwrap().actives.len(), 1);

        // The same supplement, edited on a build that has never heard of herbs.
        let (rows, upto, _more) = feed_since(&a, 0, 1000).unwrap();
        let row = rows.iter().find(|r| r.table == "supplements").unwrap();
        let mut body = row.body.clone();
        body["supplements"]["name"] = serde_json::json!("Multivitamin, renamed");
        body.as_object_mut().unwrap().remove("supplement_actives");
        let text = serde_json::to_string(&serde_json::json!({
            "table": "supplements", "id": sid, "version": row.version + 1,
            "device_id": a_id, "seq": row.seq + 1,
            "changed_at": "2026-10-17T09:00:00Z", "body": body,
        }))
        .unwrap();
        apply_batch(&mut b, &a_id, &[Incoming::from_envelope(&text).unwrap()], upto, None)
            .unwrap();
        let got = get_supplement(&b, &sid).unwrap();
        assert_eq!(got.name, "Multivitamin, renamed");
        assert_eq!(got.nutrients.len(), 1, "a child table it did send is still replaced");
        assert_eq!(got.actives.len(), 1, "an older peer must not erase what it never sent");
    }

    #[test]
    fn a_table_that_is_not_shared_is_refused_with_a_sentence() {
        let (_a, mut b) = paired();
        let a_id = "somebody";
        let text = serde_json::to_string(&serde_json::json!({
            "table": "log_entries", "id": "e1", "version": 1,
            "device_id": a_id, "seq": 1, "changed_at": "2026-09-08T09:00:00Z",
            "body": { "log_entries": { "id": "e1" } },
        }))
        .unwrap();
        let err = apply_batch(
            &mut b,
            a_id,
            &[Incoming::from_envelope(&text).unwrap()],
            1,
            None,
        )
        .unwrap_err();
        assert!(
            err.contains("is not one of the tables a household shares"),
            "a sentence, not a constraint code: {err}"
        );
    }

    #[test]
    fn a_write_while_applying_is_up_leaves_row_version_alone() {
        let c = db();
        c.execute("UPDATE sync_control SET applying = 1", []).unwrap();
        save_vessel(&c, None, "katori", 42.0).unwrap();
        let tracked: i64 = c
            .query_row("SELECT COUNT(*) FROM row_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(
            tracked, 0,
            "while the flag is up the triggers stand down and the apply path \
             writes the register itself"
        );
    }

    #[test]
    fn applied_through_stays_put_when_the_apply_transaction_rolls_back() {
        let (mut a, mut b) = paired();
        kitchen(&mut a);
        let a_id = device_id(&a).unwrap();
        let before: i64 = b
            .query_row("SELECT applied_through FROM peers WHERE device_id = ?1", [&a_id], |r| {
                r.get(0)
            })
            .unwrap();

        // A row this build cannot honour, in the same batch as good ones. The
        // whole batch must roll back rather than move the watermark past rows
        // that never landed — the feed is self-compacting, so they would never
        // be sent again.
        let (rows, upto, _more) = feed_since(&a, 0, 1000).unwrap();
        let mut incoming: Vec<Incoming> = rows
            .iter()
            .map(|r| {
                let text = serde_json::to_string(&serde_json::json!({
                    "table": r.table, "id": r.id, "version": r.version,
                    "device_id": r.device_id, "seq": r.seq,
                    "changed_at": r.changed_at, "body": r.body,
                }))
                .unwrap();
                Incoming::from_envelope(&text).unwrap()
            })
            .collect();
        incoming.push(
            Incoming::from_envelope(
                &serde_json::to_string(&serde_json::json!({
                    "table": "profile", "id": "1", "version": 1, "device_id": a_id,
                    "seq": 99, "changed_at": "2026-09-08T09:00:00Z",
                    "body": { "profile": { "id": 1 } },
                }))
                .unwrap(),
            )
            .unwrap(),
        );
        assert!(apply_batch(&mut b, &a_id, &incoming, upto, None).is_err());

        let after: i64 = b
            .query_row("SELECT applied_through FROM peers WHERE device_id = ?1", [&a_id], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(after, before, "the watermark moves on COMMIT and never on receipt");
        let applying: i64 = b
            .query_row("SELECT applying FROM sync_control", [], |r| r.get(0))
            .unwrap();
        assert_eq!(applying, 0, "a rollback puts the flag back by itself");
        assert_eq!(
            b.query_row::<i64, _, _>("SELECT COUNT(*) FROM recipes", [], |r| r.get(0))
                .unwrap(),
            0,
            "and nothing from the batch landed"
        );
    }

    #[test]
    fn applied_through_only_ever_moves_forward() {
        let (mut a, mut b) = paired();
        kitchen(&mut a);
        let a_id = device_id(&a).unwrap();
        hand_over(&a, &mut b, &a_id);
        let high: i64 = b
            .query_row("SELECT applied_through FROM peers WHERE device_id = ?1", [&a_id], |r| {
                r.get(0)
            })
            .unwrap();
        apply_batch(&mut b, &a_id, &[], 1, None).unwrap();
        let after: i64 = b
            .query_row("SELECT applied_through FROM peers WHERE device_id = ?1", [&a_id], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(after, high);
    }

    #[test]
    fn a_completed_batch_stops_the_pip_being_cold() {
        let (mut a, mut b) = paired();
        let a_id = device_id(&a).unwrap();
        assert!(
            list_peers(&b).unwrap()[0].last_seen_at.is_none(),
            "paired, not synced yet"
        );
        kitchen(&mut a);
        hand_over(&a, &mut b, &a_id);
        assert!(
            list_peers(&b).unwrap()[0].last_seen_at.is_some(),
            "a wholly successful sync must not still read as never having happened"
        );
    }

    #[test]
    fn pairing_a_forgotten_device_brings_the_same_row_back_rather_than_adding_a_second() {
        let c = db();
        pair_peer(&c, "phone-1", "Pixel", &key(7), Some(("192.168.0.31", 51733))).unwrap();
        unpair(&c, "phone-1").unwrap();
        assert!(peers_to_dial(&c).unwrap().is_empty());
        assert!(
            peer_by_static_pk(&c, &key(7)).unwrap().is_none(),
            "a forgotten device cannot push rows back in either"
        );
        pair_peer(&c, "phone-1", "Pixel", &key(7), None).unwrap();
        let back = peers_to_dial(&c).unwrap();
        assert_eq!(back.len(), 1, "one phone, one row, one watermark");
        assert_eq!(
            back[0].last_addr.as_deref(),
            Some("192.168.0.31"),
            "and what was known about it is still known"
        );
    }

    #[test]
    fn a_second_device_claiming_a_key_already_in_the_household_is_refused_with_a_sentence() {
        let c = db();
        pair_peer(&c, "phone-1", "Pixel", &key(7), None).unwrap();
        let err = pair_peer(&c, "phone-2", "Pixel copy", &key(7), None).unwrap_err();
        assert!(
            err.contains("copy of an app data folder"),
            "the cause is worth naming: {err}"
        );
    }

    #[test]
    fn queued_counts_our_own_rows_against_what_the_peer_acknowledged() {
        let mut c = db();
        pair_peer(&c, "phone-1", "Pixel", &key(7), None).unwrap();
        kitchen(&mut c);
        let all = queued_for_peers(&c).unwrap();
        assert!(all > 0, "a phone that has acknowledged nothing is owed everything");

        // Their watermark is in THEIR numbering and must not touch this figure.
        c.execute(
            "UPDATE peers SET applied_through = 9999 WHERE device_id = 'phone-1'",
            [],
        )
        .unwrap();
        assert_eq!(
            queued_for_peers(&c).unwrap(),
            all,
            "two independent counters must never be compared as one"
        );

        let head: i64 = c
            .query_row("SELECT MAX(seq) FROM row_version", [], |r| r.get(0))
            .unwrap();
        note_ack(&c, "phone-1", head, &[]).unwrap();
        assert_eq!(queued_for_peers(&c).unwrap(), 0);
        note_ack(&c, "phone-1", 1, &[]).unwrap();
        assert_eq!(
            queued_for_peers(&c).unwrap(),
            0,
            "an ack that went backwards would invent a delivered backlog"
        );
    }

    #[test]
    fn a_change_made_here_during_a_sync_is_still_counted_as_waiting() {
        let mut c = db();
        pair_peer(&c, "phone-1", "Pixel", &key(7), None).unwrap();
        kitchen(&mut c);
        let sent: i64 = c
            .query_row("SELECT MAX(seq) FROM row_version", [], |r| r.get(0))
            .unwrap();
        // One row the peer gave us, then one written here before the session
        // ended: the first is theirs already, the second is not.
        save_vessel(&c, None, "their katori", 42.0).unwrap();
        save_vessel(&c, None, "our thali", 400.0).unwrap();
        note_ack(&c, "phone-1", sent, &[(sent, sent + 1)]).unwrap();
        assert_eq!(queued_for_peers(&c).unwrap(), 1);
    }

    // -----------------------------------------------------------------------
    // Quick add
    // -----------------------------------------------------------------------

    /// The window's start, written out rather than computed. `frequent_foods`
    /// takes `since` as an argument for exactly this reason: a test that had to
    /// freeze a clock to say what "ninety days ago" means would be testing the
    /// clock. What the ninety itself resolves to is asserted separately, in
    /// `the_window_is_measured_on_the_machines_own_clock`.
    const SINCE: &str = "2026-08-01";

    /// One log entry of a reference food, at the weight and on the day given.
    fn logged(c: &Connection, fdc: i64, on: &str, grams: f64) -> String {
        add(
            c, on, Some("lunch"), Source::Food(fdc), "as it was called then",
            Quantity::Grams(grams), None, &Tags::default(),
        )
        .unwrap()
    }

    /// Flatten `created_at` across the whole log to one instant.
    ///
    /// Not a convenience. `now_iso` is accurate to the second, so two entries
    /// written by a test usually — but not always — share a timestamp, and a
    /// tiebreak test that only sometimes reaches the tiebreak is a test that
    /// passes by luck. Levelling the column leaves `rowid` as the only thing
    /// that can decide, which is the case being asserted.
    fn level_created_at(c: &Connection) {
        c.execute("UPDATE log_entries SET created_at = '2026-09-04T10:00:00Z'", [])
            .unwrap();
    }

    #[test]
    fn quick_add_is_empty_before_anything_is_logged() {
        let c = db();
        let rows = frequent_foods(&c, SINCE, 6).unwrap();
        assert!(rows.is_empty(), "a fresh log has nothing to shortcut");
    }

    #[test]
    fn quick_add_ranks_by_days_logged_and_not_by_helpings() {
        let c = db();
        // One Sunday of three helpings against two ordinary days of one.
        logged(&c, 111, "2026-09-04", 100.0);
        logged(&c, 111, "2026-09-04", 100.0);
        logged(&c, 111, "2026-09-04", 100.0);
        logged(&c, 222, "2026-09-03", 80.0);
        logged(&c, 222, "2026-09-04", 80.0);

        let rows = frequent_foods(&c, SINCE, 6).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(
            rows[0].fdc_id,
            Some(222),
            "two separate days is a habit; one heavy day is a Sunday"
        );
        assert_eq!(rows[1].fdc_id, Some(111));
    }

    #[test]
    fn quick_add_forgets_a_food_that_fell_out_of_the_window() {
        let c = db();
        // The food eaten forty times two years ago, stated as a test rather
        // than as a comment.
        for day in 1..=20 {
            logged(&c, 111, &format!("2024-03-{day:02}"), 100.0);
        }
        logged(&c, 222, "2026-09-03", 80.0);
        logged(&c, 222, "2026-09-04", 80.0);

        let rows = frequent_foods(&c, SINCE, 6).unwrap();
        assert_eq!(rows.len(), 1, "the old staple is not in the window at all");
        assert_eq!(rows[0].fdc_id, Some(222));
    }

    #[test]
    fn foods_tied_at_one_day_each_lead_with_the_one_logged_last() {
        let c = db();
        // The ordinary case for anyone a fortnight in: everything tied at one
        // day, on the same day, in the same second. Without the rowid tiebreak
        // the order here is whatever the group scan happens to produce, and
        // that can change after a VACUUM or an added index.
        logged(&c, 111, "2026-09-04", 100.0);
        logged(&c, 222, "2026-09-04", 100.0);
        logged(&c, 333, "2026-09-04", 100.0);
        level_created_at(&c);

        let rows = frequent_foods(&c, SINCE, 6).unwrap();
        assert_eq!(
            rows.iter().map(|f| f.fdc_id).collect::<Vec<_>>(),
            vec![Some(333), Some(222), Some(111)],
        );
    }

    #[test]
    fn two_entries_in_the_same_second_still_resolve_to_the_later_one() {
        let c = db();
        logged(&c, 111, "2026-09-04", 40.0);
        logged(&c, 111, "2026-09-04", 150.0);
        level_created_at(&c);

        let rows = frequent_foods(&c, SINCE, 6).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(
            rows[0].last_grams, 150.0,
            "the amount offered is the last one weighed, not the first"
        );
    }

    #[test]
    fn quick_add_carries_only_food_and_the_users_own_packs() {
        let mut c = db();
        // One entry of every kind the log can hold, all on one day.
        logged(&c, 111, "2026-09-04", 100.0);

        let food_id = save_custom_food(&mut c, None, &pack("Roasted chana", 30.0, vec![])).unwrap();
        add(
            &c, "2026-09-04", Some("snack"), Source::Custom(&food_id), "Roasted chana",
            Quantity::Grams(30.0), None, &Tags::default(),
        )
        .unwrap();

        let rid = save_recipe(
            &mut c, "Dal tadka", 1000.0, Some(4.0), None,
            &[ing("Lentils", Some(172421), 300.0)], &[], &Tags::default(),
        )
        .unwrap();
        add(
            &c, "2026-09-04", Some("lunch"), Source::Recipe(&rid), "Dal tadka",
            Quantity::Grams(250.0), None, &Tags::default(),
        )
        .unwrap();

        let cid = save_cook(
            &mut c,
            None,
            &CookInput {
                recipe_id: Some(rid.clone()),
                name: "Dal tadka".into(),
                cooked_on: "2026-09-04".into(),
                scale: 1.0,
                gross_g: None,
                vessel_ids: Vec::new(),
                weighed_yield_g: Some(900.0),
                expected_yield_g: 900.0,
                notes: None,
                defaults: Tags::default(),
                ingredients: vec![CookIngredient {
                    id: String::new(),
                    position: 0,
                    fdc_id: Some(172421),
                    custom_food_id: None,
                    description: "Lentils".into(),
                    planned_g: 900.0,
                    raw_g: 300.0,
                    substituted_for: None,
                    to_taste: false,
                    taste_factor: None,
                }],
            },
        )
        .unwrap();
        add(
            &c, "2026-09-04", Some("dinner"), Source::Cook(&cid), "Dal tadka",
            Quantity::Grams(200.0), None, &Tags::default(),
        )
        .unwrap();

        let sid = save_supplement(&mut c, None, &multivit()).unwrap();
        add(
            &c, "2026-09-04", Some("breakfast"), Source::Supplement(&sid), "Multivitamin",
            Quantity::Units(1.0), None, &Tags::default(),
        )
        .unwrap();

        let bid = save_bottle(&c, None, "Steel flask", 1050.0, None, None).unwrap();
        add(
            &c, "2026-09-04", None, Source::Water(&bid), "Steel flask",
            Quantity::Grams(600.0), None, &Tags::default(),
        )
        .unwrap();

        let rows = frequent_foods(&c, SINCE, 20).unwrap();
        let kinds: Vec<&str> = rows.iter().map(|f| f.source_kind.as_str()).collect();
        assert_eq!(kinds.len(), 2, "six kinds went in and two of them are shortcuts");
        assert!(kinds.contains(&"food"));
        assert!(kinds.contains(&"custom"));
    }

    #[test]
    fn a_deleted_or_import_only_custom_food_leaves_the_quick_add_list() {
        let mut c = db();
        let food_id = save_custom_food(&mut c, None, &pack("Roasted chana", 30.0, vec![])).unwrap();
        add(
            &c, "2026-09-04", Some("snack"), Source::Custom(&food_id), "Roasted chana",
            Quantity::Grams(30.0), None, &Tags::default(),
        )
        .unwrap();

        // A spreadsheet import writes one of these per row along with the
        // entry it creates, so three imported days is the shape of the
        // failure: without the import_only filter one afternoon's import of
        // three hundred rows IS the list.
        let mut imported = pack("Row 41 of an import", 100.0, vec![]);
        imported.import_only = true;
        let imported_id = save_custom_food(&mut c, None, &imported).unwrap();
        for day in ["2026-09-02", "2026-09-03", "2026-09-04"] {
            add(
                &c, day, Some("lunch"), Source::Custom(&imported_id), "Row 41 of an import",
                Quantity::Grams(100.0), None, &Tags::default(),
            )
            .unwrap();
        }

        let rows = frequent_foods(&c, SINCE, 6).unwrap();
        assert_eq!(rows.len(), 1, "a bulk-import container was never a food to look for");
        assert_eq!(rows[0].custom_food_id.as_deref(), Some(food_id.as_str()));

        // The delete is soft, and it need not even be this person's: custom
        // foods are shared across a household, so a pack another device threw
        // out disappears here too. Either way, a row that cannot be logged
        // again is worse than no row.
        delete_custom_food(&c, &food_id).unwrap();
        assert!(frequent_foods(&c, SINCE, 6).unwrap().is_empty());
    }

    #[test]
    fn quick_add_prefills_the_most_recent_amount_and_the_current_name() {
        let mut c = db();
        let food_id = save_custom_food(&mut c, None, &pack("Chana", 30.0, vec![])).unwrap();
        add(
            &c, "2026-09-03", Some("snack"), Source::Custom(&food_id), "Chana",
            Quantity::Grams(40.0), None, &Tags::default(),
        )
        .unwrap();
        add(
            &c, "2026-09-04", Some("snack"), Source::Custom(&food_id), "Chana",
            Quantity::Grams(150.0), None, &Tags::default(),
        )
        .unwrap();
        let mut renamed = pack("Roasted chana, salted", 30.0, vec![]);
        renamed.id = food_id.clone();
        save_custom_food(&mut c, Some(&food_id), &renamed).unwrap();

        let rows = frequent_foods(&c, SINCE, 6).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].last_grams, 150.0);
        assert_eq!(rows[0].last_amount_label, "150 g");
        assert_eq!(
            rows[0].description, "Roasted chana, salted",
            "tapping the row logs the food as it is now, so it has to be named as it is now"
        );
        assert_eq!(rows[0].key, format!("custom:{food_id}"));
    }

    #[test]
    fn the_window_is_measured_on_the_machines_own_clock() {
        let c = db();
        assert_eq!(days_ago_iso(&c, 0).unwrap(), today_iso(&c).unwrap());
        let back = days_ago_iso(&c, FREQUENT_WINDOW_DAYS).unwrap();
        assert_eq!(back.len(), 10, "an ISO date, comparable against logged_on");
        assert!(back < today_iso(&c).unwrap());
    }

    #[test]
    fn a_four_figure_weight_is_written_the_way_the_rest_of_the_app_writes_it() {
        // `fmtAmount` on the TypeScript side prints "1,200 g" through
        // toLocaleString, and the widget will draw this string instead of
        // calling it. Two spellings of one weight is two applications.
        assert_eq!(grams_label(150.0), "150 g");
        assert_eq!(grams_label(150.4), "150 g");
        assert_eq!(grams_label(1200.0), "1,200 g");
        assert_eq!(grams_label(12_345.0), "12,345 g");
    }

    #[test]
    fn a_helping_you_deleted_stops_counting_towards_the_ranking() {
        let c = db();
        let id = add(&c, SINCE, Some("lunch"), Source::Food(1), "Rice", Quantity::Grams(200.0), None, &Tags::default()).unwrap();
        add(&c, "2026-09-02", Some("lunch"), Source::Food(1), "Rice", Quantity::Grams(200.0), None, &Tags::default()).unwrap();
        remove(&c, &id).unwrap();
        let rows = frequent_foods(&c, SINCE, 5).unwrap();
        assert_eq!(rows.len(), 1, "the food is still here, on the day that stands");
        assert_eq!(
            rows[0].last_grams, 200.0,
            "and it is the surviving helping the amount step opens on"
        );
    }

    /// One entry of a reference food at the sitting given.
    fn logged_at(c: &Connection, fdc: i64, on: &str, meal: &str, grams: f64) {
        add(
            c, on, Some(meal), Source::Food(fdc), "as it was called then",
            Quantity::Grams(grams), None, &Tags::default(),
        )
        .unwrap();
    }

    #[test]
    fn search_prefers_a_recent_helping_at_this_meal_even_if_only_once() {
        let c = db();
        logged_at(&c, 111, "2026-09-02", "lunch", 120.0);
        logged_at(&c, 111, "2026-09-03", "dinner", 85.0);
        logged_at(&c, 222, "2026-07-01", "lunch", 40.0);
        logged_at(&c, 222, "2026-09-04", "breakfast", 150.0);
        let lunch = search_portions(&c, SINCE, 6, "lunch").unwrap();
        assert_eq!(lunch.len(), 2);
        assert_eq!(lunch[0].last_grams, 120.0);
        assert_eq!(lunch[0].last_amount_label, "120 g");
        assert_eq!(lunch[1].last_grams, 150.0, "old lunch is outside the window");
        assert_eq!(search_portions(&c, SINCE, 1, "snack").unwrap()[0].last_grams, 85.0);
        assert_eq!(frequent_foods(&c, SINCE, 6).unwrap()[0].last_grams, 85.0);
        assert!(frequent_foods_at(&c, SINCE, 6, Some("lunch")).unwrap().is_empty());
    }

    #[test]
    fn a_meals_list_counts_only_what_was_had_at_that_meal() {
        let c = db();
        // Curd most days, but at dinner; idli three times, all at breakfast.
        logged_at(&c, 111, "2026-09-01", "dinner", 120.0);
        logged_at(&c, 111, "2026-09-02", "dinner", 120.0);
        logged_at(&c, 111, "2026-09-03", "dinner", 120.0);
        logged_at(&c, 222, "2026-09-01", "breakfast", 156.0);
        logged_at(&c, 222, "2026-09-02", "breakfast", 156.0);
        logged_at(&c, 222, "2026-09-03", "breakfast", 156.0);
        // And two spoonfuls of curd at breakfast, the later the most recent of
        // all its helpings: they must put curd on the breakfast list, ranked by
        // the two days it was had there, and open on its own weight.
        logged_at(&c, 111, "2026-09-02", "breakfast", 35.0);
        logged_at(&c, 111, "2026-09-04", "breakfast", 40.0);

        let breakfast = frequent_foods_at(&c, SINCE, 6, Some("breakfast")).unwrap();
        let ids: Vec<Option<i64>> = breakfast.iter().map(|r| r.fdc_id).collect();
        assert_eq!(ids, vec![Some(222), Some(111)], "three breakfasts of idli outrank two of curd");
        assert_eq!(breakfast[1].last_grams, 40.0, "the breakfast spoonful, not the dinner bowl");

        let dinner = frequent_foods_at(&c, SINCE, 6, Some("dinner")).unwrap();
        assert_eq!(dinner.len(), 1, "idli was never had at dinner");
        assert_eq!(
            dinner[0].last_grams, 120.0,
            "the last helping AT DINNER, though a later one was had at breakfast"
        );
        assert!(frequent_foods_at(&c, SINCE, 6, Some("snack")).unwrap().is_empty());
    }

    /// "Usually" is the one word Today says about these, so a sitting's list
    /// holds only what has been had at it on more than one day. The whole list
    /// is still every food had before.
    #[test]
    fn a_food_had_at_a_sitting_once_is_not_what_is_usually_had_at_it() {
        let c = db();
        logged_at(&c, 111, "2026-09-01", "dinner", 120.0);
        logged_at(&c, 111, "2026-09-02", "dinner", 120.0);
        logged_at(&c, 222, "2026-09-03", "dinner", 156.0);
        logged_at(&c, 333, "2026-09-03", "lunch", 80.0);
        logged_at(&c, 333, "2026-09-03", "lunch", 60.0);

        let dinner = frequent_foods_at(&c, SINCE, 6, Some("dinner")).unwrap();
        let ids: Vec<Option<i64>> = dinner.iter().map(|r| r.fdc_id).collect();
        assert_eq!(ids, vec![Some(111)], "two dinners of curd are a habit; one of idli is not");
        assert!(
            frequent_foods_at(&c, SINCE, 6, Some("lunch")).unwrap().is_empty(),
            "two helpings on ONE day are one day, not a habit"
        );
        let all: Vec<Option<i64>> =
            frequent_foods(&c, SINCE, 6).unwrap().iter().map(|r| r.fdc_id).collect();
        assert_eq!(all.len(), 3, "the whole list is every food had before, once or not: {all:?}");
    }

    #[test]
    fn without_a_meal_the_list_is_what_it_always_was() {
        let c = db();
        logged_at(&c, 111, "2026-09-01", "dinner", 120.0);
        logged_at(&c, 111, "2026-09-02", "dinner", 120.0);
        logged_at(&c, 222, "2026-09-03", "breakfast", 156.0);
        logged_at(&c, 111, "2026-09-04", "breakfast", 40.0);

        let plain = frequent_foods(&c, SINCE, 6).unwrap();
        let unfiltered = frequent_foods_at(&c, SINCE, 6, None).unwrap();
        let shape = |rows: &[FrequentFood]| -> Vec<(Option<i64>, f64)> {
            rows.iter().map(|r| (r.fdc_id, r.last_grams)).collect()
        };
        assert_eq!(shape(&plain), shape(&unfiltered));
        assert_eq!(
            shape(&plain),
            vec![(Some(111), 40.0), (Some(222), 156.0)],
            "every sitting counts, and the amount is the last helping at any of them"
        );
    }

    /// A 330 ml can, its panel per can.
    fn can() -> CustomFood {
        let mut f = pack("Cola", 330.0, vec![measured(1008, 139.0)]);
        f.serving_ml = Some(330.0);
        f
    }

    #[test]
    fn migrating_v28_for_direct_water_preserves_the_existing_log() {
        let mut c = db_v28();
        let rc = Connection::open_in_memory().unwrap();
        let date = "2026-10-01";
        let bottle = save_bottle(&c, None, "Steel", 900.0, Some(100.0), Some(750.0)).unwrap();
        let drink = crate::bottle_share_into(&rc, &mut c, date, &bottle, 0.5).unwrap();
        correct_amount(&mut c, &drink, Quantity::Grams(200.0)).unwrap();
        let frozen = snapshot_of(&c, &drink).unwrap().unwrap();
        c.execute_batch(crate::containers::SCHEMA).unwrap();
        c.execute_batch(
            "INSERT INTO log_entries
               (rowid, id, logged_on, meal, fdc_id, description, grams, created_at, updated_at,
                position, deleted_at)
             VALUES (11, 'a', '2026-10-01', 'lunch', 1, 'Rice', 50, 't', 't', 1, NULL),
                    (13, 'b', '2026-10-01', 'lunch', 2, 'Sauce', 10, 't', 't', 0, NULL),
                    (27, 'c', '2026-10-01', 'snack', 3, 'Nuts', 15, 't', 't', NULL, 't');
             INSERT INTO container_uses (entry_id,mode,created_at) VALUES ('b','measured','t');
             CREATE TRIGGER keep_log_trigger BEFORE UPDATE OF description ON log_entries
               BEGIN SELECT RAISE(ABORT,'unchanged'); END;",
        ).unwrap();
        let cola = save_custom_food(&mut c, None, &can()).unwrap();
        let can_id = add(&c, date, Some("lunch"), Source::Custom(&cola), "Cola",
            Quantity::Millilitres(330.0), None, &Tags::default()).unwrap();
        assert!(crate::water_ml_into(&rc, &mut c, date, 250.0).is_err());

        fn rows(c: &Connection, sql: &str) -> Vec<Vec<rusqlite::types::Value>> {
            let mut stmt = c.prepare(sql).unwrap();
            let count = stmt.column_count();
            let rows = stmt.query_map([], |r| (0..count).map(|i| r.get(i)).collect()).unwrap();
            rows.collect::<Result<_, _>>().unwrap()
        }
        let log = "SELECT rowid, * FROM log_entries ORDER BY rowid";
        let schema = "SELECT name, sql FROM sqlite_master WHERE type IN ('index','trigger')
                      AND sql IS NOT NULL ORDER BY name";
        let before = (rows(&c, log), rows(&c, schema));
        migrate(&mut c).unwrap();
        assert_eq!(before, (rows(&c, log), rows(&c, schema)));
        assert_eq!(snapshot_of(&c, &drink).unwrap().unwrap(), frozen);
        assert_eq!(rows(&c, "SELECT * FROM container_uses").len(), 1);
        assert!(rows(&c, "PRAGMA foreign_key_check").is_empty());
        assert!(c.query_row("PRAGMA foreign_keys", [], |r| r.get::<_, bool>(0)).unwrap());
        assert_eq!(c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0)).unwrap(), SCHEMA_VERSION);
        assert!(c.execute("UPDATE log_entries SET description='Test' WHERE id='a'", []).is_err());
        assert!(c.execute("UPDATE log_entries SET bottle_id='missing' WHERE id=?1", [&drink]).is_err());
        assert!(c.execute("UPDATE log_entries SET ml=200 WHERE id=?1", [&drink]).is_err());
        assert!(c.execute("UPDATE log_entries SET bottle_id=NULL WHERE id=?1", [&drink]).is_err());

        let glass = crate::water_ml_into(&rc, &mut c, date, 250.0).unwrap();
        assert!(c.execute("UPDATE log_entries SET meal='lunch' WHERE id=?1", [&glass]).is_err());
        let entries = day(&c, date).unwrap();
        assert_eq!((&entries[0].id[..], &entries[1].id[..]), ("b", "a"));
        assert!(entries.iter().find(|e| e.id == can_id).unwrap().water.is_none());
        assert_eq!(water_ml_between(&c, date, date).unwrap()[date], 187.5 + 250.0);
    }

    #[test]
    fn a_failed_direct_water_migration_restores_foreign_keys_and_can_retry() {
        let mut c = db_v28();
        logged_at(&c, 1, "2026-10-01", "lunch", 120.0);
        c.execute_batch("CREATE TABLE log_entries_migrating (id TEXT);").unwrap();
        assert!(migrate(&mut c).is_err());
        assert!(c.query_row("PRAGMA foreign_keys", [], |r| r.get::<_, bool>(0)).unwrap());
        assert_eq!(c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0)).unwrap(), 28);
        c.execute_batch("DROP TABLE log_entries_migrating;").unwrap();
        migrate(&mut c).unwrap();
        assert_eq!(day(&c, "2026-10-01").unwrap()[0].grams, Some(120.0));
    }

    #[test]
    fn migrates_a_v20_database_and_only_then_measures_a_drink() {
        let mut c = db_v28();
        // The v20 shape: neither column, and a food and an entry already in it,
        // written as that build wrote them — this build's writers name a column
        // a v20 table does not have.
        c.execute_batch(
            "ALTER TABLE log_entries DROP COLUMN piece_noun;
             ALTER TABLE log_entries DROP COLUMN pieces;
             ALTER TABLE log_entries DROP COLUMN ml;
             ALTER TABLE custom_foods DROP COLUMN piece_noun;
             ALTER TABLE custom_foods DROP COLUMN serving_pieces;
             ALTER TABLE custom_foods DROP COLUMN serving_ml;
             INSERT INTO custom_foods (id, name, serving_g, created_at, updated_at)
               VALUES ('bar', 'Bar', 43, 't', 't');
             INSERT INTO log_entries (id, logged_on, meal, source_kind, custom_food_id,
                                      description, grams, created_at, updated_at)
               VALUES ('eaten', '2026-10-01', 'lunch', 'custom', 'bar', 'Bar', 43, 't', 't');",
        )
        .unwrap();
        let (bar, eaten) = ("bar", "eaten");
        c.pragma_update(None, "user_version", 20).unwrap();

        migrate(&mut c).unwrap();
        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);
        assert_eq!(get_custom_food(&c, &bar).unwrap().serving_ml, None, "a pack weighed in grams stays one");
        let e = entry_by_id(&c, &eaten).unwrap();
        assert_eq!((e.grams, e.ml), (Some(43.0), None), "an entry weighed stays weighed");

        // Only now can a can be saved and drunk, and the CHECKs came with the columns.
        let cola = save_custom_food(&mut c, None, &can()).unwrap();
        let drunk = add(
            &c, "2026-10-01", Some("lunch"), Source::Custom(&cola), "Cola",
            Quantity::Millilitres(330.0), None, &Tags::default(),
        )
        .unwrap();
        assert_eq!(entry_by_id(&c, &drunk).unwrap().ml, Some(330.0));
        assert!(
            c.execute("UPDATE log_entries SET grams = NULL WHERE id = ?1", [&drunk]).is_err(),
            "a volume never stands without the mass it was valued at"
        );
        assert!(c.execute("UPDATE custom_foods SET serving_ml = 0 WHERE id = ?1", [&cola]).is_err());
        let e = entry_by_id(&c, &eaten).unwrap();
        assert_eq!((e.pieces, e.piece_noun), (None, None), "and nothing weighed was counted");

        // And a pack counted in pieces, with its pairing CHECKs.
        let figs = save_custom_food(&mut c, None, &fig_bars()).unwrap();
        let had = add(
            &c, "2026-10-01", Some("lunch"), Source::Custom(&figs), "Fig bars",
            Quantity::Pieces(3.0), None, &Tags::default(),
        )
        .unwrap();
        assert_eq!(entry_by_id(&c, &had).unwrap().pieces, Some(3.0));
        assert!(c.execute("UPDATE custom_foods SET piece_noun = NULL WHERE id = ?1", [&figs]).is_err());
        assert!(c.execute("UPDATE log_entries SET ml = 10 WHERE id = ?1", [&had]).is_err());

        // And a second run is the no-op every arm promises.
        migrate(&mut c).unwrap();
    }

    #[test]
    fn a_can_has_its_mass_counted_from_its_volume_and_nothing_else() {
        let mut c = db();
        let mut f = can();
        // Whatever the payload says the serving weighs, the volume decides it.
        f.serving_g = 999.0;
        let id = save_custom_food(&mut c, None, &f).unwrap();
        let got = get_custom_food(&c, &id).unwrap();
        assert_eq!((got.serving_ml, got.serving_g), (Some(330.0), 330.0 * GRAMS_PER_ML));

        for bad in [0.0, -330.0, f64::NAN, f64::INFINITY] {
            f.serving_ml = Some(bad);
            let err = save_custom_food(&mut c, None, &f).unwrap_err();
            assert!(err.contains("millilitres"), "{bad}: {err}");
        }

        // Switched back to a weight, it is a pack weighed in grams again.
        f.serving_ml = None;
        f.serving_g = 250.0;
        save_custom_food(&mut c, Some(&id), &f).unwrap();
        let got = get_custom_food(&c, &id).unwrap();
        assert_eq!((got.serving_ml, got.serving_g), (None, 250.0));
    }

    #[test]
    fn only_a_pack_measured_by_volume_is_logged_in_ml() {
        let mut c = db();
        let cola = save_custom_food(&mut c, None, &can()).unwrap();
        let bar = save_custom_food(&mut c, None, &pack("Bar", 43.0, vec![])).unwrap();
        let ml = Quantity::Millilitres(200.0);
        let t = Tags::default();
        let lunch = Some("lunch");

        let id = add(&c, "2026-10-01", lunch, Source::Custom(&cola), "Cola", ml, None, &t).unwrap();
        let e = entry_by_id(&c, &id).unwrap();
        assert_eq!((e.ml, e.grams, e.units), (Some(200.0), Some(200.0), None));

        let err = add(&c, "2026-10-01", lunch, Source::Custom(&bar), "Bar", ml, None, &t).unwrap_err();
        assert!(err.contains("weighed in grams"), "{err}");
        let err = add(&c, "2026-10-01", lunch, Source::Food(1), "Milk", ml, None, &t).unwrap_err();
        assert!(err.contains("by weight, not by volume"), "{err}");
        let tare = Tare { gross_g: 400.0, tare_g: 200.0, note: "Glass".into() };
        let err = add(&c, "2026-10-01", lunch, Source::Custom(&cola), "Cola", ml, Some(&tare), &t)
            .unwrap_err();
        assert!(err.contains("scale"), "a volume was never weighed, so nothing came off it: {err}");
        for bad in [0.0, -1.0, f64::NAN] {
            assert!(add(&c, "2026-10-01", lunch, Source::Custom(&cola), "Cola",
                Quantity::Millilitres(bad), None, &t).is_err(), "{bad}");
        }
        let n: i64 = c.query_row("SELECT COUNT(*) FROM log_entries", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1, "only the can was written");
    }

    #[test]
    fn a_drink_repeats_as_the_volume_it_was() {
        let mut c = db();
        let mut f = can();
        let cola = save_custom_food(&mut c, None, &f).unwrap();
        let t = Tags::default();
        for (day, ml) in [("2026-10-01", 330.0), ("2026-10-02", 1500.0)] {
            add(&c, day, Some("lunch"), Source::Custom(&cola), "Cola",
                Quantity::Millilitres(ml), None, &t).unwrap();
        }
        let rows = frequent_foods(&c, "2026-09-01", 4).unwrap();
        assert_eq!(rows[0].last_ml, Some(1500.0));
        assert_eq!(rows[0].last_amount_label, "1.5 L", "litres past a litre, as water says it");

        add(&c, "2026-10-03", Some("lunch"), Source::Custom(&cola), "Cola",
            Quantity::Millilitres(330.0), None, &t).unwrap();
        let rows = frequent_foods(&c, "2026-09-01", 4).unwrap();
        assert_eq!(rows[0].last_amount_label, "330 ml");

        // Weighed in grams since, the food cannot take a volume, so the repeat
        // is the mass that helping was valued at.
        f.serving_ml = None;
        save_custom_food(&mut c, Some(&cola), &f).unwrap();
        let rows = frequent_foods(&c, "2026-09-01", 4).unwrap();
        assert_eq!((rows[0].last_ml, rows[0].last_amount_label.as_str()), (None, "330 g"));
    }

    /// A can travels with its volume, and a peer on a build from before
    /// volumes cannot strip it off by not knowing the column.
    #[test]
    fn a_can_keeps_its_volume_across_the_household() {
        let (mut a, mut b) = paired();
        let a_id = device_id(&a).unwrap();
        let mut f = can();
        let id = save_custom_food(&mut a, None, &f).unwrap();
        hand_over(&a, &mut b, &a_id);
        assert_eq!(get_custom_food(&b, &id).unwrap().serving_ml, Some(330.0));

        // Renamed on A, then sent the way an older build sends it: no such column.
        f.name = "Cola, can".into();
        save_custom_food(&mut a, Some(&id), &f).unwrap();
        let (rows, upto, _) = feed_since(&a, 0, 1000).unwrap();
        let row = rows.iter().find(|r| r.table == "custom_foods").unwrap();
        let mut body = row.body.clone();
        body["custom_foods"].as_object_mut().unwrap().remove("serving_ml");
        let text = serde_json::to_string(&serde_json::json!({
            "table": row.table, "id": row.id, "version": row.version,
            "device_id": row.device_id, "seq": row.seq,
            "changed_at": row.changed_at, "body": body,
        }))
        .unwrap();
        apply_batch(&mut b, &a_id, &[Incoming::from_envelope(&text).unwrap()], upto, None).unwrap();

        let got = get_custom_food(&b, &id).unwrap();
        assert_eq!(got.name, "Cola, can", "the edit was taken");
        assert_eq!(got.serving_ml, Some(330.0), "a column the sender did not know is not one it cleared");
    }


    /// A fig bar pack: "2 figs (57 g)", 200 kcal a serving.
    fn fig_bars() -> CustomFood {
        let mut f = pack("Fig bars", 57.0, vec![measured(1008, 200.0)]);
        f.serving_pieces = Some(2.0);
        f.piece_noun = Some("fig".into());
        f
    }

    #[test]
    fn a_fig_bar_is_counted_by_the_fig() {
        let mut c = db();
        let figs = save_custom_food(&mut c, None, &fig_bars()).unwrap();
        let bar = save_custom_food(&mut c, None, &pack("Bar", 43.0, vec![])).unwrap();
        let t = Tags::default();
        let lunch = Some("lunch");

        let id = add(&c, "2026-10-01", lunch, Source::Custom(&figs), "Fig bars",
            Quantity::Pieces(3.0), None, &t).unwrap();
        let e = entry_by_id(&c, &id).unwrap();
        assert_eq!(
            (e.pieces, e.piece_noun.as_deref(), e.grams, e.ml),
            (Some(3.0), Some("fig"), Some(85.5), None),
            "three figs are one and a half of the 57 g serving"
        );

        let err = add(&c, "2026-10-01", lunch, Source::Custom(&bar), "Bar",
            Quantity::Pieces(1.0), None, &t).unwrap_err();
        assert!(err.contains("does not count its serving"), "{err}");
        let err = add(&c, "2026-10-01", lunch, Source::Food(1), "Milk",
            Quantity::Pieces(1.0), None, &t).unwrap_err();
        assert!(err.contains("by the piece"), "{err}");
        let tare = Tare { gross_g: 400.0, tare_g: 200.0, note: "Plate".into() };
        let err = add(&c, "2026-10-01", lunch, Source::Custom(&figs), "Fig bars",
            Quantity::Pieces(2.0), Some(&tare), &t).unwrap_err();
        assert!(err.contains("scale"), "pieces counted were never weighed: {err}");
        for bad in [0.0, -1.0, f64::NAN] {
            assert!(add(&c, "2026-10-01", lunch, Source::Custom(&figs), "Fig bars",
                Quantity::Pieces(bad), None, &t).is_err(), "{bad}");
        }
        // A count never stands beside a volume, nor without what it counts.
        assert!(c.execute("UPDATE log_entries SET ml = 10 WHERE id = ?1", [&id]).is_err());
        assert!(c.execute("UPDATE log_entries SET piece_noun = NULL WHERE id = ?1", [&id]).is_err());

        // Calling the piece something else later does not rewrite what was had.
        let mut f = fig_bars();
        f.piece_noun = Some("bar".into());
        save_custom_food(&mut c, Some(&figs), &f).unwrap();
        assert_eq!(entry_by_id(&c, &id).unwrap().piece_noun.as_deref(), Some("fig"));
    }

    #[test]
    fn a_pack_counts_its_serving_with_both_halves_or_neither() {
        let mut c = db();
        let mut f = fig_bars();
        f.piece_noun = None;
        let err = save_custom_food(&mut c, None, &f).unwrap_err();
        assert!(err.contains("called"), "a count with no name for the piece: {err}");
        f.piece_noun = Some("   ".into());
        let err = save_custom_food(&mut c, None, &f).unwrap_err();
        assert!(err.contains("called"), "a blank name is no name: {err}");
        let mut f = fig_bars();
        f.serving_pieces = None;
        let err = save_custom_food(&mut c, None, &f).unwrap_err();
        assert!(err.contains("how many"), "a name with no count: {err}");
        for bad in [0.0, -2.0, f64::NAN, f64::INFINITY] {
            let mut f = fig_bars();
            f.serving_pieces = Some(bad);
            assert!(save_custom_food(&mut c, None, &f).is_err(), "{bad}");
        }
        let mut f = fig_bars();
        f.piece_noun = Some("  fig ".into());
        let id = save_custom_food(&mut c, None, &f).unwrap();
        let got = get_custom_food(&c, &id).unwrap();
        assert_eq!(
            (got.serving_pieces, got.piece_noun.as_deref(), got.serving_g, got.serving_ml),
            (Some(2.0), Some("fig"), 57.0, None)
        );
    }

    #[test]
    fn pieces_are_said_the_way_a_person_says_them() {
        assert_eq!(pieces_label(1.0, "fig"), "1 fig");
        assert_eq!(pieces_label(3.0, "fig"), "3 figs");
        assert_eq!(pieces_label(1.5, "biscuit"), "1.5 biscuits");
        assert_eq!(pieces_label(2.0, "candy"), "2 candies");
        assert_eq!(pieces_label(2.0, "glass"), "2 glasses");
        assert_eq!(pieces_label(2.0, "box"), "2 boxes");
        assert_eq!(pieces_label(2.0, "sandwich"), "2 sandwiches");
        assert_eq!(pieces_label(2.0, "day"), "2 days", "a vowel before the y keeps it");
        assert_eq!(pieces_label(2.0, "fig bar"), "2 fig bars", "the last word is the one counted");
    }

    #[test]
    fn a_fig_bar_repeats_as_the_figs_it_was() {
        let mut c = db();
        let mut f = fig_bars();
        let figs = save_custom_food(&mut c, None, &f).unwrap();
        add(&c, "2026-10-01", Some("lunch"), Source::Custom(&figs), "Fig bars",
            Quantity::Pieces(3.0), None, &Tags::default()).unwrap();
        let rows = frequent_foods(&c, "2026-09-01", 4).unwrap();
        assert_eq!((rows[0].last_pieces, rows[0].last_amount_label.as_str()), (Some(3.0), "3 figs"));

        // Said with the piece's name as it is now, which is what a repeat writes.
        f.piece_noun = Some("cookie".into());
        save_custom_food(&mut c, Some(&figs), &f).unwrap();
        assert_eq!(frequent_foods(&c, "2026-09-01", 4).unwrap()[0].last_amount_label, "3 cookies");

        // No longer counted, so repeated by the mass those pieces were valued at.
        f.serving_pieces = None;
        f.piece_noun = None;
        save_custom_food(&mut c, Some(&figs), &f).unwrap();
        let rows = frequent_foods(&c, "2026-09-01", 4).unwrap();
        assert_eq!((rows[0].last_pieces, rows[0].last_amount_label.as_str()), (None, "86 g"));
    }

    /// A count travels with the food, and a peer on an older build cannot
    /// strip it off by not knowing the columns.
    #[test]
    fn a_fig_bar_keeps_its_pieces_across_the_household() {
        let (mut a, mut b) = paired();
        let a_id = device_id(&a).unwrap();
        let mut f = fig_bars();
        let id = save_custom_food(&mut a, None, &f).unwrap();
        hand_over(&a, &mut b, &a_id);
        let got = get_custom_food(&b, &id).unwrap();
        assert_eq!((got.serving_pieces, got.piece_noun.as_deref()), (Some(2.0), Some("fig")));

        f.name = "Fig bars, family pack".into();
        save_custom_food(&mut a, Some(&id), &f).unwrap();
        let (rows, upto, _) = feed_since(&a, 0, 1000).unwrap();
        let row = rows.iter().find(|r| r.table == "custom_foods").unwrap();
        let mut body = row.body.clone();
        let food = body["custom_foods"].as_object_mut().unwrap();
        for old in ["serving_ml", "serving_pieces", "piece_noun"] {
            food.remove(old);
        }
        let text = serde_json::to_string(&serde_json::json!({
            "table": row.table, "id": row.id, "version": row.version,
            "device_id": row.device_id, "seq": row.seq,
            "changed_at": row.changed_at, "body": body,
        }))
        .unwrap();
        apply_batch(&mut b, &a_id, &[Incoming::from_envelope(&text).unwrap()], upto, None).unwrap();
        let got = get_custom_food(&b, &id).unwrap();
        assert_eq!(got.name, "Fig bars, family pack", "the edit was taken");
        assert_eq!((got.serving_pieces, got.piece_noun.as_deref()), (Some(2.0), Some("fig")));
    }
    // -----------------------------------------------------------------------
    // Rearranging the log, and a sitting's wider one-tap list
    // -----------------------------------------------------------------------

    #[test]
    fn migrates_a_v26_database_and_only_then_keeps_an_order() {
        let mut c = db();
        c.execute_batch(
            "ALTER TABLE log_entries DROP COLUMN position;
             INSERT INTO log_entries (id, logged_on, meal, source_kind, fdc_id,
                                      description, grams, created_at, updated_at)
               VALUES ('a', '2026-10-01', 'lunch', 'food', 1, 'Rice', 150, 't1', 't1'),
                      ('b', '2026-10-01', 'lunch', 'food', 2, 'Dal', 200, 't2', 't2');",
        )
        .unwrap();
        c.pragma_update(None, "user_version", 26).unwrap();

        migrate(&mut c).unwrap();
        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);
        let ids = |c: &Connection| -> Vec<String> {
            day(c, "2026-10-01").unwrap().into_iter().map(|e| e.id).collect()
        };
        assert_eq!(ids(&c), ["a", "b"], "an entry never arranged stays as it was logged");

        crate::rearrange::arrange(&mut c, &["b".into(), "a".into()]).unwrap();
        assert_eq!(ids(&c), ["b", "a"]);
        // One logged afterwards has no place of its own and follows them.
        logged_at(&c, 3, "2026-10-01", "lunch", 50.0);
        assert_eq!(&ids(&c)[..2], ["b", "a"]);
        assert_eq!(ids(&c).len(), 3);
    }

    #[test]
    fn a_moved_entry_is_the_same_entry_somewhere_else() {
        let mut c = db();
        logged_at(&c, 1, "2026-10-01", "lunch", 150.0);
        let id = day(&c, "2026-10-01").unwrap().remove(0).id;
        let snap = Snapshot {
            basis: SnapBasis::Logged,
            frozen_at: "then".into(),
            corrected_at: None,
            recipe: None,
            components: vec![SnapComponent {
                description: "Rice".into(),
                fdc_id: Some(1),
                quantity: SnapQuantity::Grams(150.0),
                has_data: true,
                values: vec![(1008, NutrientValue::Measured { amount: 130.0 })],
            }],
        };
        freeze_entry(&mut c, &id, &snap).unwrap();
        crate::rearrange::arrange(&mut c, &[id.clone()]).unwrap();

        crate::rearrange::relocate(&mut c, &[id.clone()], "2026-10-02", Some("dinner")).unwrap();
        assert!(day(&c, "2026-10-01").unwrap().is_empty());
        let moved = day(&c, "2026-10-02").unwrap();
        assert_eq!((moved[0].id.as_str(), moved[0].meal.as_deref()), (id.as_str(), Some("dinner")));
        assert_eq!(snapshot_of(&c, &id).unwrap(), Some(snap), "what it was worth did not move");
        let position: Option<i64> = c
            .query_row("SELECT position FROM log_entries WHERE id = ?1", [&id], |r| r.get(0))
            .unwrap();
        assert_eq!(position, None, "it joins the end of the sitting it arrives in");

        // Without a meal it keeps its own; and all or none.
        crate::rearrange::relocate(&mut c, &[id.clone()], "2026-10-03", None).unwrap();
        assert_eq!(day(&c, "2026-10-03").unwrap()[0].meal.as_deref(), Some("dinner"));
        assert!(crate::rearrange::relocate(&mut c, &[id.clone(), "nope".into()], "2026-10-04", None).is_err());
        assert_eq!(day(&c, "2026-10-03").unwrap().len(), 1, "a move that fails moves nothing");
        assert!(crate::rearrange::relocate(&mut c, &[id], "not a day", None).is_err());
    }

    #[test]
    fn one_ingredient_of_one_helping_is_changed_or_left_out_as_a_correction() {
        let mut c = db();
        logged_at(&c, 1, "2026-10-01", "lunch", 300.0);
        let id = day(&c, "2026-10-01").unwrap().remove(0).id;
        let part = |name: &str, g: f64| SnapComponent {
            description: name.into(),
            fdc_id: None,
            quantity: SnapQuantity::Grams(g),
            has_data: true,
            values: vec![(1008, NutrientValue::Measured { amount: 100.0 })],
        };
        let snap = Snapshot {
            basis: SnapBasis::Logged,
            frozen_at: "then".into(),
            corrected_at: None,
            recipe: None,
            components: vec![part("Dal", 80.0), part("Ghee", 10.0), part("Onion", 40.0)],
        };
        freeze_entry(&mut c, &id, &snap).unwrap();

        crate::rearrange::correct_part(&mut c, &id, 2, Some(25.0)).unwrap();
        crate::rearrange::correct_part(&mut c, &id, 1, None).unwrap();
        let now = snapshot_of(&c, &id).unwrap().unwrap();
        let parts: Vec<(&str, SnapQuantity)> =
            now.components.iter().map(|p| (p.description.as_str(), p.quantity)).collect();
        assert_eq!(parts, [("Dal", SnapQuantity::Grams(80.0)), ("Onion", SnapQuantity::Grams(25.0))]);
        assert_eq!(now.basis, SnapBasis::Corrected);
        assert_eq!(now.frozen_at, "then", "when it was first valued is kept");
        assert!(now.corrected_at.is_some());
        assert_eq!(now.components[0].values, snap.components[0].values);
        assert_eq!(entry_by_id(&c, &id).unwrap().grams, Some(300.0), "the plate weighed what it weighed");

        assert!(crate::rearrange::correct_part(&mut c, &id, 5, None).is_err());
        assert!(crate::rearrange::correct_part(&mut c, &id, 0, Some(0.0)).is_err());
        crate::rearrange::correct_part(&mut c, &id, 1, None).unwrap();
        assert!(
            crate::rearrange::correct_part(&mut c, &id, 0, None).is_err(),
            "the last thing in an entry is the entry"
        );
    }

    #[test]
    fn a_sittings_list_also_offers_a_recipe_an_open_pot_and_its_supplements() {
        let mut c = db();
        let rid = save_recipe(
            &mut c, "Rajma", 900.0, None, None,
            &[ing("Kidney beans, dry", Some(16033), 300.0)], &[], &Tags::default(),
        )
        .unwrap();
        let sid = save_supplement(&mut c, None, &multivit()).unwrap();
        for on in ["2026-09-01", "2026-09-02", "2026-09-03"] {
            add(&c, on, Some("dinner"), Source::Supplement(&sid), "Multivitamin",
                Quantity::Units(2.0), None, &Tags::default()).unwrap();
        }
        for on in ["2026-09-01", "2026-09-02"] {
            add(&c, on, Some("dinner"), Source::Recipe(&rid), "Rajma",
                Quantity::Grams(250.0), None, &Tags::default()).unwrap();
        }
        logged_at(&c, 111, "2026-09-01", "dinner", 120.0);
        logged_at(&c, 111, "2026-09-02", "dinner", 120.0);
        logged_at(&c, 111, "2026-09-03", "dinner", 120.0);

        let kinds = |rows: &[FrequentFood]| -> Vec<String> {
            rows.iter().map(|r| r.source_kind.clone()).collect()
        };
        let dinner = frequent_foods_at(&c, SINCE, 1, Some("dinner")).unwrap();
        assert_eq!(kinds(&dinner), ["food", "supplement"], "a supplement follows the foods, outside the limit");
        assert_eq!(dinner[1].last_units, Some(2.0));
        assert_eq!(dinner[1].last_amount_label, "2 tablets");

        let dinner = frequent_foods_at(&c, SINCE, 6, Some("dinner")).unwrap();
        assert_eq!(kinds(&dinner), ["food", "recipe", "supplement"]);
        assert_eq!((dinner[1].recipe_id.as_deref(), dinner[1].last_grams), (Some(rid.as_str()), 250.0));
        assert_eq!(
            kinds(&frequent_foods(&c, SINCE, 6).unwrap()), ["food"],
            "the whole list, which the widget reads, is food only"
        );

        // Helpings from pots of a recipe are a habit of that recipe, offered
        // only while a pot of it has food in it.
        let cook = |c: &mut Connection| {
            save_cook(c, None, &CookInput {
                recipe_id: Some(rid.clone()),
                name: "Rajma".into(),
                cooked_on: "2026-09-04".into(),
                scale: 1.0,
                gross_g: None,
                vessel_ids: Vec::new(),
                weighed_yield_g: Some(900.0),
                expected_yield_g: 900.0,
                notes: None,
                defaults: Tags::default(),
                ingredients: vec![CookIngredient {
                    id: String::new(), position: 0, fdc_id: Some(16033), custom_food_id: None,
                    description: "Kidney beans, dry".into(), planned_g: 300.0, raw_g: 300.0,
                    substituted_for: None, to_taste: false, taste_factor: None,
                }],
            })
            .unwrap()
        };
        let old = cook(&mut c);
        for on in ["2026-09-04", "2026-09-05"] {
            add(&c, on, Some("lunch"), Source::Cook(&old), "Rajma",
                Quantity::Grams(300.0), None, &Tags::default()).unwrap();
        }
        let lunch = frequent_foods_at(&c, SINCE, 6, Some("lunch")).unwrap();
        assert_eq!((kinds(&lunch), lunch[0].cook_id.as_deref()), (vec!["cook".to_string()], Some(old.as_str())));
        finish_cook(&c, &old, true).unwrap();
        assert!(frequent_foods_at(&c, SINCE, 6, Some("lunch")).unwrap().is_empty(), "no pot, no helping");
        let new = cook(&mut c);
        let lunch = frequent_foods_at(&c, SINCE, 6, Some("lunch")).unwrap();
        assert_eq!(lunch[0].cook_id.as_deref(), Some(new.as_str()), "the next pot of it takes the row over");

        delete_recipe(&c, &rid).unwrap();
        assert_eq!(kinds(&frequent_foods_at(&c, SINCE, 6, Some("dinner")).unwrap()), ["food", "supplement"]);
    }

    #[test]
    fn what_is_had_together_is_the_usual_thing_and_its_company() {
        let c = db();
        // Idli and sambar on three breakfasts, chutney on two of them, and a
        // banana once with them and once alone.
        for on in ["2026-09-01", "2026-09-02", "2026-09-03"] {
            logged_at(&c, 1, on, "breakfast", 150.0);
            logged_at(&c, 2, on, "breakfast", 200.0);
        }
        logged_at(&c, 3, "2026-09-01", "breakfast", 30.0);
        logged_at(&c, 3, "2026-09-02", "breakfast", 30.0);
        logged_at(&c, 4, "2026-09-03", "breakfast", 100.0);
        logged_at(&c, 4, "2026-09-04", "breakfast", 100.0);

        let mut set: Vec<Option<i64>> =
            usual_together(&c, SINCE, "breakfast").unwrap().iter().map(|r| r.fdc_id).collect();
        set.sort();
        assert_eq!(set, [Some(1), Some(2), Some(3)], "the banana kept them company once");
        assert!(usual_together(&c, SINCE, "dinner").unwrap().is_empty());

        // One usual thing with nothing beside it is a chip, not a set.
        let c = db();
        logged_at(&c, 1, "2026-09-01", "lunch", 150.0);
        logged_at(&c, 1, "2026-09-02", "lunch", 150.0);
        assert!(usual_together(&c, SINCE, "lunch").unwrap().is_empty());
    }
}
