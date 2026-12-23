import type { Portion } from "../types";

/** The measure for what was eaten out of the bag and never weighed. */
export const HANDFUL = "handful";

/** What a cup of the food weighs, from the portions it carries; null where none is a plain cup. */
function cupGrams(portions: Portion[]): number | null {
  for (const p of portions) {
    const unit = (p.unit ?? "").trim();
    const said = (p.description ?? "").trim();
    // A cup of it ground or crushed says nothing of what a hand picks up.
    if (/crushed|ground|mashed|pur[eé]e/i.test(`${unit} ${said}`)) continue;
    if (/^cup\b/i.test(unit) && p.amount > 0) return p.gram_weight / p.amount;
    if (/^1 cup\b/i.test(said)) return p.gram_weight;
  }
  return null;
}

/**
 * A guess at what one handful of a food weighs, in grams — or null for a food
 * nobody picks up by the hand, which is one whose cup weighs 200 g or more:
 * milk, oil, curd, soup.
 *
 * A hand closes on less of a dense food than of a light one, though not in
 * proportion: about a quarter cup of nuts, about half a cup of crisps. Where
 * the food says what a cup of it weighs, the guess is 2.5 × √(that) — 30 g of
 * almonds, 14 g of cornflakes, 7 g of popcorn. Where it does not, an airy
 * snack is told by its name and taken as 15 g, and anything else as 25 g.
 */
// shortcut: a rule of thumb, out by up to half either way and blind to whose
// hand it is. A handful the person weighs once replaces it for that food; a
// table of measured handfuls would be the upgrade if the guesses prove poor.
export function handfulGrams(name: string, portions: Portion[]): number | null {
  const cup = cupGrams(portions);
  if (cup === null) return /\b(chips?|crisps?|puffs?|popcorn|pretzels?|crackers?)\b/i.test(name) ? 15 : 25;
  return cup >= 200 ? null : Math.max(5, Math.round(2.5 * Math.sqrt(cup)));
}
