/** Two browser fixtures from data/typical/, shared by search, preview and log. */
import type { TypicalRecipe } from "../types";
import type { Part } from "./mockEnergy";
import { measured, unmeasured } from "./mockEnergy.ts";

export const TYPICAL: TypicalRecipe[] = [
  {
    fdc_id: 100000001, name: "Idli", cooked_g: 960, piece_noun: "idli", piece_g: 40, source: "INDB ASC144",
    note: "Steamed. Parboiled rice and urad dal, 3 to 1, soaked, ground and fermented.",
    lines: [
      { ingredient: "Parboiled rice", fdc_id: 169758, raw_g: 300, role: "food", cooking_fat: false, note: null },
      { ingredient: "Urad dal", fdc_id: 174259, raw_g: 100, role: "food", cooking_fat: false, note: null },
      { ingredient: "Salt", fdc_id: 173468, raw_g: 6, role: "food", cooking_fat: false, note: null },
      { ingredient: "Water", fdc_id: null, raw_g: 554, role: "water", cooking_fat: false, note: "ground into the batter" },
    ],
  },
  {
    fdc_id: 100000005, name: "Gunta ponganalu", cooked_g: 544, piece_noun: "piece", piece_g: 22, source: "no source",
    note: "Leftover dosa batter with onion, chilli and ginger, cooked in a ponganalu pan with a little oil.",
    lines: [
      { ingredient: "Parboiled rice", fdc_id: 169758, raw_g: 200, role: "food", cooking_fat: false, note: null },
      { ingredient: "Urad dal", fdc_id: 174259, raw_g: 65, role: "food", cooking_fat: false, note: null },
      { ingredient: "Onion", fdc_id: 170000, raw_g: 80, role: "food", cooking_fat: false, note: null },
      { ingredient: "Green chilli", fdc_id: 170497, raw_g: 8, role: "food", cooking_fat: false, note: null },
      { ingredient: "Ginger", fdc_id: 169231, raw_g: 5, role: "food", cooking_fat: false, note: null },
      { ingredient: "Coriander leaves", fdc_id: 169997, raw_g: 5, role: "food", cooking_fat: false, note: null },
      { ingredient: "Cumin seeds", fdc_id: 170923, raw_g: 1, role: "food", cooking_fat: false, note: null },
      { ingredient: "Curry leaves", fdc_id: null, raw_g: 2, role: "no data", cooking_fat: false, note: null },
      { ingredient: "Salt", fdc_id: 173468, raw_g: 4, role: "food", cooking_fat: false, note: null },
      { ingredient: "Oil", fdc_id: 171025, raw_g: 30, role: "food", cooking_fat: true, note: "in the pan, about 1 g a piece" },
      { ingredient: "Water", fdc_id: null, raw_g: 300, role: "water", cooking_fat: false, note: "ground into the batter" },
    ],
  },
];

// The bundled reference rows per 100 g. Gaps stay unmeasured even here.
// In particular adjusting cooking oil should never add protein to the preview.
const PER_100: Record<number, Partial<Record<"energy" | "protein" | "carbs" | "fat", number>>> = {
  169758: { energy: 374, protein: 7.51, carbs: 80.89, fat: 1.03 },
  174259: { energy: 341, protein: 25.21, carbs: 58.99, fat: 1.64 },
  170000: { energy: 40, protein: 1.1, carbs: 9.34, fat: 0.1 },
  170497: { energy: 40, protein: 2, carbs: 9.46, fat: 0.2 },
  169231: { energy: 80, protein: 1.82, carbs: 17.77, fat: 0.75 },
  169997: { energy: 23, protein: 2.13, carbs: 3.67, fat: 0.52 },
  170923: { energy: 375, protein: 17.81, carbs: 44.24, fat: 22.27 },
  173468: { energy: 0 },
  171025: { energy: 884, fat: 100 },
};

export function typicalParts(t: TypicalRecipe, grams: number, oil = 1, nutrient: keyof typeof PER_100[number] = "energy"): Part[] {
  if (![0, 0.5, 1, 1.5].includes(oil) || (oil !== 1 && !t.lines.some((l) => l.cooking_fat))) {
    throw new Error("This cooking fat adjustment is unavailable.");
  }
  return t.lines.filter((l) => l.role !== "water" && (!l.cooking_fat || oil > 0)).map((l) => {
    const g = l.raw_g * grams / t.cooked_g * (l.cooking_fat ? oil : 1);
    const per = l.fdc_id === null ? undefined : PER_100[l.fdc_id]?.[nutrient];
    return per === undefined ? unmeasured(l.ingredient, g) : measured(l.ingredient, l.fdc_id, g, per * g / 100);
  });
}
