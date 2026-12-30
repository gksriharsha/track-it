/** A converted or scaled amount: two decimals is all the arithmetic is worth. */
export const figure = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 2 });

/** The unit as a supplement panel prints it. */
export const magnitude = (unit: string | undefined) => (unit === "ug" ? "mcg" : unit ?? "");

/**
 * An amount as a percentage of the Daily Value on a current US panel, or "" for
 * a nutrient that has none. `perPercent` is the backend's figure for 1%.
 */
export function percentText(amount: number, perPercent: number | null | undefined): string {
  if (!perPercent) return "";
  const pct = amount / perPercent;
  return pct > 0 && pct < 1 ? "<1%" : `${Math.round(pct).toLocaleString()}%`;
}
