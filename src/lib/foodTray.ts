import type { FrequentFood } from "../types.ts";

/** Keep an unfinished edit (including an empty field) separate from the amount we can write. */
export interface TrayItem {
  food: FrequentFood;
  digits: string;
}

export function pickFood(food: FrequentFood): TrayItem {
  return { food, digits: String(food.last_pieces ?? food.last_ml ?? food.last_grams) };
}

export function trayUnit(f: FrequentFood): string {
  if (f.last_pieces !== null) return f.restaurant ? "portions" : "pieces";
  return f.last_ml !== null ? "ml" : "g";
}

/** Keep the original measurement method. Native logging converts counts and volume to mass. */
export function editedPortion({ food, digits }: TrayItem): FrequentFood | null {
  const raw = digits.trim().replace(",", ".");
  const value = Number(raw);
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(raw) || !Number.isFinite(value) || value <= 0) return null;
  if (value === (food.last_pieces ?? food.last_ml ?? food.last_grams)) return food;
  const field = food.last_pieces !== null ? "last_pieces" : food.last_ml !== null ? "last_ml" : "last_grams";
  const unit = trayUnit(food);
  const label = `${value} ${value === 1 && unit.endsWith("s") ? unit.slice(0, -1) : unit}`;
  return { ...food, [field]: value, last_amount_label: label };
}

/** Stop on the first error. Only the saved prefix belongs to Undo and must be removed before retry. */
export async function writeBatch<T>(list: readonly T[], write: (item: T) => Promise<string>) {
  const ids: string[] = [];
  try {
    for (const item of list) ids.push(await write(item));
    return { ids, error: null };
  } catch (err) {
    return { ids, error: String(err) };
  }
}
