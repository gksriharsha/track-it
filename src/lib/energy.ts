/**
 * The figure a line of Today prints for an entry, a meal or the day.
 *
 * Today's rows carry their energy now, in small sans on the right, because
 * that is the one figure a person scans a log for — and a log that hid it
 * behind a tap made every reading of the day a trip into a sheet. What a row
 * must not do is say more than is known. So it reads in the same three states
 * every total in the app reads in, decided by the same rule (`stateOf`, which
 * `read` uses too), and only the formatting is a row's own:
 *
 *   measured   "228"     enough of it, by weight, had a figure
 *   partial    "≥208"    this much is accounted for, and some of it is not
 *   unknown    "—"       nothing in it had a figure — not zero
 *   a dose     ""        a tablet stating no energy has none to print
 *
 * The unit is left to the line around it: a column of bare numbers reads as a
 * column, and "kcal" eleven times down the right-hand side is noise. The `≥`
 * sits against the number, without the space `read` gives it, so that a
 * right-aligned column keeps its digits lined up under each other.
 *
 * Bare Node runs this file's test (`energy.test.ts`), so its imports carry
 * their `.ts`.
 */
import type { DailyTotal, EntryPartView, NutrientValue } from "../types.ts";
import { stateOf } from "./nutrient.ts";

/** The least and the most a value can be, or null where nothing is known: `NutrientValue` in crates/core. */
function boundsOf(v: NutrientValue | undefined): { lower: number; upper: number } | null {
  if (v === undefined) return null;
  switch (v.kind) {
    case "measured": return { lower: v.amount, upper: v.amount };
    case "measured_zero":
    case "assumed_zero": return { lower: 0, upper: 0 };
    case "below_loq":
    case "label_zero":
    case "trace": return { lower: 0, upper: v.upper };
    case "zero_unknown":
    case "absent": return null;
  }
}

/**
 * What an entry, or a whole sitting, holds of one nutrient, from the parts it
 * was recorded with. The sum `aggregate::sum` makes in Rust, so it reads as
 * measured, partial or unknown by the same rule as the day's own total.
 *
 * Null where it is all doses and none of them states the nutrient: a vitamin
 * has no protein to print, which is different from "—".
 */
export function partsTotal(parts: readonly EntryPartView[], nutrientId: number): DailyTotal | null {
  let lower = 0;
  let upper: number | null = 0;
  let mass = 0;
  let known = 0;
  let covered = 0;
  let doses = 0;
  let dosesKnown = 0;
  let fromDoses = 0;
  let fromDosesUpper: number | null = 0;
  for (const part of parts) {
    const b = boundsOf(part.values.find((v) => v.nutrient_id === nutrientId)?.value);
    const scale = part.grams !== null ? part.grams / 100 : part.servings ?? 0;
    lower += (b?.lower ?? 0) * scale;
    upper = upper === null || b === null ? null : upper + b.upper * scale;
    if (b !== null) covered += 1;
    if (part.grams !== null) {
      mass += part.grams;
      if (b !== null) known += part.grams;
    } else {
      doses += 1;
      fromDoses += (b?.lower ?? 0) * scale;
      fromDosesUpper = fromDosesUpper === null || b === null ? null : fromDosesUpper + b.upper * scale;
      if (b !== null) dosesKnown += 1;
    }
  }
  if (mass === 0 && dosesKnown === 0) return null;
  return {
    lower,
    upper,
    coverage: mass > 0 ? known / mass : null,
    items_total: parts.length,
    items_covered: covered,
    from_supplements: doses > 0
      ? { lower: fromDoses, upper: fromDosesUpper, doses_total: doses, doses_covered: dosesKnown }
      : null,
  };
}

/**
 * An entry's or a meal's energy as a row prints it, or a macronutrient's
 * grams on the day's line.
 *
 * Null is a supplement whose panel states no energy (see `EntryBreakdown`):
 * nothing to print, which is different from "—". A pill is not an unmeasured
 * food, and a dash beside it would say it was.
 */
export function rowFigure(t: DailyTotal | null): string {
  if (t === null) return "";
  const state = stateOf(t);
  if (state === "unknown") return "—";
  const n = Math.round(t.lower);
  // "≥0" looks like a measurement of nothing and says less than a dash. When
  // none of it can be accounted for, it is read the way the no-data case is —
  // the rule `read` follows for "≥ 0 mg".
  if (state === "partial") return n === 0 ? "—" : `≥${n.toLocaleString()}`;
  return n.toLocaleString();
}

/**
 * A figure on the day's own line — its energy, and its protein, carbohydrate
 * and fat beside it.
 *
 * The same as a row, with one difference, and it is the one the old hero made:
 * a day on which nothing with a mass was logged reads "—" rather than the
 * supplements' few calories. A pill's energy is not the day's energy, and
 * "10 kcal" at the head of a day that held a fish-oil capsule and nothing
 * else reads as "you barely ate", which is not what is known.
 */
export function dayFigure(t: DailyTotal | null | undefined): string {
  if (t == null || t.coverage === null) return "—";
  return rowFigure(t);
}

/**
 * A sitting's subtotal, or null for none — by the day's rule, not a row's.
 *
 * A meal is a part of the day, so what holds for the day holds for it: a
 * sitting at which nothing with a mass was had has no energy to total. Read
 * the way a row is, a dinner of two fish-oil softgels headed itself "20 kcal"
 * under a day line reading "—" for the same twenty calories. No subtotal at
 * all, rather than a dash, because the softgel's own row already says what
 * it carried — the same as a sitting holding only a vitamin.
 */
export function mealFigure(t: DailyTotal | null | undefined): string | null {
  if (t == null || t.coverage === null) return null;
  return rowFigure(t);
}
