/** The small sums behind rearranging a day: an order being dragged, and the way back from a move. */
import type { Meal } from "../types";

/** `item` put where `onto` stands, the rest keeping their order. */
export function shifted<T>(list: readonly T[], item: T, onto: T): T[] {
  const from = list.indexOf(item);
  const to = list.indexOf(onto);
  if (from < 0 || to < 0 || from === to) return [...list];
  const out = list.filter((x) => x !== item);
  out.splice(to, 0, item);
  return out;
}

/** Entries by the day and sitting they stand in: what an undone move puts each lot back to. */
export function byPlace(entries: readonly { id: string; logged_on: string; meal: Meal | null }[]) {
  const out: { logged_on: string; meal: Meal | null; ids: string[] }[] = [];
  for (const e of entries) {
    const at = out.find((p) => p.logged_on === e.logged_on && p.meal === e.meal);
    if (at) at.ids.push(e.id);
    else out.push({ logged_on: e.logged_on, meal: e.meal, ids: [e.id] });
  }
  return out;
}

/** Moving changes the meal in place unless a new date is chosen. A copy needs an explicit date. */
export function initialDays(mode: "move" | "copy" | null, source: string): string[] {
  return mode === "move" ? [source] : [];
}

export function chooseDay(days: string[], iso: string, multiple: boolean): string[] {
  if (!multiple) return [iso];
  return days.includes(iso) ? days.filter((d) => d !== iso) : [...days, iso].sort();
}

/** Supplements are individually logged unless the person opts in to copying them. */
export function repeatable<T extends { source_kind: string; id?: string }>(entries: readonly T[], included: readonly string[] = []): T[] {
  return entries.filter((e) => e.source_kind !== "water" &&
    (e.source_kind !== "supplement" || (e.id !== undefined && included.includes(e.id))));
}
