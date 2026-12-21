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
