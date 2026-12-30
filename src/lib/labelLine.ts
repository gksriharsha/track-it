import type { CustomNutrient, DvBasis, LabelForm as Compound, NutrientRow, PercentBasis, PercentLine } from "../types";
import { LABEL_NUTRIENTS } from "../types";

/*
  What one line of a nutrition panel says, read from what was typed on it.
  LabelForm draws these; nothing here draws anything.
*/

/**
 * The amount below which a US panel may print 0, per serving (21 CFR 101.9).
 *
 * This mirrors `rounding_ceiling` in crates/core/src/label.rs, which is the
 * authority; the copy on each row quotes the figure, so the number has to be here
 * as well as there. The micronutrients are written as the arithmetic the regulation
 * actually specifies — 2% of the Daily Value — rather than as a constant that would
 * look invented.
 */
const CEILING: Record<number, number> = {
  1008: 5, // energy, 101.9(c)(1)
  1004: 0.5, // total fat, 101.9(c)(2)
  1258: 0.5, // saturated fat
  1257: 0.5, // trans fat
  1253: 2, // cholesterol, 101.9(c)(3)
  1093: 5, // sodium, 101.9(c)(4)
  1005: 0.5, // carbohydrate, 101.9(c)(6)
  1079: 0.5, // fibre
  2000: 0.5, // total sugars
  1235: 0.5, // added sugars
  1003: 0.5, // protein, 101.9(c)(7)
  // 101.9(c)(8)(iii): declared as a percent of the Daily Value, and 0 is allowed
  // below 2% of it.
  1114: 20 * 0.02, // vitamin D, DV 20 µg
  1087: 1300 * 0.02, // calcium, DV 1300 mg
  1089: 18 * 0.02, // iron, DV 18 mg
  1092: 4700 * 0.02, // potassium, DV 4700 mg
};

/**
 * What is typed on one line. The figure is held as TEXT, not as a number: "0." and
 * a cleared box are both things a person types on the way to a value, and rounding
 * them into the saved food mid-keystroke would change what they meant.
 */
export type Row = {
  text: string;
  lt: boolean;
  ltKind: "below_loq" | "trace";
  /** The figure is a percentage of the Daily Value, not an amount. */
  pct: boolean;
  /** The compound an older panel's percentage needs, where it needs one. */
  form: Compound | null;
};

export const BLANK: Row = { text: "", lt: false, ltKind: "below_loq", pct: false, form: null };

/** The ids of a current panel's fifteen lines, always shown. */
const SPINE = new Set(LABEL_NUTRIENTS.map((n) => n.id));

/** One line on screen. */
export type Line = { id: number; name: string; unit: string };

/**
 * Lines an older panel always prints, so they are shown whenever the pack is
 * one: "Vitamin A 10% • Vitamin C 4%" was mandatory before 2020.
 */
const OLDER_ALWAYS = [1106, 1162];

/**
 * The lines an older panel gives in grams or milligrams beside their
 * percentage: its Daily Reference Values. Every other line it has a Daily
 * Value for is a vitamin or mineral, which it prints as a percentage only, so
 * on an older pack those lines start in %.
 */
export const OLDER_AMOUNTS = new Set([1004, 1258, 1253, 1093, 1092, 1005, 1079, 1003]);

/** A converted figure without the float noise: 2.4, not 2.4000000000000004. */
export const tidy = (x: number) => String(Math.round(x * 1000) / 1000);

/** The reference database's "ug", the way a pack writes it. */
export const shown = (u: string) => (u === "ug" ? "µg" : u);

/** The keys for a compound: the supplement editor's wording, for the same choice. */
export const COMPOUND: Partial<Record<Compound, string>> = {
  retinol: "Retinol / retinyl ester",
  beta_carotene_supplemental: "Beta-carotene (supplemental)",
  beta_carotene_dietary: "Beta-carotene (from food)",
  alpha_tocopherol_natural: "Natural — d-alpha-tocopherol",
  alpha_tocopherol_synthetic: "Synthetic — dl-alpha-tocopherol",
  folic_acid: "Added folic acid",
  food_folate: "Folate the food has naturally",
};

/** What a line asks while its compound is unnamed. */
const ASK: Record<number, string> = {
  1106: "Say which vitamin A this is. Milk is fortified with retinol, listed as vitamin A palmitate",
  1109: "Say whether this vitamin E is natural or synthetic",
  1190: "Say whether this is added folic acid or folate the food has naturally",
};

export type Resolved =
  | { state: "none"; lt: boolean }
  | { state: "printed"; value: CustomNutrient; amount: number; pct?: number }
  | { state: "zero"; value: CustomNutrient; ceiling: number; pct?: number }
  | { state: "under"; value: CustomNutrient; upper: number; pct?: number }
  | { state: "snag"; why: string };

/** A reading on offer, against whatever the line already says. */
export type Offer = {
  s: CustomNutrient;
  /** How the reading would be worded on the pack. */
  reads: string;
  /** What the line says now, when it says something that disagrees. */
  clash: string | null;
  /** The reading and the typed figure are the same fact. */
  agrees: boolean;
};

/** The generic entry a food stands in for: its name, and its own values per 100. */
export type Base = { name: string; rows: readonly NutrientRow[] };

/** What a line with nothing typed on it takes from the entry the food stands in for. */
type Borrowed =
  | { state: "figure"; text: string }
  /** It has a value there, and not one that can be said as a figure. */
  | { state: "held" }
  /** Nothing measured it there either. */
  | { state: "gap" };

export function borrowed(base: Base, id: number, per100: number | null, basis: string): Borrowed {
  const row = base.rows.find((r) => r.id === id);
  if (!row || row.value.kind === "absent") return { state: "gap" };
  const text = (n: number) => per100 !== null
    ? `${fig(n / per100)} ${shown(row.magnitude)}`
    : `${fig(n)} ${shown(row.magnitude)} ${basis}`;
  switch (row.value.kind) {
    case "measured":
      return { state: "figure", text: text(row.value.amount) };
    case "below_loq":
    case "label_zero":
    case "trace":
      return { state: "figure", text: `less than ${text(row.value.upper)}` };
    default:
      return { state: "held" };
  }
}

/** The state of a line in a few words, under its name, or null where the line already shows it. */
export function brief(r: Resolved, unit: string, per100: number | null, basis: string, from: Borrowed | null): string | null {
  switch (r.state) {
    case "none":
      if (r.lt || from === null || from.state === "gap") return null;
      return from.state === "figure" ? `${from.text} from the generic entry` : "from the generic entry";
    case "printed":
      return per100 !== null ? `${fig(r.amount * per100)} ${unit} ${basis}` : null;
    case "zero":
      return `under ${fig(r.ceiling)} ${unit}, as printed 0`;
    case "under":
      return null;
    case "snag":
      return r.why;
  }
}

/**
 * What one line says it is now, in full, and on a snag why it says nothing.
 * Null where the figure typed is all there is to say.
 */
export function says(
  r: Resolved,
  unit: string,
  per100: number | null,
  basis: string,
  base: Base | null,
  from: Borrowed | null,
  info: PercentBasis | null,
): string | null {
  if (info && r.state !== "none" && r.state !== "snag" && r.pct !== undefined) {
    // Non-breaking spaces keep each figure with its unit when the line wraps.
    const nb = "\u00a0";
    const of = `${r.pct}% of ${info.reference_amount.toLocaleString()}${nb}${shown(info.reference_unit)}`;
    switch (r.state) {
      case "printed":
        return per100 !== null
          ? `${of} is ${fig(r.amount)}${nb}${unit} a serving, ${fig(r.amount * per100)}${nb}${unit} ${basis.replace(/ /g, nb)}.`
          : `${of} is ${fig(r.amount)}${nb}${unit} a serving.`;
      case "zero":
        return `A printed 0% means under ${fig(r.ceiling)}${nb}${unit}. It is kept as that bound, not as none.`;
      case "under":
        return `${r.value.kind === "trace" ? "A trace, less" : "Less"} than ${of}: no more than ${fig(r.upper)}${nb}${unit} a serving.`;
    }
  }
  switch (r.state) {
    case "none":
      if (r.lt) return "Type the figure the pack prints after “less than”.";
      if (base === null || from === null) return "Not on the pack, so it stays unmeasured.";
      if (from.state === "gap") return `Not on the pack, and ${base.name} has no measurement for it either.`;
      return from.state === "figure"
        ? `Not on the pack, so ${from.text} from ${base.name}.`
        : `Not on the pack, so it comes from ${base.name}.`;
    case "printed":
      return per100 !== null ? `${fig(r.amount * per100)} ${unit} ${basis}.` : null;
    case "zero":
      return `A printed 0 means under ${fig(r.ceiling)} ${unit}. It is kept as that bound, not as none.`;
    case "under":
      return `${r.value.kind === "trace" ? "A trace: no" : "No"} more than ${fig(r.upper)} ${unit} a serving, and no floor under it.`;
    case "snag":
      return `${r.why}.`;
  }
}

/** The pack's own percentage, worked out from an amount, to check against the one it prints. */
export function percentOf(r: Resolved, per: number | null): string | null {
  if (per === null || per <= 0) return null;
  switch (r.state) {
    case "printed": {
      const n = Math.round(r.amount / per);
      return n === 0 ? "<1%" : `${n}%`;
    }
    case "zero":
      return "0%";
    case "under":
      return `<${Math.max(1, Math.ceil(r.upper / per))}%`;
    default:
      return null;
  }
}

/** Lines a panel sets under another: fats under total fat, sugars under carbohydrate. */
const UNDER: Record<number, { of: number; deep: number }> = {
  1258: { of: 1004, deep: 1 },
  1257: { of: 1004, deep: 1 },
  1079: { of: 1005, deep: 1 },
  2000: { of: 1005, deep: 1 },
  1235: { of: 1005, deep: 2 },
};
/** Energy and what a pack prints with it; everything else is a vitamin or a mineral. */
const MACROS = new Set([1008, 1004, 1258, 1257, 1253, 1093, 1005, 1079, 2000, 1235, 1003]);

/**
 * How each line is set, as classes: how far in, and whether a heavy bar stands above it.
 * A line is only set in while it follows the one it belongs to, since a pack
 * may print them in another order; the bar is where the vitamins start.
 */
export function setting(lines: readonly { id: number }[]): string[] {
  const lastMacro = lines.reduce((at, l, i) => (MACROS.has(l.id) ? i : at), -1);
  let parent: number | null = null;
  return lines.map((l, i) => {
    const under = UNDER[l.id];
    const inside = under !== undefined && under.of === parent;
    if (!inside) parent = l.id;
    const deep = inside ? (under.deep === 2 ? " is-in is-in2" : " is-in") : "";
    return i > 0 && i === lastMacro + 1 ? `${deep} is-bar` : deep;
  });
}

/**
 * One line's typed text, read as what the pack says.
 *
 * A percentage becomes the amount it stands for here, for the preview, by the
 * backend's own figure for 1% (`info`). Saving converts it again from what
 * was printed, so this is a preview of the stored amount and never its source.
 */
export function resolve(id: number, row: Row, info: PercentBasis | null, fallback: number | null): Resolved {
  const t = row.text.trim();
  if (t === "") return { state: "none", lt: row.lt };

  const n = Number(t);
  if (!Number.isFinite(n) || n < 0) {
    return { state: "snag", why: "Not a figure a pack can print" };
  }

  if (row.pct) {
    if (!info) {
      return {
        state: "snag",
        why: "This kind of label has no Daily Value for it, so a percentage is not a figure. Type the amount",
      };
    }
    let per = info.per_percent;
    let form: Compound | null = null;
    if (per === null) {
      const f = info.forms.find((x) => x.form === row.form);
      if (!f) return { state: "snag", why: ASK[id] ?? "Say which form the pack names" };
      per = f.per_percent;
      form = f.form;
    }
    const base = { nutrient_id: id, printed_pct: n, label_form: form };
    if (row.lt) {
      if (n === 0) {
        return { state: "snag", why: "“less than 0%” is a claim of absence, not a bound" };
      }
      return {
        state: "under",
        upper: n * per,
        pct: n,
        value: { ...base, kind: row.ltKind, amount: null, upper: n * per },
      };
    }
    if (n === 0) {
      return {
        state: "zero",
        ceiling: 2 * per,
        pct: 0,
        value: { ...base, kind: "label_zero", amount: null, upper: 2 * per },
      };
    }
    return {
      state: "printed",
      amount: n * per,
      pct: n,
      value: { ...base, kind: "measured", amount: n * per, upper: null },
    };
  }

  if (row.lt) {
    if (n === 0) {
      return { state: "snag", why: "“less than 0” is a claim of absence, not a bound" };
    }
    return {
      state: "under",
      upper: n,
      value: { nutrient_id: id, kind: row.ltKind, amount: null, upper: n },
    };
  }

  if (n === 0) {
    const ceiling = CEILING[id] ?? fallback;
    if (ceiling === null || ceiling === undefined) {
      return { state: "snag", why: "A printed 0 here has no threshold to bound it with" };
    }
    return {
      state: "zero",
      ceiling,
      value: { nutrient_id: id, kind: "label_zero", amount: null, upper: ceiling },
    };
  }

  return {
    state: "printed",
    amount: n,
    value: { nutrient_id: id, kind: "measured", amount: n, upper: null },
  };
}

/**
 * A reading is offered only when it carries something a person could have typed
 * themselves. A `measured` with no amount, or a bound with no ceiling, is not a
 * figure — accepting it would blank the line while claiming to have filled it.
 */
export function usable(s: CustomNutrient): boolean {
  if (s.kind === "label_zero") return true;
  if (s.kind === "measured") return s.amount !== null && Number.isFinite(s.amount) && s.amount >= 0;
  return s.upper !== null && Number.isFinite(s.upper) && s.upper > 0;
}

/** A reading set against the line it lands on. */
export function offer(s: CustomNutrient, r: Resolved, unit: string): Offer {
  const reads = wording(s, unit);
  const typed = r.state === "printed" || r.state === "zero" || r.state === "under" ? r.value : null;

  if (typed !== null) {
    if (agree(typed, s)) return { s, reads, clash: null, agrees: true };
    return { s, reads, clash: wording(typed, unit), agrees: false };
  }
  if (r.state === "snag") {
    // Nothing usable is typed, but something IS typed. Treating that as an empty
    // line and taking the reading in bulk would erase a keystroke the user made.
    return { s, reads, clash: "something the app cannot read", agrees: false };
  }
  return { s, reads, clash: null, agrees: false };
}

/** How a value would be worded on a pack. */
function wording(n: CustomNutrient, unit: string): string {
  switch (n.kind) {
    case "measured":
      return `${fig(n.amount ?? 0)} ${unit}`;
    case "label_zero":
      return `0 ${unit}`;
    default:
      return `less than ${fig(n.upper ?? 0)} ${unit}`;
  }
}

/**
 * The same fact, not the same struct. Any two zeros agree whatever bound each
 * carries, because the bound is derived from the nutrient rather than read off the
 * pack — the pack printed a 0 either way, and a line that took one is stored as
 * the bound regardless of which shape the value arrived in.
 */
function agree(a: CustomNutrient, b: CustomNutrient): boolean {
  if (zeroish(a) && zeroish(b)) return true;
  if (a.kind !== b.kind) return false;
  return a.kind === "measured" ? a.amount === b.amount : a.upper === b.upper;
}

function zeroish(n: CustomNutrient): boolean {
  return n.kind === "label_zero" || (n.kind === "measured" && n.amount === 0);
}

export function build(
  lines: Line[],
  rows: Map<number, Row>,
  resolveRow: (id: number, row: Row) => Resolved,
): CustomNutrient[] {
  const out: CustomNutrient[] = [];
  for (const n of lines) {
    const r = resolveRow(n.id, rows.get(n.id) ?? BLANK);
    if (r.state === "none" || r.state === "snag") continue;
    out.push(r.value);
  }
  return out;
}

/**
 * The lines on screen, in the order the pack prints them.
 *
 * The fifteen always; then what else this pack carries. An older panel lists
 * Vitamins A and C straight after protein ("Vitamin A 10% • Vitamin C 4%,
 * Vitamin D 25% • Calcium 30%"), so they go there; anything else follows.
 */
export function linesFor(
  basis: DvBasis,
  table: PercentLine[] | null,
  added: Set<number>,
  have: Set<number>,
): Line[] {
  const spine: Line[] = LABEL_NUTRIENTS.map((n) => ({ id: n.id, name: n.name, unit: n.unit }));
  const extras: Line[] = (table ?? [])
    .filter(
      (t) =>
        !SPINE.has(t.nutrient_id) &&
        (added.has(t.nutrient_id) ||
          have.has(t.nutrient_id) ||
          (basis === "older" && OLDER_ALWAYS.includes(t.nutrient_id))),
    )
    .map((t) => ({ id: t.nutrient_id, name: t.name, unit: shown(t.unit) }));
  if (basis !== "older") return [...spine, ...extras];
  const ac = extras.filter((e) => OLDER_ALWAYS.includes(e.id));
  const rest = extras.filter((e) => !OLDER_ALWAYS.includes(e.id));
  const at = spine.findIndex((l) => l.id === 1114);
  return [...spine.slice(0, at), ...ac, ...spine.slice(at), ...rest];
}

/**
 * One stored or read value as a typed line. A `label_zero` becomes the "0" a person
 * would have typed, and `resolve` derives its bound again from the nutrient — so a
 * reading that arrives with no bound on it still saves as the right one.
 */
export function rowOf(saved: CustomNutrient): Row {
  // A line the pack printed as a percentage edits as that percentage: the
  // amount stored beside it is derived, and showing it would ask the user to
  // check a number that is not on the pack.
  if (saved.printed_pct !== undefined && saved.printed_pct !== null) {
    const pct = { pct: true, form: saved.label_form ?? null };
    switch (saved.kind) {
      case "measured":
        return { text: String(saved.printed_pct), lt: false, ltKind: "below_loq", ...pct };
      case "label_zero":
        return { text: "0", lt: false, ltKind: "below_loq", ...pct };
      case "below_loq":
      case "trace":
        return { text: String(saved.printed_pct), lt: true, ltKind: saved.kind, ...pct };
    }
  }
  const amount = { pct: false, form: null };
  switch (saved.kind) {
    case "measured":
      return { text: saved.amount === null ? "" : String(saved.amount), lt: false, ltKind: "below_loq", ...amount };
    case "label_zero":
      return { text: "0", lt: false, ltKind: "below_loq", ...amount };
    // A `trace` row cannot be typed here, but a food could carry one from
    // elsewhere. It edits as the bound it is, and keeps its own kind rather
    // than being quietly reclassified on the way back out.
    case "below_loq":
    case "trace":
      return { text: saved.upper === null ? "" : String(saved.upper), lt: true, ltKind: saved.kind, ...amount };
  }
}

/**
 * Re-read the lines from an outside change without discarding what is being
 * typed.
 *
 * Not every line is representable in the array this form emits. An armed "less
 * than" with no figure yet resolves to "none", so `build` sends nothing for it
 * and the armed state lives only here; so does text the app cannot read. A
 * plain reseed rebuilds all fifteen lines from the saved values alone and drops
 * both — and accepting a single suggestion IS an outside change, because the
 * parent owns the set and hands the whole array back. So one accept on the
 * sodium line would disarm a "less than" the user had pressed on trans fat, and
 * the 0.5 typed there afterwards would save as a measurement rather than as a
 * bound with no floor under it.
 *
 * A line is therefore only rebuilt when the value arriving for it differs from
 * the one that line already emits. Every id the change did not touch keeps its
 * text, its toggle and its caret.
 */
export function reseed(
  was: Map<number, Row>,
  nutrients: CustomNutrient[],
  resolveRow: (id: number, row: Row) => Resolved,
  blank: (id: number) => Row,
): Map<number, Row> {
  const by = new Map<number, CustomNutrient>();
  for (const n of nutrients) by.set(n.nutrient_id, n);

  // Every line either side knows about: the fifteen, anything typed here, and
  // anything arriving — Vitamin A on an older panel is not on the spine.
  const ids = new Set<number>([...LABEL_NUTRIENTS.map((n) => n.id), ...was.keys(), ...by.keys()]);
  const rows = new Map<number, Row>();
  for (const id of ids) {
    const row = was.get(id) ?? blank(id);
    const r = resolveRow(id, row);
    const ours = r.state === "none" || r.state === "snag" ? null : r.value;
    const theirs = by.get(id) ?? null;
    // Field by field rather than by serialisation: a value that arrived from
    // the scan carries the same facts in a different key order.
    const same =
      ours === null
        ? theirs === null
        : theirs !== null &&
          ours.kind === theirs.kind &&
          ours.amount === theirs.amount &&
          ours.upper === theirs.upper &&
          (ours.printed_pct ?? null) === (theirs.printed_pct ?? null) &&
          (ours.label_form ?? null) === (theirs.label_form ?? null);
    rows.set(id, same ? row : theirs ? rowOf(theirs) : blank(id));
  }
  return rows;
}

export function seed(nutrients: CustomNutrient[]): Map<number, Row> {
  const rows = new Map<number, Row>();
  for (const n of LABEL_NUTRIENTS) rows.set(n.id, BLANK);
  for (const n of nutrients) rows.set(n.nutrient_id, rowOf(n));
  return rows;
}

/**
 * Enough digits to check a transcription against the pack. Deliberately finer than
 * the dashboard's rounding: 30.23 g per 100 g shown as "30 g" would look like a
 * different number from the one just typed.
 */
export function fig(n: number): string {
  const r = n >= 100 ? Math.round(n) : n >= 10 ? Math.round(n * 10) / 10 : Math.round(n * 100) / 100;
  return r.toLocaleString();
}
