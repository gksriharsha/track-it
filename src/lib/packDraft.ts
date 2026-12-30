import type { CustomFood, CustomNutrient, DvBasis, ServingUnit } from "../types";
import { LABEL_NUTRIENTS } from "../types";
import { nounFor, pieceText } from "./pieces";

/**
 * One key per food, so a draft is only ever reachable — and only ever
 * overwritten or cleared — by the form it was typed in. Editing a second food
 * while a first is half-transcribed is ordinary use, not an edge case.
 */
export const draftKey = (forId: string | null) => `trackit.custom-food-draft:${forId ?? "new"}`;

export interface Persisted {
  /** Which food this draft belongs to — null for a new one. A draft is only ever
   *  offered back for the food it was typed against. */
  forId: string | null;
  name: string;
  brand: string;
  barcode: string;
  overridesFdcId: number | null;
  /** The serving as typed, in `servingUnit`. */
  serving: string;
  servingUnit: ServingUnit;
  /** The serving counted in pieces, as typed, and what one is called. */
  pieces: string;
  pieceNoun: string;
  servingLabel: string;
  ingredients: string;
  /** Photos are already on disk by the time they reach the draft — only the names travel. */
  photoLabel: string | null;
  photoIngredients: string | null;
  nutrients: CustomNutrient[];
  /** Optional only so a draft saved before percentages existed still loads. */
  dvBasis?: DvBasis;
  /** The order the pack prints its lines in; optional for drafts from before it was kept. */
  order?: number[] | null;
}

export const blankDraft = (forId: string | null, barcode = ""): Persisted => ({
  forId,
  name: "", brand: "", barcode,
  overridesFdcId: null,
  serving: "", servingUnit: "g", pieces: "", pieceNoun: "", servingLabel: "", ingredients: "",
  photoLabel: null, photoIngredients: null,
  nutrients: [],
  dvBasis: "current",
  order: null,
});

/**
 * Nutrient rows in a fixed order, with a fixed key order.
 *
 * The draft is compared to the form as it was loaded by comparing JSON, so
 * "has anything changed?" has to be a question about the data and not about the
 * order a row happened to be rebuilt in. Without this, a label form that
 * re-emits its rows would make an untouched food look edited and put a discard
 * prompt in front of someone who typed nothing.
 */
export const settled = (ns: CustomNutrient[]): CustomNutrient[] =>
  [...ns]
    .sort((a, b) => a.nutrient_id - b.nutrient_id)
    .map((n) => ({
      nutrient_id: n.nutrient_id,
      kind: n.kind,
      amount: n.amount,
      upper: n.upper,
      // Kept, or a percentage typed into a draft would come back as the amount
      // it was converted to — a number that is not on the pack.
      printed_pct: n.printed_pct ?? null,
      label_form: n.label_form ?? null,
    }));

export const draftOf = (f: CustomFood): Persisted => ({
  forId: f.id,
  name: f.name,
  brand: f.brand ?? "",
  barcode: f.barcode ?? "",
  overridesFdcId: f.overrides_fdc_id,
  // A pack measured by volume is edited in the volume it printed, never in
  // the grams its sums are counted at.
  serving: String(f.serving_ml ?? f.serving_g),
  servingUnit: f.serving_ml != null ? "ml" : "g",
  pieces: f.serving_pieces != null ? String(f.serving_pieces) : "",
  pieceNoun: f.piece_noun ?? "",
  servingLabel: f.serving_label ?? "",
  ingredients: f.ingredients ?? "",
  photoLabel: f.photo_label,
  photoIngredients: f.photo_ingredients,
  nutrients: settled(f.nutrients),
  dvBasis: f.dv_basis ?? "current",
  // As saved, which is as the form listed them, which is as the pack prints them.
  order: f.nutrients.map((n) => n.nutrient_id),
});

export function loadDraft(forId: string | null): Persisted | null {
  try {
    const raw = sessionStorage.getItem(draftKey(forId));
    if (!raw) return null;
    const d = JSON.parse(raw) as Persisted;
    // Belt and braces over the key: a draft for another food is not this food's
    // unsaved work, and pouring one pack's numbers into another would be worse
    // than offering nothing.
    return d.forId === forId ? d : null;
  } catch {
    return null;
  }
}

/**
 * What the count makes of one piece, once both boxes and the serving can be
 * read: "Logged by the fig: 2 figs a serving, so one is 28.5 g." The plural is
 * spelled out as it will be shown, so a name typed in the plural is seen here.
 */
export function pieceLine(serving: string, unit: ServingUnit, pieces: string, noun: string): string | null {
  const count = Number(pieces);
  const amount = Number(serving);
  const name = noun.trim();
  if (!pieces.trim() || !(count > 0) || !name || !(amount > 0)) return null;
  const each = Math.round((amount / count) * 10) / 10;
  return `Logged by the ${nounFor(1, name)}: ${pieceText(count, name)} a serving, so one is ${each.toLocaleString()} ${unit}.`;
}

export const nz = (s: string) => (s.trim() ? s.trim() : null);

/**
 * Catch a half-typed row here rather than as a CHECK-constraint error from
 * SQLite. The database rejects the same shapes; this names the nutrient.
 */
export function nutrientProblem(n: CustomNutrient): string | null {
  const label = LABEL_NUTRIENTS.find((l) => l.id === n.nutrient_id);
  const name = label ? label.name : `Nutrient ${n.nutrient_id}`;
  if (n.kind === "measured") {
    if (n.amount === null || !Number.isFinite(n.amount) || n.amount < 0) {
      return `“${name}” needs the number printed on the pack, or set it back to not printed.`;
    }
    return null;
  }
  if (n.upper === null || !Number.isFinite(n.upper) || n.upper <= 0) {
    return `“${name}” needs the figure it is below, greater than zero.`;
  }
  return null;
}

/** Asked before a food is deleted, from its sheet or from its own form. */
export const deleteQuestion = (name: string) =>
  `Delete “${name}”? Days that already used it keep the values they were logged with, `
  + "and the generic entry it replaced comes back in search.";
