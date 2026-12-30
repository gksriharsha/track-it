import {
  LABEL_NUTRIENTS,
  type HomeDishInput,
  type ImportNutrientInput,
  type Meal,
  type Measure,
  type Origin,
  type Vessel,
} from "../types.ts";
import { weighing } from "./amount.ts";
import type { PastedDish } from "./pastedDish.ts";

export type PortionMode = "net" | "bowl" | "ladle";

export interface HomeDraft {
  name: string;
  basis: string;
  values: Record<number, string>;
  withBowl: boolean;
  mode?: PortionMode;
  net: string;
  gross: string;
  selected: string[];
  ladleNoun?: string;
  ladleCount?: string;
  cuisine: string;
  origin?: Origin;
  place?: string;
}

/** The weight an assistant returns is the reference for its figures.
 * Leave the portion unfilled until the person tells us how much they ate. */
export function homeDraft(dish: PastedDish): HomeDraft {
  const place = dish.place?.trim() ?? "";
  return {
    name: dish.name, basis: dish.grams?.toString() ?? "",
    values: Object.fromEntries(dish.nutrients.map(n => [n.nutrient_id, String(n.amount)])),
    withBowl: false, net: "", gross: "", selected: [], ladleNoun: "", ladleCount: "1",
    cuisine: "", origin: place ? "ordered_in" : "home", place,
  };
}

function decimal(text: string): number | null {
  const s = text.trim().replace(",", ".");
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(s)) return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
}

/** The preview scales the numbers once. The store receives the original
 * figures and both weights so a later adjustment can use the same estimate. */
export function homePortion(
  draft: HomeDraft,
  vessels: Vessel[],
  date: string,
  meal: Meal,
  ladles: Measure[] = [],
) {
  const mode: PortionMode = draft.mode === "ladle" ? "ladle" : draft.withBowl ? "bowl" : "net";
  const basis = decimal(draft.basis);
  const weight = mode === "ladle" ? null : decimal(mode === "bowl" ? draft.gross : draft.net);
  const w = weighing(
    { digits: weight?.toString() ?? "", from: "typed" },
    mode === "bowl" ? draft.selected : [],
    vessels,
  );
  const pickedLadle = mode === "ladle"
    ? ladles.find((l) => l.noun === draft.ladleNoun) ?? null
    : null;
  const ladleCount = mode === "ladle" ? decimal(draft.ladleCount ?? "") : null;

  const nutrients: ImportNutrientInput[] = [];
  const scaled: Record<number, number> = {};
  const per100: Record<number, number> = {};
  const invalid: number[] = [];

  const tareIssue = mode === "bowl" && w.vesselIds.length !== draft.selected.length
    ? "A saved bowl changed. Select your bowls again."
    : mode === "bowl" && !w.vesselIds.length ? "Select the bowl or plate you weighed." : null;
  const ladleIssue = mode === "ladle" && !pickedLadle
    ? "Select a saved ladle."
    : mode === "ladle" && (!ladleCount || ladleCount <= 0)
      ? "Enter how many ladles you had."
      : null;

  // The standard keypad rounds to tenths. Preserve all the digits typed in
  // this form so the preview uses the same subtraction as store::weigh.
  const grams = mode === "ladle"
    ? (!ladleIssue && pickedLadle && ladleCount && ladleCount > 0
      ? Math.round(ladleCount * pickedLadle.grams * 100) / 100
      : null)
    : (!tareIssue && weight && weight > w.tareG ? weight - w.tareG : null);
  const ratio = basis && grams ? grams / basis : null;

  for (const n of LABEL_NUTRIENTS) {
    const text = draft.values[n.id]?.trim();
    if (!text) continue;
    const value = decimal(text);
    if (value === null || (basis && !Number.isFinite(value * 100 / basis))
      || (ratio !== null && !Number.isFinite(value * ratio))) {
      invalid.push(n.id);
      continue;
    }
    nutrients.push({ nutrient_id: n.id, amount: value });
    if (basis) per100[n.id] = value * 100 / basis;
    if (ratio !== null) scaled[n.id] = value * ratio;
  }
  const name = draft.name.trim();
  const portionIssue = mode === "ladle"
    ? ladleIssue
    : tareIssue
      ?? (!weight ? (mode === "bowl" ? "Enter the weight of the food and bowl." : "Enter your portion in grams.")
        : !grams ? "The scale must read more than the empty bowls." : null);
  const issue = !name ? "Enter the dish name."
    : !basis ? "Enter the cooked weight the nutrition covers."
    : portionIssue
      ?? (invalid.length ? `Check the value for ${LABEL_NUTRIENTS.find(n => n.id === invalid[0])!.name.toLowerCase()}.`
        : !nutrients.length ? "Enter at least one nutrient value."
        : null);
  const origin = draft.origin ?? "home";
  const place = origin === "home" ? null : draft.place?.trim() || null;
  const input: HomeDishInput | null = !issue && basis && grams ? {
    logged_on: date, meal, name, basis_g: basis, nutrients, grams,
    gross_g: mode === "bowl" ? w.reading : null,
    vessel_ids: mode === "bowl" ? w.vesselIds : [],
    cuisine: meal === "snack" ? null : draft.cuisine.trim() || null,
    origin,
    place,
  } : null;
  return { mode, basis, grams, tare: w.tareG, ladle: pickedLadle, per100, scaled, invalid, issue, input };
}
