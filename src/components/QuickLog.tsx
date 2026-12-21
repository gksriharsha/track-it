import { useCallback, useRef, useState } from "react";
import {
  addCountedLogEntry, addLogEntry, addMeasuredLogEntry, addSupplementLogEntry, deleteLogEntry, recallTags,
} from "../api";
import type { FrequentFood, Meal } from "../types";
import { dishLabel, oneTapName } from "../lib/foodForms";
import { useAnnounce } from "./UndoBar";

/**
 * Logging a food you have had before, in one tap.
 *
 * The app used to refuse this on principle: every shortcut opened the amount
 * step first, on the argument that a row which logged on one tap would be "a
 * button that writes to somebody's history out of a list they never asked to
 * have built". That objection is real, and it is answered rather than
 * overruled — by making the write visible before it happens and reversible
 * after it. The weight is printed ON the control, so nothing is logged that
 * the finger had not already read; and the moment it lands, the app's one bar
 * says what was written, with a way back, for eight seconds (see UndoBar.tsx).
 *
 * What is written is the same entry the long way round would have written: the
 * current food (read live, never the name the log remembers), the weight it was
 * last logged at, and the origin and cuisine the user themselves last gave it.
 * Nothing here guesses.
 */
/** Writes what a one-tap row stands for, and gives back the new entry's id. */
export async function writeFrequent(date: string, meal: Meal, f: FrequentFood): Promise<string> {
  // A supplement is counted, and has neither a cuisine nor an origin to recall.
  if (f.source_kind === "supplement" && f.supplement_id) {
    return addSupplementLogEntry(date, meal, f.supplement_id, f.description, f.last_units ?? 1);
  }
  const source =
    f.source_kind === "recipe" && f.recipe_id ? { recipeId: f.recipe_id }
      : f.source_kind === "cook" && f.cook_id ? { cookId: f.cook_id }
        : f.source_kind === "custom" && f.custom_food_id !== null ? { customFoodId: f.custom_food_id }
          : f.source_kind === "food" && f.fdc_id !== null ? { fdcId: f.fdc_id }
            : null;
  if (source === null) throw new Error("That shortcut has lost the food behind it, so nothing was logged.");
  // The user's own last answer for this food. A failure here is not a
  // reason to refuse the log: an untagged entry is a perfectly good
  // entry, and the tags can be set on it afterwards from Today.
  const tags = await recallTags(source).catch(() => ({ origin: null, cuisine: null }));
  // A drink last had by the can comes back by the can: measured in ml,
  // as the button says, rather than as the grams its sums ran on.
  // And three figs come back as three figs.
  // A restaurant dish is written with its place, so the day can tell a
  // biryani from one place from another's (see dishLabel).
  const written = f.restaurant ? dishLabel(f.description, f.place) : f.description;
  return f.last_pieces !== null && f.custom_food_id !== null
    ? addCountedLogEntry(date, meal, f.custom_food_id, written, f.last_pieces, tags)
    : f.last_ml !== null && f.custom_food_id !== null
      ? addMeasuredLogEntry(date, meal, f.custom_food_id, written, f.last_ml, tags)
      : addLogEntry(date, meal, source, written, f.last_grams, tags);
}

/** The key the wait is shown under while several are written at once. */
export const MANY = "many";

export function useQuickLog(date: string, meal: Meal, onLogged: () => void) {
  const announce = useAnnounce();
  /** The key of the row being written, so only it shows the wait. */
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /*
    The latest, not the one in force when the log was made. The bar outlives
    this screen, so its Undo can be pressed after the screen has re-rendered or
    gone; the callback it reaches must be today's, not a closure over a day the
    app has since moved off.
  */
  const onLoggedRef = useRef(onLogged);
  onLoggedRef.current = onLogged;

  /**
   * Several at once, each at the amount printed beside it, with one Undo for
   * the lot. One that fails stops the rest; what was written stays, and is
   * what the Undo takes back.
   */
  const logMany = useCallback(
    async (list: FrequentFood[], key: string = MANY): Promise<boolean> => {
      if (pending !== null || list.length === 0) return false;
      setPending(key);
      setError(null);
      const ids: string[] = [];
      let failed: string | null = null;
      try {
        for (const f of list) ids.push(await writeFrequent(date, meal, f));
      } catch (e) {
        failed = String(e);
        setError(failed);
      }
      setPending(null);
      if (ids.length === 0) return false;
      onLoggedRef.current();
      const first = list[0];
      announce({
        // In the words the button carried before it was pressed.
        message: ids.length === 1
          ? `${oneTapName(first)}, ${first.last_amount_label} added to ${meal}`
          : `${ids.length} added to ${meal}`,
        // Taking back an entry written seconds ago is removing it, not
        // rewriting history: nothing else can have been built on it yet.
        undo: async () => {
          for (const id of ids) await deleteLogEntry(id);
          onLoggedRef.current();
        },
      });
      return failed === null;
    },
    [announce, date, meal, pending],
  );

  /** True once the entry is written: a sheet it was pressed in can go. */
  const log = useCallback((f: FrequentFood) => logMany([f], f.key), [logMany]);

  return { log, logMany, pending, error };
}
