import { dishObjects, isPlainObject, NEST_KEYS, readDish, splitKey, type PastedDish } from "./pastedDish.ts";

/** Ready to paste into ChatGPT or any LLM (works with dish names, Instagram reels, YouTube links, or restaurant orders). Bowls, plates, and ladles are handled locally. */
export function homeDishPrompt(description: string): string {
  return `Estimate nutrition for the dish below (from a name, Instagram reel, YouTube link, or description). Ask for the dish name if missing. If I don't know the exact recipe or cooking method, use a typical preparation and briefly explain the assumptions, including oil and moisture. Do not claim to know the ingredients or allergens.

Use the net cooked food weight I give you, excluding the bowl. If I don't give a cooked food weight, use 100 g. Set "grams" to that weight and give every nutrient for exactly those grams. I will weigh my own portion separately using my bowls, plates, or ladles.

Return only JSON in this format (one object, or an array of objects for multiple dishes). Use kcal for calories and the units in the keys. Give a single number per estimate. Leave unknown values null and use zero only for a known zero.
{"name":"","grams":null,"calories":null,"protein_g":null,"carbs_g":null,"fat_g":null,"saturated_fat_g":null,"trans_fat_g":null,"fiber_g":null,"sugars_g":null,"added_sugars_g":null,"sodium_mg":null,"cholesterol_mg":null,"potassium_mg":null,"calcium_mg":null,"iron_mg":null,"vitamin_d_mcg":null,"assumptions":""}

Dish, link, or details I know
${description.trim()}`;
}

export type HomeDishResult =
  | { ok: true; dish: PastedDish; assumptions: string }
  | { ok: false; error: string };

export interface UnifiedDish {
  dish: PastedDish;
  assumptions: string;
}

export type UnifiedDishResult =
  | { ok: true; dishes: UnifiedDish[] }
  | { ok: false; error: string };

const HOME_WEIGHTS = new Set([
  "basis", "nutrition basis", "basis grams", "total grams", "cooked grams", "total cooked grams", "batch grams",
  "cooked weight", "total cooked weight", "cooked food weight", "estimated cooked weight",
  "batch weight", "net weight", "food weight", "serving weight", "portion weight", "total weight", "weight",
]);

function isWeight(name: string, unit: string | null): boolean {
  // An unqualified yield could be a count of servings.
  if (name === "yield" || name === "cooked yield" || name === "total cooked yield") return unit === "g";
  return HOME_WEIGHTS.has(name.replace(/weight grams$/, "weight"));
}

const PER_100 = /^(?:nutrition|nutrients|macros)?per100(?:g|grams)(?:cooked)?$/;
const PER_SERVING = /^(?:nutrition|nutrients|macros)?per(?:portion|serving)$/;
const compact = (key: string) => key.toLowerCase().replace(/[\s_-]/g, "");
const MIXED = "Use either the totals for one cooked weight or figures for 100 g. Paste just one set of values.";

function parseOneObject(obj: Record<string, unknown>, keepPlace: boolean): HomeDishResult {
  let assumptions = "";
  const panels: Record<string, unknown>[] = [];
  let per100 = false;
  let perServing = false;
  let batchWeight = false;

  // Inspect only nutrition containers. Ingredient lists may contain their own
  // weights and panels that have no bearing on the cooked dish's totals.
  function separate(cur: Record<string, unknown>): Record<string, unknown> {
    const rest = { ...cur };
    for (const [key, value] of Object.entries(cur)) {
      const { name, unit } = splitKey(key);
      const basis = isPlainObject(value) ? compact(key)
        : (name === "basis" || name === "nutrition basis") && typeof value === "string" ? compact(value) : "";
      if (name === "assumptions" || name === "notes") {
        const items = Array.isArray(value) ? value : [value];
        const text = items.filter((v): v is string => typeof v === "string").join(" ").trim();
        if (text && (!assumptions || name === "assumptions")) assumptions = text;
      } else if (PER_100.test(basis) || PER_SERVING.test(basis)) {
        per100 ||= PER_100.test(basis);
        perServing ||= PER_SERVING.test(basis);
        if (isPlainObject(value)) panels.push(value);
        delete rest[key];
      } else if (isPlainObject(value) && NEST_KEYS.has(name)) {
        rest[key] = separate(value);
      } else if (value != null && (isWeight(name, unit) || name === "mass" || name === "grams")
          && !/^(serving|portion) /.test(name)) {
        batchWeight = true;
      }
    }
    return rest;
  }

  const totals = separate(obj);
  if (panels.length > 1 || (perServing && per100) || (panels.length && readDish(totals, ""))) {
    return { ok: false, error: MIXED };
  }
  if (perServing && batchWeight) {
    return { ok: false, error: "For per-serving nutrition, use serving_weight_g for one serving and remove the batch weight." };
  }
  const conflicts: string[] = [];
  const fields = panels.length ? { nutrition: totals, nutrients: panels[0] } : totals;
  const dish = readDish(fields, "", { isWeight, conflicts });
  if (!dish) return { ok: false, error: "Include at least one nutrient estimate, such as calories or protein_g." };
  if (conflicts.length) return { ok: false, error: `Different values for ${conflicts[0]}. Keep only one value.` };
  if (per100) {
    if (dish.grams !== null && dish.grams !== 100) return { ok: false, error: MIXED };
    dish.grams = 100;
  }
  if (!keepPlace) dish.place = null;
  return { ok: true, dish, assumptions };
}

/** A single form has one denominator. Retain missing weights for the user to
 * fill in and never add a per-100 g panel to a whole dish's totals. */
export function parseHomeDish(raw: string): HomeDishResult {
  const parsed = dishObjects(raw);
  if (!parsed.ok) return parsed;
  if (parsed.objects.length !== 1) {
    return { ok: false, error: "Paste one home-cooked dish at a time." };
  }
  return parseOneObject(parsed.objects[0], false);
}

/** Unified parser for the first-class AI JSON food input: accepts a single
 * dish or an array/list of dishes (preserving restaurant/place if present). */
export function parseUnifiedDishes(raw: string): UnifiedDishResult {
  const parsed = dishObjects(raw);
  if (!parsed.ok) return parsed;
  const dishes: UnifiedDish[] = [];
  for (let i = 0; i < parsed.objects.length; i++) {
    const one = parseOneObject(parsed.objects[i], true);
    if (!one.ok) {
      return {
        ok: false,
        error: parsed.objects.length > 1 ? `Dish ${i + 1}: ${one.error}` : one.error,
      };
    }
    dishes.push({ dish: one.dish, assumptions: one.assumptions });
  }
  return { ok: true, dishes };
}
