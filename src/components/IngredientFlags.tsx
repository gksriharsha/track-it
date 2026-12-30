import { useEffect, useMemo, useState } from "react";
import { getGoals, listAllergens } from "../api";
import { findAllergens, group } from "../lib/allergens";
import { nonVegetarian } from "../lib/vegetarian";
import "../screens/Pack.css";

/**
 * Above an ingredient list: a line for each of the user's allergens it names,
 * and for what is not vegetarian when the profile says "Only vegetarian". The
 * mark is solid when the list names it and open when it only may, and beside
 * it are the words the pack printed for it. Reads the box as it stands, so a
 * corrected word clears its line as it is typed.
 */
export default function IngredientFlags({ text }: { text: string }) {
  const [vegOnly, setVegOnly] = useState(false);
  const [allergens, setAllergens] = useState<string[]>([]);
  useEffect(() => {
    getGoals().then((g) => setVegOnly(g.profile.vegetarian_only), () => setVegOnly(false));
    listAllergens().then(setAllergens, () => setAllergens([]));
  }, []);

  const flags = useMemo(() => [
    ...group(findAllergens(text, allergens)).map((a) => ({
      name: a.allergen,
      says: a.sure ? "in the list" : "may contain",
      more: a.words.length > 0 ? `printed as ${a.words.join(", ")}` : "",
      sure: a.sure,
    })),
    // "471 (mono- and diglycerides)" is the number, and its name beside it.
    ...(vegOnly ? nonVegetarian(text) : []).map((f) => ({
      name: f.word.replace(/ \(.*\)$/, ""),
      says: f.sure ? "not vegetarian" : "may not be vegetarian",
      more: f.word.match(/ \((.*)\)$/)?.[1] ?? "",
      sure: f.sure,
    })),
  ], [text, allergens, vegOnly]);
  if (flags.length === 0) return null;

  return (
    <div role="status">
      <ul className="flags">
        {flags.map((f) => (
          <li key={`${f.name}-${f.says}`} className={f.sure ? "flag" : "flag is-maybe"}>
            <span className="flag__name">{f.name}</span>
            <span className="flag__says">{[f.more, f.says].filter(Boolean).join(", ")}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
