# Architecture decisions (authoritative)

This document **supersedes** `architecture-data.md` and `architecture-app.md` wherever they
conflict with it. Those two remain useful drafts, but they were written independently and
disagree with each other in places; a completeness critique (`architecture-critique.md`) found
22 defects by running their DDL and SQL against the real data. The blocking ones are resolved
here. Every number below was measured against `data/raw/extracted/`.

---

## D1 — Portions keep `amount` and `gram_weight` as separate columns

**Defect.** Both drafts derive a single scalar `grams_per_unit = gram_weight / amount`.

**Measured reality.**

| Dataset | Portion rows | `amount` blank | `amount = 1` | `amount` other |
|---|---:|---:|---:|---:|
| Foundation | 10,951 | 0 | 10,789 | 162 |
| SR Legacy | 14,449 | 0 | 10,985 | **3,464** |
| FNDDS | 22,046 | **22,046** | 0 | 0 |

The division is undefined for all 22,046 FNDDS rows — 60% of the bundled portions — and on
SR Legacy it silently rewrites the meaning of the label. A row reading
`amount=240, gram_weight=240, modifier='ml'` means "240 ml weighs 240 g"; dividing yields
1 g, so a picker entry labelled "ml" would log **one gram** when the user selects one serving.

**Decision.**

```sql
portion_amount   REAL NOT NULL,   -- FNDDS forced to 1.0 at ingest
portion_unit     TEXT,            -- SR `modifier`, FNDDS parsed from portion_description
gram_weight      REAL NOT NULL CHECK (gram_weight > 0)
```

- Selecting one portion logs **`gram_weight` grams**, never a derived per-unit value.
- The label renders `"{portion_amount} {portion_unit} — {gram_weight} g"`, so the text can never
  name a quantity different from the value it encodes.
- FNDDS carries its quantity inside `portion_description` ("1 cup", "1 fl oz"); set
  `portion_amount = 1.0` explicitly and parse the unit from the description.

**Ingest assertions** (fail the build, don't warn):
`amount` non-blank and `> 0` on every Foundation and SR row; `amount` blank on every FNDDS row.
A future release that changes either convention must break the build rather than silently
rescale every portion.

---

## D2 — One `NutrientValue` type, defined once, in `crates/core`

**Defect.** The drafts define two incompatible types — 8 variants in one, 4 in the other, in
different crates, with different rules for the lower bound. Rows read from the DB had nowhere
to go in the app-side enum.

**Decision.** This is the only definition. It lives in `crates/core/src/nutrient_value.rs`.

```rust
pub enum NutrientValue {
    /// A real measurement or a documented calculation.
    Measured { amount: f64, derivation: Derivation },
    /// USDA stored 0 because the result was under the limit of quantification.
    BelowLoq { upper: f64 },
    /// A label-rounded zero (21 CFR 101.9 permits declaring zero below a threshold).
    LabelZero { upper: f64 },
    /// Source explicitly designates a trace amount.
    Trace { upper: f64 },
    /// Source asserts a true zero (USDA derivation code Z).
    AssumedZero,
    /// No data. Distinct from every kind of zero above.
    Absent,
}
```

Interval semantics — the whole point of the type:

| Variant | lower | upper | counts as covered? |
|---|---|---|---|
| `Measured { amount }` | `amount` | `amount` | yes |
| `BelowLoq { upper }` | 0.0 | `upper` | yes |
| `LabelZero { upper }` | 0.0 | `upper` | yes |
| `Trace { upper }` | 0.0 | `upper` | yes |
| `AssumedZero` | 0.0 | 0.0 | **yes** |
| `Absent` | 0.0 | **unbounded** | **no** |

`AssumedZero` is bounded on both ends. USDA is asserting the nutrient is genuinely absent from
the food, which is knowledge, not ignorance. Treating it as unbounded was making a confident
statement read as a gap.

**%RDA is computed from `lower`. %UL is computed from `upper`.** This is why a scalar cannot
work: the two features read opposite ends of the same interval. A day is `Unbounded` for a
nutrient if and only if at least one logged item is `Absent` for it.

The SQL never re-implements these rules. It projects them: the stored `value_kind` and
`amount`/`upper_bound` columns map one-to-one onto the variants above, and `lower`/`upper` are
computed by the same Rust code that defines them.

---

## D3 — Negative and blank source amounts have an explicit rule

**Defect.** `CHECK (amount >= 0)` and `NOT NULL` are both contradicted by the bundled data.

**Measured.** Foundation Foods has **10 negative amounts** — all nutrient 1005, carbohydrate by
difference — and **33 blank amounts**. SR Legacy has neither. Carbohydrate by difference is
`100 − (water + protein + fat + ash + alcohol)` and legitimately goes negative on fatty meats
(e.g. pork belly, chicken drumstick with skin). This is normal FDC output, not corruption.

**Decision.**

- Blank `amount` → **emit no row** → the nutrient reads `Absent` for that food.
- Negative `amount` → store `Measured { amount: 0.0 }` with `clamped = 1`, and retain the source
  value in `raw_amount` so the clamp is auditable and reversible.
- The `CHECK (amount >= 0)` constraint applies to the normalized column only; `raw_amount` is
  unconstrained.
- **Assertion:** negative-row count ≤ 25 at ingest. A release where this explodes indicates an
  upstream change and must fail the build.

Neither clamping silently nor dropping the food is acceptable: dropping would make every day
containing chicken permanently unbounded for carbohydrate.

---

## D4 — "No UL established" must be representable

**Defect.** The draft's `upper_limits` CHECK constraints are a biconditional that forces a
non-NULL `source_nutrient_id` for a UL that does not exist. Inserting thiamin — which has no UL —
fails. This breaks precisely the feature the design calls load-bearing.

Nutrients with **no UL established**: vitamin K, thiamin, riboflavin, pantothenic acid, biotin,
B12, chromium, potassium. Sodium has no UL either — the 2019 NASEM revision replaced it with a
CDRR of 2,300 mg, which is a different kind of limit and must be labelled as one.

**Decision.** Replace the biconditional with one-way implications:

```sql
status TEXT NOT NULL CHECK (status IN ('established','none_established','cdrr')),
CHECK (status <> 'none_established'
       OR (amount IS NULL AND applies_to = 'not_applicable' AND source_nutrient_id IS NULL)),
CHECK (status <> 'established'
       OR (amount IS NOT NULL AND source_nutrient_id IS NOT NULL))
```

A NULL `amount` renders as **"no upper limit established"** — never as "unlimited", and never as
a satisfied constraint.

---

## D5 — UL comparisons must target the right chemical form

The UL footnotes are restrictions, not annotations, and ignoring them fires false toxicity
warnings at people eating vegetables.

| Nutrient | UL applies to | Must NOT be evaluated against |
|---|---|---|
| Vitamin A | preformed retinol (1105), 3,000 µg/d | Vitamin A RAE (1106) |
| Folate | folic acid (1186), 1,000 µg/d | Folate DFE (1190) or total (1177) |
| Niacin | synthetic/added (1245) | Niacin (1167) or NE (1169) |
| Vitamin E | synthetic/supplemental | α-tocopherol from food (1109) |
| Magnesium | supplemental only | Total food magnesium (1090) |

**Caveat that must be surfaced in the UI, not hidden:** nutrient 1245 (added niacin) has **zero
rows in all three bundled datasets**, and Foundation provides folate largely as DFE rather than
folic acid. So for niacin the UL is structurally unevaluable from bundled data, and for folate it
is evaluable only where 1186 exists. The app must render these as **"cannot be evaluated"**, not
as "within limits". A UL check that silently always passes is worse than no UL check.

---

## D6 — Units carry a basis, not just a magnitude

**Defect.** `CHECK (unit IN ('g','mg','ug','kcal','kJ','IU'))` cannot distinguish µg RAE from
µg retinol from µg DFE, nor mg α-tocopherol from mg NE. Nothing then prevents summing folate DFE
with folic acid, or "fixing" a UL to read the wrong one because the units matched.

**Decision.** Unit is a pair:

```
magnitude ∈ {g, mg, ug, kcal, kJ, IU}
basis     ∈ {mass, energy, rae, retinol, dfe, folic_acid, alpha_te, ne, iu_a, iu_d, iu_e}
```

Arithmetic between differing bases is rejected in Rust, not by convention. IU conversion is
compound-dependent and therefore never a single constant — vitamin A alone needs four factors
(retinol 0.3, supplemental β-carotene 0.3, dietary β-carotene 0.05 µg RAE per IU, and the
α-carotene/β-cryptoxanthin case), so an IU value converts only when the source compound is known.

---

## D7 — Two-tier nutrient panel with a coverage threshold

*(Product decision, confirmed with the user.)*

**Problem.** Applied literally, "any `Absent` contributor makes the day unbounded" makes almost
every nutrient read "unknown" on almost every day, because barcode-scanned and custom foods carry
little micronutrient data. The mechanism is correct and the result is unusable.

**What makes a tiered split possible:** FNDDS carries **65 nutrients on 5,431 of its 5,432 foods**
— complete, consistent coverage on exactly the mixed dishes people log most.

**Decision.**

- **Core panel** — the 65 nutrients FNDDS covers. Rendered as ordinary values with a small
  coverage indicator. These resolve to a point value on any all-FNDDS day.
- **Extended panel** — iodine, chromium, biotin, molybdenum, added sugars, trans fat. Presented in
  a visually separate section that states plainly that bundled coverage is limited or absent, so a
  missing value reads as a known limitation rather than a personal deficiency.
- **Coverage threshold.** Let `coverage` be the fraction of the day's logged mass that has data
  for that nutrient.
  - `coverage ≥ 0.8` → render the point value from `lower`, with the coverage indicator.
  - `coverage < 0.8` → render the interval `≥ lower`, and **suppress the bar track entirely**.

The bar's presence keys off `coverage`, never off whether `lower` happens to be numerically
non-NULL. An empty or zero-filled track reads as "0% of target", which is the exact lie the whole
design exists to prevent.

---

## D8 — Only `role = 'primary'` nutrients render as dashboard rows

**Defect.** With no role column, anything stored for the UL evaluator or as a resolution-chain
member also becomes a dashboard row. Measured: on **100% of FNDDS foods**, four folate rows and
five vitamin A rows co-occur — ten dashboard rows for two nutrients, each with its own bar and
its own %RDA, inviting exactly the double-count the design guards against elsewhere.

**Decision.** Add to `nutrients`:

```sql
role TEXT NOT NULL CHECK (role IN ('primary','component','alternate','ul_source'))
```

Only `primary` renders. Folate displays once (DFE); folic acid is `ul_source`; total and food
folate are `component`. Vitamin A displays once (RAE); retinol is `ul_source`; the carotenes are
`component`.

---

## D9 — The `nutrients` dimension is copied into `user.db`

**Defect.** The two drafts disagree: one requires `ATTACH` of the reference DB for the rollup's
`FROM ref.nutrients`, the other forbids cross-file joins in hot queries. Both cannot hold, and
without the dimension table the rollup has nothing to join to, so every tracked nutrient vanishes
on an empty day.

**Decision.** Copy `nutrients` (a few dozen small rows) into `user.db` at migration time, stamped
with `meta.dataset_version`. Hot queries touch only `user.db`. The reference database stays
independently replaceable; the cost is one refresh step on a dataset version bump.

---

## D10 — Rollup and trend queries need a spine

Both must return a row for **every tracked nutrient**, and the trend must return a row for
**every day in range**, including days with no entries. The draft's rollup used
`FROM nutrients CROSS JOIN day`, which yields zero rows when the day CTE is empty — making every
nutrient disappear precisely when the user has logged nothing. The trend inherits the same bug
plus a missing date spine, so unlogged days produce no row and a client index-aligning the series
draws values on the wrong dates.

**Decision.** Both queries start from the dimension(s) and LEFT JOIN the facts inward:
`nutrients` for the day rollup, and `nutrients CROSS JOIN date_series(:from, :to)` for trends,
with a recursive CTE generating the date spine. Days with no data yield explicit NULLs, which the
chart renders as gaps — never as zeros.

---

## D11 — FNDDS nutrient ids must be translated

FNDDS `food_nutrient.nutrient_id` holds legacy `nutrient_nbr` values, not FDC ids: **65 of 65
match `nutrient_nbr`, 0 of 65 match `id`**. The ranges do not overlap, so a naive join silently
discards all 353,015 FNDDS rows. Translate through `nutrient_nbr` and assert non-zero join
cardinality. See `data-findings.md` for the mapping table and the genuine FNDDS gaps.

---

## D12 — A dose is a different scaling law from a mass, not a food with a small weight

*(Added with supplement logging.)*

**Problem.** `aggregate::sum` scaled every contribution by `grams / 100` and computed coverage as
`mass_covered / mass_total`. A supplement breaks both halves. A 1.2 g multivitamin can carry 100%
of the Daily Value for twenty micronutrients, so:

- **Per-100 g is meaningless for it.** 1,000 mg of calcium in a 1.2 g tablet is 83,333 mg/100 g of
  nothing. The arithmetic would come out right if the tablet were logged at its own weight, but
  the stored number would no longer denote anything real, and a user correcting the weight would
  silently rescale the dose.
- **Mass-weighted coverage is meaningless for it.** A tablet's mass is not the basis of its
  content, so whatever it contributed to the denominator would move the D7 0.8 threshold by an
  amount with no interpretation.

**Decision.** `Contribution` is an enum over the two **scaling laws**, not over product categories:

```rust
pub enum Contribution {
    Food { value: NutrientValue, grams: f64 },   // per 100 g, scales with mass
    Dose { value: NutrientValue, units: f64 },   // per label serving, scales with count
}
```

The variant follows how the *source states its amounts*, not what kind of thing it is: a greens
powder with a weighed serving is a `Food`, because its figures really are per a mass and its
coverage really is mass-based. A capsule of the same powder is a `Dose`.

Consequences, each load-bearing:

- **`DailyTotal::coverage` becomes `Option<f64>`.** `None` means nothing with a mass was logged.
  `0.0` would render as "nothing is known" on a day whose amounts are known exactly — the
  unknown-rendered-as-zero failure of D2, one level up.
- **Mass coverage and dose coverage are reported separately and both required**
  (`is_confident`). Grams and pill counts are incommensurable; a single blended fraction would
  need an invented exchange rate between them, which is the move `targets::for_nutrient` refuses
  when it returns `None` rather than a default.
- **`DailyTotal::from_supplements` carries the supplemental subtotal**, as
  `Option<SupplementSubtotal>`. `None` means no dose was logged, which is distinct from a dose of
  zero. This is what makes four of D5's upper limits evaluable at all — see D13.
- **`log_entries.grams` is NULL for exactly one kind of row.** A supplement is counted, not
  weighed. Because SQLite treats a CHECK evaluating to NULL as *passing*, the positivity rule had
  to be restated explicitly (`grams IS NULL OR grams > 0`) alongside a presence rule; leaving
  `grams REAL CHECK (grams > 0)` would have silently stopped enforcing positivity for food too.
- **A supplement-only day is not a day of food.** `RangeView::days_logged` counts days with at
  least one food entry, and days holding only a vitamin are counted separately. Dividing a
  period's nutrient totals by a day nothing was eaten on understates intake in exactly the way
  that divisor exists to prevent.

---

## D13 — What a supplement panel's SILENCE is worth depends on the regime, and only the user can assert a zero

**Problem.** A supplement lists about twenty nutrients and this app displays forty-seven. Treating
every unlisted nutrient as `Absent` means one bottle makes a well-measured day read as uncertain
— logging more information makes the display worse, punishing exactly the behaviour the feature
exists to encourage. Treating them all as `AssumedZero` is the opposite error and is not
supportable.

**Measured against the regulations.**

- **21 CFR 101.36(b)(2)(i)** makes fifteen nutrients mandatory on a US Supplement Facts panel —
  calories, total fat, saturated fat, trans fat, cholesterol, sodium, total carbohydrate, fibre,
  total sugars, added sugars, protein, vitamin D, calcium, iron, potassium. They "shall be
  declared when they are present ... in amounts that exceed the amount that can be declared as
  zero", and any that are absent or below that threshold "shall not be declared". Declaration
  above the threshold is compulsory and below it is *forbidden*, so omitting one is a two-sided,
  regulated assertion with a known ceiling.
- **21 CFR 101.36(b)(2)(ii)** makes every other vitamin and mineral voluntary: declared only when
  added for supplementation or when a claim is made. A nutrient present from an undeclared route —
  a botanical extract, an algae or yeast base, an oil carrier — need not be declared at any
  amount.
- **FSSAI** (HSN Regulations 2016 reg. 6(3)(iii); Labelling and Display Regulations 2020 reg.
  5(3)(b)) has **no** mandatory micronutrient list and **no** declarable-zero threshold. An Indian
  panel's silence bounds nothing at all.

**Decision.** `supplement::omission(nutrient_id, regime, complete)`:

| case | value | covered? |
|---|---|---|
| user asserts the panel lists everything | `AssumedZero` | yes |
| US panel, one of the fifteen omitted | `LabelZero { upper }` from `label::rounding_ceiling` | yes |
| US panel, any other nutrient omitted | `Absent` | no |
| any non-US panel, anything omitted | `Absent` | no |

`LabelZero` rather than `AssumedZero` for the mandatory fifteen: the regulation asserts "below the
threshold", which is the interval `[0, ceiling]` and not the point 0. The ceilings are the ones
`label.rs` already derives from 21 CFR 101.9(c), so there is no second table to drift.

The `panel_complete` flag is stored as **the user's claim and shown back to them as one**. No
regulation supports it; the person holding the bottle can.

**Consequence for D5.** Logging supplements makes the supplemental-form upper limits evaluable for
the first time — the limit was never the unknown, the *supplemental fraction of intake* was, and a
logged dose observes it directly off a printed label. Magnesium (350 mg, supplemental only) and
added niacin (1245, which D5 measured as having **zero rows in all three bundled datasets**) go
from structurally unevaluable to evaluable. `from_supplements` is that numerator. Two cautions
that must survive into any UI built on it: a *breach* is sound but a *pass* is not (under-logging
can only make the truth larger, so the wording is "within limits for the supplements you logged"),
and vitamin A stays unevaluable whenever the panel does not name the chemical form.

---

## D14 — IU converts only when the compound is named; the refusal is stored, not the guess

**Confirmed against** FDA, *Converting Units of Measure for Folate, Niacin, and Vitamins A, D and
E on the Nutrition and Supplement Facts Labels* (Aug 2019), and 21 CFR 101.9(c)(8)(iv). The three
factors D6 already recorded are correct: retinol 0.3, supplemental beta-carotene 0.3, dietary
beta-carotene 0.05 µg RAE per IU. FDA states the principle outright — "There is no direct
conversion factor from the vitamin A declared on labels in IU to mcg RAE."

| nutrient | from | form | factor |
|---|---|---|---|
| Vitamin D (1114) | IU | D2, D3 or unstated | 0.025 µg — **the one form-independent case** |
| Vitamin A (1106) | IU | retinol / retinyl ester | 0.3 µg RAE |
| Vitamin A (1106) | IU | beta-carotene, dietary source | 0.05 µg RAE |
| Vitamin E (1109) | IU | natural, d-alpha (incl. esters) | 0.67 mg |
| Vitamin E (1109) | IU | synthetic, dl-alpha (incl. esters) | 0.45 mg |
| Folate (1190) | µg folic acid | — | ×1.7 µg DFE |
| Minerals | mg | any salt | **×1** — 101.36(b)(3)(ii) declares the element, never the salt |

**Decision.** Where the factor depends on the compound and the pack does not name it, `convert`
**refuses** and the row is stored with `kind = 'not_converted'`, keeping the printed figure, its
unit and a sentence saying why. It reaches the day as unknown and unbounded.

Dropping the row instead would lose the transcription and make the pack look silent about a
nutrient it actually declares. Guessing would be worse: the single letter between "d-alpha" and
"dl-alpha" is a 1.49× difference, and attributing an unspecified vitamin A to retinol would fire
the false toxicity warning D5 exists to prevent.

Three traps recorded so they are not re-introduced:

- **Never apply a salt fraction to a mineral line.** Applying the 60.3% MgO fraction to an
  already-elemental 200 mg figure understates the dose by 40%. Where an Indian label names only
  the compound ("Magnesium Oxide 400 mg") that is a source weight, not a nutrient line — treat the
  elemental amount as unknown rather than deriving it.
- **Never apply an ester correction on top of the vitamin E IU factors.** FDA folds acetate and
  succinate into 0.67 / 0.45 already; a further molecular-weight correction double-counts.
- **Never back-compute folic acid from a DFE figure by dividing by 1.7.** The parenthetical
  folic-acid amount is mandatory when folic acid is added, so its *absence* is informative — it
  means the folate is L-5-methylfolate or food folate. Dividing would fabricate a folic-acid dose
  and fire a false upper-limit warning.

---

## D15 — Cuisine is free text; origin is a closed set; neither is ever inferred from a name

*(Product decision. The user asked to see "made at home, ordered from outside, indian, chinese and
other cuisine type" on the calendar, with a frequency chart for the period.)*

**Origin** is a closed enum — `home`, `ordered_in`, `eaten_out`, `packaged` — because "who cooked
it and where" has few stable answers. `ordered_in` and `eaten_out` stay separate in the data and
are only collapsed for display: they differ in portion control and in whether leftovers exist.

**Cuisine is free text**, stored alongside `cuisine_key = folded(cuisine)` so that "South Indian",
"south indian" and "SOUTH  Indian" are one bar rather than three. A fixed `{Indian, Chinese,
Other}` list forces a wrong answer on the dishes this user eats most:

- **Indo-Chinese** — gobi manchurian, chilli paneer, hakka noodles — is not Chinese food and is not
  what "Indian" means to the person eating it. A fixed list forces a choice between two answers
  that are both false, weekly.
- **One "Indian" bar covering four fifths of every period is a constant, not a chart.** The signal
  worth seeing is inside it: a month reading "26 Indian" hides that 22 were rice-heavy South
  Indian and 4 wheat-heavy North Indian.
- Hybrid dishes (pav bhaji, bread omelette) and restaurant-diaspora dishes have no correct fixed
  label at all.

This is the same reasoning `custom_foods` already embodies: a fixed reference list forces a wrong
answer for the thing in your hand. Starter suggestions exist in the picker for cold start and
**are never written anywhere until chosen**, so they cannot appear in a chart as a cuisine the
user never ate.

**Both tags are NULL until the user answers**, and NULL is never filled in. A typed "Other" is a
positive claim; not recorded is the absence of one — the same distinction as `AssumedZero` versus
`Absent`, and the chart shows the untagged group rather than hiding it.

**Nothing infers a cuisine from a name.** Specifically forbidden as oracles: the dish description,
the `food_aliases` table (an alias says "this USDA row is what 'urad dal' means", not "anything
containing urad dal is Indian"), FNDDS food categories, and `source_kind = 'custom'` implying
`packaged`. Pre-fill comes only from **the user's own most recent non-NULL answer for that exact
food**, recalled per dimension, and is shown as a recalled value to confirm rather than written
silently. A recipe may carry a default from its builder — the user's own statement about their own
construct — and reference foods get no default at all.

Tags live on the **log entry**, not on the food: a lunch of home-made dal and an ordered naan is
two entries, and the same recipe is made at home on Monday and ordered on Wednesday.

---

## D16 — Two reference systems, one resolution order, and the basis travels with the number

*(Added with the profile and settings screens.)*

**Defect.** Every percentage in the app was against the FDA Daily Value, and the energy hero was
against a hard-coded **2,200 kcal** with a progress rail drawn under it. Both are the failure this
app exists to prevent, one level up from `NutrientValue`: a confident number whose denominator
describes nobody. The DV says 18 mg of iron for everyone, against an adult man's RDA of 8 mg; and
2,200 kcal was not derived from anything at all.

**Decision.** [`targets::resolve`] decides every target in one place, in this order. Each step is a
stronger claim about *this* person than the one after it:

1. **What the user set.** Someone given a figure by a clinician has better information than a
   table does.
2. **The DRI for their life-stage group**, from `crates/core/src/dri.rs`, when age and sex place
   them in one.
3. **The FDA Daily Value**, when they do not. The honest fallback for an unknown person: it is what
   the label on the pack means.
4. **Nothing** — no target, no percentage, no bar. Never an invented denominator.

**Every target carries its `Basis`**, and it is rendered. An RDA meets the needs of 97–98% of a
group; an Adequate Intake is used where the evidence could not support an RDA and is usually just
the observed median intake of a healthy population. Falling short of the two supports very
different conclusions, and a bare "62%" cannot tell them apart. `NutrientTotal.daily_value` was
therefore renamed to `target` and gained `target_basis`.

**Limits are deliberately excluded from the DRI path.** Saturated fat, added sugars and cholesterol
have no DRI — the reports say "as low as possible", which is not a number — and sodium's DRI is an
*Adequate Intake of 1,500 mg*, a floor. Taking it would have put a "reach this much sodium" bar on
the dashboard, which is the opposite of the advice. They keep the labelling ceiling (sodium at the
2019 CDRR of 2,300 mg) unless the user sets their own, and a user-set ceiling stays a ceiling.

**Energy is estimated, or it is absent.** `dri::energy_estimate` returns `None` unless sex, age,
height, weight and activity are *all* known — there is no partial answer, because filling in a
missing weight with a guess produces a fiction with a plausible number attached. With no estimate
and no figure of the user's own, the hero reports what was eaten and draws no rail.

**Macronutrients are ranges, not points.** The AMDRs (carbohydrate 45–65%, fat 20–35%, protein
10–35% of energy, wider for young children) are shown as gram ranges at the day's energy figure,
and the dashboard says whether the day landed inside one. Rendering the midpoint of 20–35% as "the
fat target" would invent a precision the evidence does not have.

**Sources, transcribed rather than recalled.** Vitamin, element and macronutrient DRIs from the
NASEM summary tables (NCBI Bookshelf NBK545442, appendix J). Two traps found while transcribing:
the asterisks against adult female folate and against B12 over 50 are **footnote markers, not AI
markers** — both are RDAs, verified against the NIH ODS fact sheets. And two published magnitudes
differ from the ones this app stores: copper is published in µg and stored in mg, fluoride the
other way. Both conversions are applied once, in the table, with the published figure in the
comment, and a test pins them.

**Known limitation, stated rather than fudged.** The DRI for niacin is in mg NE while this app
stores nutrient 1167 as mg of niacin. The Daily Value already carried the same mismatch, and D6
forbids converting between the two bases without knowing the tryptophan contribution, so the figure
is carried across unchanged and flagged in the module rather than silently converted.

**Energy equation.** Mifflin–St Jeor times a conventional activity factor, not the NASEM EER
equations. The 2023 EER tables were not retrievable in full, and an equation this app cannot state
precisely is one it should not be using; Mifflin–St Jeor can be written down, checked, and is
pinned by a test against a worked example. The UI carries both caveats: the equation predicts
resting expenditure to roughly ±10% at best, and the activity factors are round numbers standing in
for something that genuinely varies day to day.

---

## D17 — An exported cell holds a number the entry was frozen with, or it holds nothing

*(Added with the log export.)*

**Defect it prevents.** A day's total for a nutrient is an interval, and the app shows it as one:
`412 mg` where every contributor said something, `≥ 340 mg` where one of them did not. A
spreadsheet cell cannot hold that. Faced with an entry whose added sugars are known for fourteen
ingredients and unknown for the fifteenth, the obvious export writes the fourteen-ingredient
subtotal — a figure that is *smaller than the truth*, in a file that will be summed, averaged and
charted by whatever opens it. That is the same failure `NutrientValue` exists to prevent (D2), one
level up and outside this app's reach.

**Decision.** A cell is written only when the entry's frozen value for that nutrient is exactly
known: `trackit_core::aggregate::sum` over the entry's own components must return an upper bound
equal to its lower bound. Anything else — a trace, a label-rounded zero, a below-LOQ figure, a
missing row, one silent ingredient among many — is a BLANK cell. `parseSpreadsheet` and
`import_log_rows` already read a blank as "not tracked that day" and never as a zero, so a gap
survives the whole round trip as a gap.

A lab that looked and found nothing is a different fact and does export a `0`: `MeasuredZero` and
`AssumedZero` are bounded at both ends, so they *are* numbers. A `0` with no provenance
(`ZeroUnknown`) is not, and exports blank.

**The equality is exact, not approximate.** `sum` accumulates both bounds in one pass over the
same slice, adding the same expression in the same order for every kind whose bounds coincide, so
either they are bitwise equal or the interval is real. An epsilon would let a genuine trace with a
tiny upper bound through as a measurement.

**Nothing is recomputed, and the signature says so.** `export_log` takes the user database and
not the reference database, so there is no path through it that could value an entry against
today's data. An entry with no snapshot at all is counted and left out, and the screen says how
many — freezing it on sight would make reading a file a write to history.

**Figures are rounded once, to three decimals in the nutrient's own unit.** Vitamin D is printed
in micrograms and sodium in milligrams, so that is already finer than any pack this app has read.
Generation one loses sub-milli precision; from generation two the cycle is exact, because
re-exporting an imported file reproduces the same rounded figures. The FILE is the authority.
## D18 — The log is encrypted on Android, and exactly one sealed file may leave the phone

*(Added with the Backup screen. Android only.)*

**Defect, and it was live.** `android:allowBackup` was **unset** in the manifest, which is not the
same as off: it defaults to true. Every file under the app's data directory was therefore eligible
to be uploaded to the user's Google account — and that directory is where `user.db` sat in plain
SQLite, next to `photos/` full of pack photographs. There was a second, quieter fault in the same
default: `db::resolve` copies the 39 MB `usda_core.db` into that directory, Auto Backup carries
25 MB per app, and Android's answer to being over quota is to stop backing the app up and tell
nobody. So the app was probably leaking nothing only because it was probably backing up nothing.

**Decision — the live database.** `user.db` is **SQLCipher-encrypted on Android**, through a
target-scoped `[target.'cfg(target_os = "android")'.dependencies]` block. That block was chosen over
a single plain dependency after measuring: it builds all four ABIs, leaves the macOS build
byte-for-byte plain SQLite (zero openssl and zero sqlcipher symbols), and costs about 3.79 MB on the
one ABI the release workflow ships. `db.rs` needed no change at all, because an **unkeyed** SQLCipher
connection still opens a plaintext file — so the bundled reference database keeps opening, FTS5
included, and only the user's own log ever takes a key.

The honest cost, since a decision record that hides one is worthless: vendored OpenSSL 3.6.3 is now
security-critical C in a build that previously had none, and watching its advisories is a standing
obligation.

**Decision — encryption is opt-in, and cannot be switched on without a recovery passphrase.** This
one rule removes every data-loss path from the design, and it is why the earlier plan's rejection of
SQLCipher does not apply. That plan reasoned that a SQLCipher database keyed from the Android
Keystore is either carried by the backup and then unopenable after a restore, or excluded and
therefore pointless — a false dilemma, because Keystore is not the only key source. Here there are
**two wraps of one data key**: one under an Argon2id key derived from the user's passphrase, which is
what a fresh phone uses, and one under a Keystore AES-GCM key with
`setUserAuthenticationRequired(false)`, which is what makes the daily launch silent. A Keystore key
the operating system throws away therefore costs one passphrase prompt and can never cost history.

`setUserAuthenticationRequired(false)` is the load-bearing line. A key that requires authentication
is exactly the key Android invalidates when a fingerprint is enrolled or a lock screen is removed,
and this key opens the user's log — so requiring authentication would let the OS destroy a year of
meals as a side effect of somebody changing their thumb. The key consequently guards nothing on its
own, deliberately.

**Decision — whether the log is encrypted is asked of the file, not of a flag.** A plaintext SQLite
database begins with `SQLite format 3`; a SQLCipher one begins with ciphertext. `backup::is_plain_sqlite`
reads those sixteen bytes, in the same spirit as every migration arm in `store.rs` asking the
database what shape it is in rather than trusting a version a half-finished upgrade may have written.
A settings file claiming "encrypted" over a plaintext database is precisely what a crash mid-conversion
leaves behind, and trusting it would mean keying a plaintext file and reporting the user's log as
corrupt.

**Decision — the sealed file is self-describing.** The passphrase-wrapped key, the salt and the exact
Argon2id cost parameters used are in the file's own 162-byte header, so no interleaving of a crash on
disk can produce a blob nobody can open, and a build that later lowers the cost for slow phones still
opens a backup sealed today. Bytes 0..38 authenticate the wrap — it stops there because a wrap cannot
authenticate a header containing itself — and bytes 0..162 authenticate the payload. The whole header,
not part of it: a shorter span would leave the sealing date unauthenticated, and the Backup screen
prints that date.

Every field read out of that header is **bounded before anything allocates**. `m_cost` is in KiB and
cannot be authenticated before it is used, because deriving the key is what authentication requires —
so one flipped high bit turns 64 MiB into roughly 2 TiB, and Argon2 would ask for it at the exact
moment somebody is restoring. The decompressed length is bounded too, on bytes actually read rather
than on the length the header claims, because a header figure that sizes an allocation is a gzip bomb
with a polite interface.

**Decision — one directory travels, and it is not the one the key is in.** `android:allowBackup` is
now explicitly `true`, with `dataExtractionRules` (API 31+) and `fullBackupContent` (24–30) that each
contain a single `<include>`. One include is what makes a rules file restrictive: the moment a section
has any, only those paths travel. The sealed file is written to `getFilesDir()/backup/`, which is what
`domain="file"` addresses — and Tauri's `app_data_dir()` is **not** that directory but its parent, so
the key material under `app_data_dir()/keys` is not merely excluded; there is no path a rules file
could name that would reach it.

**Decision — two consents, not one.** Setting a passphrase encrypts the log. Sealing a copy is a
separate button, because making a file eligible to leave the phone is a separate decision, and
collapsing them into one act with the consequence explained in a paragraph above the field is implied
consent. Deleting the sealed file is how the consent is withdrawn; what Google has already taken is
Google's to expire, and the screen says so rather than implying the button reaches into the cloud.

**Decision — the restore path ships with the feature.** Auto Backup delivers the sealed file to a
fresh install and says nothing. First launch notices a sealed copy beside an empty log and offers the
restore, rather than opening an empty log and letting somebody conclude the backup never worked.

**Not done, and stated rather than left to be discovered.** Photographs of packs are neither
encrypted nor carried: `MAX_PHOTO_BYTES` allows 6 MB each, so four labels would exhaust the 25 MB
quota and cost the user the backup of the thing that actually matters — and a pack can be
photographed again where a meal eaten in March cannot be eaten again. Changing the passphrase
re-wraps the same data key rather than rotating it, so a copy already carried elsewhere still opens
with the old passphrase; that is a worse secret than a rotation would give, and a better one than a
rekey that crashes halfway with the new wrap not yet on disk.

---

## D19 — A widget renders strings; nothing crosses to the launcher that this app did not already write down

Two Android home-screen tiles: the aggregate readout and quick add. Both are plain `RemoteViews`
fed by two JSON files of already-formatted strings, and the shape of that arrangement is where
every decision worth recording lives.

**A widget cannot read the log, so it must not try.** An `AppWidgetProvider` is a
`BroadcastReceiver`. It runs in this app's own process — it is not a separate widget process —
but when the system starts that process to deliver an update the app is closed: there is no
Activity, no Tauri runtime, and none of `app.manage(…)` done. Every aggregation this app performs
lives behind `tauri::State`. Booting a Tauri runtime inside a receiver with a ten-second budget is
not a thing to attempt, and once `user.db` is encrypted a background receiver may have no key at
all. So Rust computes and formats, and Kotlin renders. That is D2's rule — a nutrient value is a
tagged union and JavaScript never does arithmetic on one — applied to a second language: a median
belongs in `trackit_core::spread`, and a figure the data does not support arrives as the words
"not recorded", never as a zero somebody's `?? 0` invented.

**Rust writes the file itself, with no bridge of any kind.** The obvious design has Rust call a
Tauri Android plugin to publish the snapshot. It was rejected, and the reason is worth keeping.
Release builds set `panic = "abort"`, and `run_mobile_plugin` ends in wry's `MainPipe::send`, which
panics once the last Activity has been destroyed. Since the publish is scheduled off the calling
thread — a mutating command holds both database mutexes for its whole body — the sequence "log a
dish, then swipe TrackIt out of recents" would abort the process from a thread whose only job was
to redraw a home screen. Writing two files is `std::fs` and needs no JNI, so the panic site simply
does not exist. Telling the launcher to redraw is left to `MainActivity`, which watches the
directory with a `FileObserver` and, being an Activity, knows by definition that it is alive. When
the app is closed nothing needs telling: the system re-sends its own update after a reboot, on
placement and on resize, and the providers read whatever is on disk then.

**The aggregate is the Statistics screen's own arithmetic, not a second copy of it.** `get_range`
was a `#[tauri::command]` taking `State<'_, T>`, and a `State` cannot be constructed outside a
running app — so a widget could only have had a middle day by reimplementing the period rollup,
which is precisely the drift this document exists to prevent. Its body moved into
`range_view(&db::Db, &store::Store, from, to)` and the command became a one-line delegate. The
widget and the screen now cannot disagree about what a middle day was, and there is a test that
says so.

**The refusal is per measure, from that measure's own day count.** Energy is measured on every day
with food on it and water only on days a bottle was logged, so an ordinary month holds
twenty-two days of energy and three of water. Gating the whole tile on one figure would have
printed a water median from three days — a pattern claimed from noise, and one the screen it
transcribes explicitly refuses to print.

**Nothing on either tile fills, ranks or scores.** No bar, no ring, no arc, no percentage, no run
of days, and no word that appraises what it found. The amount is printed with its reference figure
NAMED beside it, and where nothing publishes one — energy is in no DRI table and no Daily Value
table — that line VANISHES rather than being invented. Coverage is stated as coverage of a sample
and anchored to the date the period starts from, which is also what stops a window that never
recomputes from drifting silently: a tile carries the moment it was written, with its year, so a
fortnight-old snapshot reads as a fortnight old rather than as this evening's. The quick-add tile
prints names and nothing else; the frequency that ordered them stays in the database that computed
it, because how many times somebody logged a food is a figure about the person.

**A tap opens the amount step and stops there.** The tile carries which food and nothing more —
there is no weight on it and no way to send one — so nothing is ever logged without a second,
deliberate tap inside the app. Its water button goes to the Foods screen's own water tab rather
than to the bottle library, which is where a jug's full weight is recorded and not where a drink
is.

**The Intent is treated as hostile at three boundaries.** `MainActivity` is
`android:exported="true"` because it carries LAUNCHER, so any installed app can start it with
extras of its choosing. Kotlin checks the route against its own two-entry whitelist and the pick
token against a three-shape grammar before writing anything; Rust checks both again as it reads;
TypeScript checks the route a third time against the router's own table and parses the token
before either reaches `location.hash`. A whitelist on one side of a bridge is not a whitelist, and
a bad token is thrown away WHOLE rather than trimmed into something that looks valid.

**The parked tap is a file, and reading it deletes it.** `launchMode` is `singleTask`, so a warm
relaunch arrives at `onNewIntent` — and neither the generated `WryActivity` nor `TauriActivity`
calls `setIntent`, so without an override every later read of `intent` would replay the previous
tap. `MainActivity` now calls it. That fix opens the opposite hole: `android:configChanges` lists
neither `density` nor `fontScale`, so a font-size change rebuilds the Activity, `onCreate` re-reads
`getIntent()` and would offer the same tap again. Two guards close it — the offer is made only when
there is no saved instance state, and the file is gone the moment Rust reads it.

**The snapshot lives in `no_backup/`.** Android documents `getNoBackupFilesDir()` as never
automatically backed up. `SharedPreferences` would have been the obvious home and is exactly
wrong: it IS swept into Auto Backup by default, which would put a person's figures on a Google
server because their phone was set up with backup on. The files are plaintext and become the
softest target in the app the day the database is encrypted, which is why the aggregate file holds
no food name and neither file holds anything per nutrient or per entry — what is not in them
cannot leak from them.

**`RemoteViews`, not Glance, and no new Gradle dependency at all.** Glance is a 1.21 MiB AAR
carrying 913 generated layouts that `isShrinkResources` cannot prune, plus the Compose runtime and
four DataStore artifacts, and at this project's Kotlin 1.9.25 it forces either a compiler that
stopped shipping in August 2024 or a Kotlin bump inside a Tauri-generated root Gradle file. What it
would buy is nothing: both tiles are static text with a few tap targets. The practical consequence
is the one that matters most here — this feature touches only `AndroidManifest.xml` and
`MainActivity.kt`, both already hand-edited and both tracked, so a future `tauri android init`
cannot silently undo it.

**The serif is a deliberate near-miss.** The app fetches Newsreader from Google's CDN and there is
no font file in the tree, and `RemoteViews` cannot use a downloadable font. The amounts are set in
`serif`, which resolves to Noto Serif — the last item of the same fallback chain the CSS declares.
Committing a TTF and its licence into a hand-maintained Android project for one 20sp figure is a
poor trade; discovering the difference on a home screen would have been worse than choosing it.

---

## D20 — What a household shares, how a conflict is settled, and what a helping publishes

*(Added with the sync transport.)*

**Defect.** The database half of household sync shipped first — `row_version`, the fourteen
change-tracking triggers, `sync_pending`, `sync_control` — and the five commands that would have
used it returned a sentence saying the transport was not built. The kitchen was tracked and
nothing carried it anywhere. Two smaller defects came out with it: `peers` had no address column
at all, so a device was unreachable for good after its DHCP lease turned over; and
`queued_for_peers` compared `peers.applied_through`, which counts the PEER'S feed in the PEER'S
numbering, against our own `row_version.seq` — arithmetic on two unrelated counters, printed on
the Household screen as a backlog.

**Decision.**

**One Noise pattern for both jobs: `Noise_XX_25519_ChaChaPoly_BLAKE2s`.** `KK` was the obvious
choice for a resync, since both static keys are already known and two messages would do, and it
is unbuildable here: snow gives KK pre-message statics for both sides, so `build_responder`
refuses without the remote key — and a device answering an inbound connection does not yet know
who is dialling. Under XX the responder learns the initiator's static during the handshake, and
every entry point asserts it against `peers.static_pk` afterwards and hangs up on a key the
household does not know. Authenticating a connection and authorising it are two steps, and
keeping them apart is what lets the pairing path — where the key is deliberately new — share the
code with the resync path, where it must not be.

**The pairing code is bound to the session twice.** The prologue is a domain string plus the
EXACT bytes of the payload on both sides, so a phone that read a different code fails at the
handshake rather than reaching the digits; and the initiator hard-asserts the responder's static
key against the key printed in the code before any digits are shown. The six digits — SHA256 over
the handshake hash, mod 10^6 — are a second, human line of defence, not the only one. They are
about twenty bits, which is plenty for a comparison a person makes once and worth nothing to
somebody who gets retries, so a live offer serves one connection at a time and derives fresh
digits for each. A refused comparison returns the offer to waiting rather than ending it:
ending it would have made anybody who could reach the announced port a denial of pairing.

**The merge rule, decided identically on every device.** Higher `version` wins; at equal version
the lexicographically greater `device_id` wins. That is what makes the merge CONVERGE rather than
merely stop — two devices that saw the same pair of edits end on the same row without having
talked about which. `updated_at` is deliberately not an input: two household clocks disagree and
`now_iso` is accurate only to the second, so a wall-clock comparison would decide real conflicts
by whose phone runs fast.

**The unit of replication is a parent row and all of its children, and the parent is written in
place.** Never a delete-and-reinsert. `foreign_keys` is ON and `log_entries.recipe_id`,
`cook_id`, `custom_food_id`, `supplement_id` and `bottle_id`, plus `cooks.recipe_id` and
`cook_draws.cook_id`, all reference these parents with NO ACTION — so deleting a recipe you have
cooked from would abort the apply transaction and wedge the sync on one row for good. Making
those keys CASCADE to get around it is forbidden: it would reach back into frozen history, which
is the one thing this app promises never to do. Children are still replaced wholesale, and only
because nothing references them.

**Two field-level exceptions, and they generalise.** A column whose value is a HANDLE INTO ONE
DEVICE is not a fact about the kitchen. `vessels.last_used_at` and `bottles.last_used_at` order
one person's picker; `custom_foods.photo_label`, `custom_foods.photo_ingredients`,
`supplements.photo_panel` and `supplements.photo_ingredients` are filenames in one device's own
photos directory. Both are excluded in BOTH directions — an aggregate arriving without a photo
name must not erase the name already here, or a peer that edits a food and syncs it back would
silently strip the photograph off the device that took it. Shipping photo bytes as a second,
content-addressed channel is deliberately out of scope.

**`applied_through` advances only when the apply transaction commits.** Advancing it on receipt
loses rows to a crash with no way to notice afterwards: the feed is self-compacting, so the row
has already moved under the watermark and will never be sent again. An aggregate whose dependency
has not arrived is parked whole in `sync_pending` and the watermark moves past it anyway — the
row is durably recorded and will be retried — so `SyncOutcome.detail` has to name what is still
held. A green line over a fridge that is missing a pot is the same failure as a nutrient bar
drawn at zero because nobody measured it.

**What a helping publishes, stated plainly.** `cook_draws` is in the shared set, and it carries
the authoring device's entry id, the pot, which device took it, the grams, and the local date and
instant. That is what makes the pot say the same thing in two kitchens. It is never part of
anybody's day: the receiving device has no `log_entries` row for it, no nutrition off it and
nothing about it in any total, and the nutrition arm cannot reach it because it does not join to
that table. The Household screen says both halves rather than leaving the second to be
discovered.

**Not a daemon.** No foreground service, no notification, no wake lock; on Android the sockets die
with the process. That is agreement with Doze and App Standby rather than a shortcut around them
— Doze suspends network access for every app regardless of target API, so a listener that fought
it would be an app running behind your back for no benefit. The consequence is honest and belongs
on screen: a phone can be reached while TrackIt is open on it, and not otherwise.

---

## D21 — On a phone the navigation is a bar, a camera is a route, and the insets come from Kotlin

*D33 replaces the first contract, the bottom bar. The camera and the insets stand.*

**Defect.** The whole of the mobile navigation was one drawer behind a hamburger: eleven
destinations, three interactions to reach any of them, and no standing indication of where you
were. Because the app opens on Trends — an *aside* rather than a tab — the floating add button
was suppressed on exactly the screen every cold start lands on, so a new session had no way to
log food at all without opening the menu. Separately, every capability the camera provides
(barcode, nutrition panel, ingredient list) was reachable only from inside the custom-food
editor, whose own doors were a text link that appeared *after* a search returned results, a
library two levels down that menu, and a desktop-only keyboard shortcut.

**Decision — three contracts, in the order a future change is most likely to break them.**

**1. The bottom bar carries places; the centre button carries the one action.**
`Trends | Today | [ + ] | Days | More`. Add food is not a tab and must not become one: it is
wanted *from* every destination rather than navigated to. `BAR_HIDDEN` names the screens that
are a task rather than a place — they hide the bar and are left by finishing them or by the
system back gesture. Nutrients is not a destination; it is the same day counted differently,
reached by the switch on Today (`DayTabs`), and Today stays lit in the bar while it is showing.

**2. A camera is a hash route, never component state.** `useCameraRoute` in
`src/lib/camera.ts`. Every screen change in this app is a hash change precisely so the Android
back gesture works (D19's sibling concern); a lens held in `useState` is invisible to that, so
the gesture navigates the screen out from under an open camera instead of closing it. On the
editors that was merely jarring, because the screen unmounts and takes the `MediaStream` with
it. On Add food it would be a leak: `Foods` is deliberately kept **mounted** behind its asides
(`hidden`, not unmounted) to preserve an in-progress search, so a backed-out-of lens would go on
holding the camera open, indicator light and all, behind a hidden div. A reload carrying `cam=`
strips it rather than handing back a live lens at depth zero, where the gesture that closes the
sheet would close the app.

**3. Window insets are measured in Kotlin, not read from `env(safe-area-inset-*)`.**
Measured on the emulator: with `enableEdgeToEdge()` set and with and without
`viewport-fit=cover`, all four CSS insets report `0px`. Android WebView maps those values to the
**display cutout** alone and never to the status or navigation bar, so every inset rule in the
stylesheet had been a silent no-op on the platform it mattered on — a bar pinned to the bottom of
the screen lands underneath the navigation pill. `MainActivity.publishInsets` reads the real
`systemBars() | displayCutout()` insets and sets them as `--sys-*`; the `--safe-*` tokens take
`max()` of the two sources, so iOS and a browser keep using `env()` and neither platform needs to
know about the other.

**Consequences that are not optional.**

- **One tap may log a repeat food, because the write is visible before it happens and reversible
  after.** This overturns the stance previously argued in `pickFrequent`'s own comment — that a
  one-tap row would be "a button that writes to somebody's history out of a list they never asked
  to have built". The objection is answered rather than overruled: the weight is printed *on* the
  control, and an Undo stands over the bottom bar for eight seconds (`QuickLog.tsx`). A shortcut
  still carries a weight and never a count, a rank or a streak.
- **A barcode is a search, not a lookup.** There is no product database on the device and nothing
  leaves it, so no control may imply scan-and-it-is-identified. A read fills the search field
  over the user's own transcribed foods and deliberately does not pick anything — an auto-pick
  would be a write the back gesture cannot undo. Where it matches nothing the screen says so
  plainly, including that the digits were looked up nowhere.
- **Every camera surface offers a photo instead.** `scan_barcode` passes the same `decode_photo`
  gate a stored photo does and never cared whether the bytes came from a live frame, so a denied
  permission is not a dead end. The failure panel's standing advice to "pick a photo you already
  have" is now a button (`onPickInstead`) wherever the caller can honour it, and is not printed
  where it cannot.
- **`canStream()` is a function.** As a module-level constant it was evaluated once at import, so
  a WebView that gained `getUserMedia` after the bundle loaded hid every camera control until a
  reload.

---

## D22 — An ingredient is weighed once, raw; the cooked side of the arithmetic is one weighing of one pot

Every line of a recipe and of a cook used to carry **two** weights, `raw_g` and `cooked_g`, and
`cooked_g` was the one the nutrition arithmetic read: a portion was `grams / yield_g` of the
dish, and that fraction of each line's cooked weight, valued against the reference food's per-100 g
composition.

That asked for a number nobody can produce. Ingredients go on a kitchen scale one at a time
*before* they are cooked. Once they are cooked they are one mixed dish — there is no way to lift
the rajma back out of a finished curry and weigh it apart from the onions and the water it took
up. So the second figure was always going to be typed rather than measured, and a typed figure was
driving every calorie in the app. The evidence is in the only recipe the app had ever been used to
write: both weights were 100 g, the same number entered twice, because the second box had no
answer.

**Decision. A recipe ingredient and a cook ingredient carry exactly one weight, `raw_g`, and it is
what the ingredient weighed before it went in. The raw-to-cooked change is derived, not
collected.**

The derivation is a mass balance, and it is the rule `indian-foods-plan.md` §3.2 already
mandated while the shipped code did the opposite. **Nutrient mass is conserved through cooking;
concentration is not.** 300 g of dry rajma carries the same protein whether it is still dry or has
swollen to 900 g in a pot — what changed is the mass that protein is now dissolved in. So:

- an ingredient's whole contribution is `raw_g` against the **raw** food's composition;
- a portion is `grams / yield_g` of the dish, and that same fraction of every ingredient's raw
  weight;
- `yield_g` is the one cooked measurement in the model.

This also keeps the app's totals directly comparable to ICMR-NIN's diet charts, which are raw
throughout — Annexure II of *Dietary Guidelines for Indians* (2024) is headed "Raw food item
measures" with a column titled "Raw weight (g)".

**Where the one cooked weight comes from, in order.**

1. **What the pot weighed** (`cooks.weighed_yield_g`), a reading off a scale with the vessel tared.
   A measurement always wins.
2. **What the recipe says the dish comes out at** (`recipes.yield_g`), times the batch scale,
   frozen onto the pot as `cooks.expected_yield_g` when the pot is opened. Frozen rather than read
   back through `recipe_id` for the same reason `planned_g` is: rewriting the recipe next month
   must not silently re-portion food already in the fridge.

**The summed ingredient weights are not a candidate and never appear as one.** They are raw. A pot
of rajma weighs roughly three times its dry beans, so dividing a katori by them would read it as
though it were still dry — the threefold overstatement this app exists to avoid, reintroduced at
the last step.

**Why `recipes.yield_g` is asked for rather than estimated.** A yield factor could be derived —
`indian-foods-plan.md` §3.3 works two of them out, and they disagree by up to 22 %, which is why
it recommends storing an interval. Applying one here would put a manufactured number under every
figure in the app in exchange for saving the user a single weighing they already do every time
they cook. One number per *dish* is a fair trade for one number per *ingredient per dish*; one
fabricated number is not. The builder offers "same as what goes in" as a one-tap for dishes that
neither absorb water nor cook down — a chutney, a raita, a salad — and otherwise asks.

**Consequences.**

- **Schema v16.** `recipe_ingredients.cooked_g` and `cook_ingredients.cooked_g` are dropped;
  `cooks.expected_yield_g` is added, NOT NULL. The migration fills it from each pot's own summed
  cooked weights, which is exactly what the old fallback divisor computed, so **no existing pot
  changes what its portions divide by**. `recipes.yield_g` is not touched: it already held the
  cooked batch weight and already meant what it now means.
- The two halves of the migration are guarded independently, on `cooks.expected_yield_g` and on
  each ingredient table's `cooked_g`. `SCHEMA` runs before `migrate` and creates *missing* tables
  in their current shape, so a database can arrive with a new `cooks` and an old
  `recipe_ingredients`; one guard over both would have failed on the duplicate column.
- **Nothing already logged moves.** An entry's nutrition was frozen when it was written and no
  read path reaches back through these tables (D17 and the immutability rule stand unchanged).
- Future portions of an *existing* pot are valued on `raw_g` where they were valued on `cooked_g`.
  Where the user picked a raw reference food this is a correction; where they picked a cooked one
  and entered the same number twice it changes nothing.
- The cook sheet's per-line dial now moves the raw weight, and the ratio bookkeeping it carried —
  a `ratios` ref held outside React state precisely because a line dialled to zero lost both
  weights — is gone rather than ported.
- **Picking the raw form of an ingredient now matters.** "Beans, kidney, red, mature seeds, raw"
  and "…, cooked, boiled" differ about threefold per 100 g, and a raw weight against a cooked
  food's composition understates by the same factor the old model overstated. The builder says
  the weight is raw at the column, the field's label and the note under the yield; detecting the
  state of a reference food from its description is left undone rather than guessed at.

---

## D23 — An ingredient may be one of your own foods, and the food named by a search outranks the dish that contains it

A recipe line could only ever be a reference food. `recipe_ingredients.fdc_id` was an INTEGER and
nothing else, the ingredient search filtered the user's own foods out (`h.kind === "reference"`),
and a footnote told them so: *"N of your own foods matched and are not listed here."*

That is backwards, and the user said why: *"I search for tofu, I see a lot of options… I get my
tofu from Costco, the extra firm one. None of these actually match to it. So this only causes more
confusion."*

They are right about the data. USDA has **42 rows matching "tofu"**. Eight are one American brand
(Vitasoy Nasoya), four more another (MORI-NU), several are not tofu at all — *Mayonnaise, made
with tofu*; *Soup, miso or tofu*; *Beef, tofu, and vegetables including carrots, broccoli…* — and
none of them is the block sold at Costco. Forcing a choice among them makes somebody who has
already transcribed their own pack pick a stranger's brand instead, and then carry that guess
through every dish built on it.

**Decision one: an ingredient is a reference food, one of the user's own foods, or neither.**

`recipe_ingredients` and `cook_ingredients` each gain `custom_food_id TEXT REFERENCES
custom_foods(id)` beside `fdc_id`, with `CHECK (fdc_id IS NULL OR custom_food_id IS NULL)`.
Neither set remains legal and still means a line with no composition data, which contributes
nothing and keeps its mass in the day's coverage denominator.

Two sibling columns rather than a polymorphic `kind` + `id` pair, because `fdc_id` is an INTEGER
with an index behind it and a custom id is a TEXT uuid: one column could hold either only by
giving up both. The CHECK is what makes "one or the other" unrepresentable rather than merely
discouraged.

Nothing about the arithmetic changes shape. A custom food already resolves to a **per-100 g**
panel through `resolve_panel`, which is what the directly-logged path has always used, so an
ingredient line valued at `raw_g × panel / 100` is the same sum a reference line does. The
provenance travels with it: a breakdown row reads *"Costco extra-firm tofu — 14 of 34 values off
the pack, 9 borrowed from 'Tofu, raw, firm', 11 unmeasured"*, because a dish assembled out of
packs is mostly gaps and a row that did not say so would look as solid as a lab measurement.

**Decision two: a food NAMED by the query comes before a dish that merely contains it.**

`db::search`'s second pass ordered by `bm25(foods_fts), length(description)`. bm25 cannot separate
*Tofu, firm, prepared with calcium sulfate* from *Soup, miso or tofu* — each mentions the word
once — and the short ones then win on length, which is how *Tofu yogurt* outranked plain tofu. USDA
writes descriptions as the food first and the preparation after, so a description **starting with**
what was typed is the generic entry for that food. The order becomes
`(lower(description) LIKE query || '%') DESC, bm25, length`.

The same rule pushes the eight Vitasoy rows below plain "Tofu", which is right for anyone who does
not shop that brand — and anyone who does can still type it.

**Consequences.**

- **Schema v17**, both ingredient tables rebuilt (not ALTERed: SQLite cannot add a CHECK in place,
  and `ADD COLUMN` would leave nothing stopping a row from setting both). Every existing line is a
  reference food and stays one, with the new column NULL.
- **A household sync can now carry a dish that depends on a food.** `missing_dependency` gained a
  child-row check: a `recipes` or `cooks` aggregate whose lines name a `custom_food_id` this device
  does not have is **held whole** until the food arrives, exactly as a pot is held for its recipe.
  Without it the child INSERT fails its foreign key, aborts the apply batch, and sticks that peer's
  sync permanently — the unrecoverable failure `replace_aggregate` documents at length.
- `save_recipe` and `save_cook` reject a line naming both **and say which line**, so a constraint
  violation reaches the user as a sentence.
- The ingredient search no longer filters and no longer apologises. Own foods are marked "yours",
  and the builder says where to add one.

## D24 — The date strip reaches twelve weeks, sits today in the middle of its week, and marks exactly what it draws

*D33 removes the marks under the dates. The strip's reach and its centring stand.*

Today's date row has been rebuilt twice, and the second version shipped with a hole in it that took
five days of real use to find. The user, on the fifth day after installing:

> *"So the top row of dates, cannot move? It has been 5 days since the app is installed, I am not
> able to scroll to the next week of dates in the android app."*

The first version was `‹ Thursday 11 September ›` — two bare chevrons in icon buttons, the left one
sitting in the corner Back lives in, in a screen's title row, pointing the way Back points. Every
reader took it for a way out of the screen, and reaching Monday took four presses with the date
changing under you each time.

The second replaced it with seven fixed dates ending on today. That fixed both faults and
introduced a third: there was no way at all past the left edge. A fortnight ago was unreachable
from a screen showing dates, and the only route to it was the Days calendar — for a day that is
four cells off the side of the screen.

**Decision one: the strip scrolls, a week per swipe, twelve weeks back.**

The seven dates stay. The rail behind them grows to `STRIP_WEEKS × 7` days and the row becomes a
horizontal scroller with `scroll-snap-type: x mandatory` and `scroll-snap-stop: always` — so one
swipe is one week and a fling cannot cross a month onto dates nobody was aiming for. The gesture is
the one the user had already tried.

Twelve weeks is a reach, not a page size, and it is where a seven-day window stops being the right
instrument. Beyond a quarter the Days calendar is better at the job: it draws a month at a time with
the month named, and sixteen swipes through a window of seven unlabelled numbers is not navigation.

**The strip's contents do not move when you pick a day.** Only the selection moves. The previous
version re-anchored its seven days on the chosen date once that date was more than a week old,
which is survivable for a fixed row and impossible for a scroller: you would scroll back to August,
tap the 14th, and have the whole rail jump out from under your thumb. The one case that still
re-anchors is a day picked out of the Days calendar that twelve weeks does not reach — that day
ends the strip, so the day being read is on screen, and the daybar's own Today button is the way
back.

**The anchor day sits in the middle of its week, not at the end of it.** The rail runs to
`anchor + 3`, so today is the fourth of the last seven.

This is a correction. The rail first ended ON today, on the reasoning that the future holds nothing
to log and drawing it would be drawing dead cells. The user asked why:

> *"Why is the latest date current date? It will be aesthetic to show current date in the center …
> that way, there would not be a need to scroll."*

The original reasoning was too narrow. It asked only whether a cell could be pressed, and the row is
not only a set of buttons — it is **where you are in the week**. A rail that stops at today can show
only what is behind you: on a Thursday it says nothing about the weekend ahead, and on any day it
puts the one cell pressed most often into the worst place on the screen, hard against the edge and
against the scroll boundary. Centring also answers "why can't I scroll the other way" by removing
the question.

**The days ahead stay unpressable**, because a day that has not happened has nothing to record. They
are dimmed rather than omitted, which is the honest shape: they are days, they are simply not yet.

**None of this is a plan or a target.** There is no cell to fill, no run to keep, and an empty
Thursday ahead is drawn exactly like an empty Thursday behind. The strip gained a tense, not a
scoreboard.

**Decision two: `logged_dates` is bounded by a date, because the strip is.**

The marks under the dates say a day exists in the record. That read used to be
`SELECT DISTINCT logged_on … ORDER BY logged_on DESC LIMIT 60`, which answers a different question
from the one the caller asks: *the sixty most recent days somebody logged*. For a person who logs
every other day that is four months of calendar; for somebody logging twice a day it is sixty days;
and the caller cannot tell which it was given. A strip reaching further than the limit prints an
unmarked day that in fact holds food, and a missing mark reads as "you logged nothing" — the same
class of falsehood as a nutrient rendered as `0` (D7).

So `logged_dates(since)` takes the first day the caller is going to **draw**, and `stripDays` in
`Today.tsx` is the single definition of that span — the strip and the read call it once between
them. Two constants agreeing would have been a comment; one function is a property.

**A mark is still not a score.** The dot has one state and one colour. It says the record holds
something on that day and never how the day went, and nothing about this row fills toward anything.

**Consequences.**

- `.week` is a flex scroller and each week is a `.week__page` at `flex-basis: 100%` with
  `box-sizing: border-box`. There is deliberately **no gap between pages**: the scroll arithmetic is
  `scrollLeft = page × clientWidth`, which is only true while a page is exactly the container's
  width, so the half-gap each page needs at its own edges comes out of its padding.
- `overscroll-behavior-x: contain`, because an over-scroll at the left edge of a horizontal
  scroller is how a WebView starts a history navigation — and on an edge-to-edge Android window
  (D21) the left edge is also where the system back gesture lives.
- The week is put on screen in a `useLayoutEffect`, not a `useEffect`. On mount the rail is at its
  oldest week and the right position is its newest; after paint that is a visible jump from twelve
  weeks ago to today.
- A caption above the strip names the month the **visible** week sits in, which is a different
  question from which day is selected the moment the row can move. Seven bare numbers are ambiguous
  as soon as they are not this week's, and the year is printed only when it is not this one —
  "January" beside a December day is worse than useless, and `2026` beside every week for nine
  months of the year is noise.

## D25 — A day may carry a note, and the note is not nutrition

Everything on the Today screen is arithmetic, and the arithmetic cannot hold the reasons. That the
sambar could not be weighed because it was somebody else's pot. That a day was a fast. That the
figures look odd because of a flight. The user asked for somewhere to put them:

> *"Also when logging for today, Put a note section so that I can manually type in some notes which
> I feel is relevant."*

**Decision: one free-text note per day, in a table of its own, that no read path values.**

`day_notes` is keyed by the date and nothing else — a day has one note, so the date as primary key
turns "the note for the 14th" into a lookup rather than a choice between rows, and makes a second
note for one day unrepresentable rather than merely unexpected.

**Nothing reads it as food.** Not `collect_day`, not `trackit_core::aggregate`, not `export_log`. A
note cannot move a figure, and that is the property that makes it safe to write freely in — which
is the whole reason to have it. `set_day_note` is the only command in the app that performs a write
and then deliberately does **not** call `after_write`: no number changed, so no widget and no
screen needs refreshing. It is asserted in a test rather than left to the fact that nobody joined
the table.

**A note is not a logged day either.** `logged_dates` still reports days that hold food, so a day
with a note and nothing eaten stays blank on the strip and blank in the calendar, and stays out of
every period average's divisor. "You wrote something down" and "you ate something" are different
facts and the app already has a rule about conflating those (D15).

**Not frozen history.** `entry_snapshots` exists because a logged entry records something already
eaten and its nutrition must not move afterwards. A note is the opposite: rewriting what you said
about Tuesday changes no figure Tuesday recorded, so this is an upsert and not an append, and
editing is the point rather than a hazard. `created_at` survives an edit, because when a thing was
first written down is the one fact about a note a later edit cannot recover.

**One person's.** Deliberately absent from `row_version`, like `log_entries` and `profile`, so it
never reaches a household peer (D20). What somebody wrote about their own day is not a shared fact
about the kitchen.

**A blank note is a cleared note, not an error.** `CHECK (TRIM(body) <> '')` makes an empty row
impossible, so "this day has a note" is an `EXISTS` and never a string test — and `set_day_note`
trims before it writes and deletes the row when nothing is left. Typing a space and losing focus is
an ordinary thing to do on a phone, and the table can only answer with a constraint code.

**Consequences.**

- **Schema v18.** No migration arm, and the absence is the whole story: `day_notes` is a new table
  that nothing references and that references nothing, so `CREATE TABLE IF NOT EXISTS` in `SCHEMA`
  is the entire migration. The version is bumped anyway, because `SCHEMA_VERSION` is what says
  which shape a build expects and a database stamped 17 must not read as agreeing with a build that
  needs the table.
- The field saves itself — on a pause and on losing focus — because a note nobody pressed a button
  for has to survive the thumb that reaches for the bottom bar. The last write happens from an
  effect cleanup, and the date travels with the text: a note typed on Tuesday must not land on
  Wednesday because the user tapped Wednesday first.
- `MAX_NOTE_CHARS` bounds the command, in the spirit of `export::MAX_EXPORT_BYTES`: `body` arrives
  from the webview and a size assertion belongs on the writing side.
- The card sits **last** on the phone — a footnote to the day, not a headline — and **outside** the
  empty-day branch, because a day with nothing logged is exactly when the arithmetic has least to
  offer and there is most worth saying.
- **A note does not leave in an export.** The exported sheet is a closed contract: `export_log`
  decides every number and `exportSheet.ts` decides every column, out of one `LABEL_NUTRIENTS`
  list, and a file this app writes is a file this app can read back. Free text has no column there
  and inventing one would put a round-trip property at risk for a field the importer would have to
  learn. Noted here as a known gap rather than settled.

## D26 — What a person did, beside what they ate, counted by the week, its energy a rough figure that never reaches the day's total

The user asked to add fitness tracking to the same app, and said what it should cover: activities —
walks, runs, yoga, sport — and gym sets and reps, typed in by hand. No watch writes anything for
them, so nothing is read from Health Connect.

**Decision: two shapes of record in tables of their own, read by the week, and kept out of every
energy figure.**

A walk, a swim or a class is a length and an effort, written once. A strength session is its sets,
each written the moment it is entered: `activities` holds the session, `activity_sets` its sets,
`exercises` the lifts they are of. None of it is in `log_entries` — nothing about it is nutrition,
and there is no meal, no grams and no snapshot to keep.

**No activity row ever reaches the day's energy line.** "Eat back what you burned" is the figure
most fitness apps lead with, and it is the one that turns a day into a budget. The profile's
activity factor (D16) already counts habitual exercise once, so subtracting a session's estimate
would count it twice. What Trends does instead is print what About you says about activity beside
what the log shows — "lightly active, 1–3 days a week" beside "a typical week had activity on 4
days" — so the person can keep the estimate fed with the right number. That comparison is a
sentence with no verdict in it.

**A rough energy figure per day, shown apart from that line.** At first there was none at all. The
user asked whether exercise burns calories and whether that can be estimated, and then asked for "a
rough daily view". So the day's Activity card on Today now gives each session "about 90 kcal", and
its foot gives the day's sum. The foot also says what the figure is: above resting, from your weight
and published averages, out by about a third either way, and not taken off what you ate.
- **The method** takes the MET for the kind and the talk-test effort, less one MET for resting, and
  multiplies it by weight and by hours (`src/lib/activityEnergy.ts`).
  - The METs are from the 2024 Adult Compendium of Physical Activities: one entry for each kind and
    effort, each with its 2024 code. Values the Compendium marks as estimated are flagged.
  - Counting only the energy above resting is the Institute of Medicine's (METs − 1). It keeps the
    figure from counting resting hours that the day's estimate already counts.
  - Where the Compendium has no entry, the nearest general one is used and the code says so. Kathak
    has no measured figure, so a dance session is counted as dance of its effort, not as Kathak.
    The foot says "published averages for activities like these" rather than claiming a measurement.
  - The error is "give or take about a third". Measured METs differ between people by about 12% at a
    set walking or running pace and 20–28% in sports (Kozey et al. 2010), and effort here is
    self-rated.
  - The Adult Compendium covers ages 19–59. Older adults have a Compendium of their own, which is not
    applied yet.
- **It is rounded** to the nearest 10 kcal and said as "about", in the same plain type as the
  minutes. It is never a headline and never a serif figure.
- **No weight in About you means no figure**, rather than a made-up one from an average body.
- **A strength session logged without a time** is counted at 2 minutes a set, and the foot says so.
  That is half a minute of lifting and the low end of the ACSM's rest guidance, so it understates a
  session rather than inflating it.
- **Not done:** a weekly energy figure on Trends, and any arithmetic that sets it against food.

**Effort is the talk test**: Easy (could sing), Moderate (could talk, not sing), Hard (only a few
words). Nobody typing a walk in afterwards knows their heart rate; everybody knows whether they
could talk. Stored under the WHO's own words — `light`, `moderate`, `vigorous` — so the reference
line can cite the guideline without translation.

**The reference is the WHO 2020 adult guideline, printed as a reference.** 150–300 minutes a week
of moderate activity, a vigorous minute counting as two; muscle-strengthening on 2 or more days.
Light minutes are in "time active" but not in the WHO line, because the guideline does not count
them. Strength minutes are never aerobic minutes however hard the session was, because the
guideline counts strength in days and folding a heavy squat into aerobic minutes answers a
question it does not ask. The lines are hidden when the profile says the person is under 18,
whose guideline is a different one.

**Counted by the week, and only once tracking has started.** Activity happens on some days and not
others, so a day is the wrong unit: a walk on Monday and none on Tuesday is a week with a walk in
it, not a bad Tuesday. Weeks are rolling, ending on the period's last day, so the most recent week
is always whole. And a week before the first activity ever logged means "not yet recorded", not
"did nothing" — a person who started on Thursday did not have three empty weeks before it — so
those weeks are dropped, and the one tracking began in reports how many of its days it covers. A
quiet week after that is a real zero. The typical week is the middle of the whole weeks, taken
for each figure separately.

**A lift is summarised by what was actually lifted.** Each session's heaviest set (more reps
breaking a tie) is that session's top set. "Usually" is the middle top set — with an even count the
lower of the two middle ones, so it is always a set someone put on the bar, never an average of 55
and 60 that nobody lifted. It needs three sessions. "Heaviest" is printed as a description, never
as a record: there is no personal best, no badge, and no tonnage figure, which is one number that
only ever wants to grow.

**Consequences.**

- **Schema v19.** No migration arm, for D25's reason: three new tables that reference only each
  other. A test opens a database stamped 18 and checks it comes up at 19 with its notes and profile
  where they were.
- **Sets are written through.** The session row is made by its first set; removing its last set
  removes a session with no length. A phone that kills the app between sets loses nothing, and
  "Done" saves nothing because nothing is left to save.
- **History keeps its names.** A set stores the lift's name as it was when written, so renaming
  "Squat" to "Back squat" later does not rename what was lifted in March. A session edited after its
  own day is stamped `corrected_at`, the rule `entry_snapshots.basis` keeps for food: a past that
  changed says when it was changed.
- **The user's own lifts rank first**, by last use, then a short bundled list of common ones
  (`COMMON_EXERCISES`); a common lift gets a row the first time it is logged. The same order Foods
  keeps, for the same reason.
- **One person's.** None of the three tables is in `row_version` (D20), so nothing travels to a
  household peer — `exercises` included for now. A library of lifts is closer to the kitchen than to
  the log, and could join the shared list later; the sets that point at it never would. A test
  asserts a session and a set leave nothing queued.
- **Where it lives.** An Activity tab on the Add screen beside Water, the other thing logged to the
  day rather than a meal, so food stays one tap away and there is no new tab or drawer row. Today
  gets an Activity card under the dishes; Trends gets an Activity section after the food. The
  date strip's dot stays food-only, like a note in D25.
- **Its own colour.** The area is heather (`--act`), the one cool hue in a warm palette, so a walk
  and a meal read apart at a glance. Not blue, which every tracking app spends on water. The colour
  names the area and grades nothing in it: Easy, Moderate and Hard all select in the same heather.
- **Export.** Two sheets after Water, Activity and Sets, written only when the period has some.
  The importer reads sheet one and nothing else, so the round trip is unaffected.
- **Not done:** Health Connect, steps, a history of body weight, activity on the Days calendar, and
  pounds — kilograms only, matching every other weight in the app.

## D27 — A lift is shown by an open drawing, captioned when it is a variant, and credited

*D33 replaces the look of the picker. The drawings, their captions and their credit stand.*

The user showed Hevy's exercise screens — a rendered figure performing each lift, the worked
muscles tinted red — and asked whether TrackIt could have the same for the workouts it records.

**Decision: Everkinetic's line drawings, two frames per lift, alternating; plus a line naming the
muscles each lift mainly works.**

**Why not Hevy's look.** Hevy's animations very probably come from a commercial catalogue
(Gymvisual): its exercise pages embed video files named with that catalogue's ids, though neither
company says so. Every commercial licence read for this decision allows bundling art in an app
but forbids making the files available for download, and this repository is public and every
merge publishes the APK as a free download. Bought art could therefore only ever be a private
pack loaded onto the user's own phone, never in the repo or the build. The "free" datasets that
carry the same art are not free: `hasaneyldrm/exercises-dataset` licenses its code under MIT and
says in the same file that its media "is © Gym visual … Cloning this repository does not grant you
any license to the media". The user offered those videos; they were declined for that reason, and
the private-pack route remains open if the user ever buys the art.

**Why Everkinetic.** Greg Priday drew one consistent set of strength lifts for everkinetic.com and
released it under CC BY-SA 3.0 in 2010; `everkinetic/data` keeps an SVG copy. It is the only
consistent, single-artist, openly licensed set found — wger's line art and the Wikimedia copies are
the same drawings. CC BY-SA allows the files in a public repo and in the APK, on two conditions:
credit, and the same licence on anything adapted. So the drawings live in their own folder,
`src/assets/everkinetic/`, with a `LICENSE.md` and a generated `CREDITS.md`, and the licence stops
at that folder. The credit is printed under every close-up and on the You screen.

**What was changed, and only that.** `tools/everkinetic/prepare.py` removes the white page each
drawing was traced on, fills the lines with `currentColor`, and drops the fixed size. Because the
source is a two-colour trace of a flat image there are no hidden lines for the white to cover, so
the result is exactly the drawing on a transparent ground. It is used as a CSS mask over the app's
ink, so it themes in light and dark without a second set of files. No line is redrawn and no path
is rounded — the paths use arc commands a number-rounder would corrupt, and the drawing is the
artist's. 58 files, about 3.5 KB each compressed.

**Every pairing was checked against the drawing, not the title.** Of the 32 common lifts:
- **16 exact.**
- **12 close variants, each with a caption that says how it is drawn**: "Drawn seated" for the
  overhead press, "Drawn with the knees nearly straight" for the deadlift (the set has no
  conventional deadlift; its bottom frame is the Romanian deadlift's, mirrored), "Drawn as a floor
  bridge, without bench or bar" for the hip thrust. A picture never claims to be what it is not
  (the same rule as no equivalence claims for foods).
- **One shown still:** the side plank, because looping a hold reads as hips dipping and lifting.
- **Three drawn for TrackIt:** face pull, kettlebell swing and plank. The set has nothing a lifter
  would recognise as any of them. At first they got no drawing rather than a near miss, and showed
  a barbell in the tile; the user read that as a dumbbell and as something missing. So they were
  drawn for this app, in `src/assets/figures/`, to Everkinetic's line weight, proportions and
  on-screen scale, which were measured from the shipped files, not judged by eye. They are not
  traced from or adapted from Priday's drawings. They are therefore credited "Drawn for TrackIt."
  and never under his name or his licence, and the You screen's credit line says which three are
  not his.
  - **Plank** is the ordinary forearm plank, one held frame, like the side plank. A reviewer
    compared it with Everkinetic's push-up top frame, which is a straight-arm plank, captioned. The
    forearm plank is what "plank" means in a gym, and the push-up row would have shown the same
    picture twice.
  - **Kettlebell swing** is the two-handed Russian swing: the hike (a hinge, the bell between the
    thighs) and the float (standing tall, arms out at chest height).
  - **Face pull** is a standing cable face pull with a rope, turned a little toward the viewer so
    the high, flared elbow shows at halfway.
  - Each was posed from joint angles a strength coach would accept, and then reviewed separately,
    for form and for how it sits beside Everkinetic at 46 px, before it shipped.
  - They are generated by `tools/figures/draw.py`, a small figure kit plus one module per lift, so
    they can be changed later by changing the pose rather than retouching paths. Its `--check`
    regenerates them and compares them byte for byte with the shipped files.

Some titles were wrong for their drawings. 0024 "Rear Deltoid Row Dumbbell" is the one-arm
dumbbell row. The standing calf raises are all cropped above the ankle, so the seated one is used.
The dumbbell lunge cuts off its rear knee, so the barbell lunge is used.

**Motion is kept to what it is for.**
- A figure plays only while it is on screen.
- Lists never animate: the exercise picker shows the start frame still.
- Under prefers-reduced-motion nothing moves. The start frame stands still, and the close-up
  always shows both frames side by side, named "Start" and "Halfway". The second frame is the turn
  of the rep — the bottom of a squat, the top of a curl — so it is not "Finish".

**Muscles are TrackIt's own words, not the dataset's.** A 32-row table in `src/lib/exerciseArt.ts`
gives "Mostly" (prime movers, at most three) and "Also" (helpers and stabilisers, at most three) in
the words a lifter uses: quads, lats, rear shoulders. It was written for this app and checked twice:
once for biomechanics, and once against Everkinetic's and free-exercise-db's muscle fields. Eight
rows changed as a result, for example adductors in the front squat and leg press, forearms in the
swing and the hanging leg raise, and lower back in the side plank. It is printed as a sentence,
never as a body map coloured by how often a muscle was trained, which would be a scoreboard.

**Consequences.**
- **Every common lift has a drawing; a lift the user named themselves has no drawing and no muscle
  line.** It is matched by the same name normalisation as Rust's `name_key`, so typing "squat"
  finds the squat. Inventing a lift does not get a guess.
- **`exerciseArt.test.ts` holds the promises** and runs as part of `pnpm test`:
  - every common lift Rust bundles has a muscle row;
  - every drawing a lift names has both frames;
  - every frame on disk is used and credited;
  - no frame keeps a fixed colour or its white page;
  - both frames of a lift share one canvas;
  - every variant's caption says how it is drawn;
  - every common lift has a drawing;
  - TrackIt's own drawings keep the same file rules, live in their own folder, say inside the file
    that they were drawn for TrackIt, and never carry Priday's name.
- **Not done:** muscle tinting on the drawing itself, which the drawings do not support; and a
  body map.

**Choosing a lift is a sheet of its own.** The first version listed exercises inline, under the
session, in a 21rem scroll box. The user called it crammed, and it was broken as well: its rows were
flex items with a 44px floor, so the browser shrank them to fit the box and each drawing and second
line spilled over the next row. With the keyboard up, one and a half rows were visible.

**The picker now:**
- On a phone it covers the screen: a search field, one row of filters by part of the body (Legs,
  Back, Chest, Shoulders, Arms, Core), then "Yours", most recent first with last time's sets, then
  "Common lifts". Each row is 76px: the drawing on a tile, the name, and one quiet line.
- It is a hash route (`sheet=lift`, through `useHashSheet`, which the camera now shares), so the
  system back gesture closes it.
- With a pointer it is a dialog, with a cross, Escape, and arrow keys and Enter in the search field.
- The filters come from the muscle table (`areaFor`): a lift is filed under its first "mostly"
  muscle, so the hip thrust is legs and the face pull shoulders.
- The edge-to-edge window is not resized for the keyboard (measured: the viewport stays 808px with
  it up), so `MainActivity` publishes the keyboard's height as `--sys-ime` and the sheet ends above
  it.
- A lift already in the session says so, and choosing it scrolls to it rather than adding it twice.
- On a phone the keyboard's own key only puts the keyboard away. Picking the first result unseen
  was a review finding.

**The ledger, around it:**
- "Add exercise" is a full-width heather control.
- A lift's head shows its short muscle line ("Quads and glutes"); the full sentence moved into the
  close-up.
- A lift with no drawing, which is now only one the user named, keeps the tile, with a barbell in
  it, so every name starts in the same place.
- "How long" appears only once the session has a set, beside Done.

## D28 — Salt, oil, ketchup and the like are added by feel, and the containers they live in correct the feel

**Context.** Nobody weighs the salt in a dal or the oil in a tadka, so a recipe line for them is a
guess written down once. The containers they come out of tell the truth over a few weeks: what went
in is printed on the pack, and the container can go on a scale whenever its owner thinks of it.

**Decision.** Any food can be kept in a **container** (`containers`), a physical jar or can with a
history (`container_events`): *poured in* (a pack's label net weight), *weighed* (a raw scale
reading, container included, optionally marked *spilled*), *emptied* (optionally with a last
reading of what was thrown out). A recipe or cook line for any food may be **to taste**: its
written amount is multiplied by a **factor** for that food, and is otherwise exactly what was
written.

- **A factor, not a rate.** The factor is what the containers say was used by feel, divided by what
  the to-taste lines over the same spans were written as. The written amount already knows that dal
  takes more salt than kheer and a double batch twice as much; the containers add only how far the
  writer's hand runs from their pen. With nothing counted the factor is exactly 1, so no default is
  ever invented.
- **Spans between readings.** Each reading closes a span. A spill throws away its own span and no
  other. Measured uses in a span (a weighed line, a measured plate) come off its total before the
  rest is set against the to-taste lines.
- **The container's empty weight is optional.** Between two readings of one container it cancels:
  `(earlier reading + grams poured in) − later reading`. Spans that need it (label to first reading,
  emptied without a reading) wait as `awaiting_tare`, and every reading is stored raw, so entering
  the weight later completes them.
- **Kitchen level throughout.** Uses are counted per pot (every live cook, including a peer's,
  since cooks are shared) and per plate use logged through a container. Your share of a pot is your
  portion of it, so there is no per-person or household-size setting. A recipe logged straight,
  without a cook, is not counted: it portions a batch nobody recorded making.
- **Frozen.** A cook line stores the factor it was valued at (`taste_factor`) and keeps it through
  every re-save; a plate use stores its written amount and factor (`container_uses`); entries are
  frozen as always (D9). A container finished next week changes future pots only.
- **Aggregate only.** `container_usage` reports, per food, grams a day that left the containers
  beside grams a day the cooks and plates recorded, over the days a counted span covers. It is for
  Statistics; nothing here is a verdict on a day. No rate is given until a full day is covered:
  found on the emulator, where a pack poured in and read minutes later came out as 676,174 ml a day.

- **Grams, ml and cups.** A container is read on a scale (grams, the container included) or by the
  marks on its side (ml, the food alone), and any one reading may use the other. Every level is
  held as `a + b × g_per_ml + c × tare_g`, so a span's use needs only the unknowns that survive
  the subtraction: two scale readings need neither, two readings of the marks need neither to say
  millilitres. The weight per ml is resolved when the container is saved, from the pack when its
  label states ml, else the reference food's household measures (a tablespoon first), else a
  cupful the owner weighed, and it is stored with its source in words. A cup is 240 ml, the
  labelling cup, unless the owner says theirs is 250.
- **The screens were chosen from rendered options** (the "TrackIt pantry picker"): the pantry by
  food with its 90-day figures first, a reading in the scale's window with g, ml and cup beside it,
  a container's history as one row per stretch, and adding a container on one screen.

**Consequences.**

- **Schema v19.** `to_taste` on `recipe_ingredients` and `cook_ingredients`, `taste_factor` on
  `cook_ingredients`, by plain `ADD COLUMN`; three new tables created after `migrate`. Recipes and
  cooks carry the new columns to peers through the generic aggregate feed; an older peer ignores
  them and reads every line as measured.
- **Containers are not shared yet.** They are kitchen-level and belong in the household feed, but
  `row_version` names its tables in a CHECK and widening it is a rebuild worth its own change.
- Two containers of one food open at once split a use evenly between them rather than count it
  twice. The factor remembers 365 days, because habits drift.
- If the family takes from a container and nothing records it, that use is set against the logged
  to-taste uses and overstates them. Accepted: it errs toward more sodium and sugar rather than
  less, and the usage comparison makes the gap visible.

## D29 — A pack's "% Daily Value" is read against the Daily Values that pack was printed under

**Context.** Older US nutrition panels print vitamins and minerals as a percentage only — "Vitamin
A 10% • Vitamin C 4%" — above a footnote table for 2,000 and 2,500 calorie diets. The transcription
form took amounts alone, and Vitamin A and C had no line at all, so a carton of milk could not be
entered as printed.

**Decision.** A food says once which Daily Values its percentages are of (`custom_foods.dv_basis`):
**current** (the 2016 rule, on packs from 2020 onward, the table in `targets.rs`) or **older** (the
1993 Reference Daily Intakes and Daily Reference Values, in `daily_value.rs`). Any line with a Daily
Value may be typed as a percentage; the line keeps what was printed (`printed_pct`) and the store
derives `amount`, or a bound, from it when the food is saved, replacing whatever the screen sent.
Every reader downstream sees only an amount, so nothing else had to learn about percentages.

- **The basis is the person's statement, never inferred.** The two disagree by enough to matter:
  milk's "Calcium 30%" is 300 mg on an older panel and 390 mg against today's 1,300 mg; its "Vitamin
  D 25%" is 2.5 µg, not 5 µg.
- **Older panels state vitamins A and E in IU, and folate as plain µg**, so converting them needs
  the compound, exactly as on a supplement panel (D6): retinol or beta-carotene for vitamin A,
  natural or synthetic vitamin E, added folic acid or food folate. Unnamed is a refusal with a
  sentence, never a default. Current panels already count RAE, alpha-tocopherol and DFE, so they
  ask nothing.
- **A printed 0% is under 2% of the Daily Value** of the panel's own basis; "less than N%" is a
  ceiling at N%.
- **Vitamins A and C appear by themselves on an older panel**, where they were mandatory, and any
  other line with a Daily Value can be added to either kind of panel.
- **A line starts in the notation its pack uses.** On an older panel the vitamins and minerals start
  in %, the only way it prints them; its Daily Reference Values (fat, cholesterol, sodium,
  potassium, carbohydrate, fibre, protein) start as amounts, as it prints them beside their
  percentage.
- **Switching a line between amount and % changes how the figure is written, never what it comes
  to.** 300 mg of calcium becomes 30% on an older panel, not 300%. With nothing to convert by, as
  when a compound is not named yet, the box empties rather than keeping digits that now mean
  something else.
- **The preview cannot drift from the store.** The screen multiplies by figures served from
  `label_percent_table`, which comes from the same Rust functions the save path calls.

**Consequences.**

- **Schema v23**: `dv_basis` on `custom_foods`, `printed_pct` and `label_form` on
  `custom_food_nutrients`, by plain `ADD COLUMN`. Foods saved before read as `current`, which is
  true of them: nothing in them was ever a percentage. A household peer on an older build ignores
  the new columns and reads the derived amount, which is already right. A food's lines travel
  whole, though, so if that peer edits the food, the lines come back without `printed_pct` and
  read as the amounts they were derived to; the amounts themselves do not move.
- The camera still never turns a percentage into an amount (`suppanel`'s rule stands): this is a
  person typing what the pack says, with the basis named.

## D30 — Back goes to Trends from every tab, and a finished task leaves no trail behind it

**Context.** After adding a food, Back opened the Food search again. Every screen change pushed a
history entry and finishing a task pushed one more, so the + sheet, the search and the amount all
stayed behind Today. The cook sheet and the food editors did the same after Save, so Back reopened a
finished form, and every bottom-bar tap stacked, so Back replayed each tab visited. The user asked
to see flow options and picked one from a playable picker ("TrackIt flow picker"): **Tabs, then
Trends**. They turned down "Back retraces your steps" (tabs still pile up) and "Stay where you were"
(a log returns to the starting screen with a bar instead of showing Today).

**Decision.**

- **Trends is the root of history.** It is depth 0, and Back on it closes the app. A page that opens
  anywhere else at depth 0 (a reload of a deep screen) gets Trends written under it at launch.
- **Tabs never stack.** The bar's Trends, Today and Days, and the sidebar's rows, leave exactly
  Trends, or Trends and the tab. Picking a date on Days shows it on Today, which is a tab like any
  other, so Back from it goes to Trends rather than the calendar. The sidebar gained a Trends row
  (⌘0), since home had no way to it there.
- **Every log ends on Today with only Trends behind it.** This covers the amount sheet, the desktop
  workbench, activity, water, a widget's food, and the + sheet's one-tap chips. The flow that led
  there leaves history entirely, including a widget's `pick` token, which would otherwise replay.
  One-tap chips inside Add food ("Usually at") and Activity ("Done before") still leave you where
  you are, because tapping three staples in a row is what they are for; the Undo bar confirms each.
- **Finishing a form goes back** to whatever opened it, by history rather than by `from`, which is
  kept only as a fallback for a screen with nothing behind it. That restores the opener exactly:
  the amount sheet with its reading, the pot with its id. Deleting a container from its own editor
  passes its page as well. Profile and Targets swap for each other instead of stacking.
- **Overlays Back should close are history entries**, held in the hash like every sheet: the new
  recipe builder, the pantry's reading sheet, and the cameras and photo viewers in the editors.
  The command palette stays in state, and Back closes it first.

**Consequences.**

- History cannot be truncated, only walked back and written over, and a walk is answered by
  popstate later. So the rule is planned as pure operations in `lib/nav.ts`, tested against a model
  of the browser's history in `nav.test.ts`, and run by one queue in `useHashRoute`. Every write
  waits for any walk under way to land, sheets included (`setSheetNavigator`). Two walks in flight
  could add up to more steps than there are entries, and the extra step would leave the app.
- Two timing rules keep the queue honest. A walk is finished only by its own landing, checked by
  the depth it was going to, because a traversal fires popstate at once but queues its hashchange,
  and a leftover hashchange must not finish the walk that set off after it. A step back after an
  await (a Save) is counted from the screen that asked (`planBackFrom`), so a Back pressed while
  it saved is not doubled. A sheet opened behind a walk is written from the hash as it is when its
  turn comes, and not at all if the person has left that screen.
- A widget tap is a front door: whatever was on screen gives way, as it does for the launcher icon.
  An editor left open keeps its draft.
- Escape is the desktop's Back on asides, by history; on a tab it still does nothing. A key a field
  or an overlay has already answered (`defaultPrevented`) is not a shortcut as well.
- Not done: on a window wider than 1080px, the workbench's picked food is not a history entry, so
  Escape leaves Add food in one step rather than putting the pick down first.

## D31 — A food in several forms is one row in search, and its form is chosen at the scale

**Context.** Search listed every USDA row on its own, so one food came back as rows that read the
same: "Mungo beans, mature seeds, raw", "…, cooked, boiled, with salt", "…, cooked, boiled, without
salt". Measured on 51 queries a home cook types, 1,102 rows were 766 foods. Three kinds of repeat
were mixed together: 207 with-salt / without-salt pairs (160 differ only in sodium), 206 names held
under several fdc_ids ("Strawberries, raw" six times), and genuine forms (raw against boiled urad is
341 against 105 kcal per 100 g). The user chose from a page of rendered options ("TrackIt search
picker"): **Pick at the scale**. They turned down a run of short rows per food, form chips in the
list, and a folded row that opens in place.

**Decision.**

- **One entry per food.** `search_foods` returns a food's forms on its entry (`FoodHit.forms`,
  uncooked first) under a family name (`FoodHit.name`). The limit counts entries. The Food screen
  draws such an entry as one row with a stacked tile and "Raw or boiled" under the name.
- **The form is chosen once, on the amount panel.** Its forms are chips under the family name. The
  panel opens on the form this user logged last, else the one the typed Indian name means (its
  alias target), else the first. Switching keeps typed grams and the bowl, moves a chosen serving to
  the new form's portion of the same name, and the energy line follows. Every other way into the
  panel (a widget, a repeat) asks `food_forms` for the chips without waiting on it.
- **Ingredient pickers take the uncooked form**, because ingredients are weighed raw (D22): New
  recipe, the cook sheet and a pantry container. Their tile or swap panel offers the same chips. A
  food with no uncooked form sorts after those that have one. The "does this replace a generic
  entry?" picker asks for `flat` results, where every form is its own row, since there the form is
  the decision.
- **Kitchen salted twins leave search** unless a query word starts with "salt" or is a prefix of
  "salted", the user has used the salted row, or a custom food overrides it. Salt is logged from
  the pantry or as a "to taste" line (D28), so a salted row would count it twice.
- **One food under several fdc_ids shows once**: the member this user used, else the alias target,
  else the fullest, else the lowest id. A survey (FNDDS) row joins only if its nutrients are close.
- **Survey dishes are their own food.** "Mung beans, cooked" (6.86 g fat, oil and salt assumed) is
  never a form of "Mung beans" (raw, boiled).
- **Names drop words that tell nothing apart** ("mature seeds", a generic "cooked" before a method,
  "drained" after "boiled"). The panel's foot and every logged entry keep the full USDA name.
- **What was logged is shown by the same short name.** An entry on Today, a dish's ingredient
  line, the "Usually" and "One tap" chips and the quick-add widget read "Mungo beans, boiled": the
  family name and the form's chip, or a single food's tidied name. The log still stores the full
  description and exact fdc_id, and exports carry them. The name is worked out when the day is
  read (`Index::entry_name`) and is never stored. It is given only while the stored description is
  still the dataset's, so a reworded row, or an id handed to another food, shows the description
  as logged. It is worked out for no user in particular, so nothing the user does later (a salted
  twin logged, a sibling replaced by their own pack) renames an entry. A dataset update that adds
  or drops another form of the same food can shorten an unchanged entry differently ("Oats" to
  "Oats, plain"), or leave it in full: the name is search's, and search reads the siblings. It
  never names another food and never touches what was logged; holding the wording still would
  mean storing it. A form the app already calls by its description (in a family named by one
  form's description, or with a chip that fell back to it) keeps that description on the day too,
  as an ingredient tile does (`formName`). The entry's sheet says the full name once, "Logged as
  “…”". The user's own foods, dishes, pots, supplements and water keep their own names.

**Consequences.**

- Nothing is deleted from `usda_core.db`, and no schema changes. A hidden id still resolves through
  `get_food_detail`, so recipes, cooks and overrides still point at it, and past entries read
  from their own `entry_snapshots` as before.
- The families are a static index over the whole reference DB (`family.rs`, `family/build.rs`,
  `family/forms.rs`, `tidy.rs`), built once on a background thread at launch: 0.4 s in a desktop
  release build. A search, a day or a quick-add list that arrives first waits for it without
  holding either database lock, and the day, the quick-add list and the correction sheet wait off
  the main thread. A short name is a nicety: if the index cannot be built, those are drawn with
  full descriptions rather than refused.
  `db::search` is unchanged; `search_foods` over-fetches until grouping fills the limit.
- "What this user chose" (`store::fdc_choices`) reads logged entries by their own time and recipe or
  cook lines only as having been used, so editing a recipe never makes its raw lines the newest
  choice for the Food screen.
- The rule was ported from a prototype and checked against it: identical output on 147 queries,
  grouped and flat, and on `food_forms` for all 13,694 rows. Known merges it still makes: yardlong
  bean pods with yardlong bean seeds, and some fast-food items differing only by a lower-case
  parenthetical. Their chips fall back to full descriptions, so they stay distinguishable.
- Chip words the data needed: a survey row with no distinguishing words reads "as eaten"; one with
  an identical label gets ", survey"; survey coding ("NFS") is spelled out.

## D32 — An everyday Indian dish is a typical home recipe, valued from its ingredients

**Context.** A dish someone else made could not be logged without its recipe, and USDA's own
entries for Indian dishes describe other foods: its Upma is made with Cream of Wheat, its Idli with
split peas, its Chutney is mango jam. The user asked for "a list of foods that are frequently being
cooked at home and approximate baselines", not USDA listings. INDB (Jaacks et al. 2024) has 1,014
Indian dishes, but its figures are per 100 g of raw ingredients, count the whole frying oil as eaten
(one poori 921 kcal), carry no B12 and have no licence; its recipes are still a published record of
proportions. The user reviewed every dish on a rendered list before it was built.

**Decision.**

- **38 dishes ship as typical home batches** in `data/typical/` (CSV, editable in Excel): raw
  ingredients at USDA ingredient rows, the weight the batch comes out at, named servings, a piece
  where people count the dish, and the source (an INDB recipe code, or "no source").
  `tools/typical_dishes.py` checks them and `build_reference_db.py` writes them as foods of
  `data_type` `typical_recipe`, with `food_recipes`, `food_recipe_lines` and `food_replaced`.
- **No figures of their own.** A portion is valued from its lines the way a portion of a user's
  recipe is (`resolve_contribution`, Food arm): each line's raw share of the cooked weight at its
  USDA values. Water lines are never components; a seasoning with no data is one, so its weight
  counts as unmeasured and the figure reads "at least". A stricter rule, a missing value blanking the
  dish's figure, was tried and dropped: USDA gives oil's protein as a bare 0, and protein went blank
  on every dish with oil.
- **Fried dishes count the oil a piece soaks up**, an estimate stated on the dish, never the frying oil.
- **A typical recipe replaces USDA's entry for the same dish** in search and quick-add, the way a
  pack replaces a generic entry. Logged entries keep their values. USDA Indian dishes with no
  typical recipe stay.
- **Dishes, not ingredients.** Typical recipes are offered where dishes are logged (the Food screen,
  ⌘K), never in the recipe, cook-sheet, pantry or pack-base pickers, and never fold into a USDA
  food's forms.
- **A phone gets corrections.** The build stamps a SHA-256 of the two files into `meta`; the app
  compiles in the same hash, and a copy of the database built from other files fails its probe and is
  replaced.

## D33 — The interface is a label and a scale, and a day is added to from three equal keys

**Context.** Version 1.0.0 replaces every screen. An earlier pass put a dark skin on the same app,
and the user turned it down: they wanted new navigation, screens, graphs and buttons, not new
colours.

**Decision.**

- **What is read looks like a pack's label; what is pressed looks like a key on a scale.** Figures
  sit under heavy bars and hairlines, with no boxes around them. Keys are filled and flat. A rule
  never needs pressing and a key never needs explaining.
- **Colour is a substance.** A hue means a food, water or an activity. A limit passed is the one
  exception. Where a dish came from is told by pattern on the calendar, not by hue.
- **Places and actions are apart.** Trends, Today, Kitchen and You are at the top on a phone, and in
  a rail beside the page on a wide window. The dock holds Food, Activity and Water, the same size,
  because the user asked for a walk to be as easy to log as a meal. Each key prints what the day
  holds so far. This replaces the bar and its centre button (D21).
- **A day is drawn as a tape** (`src/components/Tape.tsx`): each entry owns a length in proportion to
  what it gave, joined by a ribbon to its row. The foods behind one nutrient are drawn the same way.
- **Nothing is marked under a date** (D24). A row of marks with a gap in it reads as a broken chain,
  and the user asked for none.
- **Common lifts are picked from a wall of their drawings** (D27), which hold still.
- **Dark until something is chosen.** Dark, Light and System are in You and kept on the device
  (`src/lib/theme.ts`).

**What did not change.** Route ids and the Back rules (D30), which the widgets depend on; the
database schema; and the honesty rules. `≥` is partly measured, `—` is no data, an unknown is never
0, and no single day is marked over or under.

**Known limit.** Android colours the status bar's icons for the phone's theme, not the app's. Where
the two differ, a mid-tone band stands behind the clock so it can be read. The proper fix is in
`MainActivity`.

