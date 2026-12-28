import type { IngredientsScan, LabelForm, LabelUnit, Supplement, SupplementActive } from "../types";

export interface DraftLine {
  nutrientId: number;
  amount: string;
  unit: LabelUnit;
  form: LabelForm;
  read?: boolean;
}

export interface ActiveLine {
  name: string;
  amount: string;
  unit: NonNullable<SupplementActive["label_unit"]>;
  read?: boolean;
}

export interface ServingHint {
  units: number | null;
  noun: string | null;
  label: string | null;
}

/** Preserve text as typed, including incomplete quantities and the order on the pack. */
export interface SupplementDraft {
  id: string | null;
  name: string;
  brand: string;
  unitNoun: string;
  servingUnits: string;
  servingLabel: string;
  defaultUnits: string;
  regime: Supplement["regime"];
  panelComplete: boolean;
  otherIngredients: string;
  barcode: string;
  photoPanel: string | null;
  photoIngredients: string | null;
  lines: DraftLine[];
  actives: ActiveLine[];
  // Camera suggestions must still require confirmation after a round trip.
  servingEdited: boolean;
  servingHint: ServingHint | null;
  ingHint: IngredientsScan | null;
}

export function supplementDraft(s: Supplement | null): SupplementDraft {
  return {
    id: s?.id ?? null, name: s?.name ?? "", brand: s?.brand ?? "",
    unitNoun: s?.unit_noun ?? "tablet", servingUnits: String(s?.serving_units ?? 1),
    servingLabel: s?.serving_label ?? "", defaultUnits: s?.default_units === null ? "" : String(s?.default_units ?? 1),
    regime: s?.regime ?? "other", panelComplete: s?.panel_complete ?? false,
    otherIngredients: s?.other_ingredients ?? "", barcode: s?.barcode ?? "",
    photoPanel: s?.photo_panel ?? null, photoIngredients: s?.photo_ingredients ?? null,
    lines: s?.nutrients.map(n => ({
      nutrientId: n.nutrient_id, amount: String(n.label_amount), unit: n.label_unit, form: n.label_form,
    })) ?? [],
    actives: s?.actives.map(a => ({
      name: a.name, amount: a.label_amount === null ? "" : String(a.label_amount), unit: a.label_unit ?? "mg",
    })) ?? [],
    servingEdited: !!s, servingHint: null, ingHint: null,
  };
}

const keyOf = (id: string | null) => `trackit.supplement-draft.v1.${id === null ? "new" : "edit." + id}`;

// If the WebView blocks sessionStorage or runs out of quota, retain the draft
// through in-app navigation. Never send it to the database or localStorage.
const fallback = new Map<string, string | null>();

export function storeSupplementDraft(id: string | null, snapshot: string | null) {
  const key = keyOf(id);
  try {
    if (snapshot === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, snapshot);
    fallback.delete(key);
  } catch {
    fallback.set(key, snapshot);
  }
}

export function loadSupplementDraft(id: string | null): SupplementDraft | null {
  const key = keyOf(id);
  try {
    const text = fallback.has(key) ? fallback.get(key) : sessionStorage.getItem(key);
    if (!text) return null;
    const d: SupplementDraft = JSON.parse(text);
    if (d?.id !== id || !Array.isArray(d.lines) || !Array.isArray(d.actives)) return null;
    if (![d.name, d.brand, d.unitNoun, d.servingUnits, d.servingLabel, d.defaultUnits, d.otherIngredients, d.barcode]
      .every(x => typeof x === "string")) return null;
    if ((d.regime !== "us" && d.regime !== "other") || typeof d.panelComplete !== "boolean" ||
        typeof d.servingEdited !== "boolean" || (d.ingHint !== null && typeof d.ingHint?.text !== "string")) return null;
    if (d.servingHint !== null && d.servingHint?.units !== null && !Number.isFinite(d.servingHint?.units)) return null;
    if (!d.lines.every(l => typeof l?.amount === "string" && Number.isInteger(l.nutrientId)) ||
        !d.actives.every(a => typeof a?.amount === "string" && typeof a.name === "string")) return null;
    return d;
  } catch {
    return null;
  }
}

export type SupplementField = "name" | "noun" | "serving" | "usual" | "panel" | "review"
  | `line-${number}` | `active-${number}`;
export interface SupplementIssue {
  field: SupplementField;
  message: string;
}

/** Follow the order of the controls, stopping before any incomplete amount can be dropped. */
export function firstSupplementIssue(
  d: SupplementDraft,
  awaitingReview: boolean,
  unresolved: number,
): SupplementIssue | null {
  const positive = (s: string) => Number.isFinite(Number(s)) && Number(s) > 0;
  if (!d.name.trim()) return { field: "name", message: "Enter the name on the bottle." };
  if (awaitingReview) return { field: "review", message: "Check the highlighted details against the bottle before saving." };
  if (!d.unitNoun.trim()) return { field: "noun", message: "Enter the unit, such as tablet or capsule." };
  if (!positive(d.servingUnits)) return { field: "serving", message: "Enter a serving size greater than zero." };
  if (d.defaultUnits.trim() && !positive(d.defaultUnits)) {
    return { field: "usual", message: "Enter a quantity greater than zero or leave it blank." };
  }
  if (!d.lines.length && !d.actives.length) return { field: "panel", message: "Add at least one line from the label." };
  if (unresolved >= 0) {
    return { field: `line-${unresolved}`, message: "Check the amount and unit or remove this line." };
  }
  const i = d.actives.findIndex(a => a.amount.trim() && !positive(a.amount));
  if (i >= 0) return { field: `active-${i}`, message: "Enter a positive amount or leave it blank." };
  return null;
}
