import { useCallback, useEffect, useState } from "react";
import { deleteRecipe, listRecipes } from "../api";
import RecipeBuilder from "./RecipeBuilder";
import { useHashSheet, useHashSheetValue } from "../lib/hashSheet";
import { plural } from "../lib/nutrient";
import type { Recipe } from "../types";
import { AddRow, BoardRow, RowSheet, useFresh } from "../components/Board";
import ScreenHead from "../components/ScreenHead";

/**
 * Saved recipes. A recipe is stored as ingredients in proportion rather than as
 * a nutrient snapshot — that is what lets a logged dish show what went into it,
 * and what makes its gaps honest: an ingredient with no composition data stays
 * visible and keeps counting against the day's coverage.
 *
 * What is here is the ideal. What was actually made — this batch, at this
 * scale, minus the hing — is a cook, and it is a portion of that which is
 * logged.
 */
interface Props {
  /** Back to the Library. */
  onBack: () => void;
  /** Open the cook sheet on a fresh pot of this recipe. */
  onCook: (recipeId: string) => void;
}

export default function Recipes(p: Props) {
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /*
    The builder is held in the hash, as `builder=new`, rather than in state.

    It covers the whole screen, so it reads as a screen of its own, and Back
    from it is expected to land on this list. Held in state it was invisible
    to history: the Android gesture went past it and took the person out of
    Recipes altogether. As a history entry, Back closes the builder and
    nothing else, and Cancel and Save close it the same way.

    Its own param rather than the shared `sheet` one, because `sheet` is
    swapped in place by whichever sheet opens next, and this is not one of
    those sheets.
  */
  const builder = useHashSheet("builder", "new");

  const load = useCallback(async () => {
    try {
      setRecipes(await listRecipes());
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function remove(id: string, name: string) {
    if (!window.confirm(`Delete “${name}”? Days that already used it keep their entries.`)) return;
    await deleteRecipe(id);
    load();
  }

  const list = recipes;
  /** The recipe whose row was tapped, in the hash so Back closes its sheet. */
  const row = useHashSheetValue("row");
  const picked = list.find((r) => r.id === row.value) ?? null;
  const fresh = useFresh(list.map((r) => r.id));

  if (builder.open) {
    return (
      <RecipeBuilder
        onCancel={builder.hide}
        // Going back is what closes the builder. This screen stayed mounted
        // while it was open, so its own load on mount will not run again, and
        // the list is reloaded here to show the recipe just saved.
        onDone={() => { builder.hide(); load(); }}
      />
    );
  }

  return (
    <div className="screen">
      <ScreenHead title="Recipes" onBack={p.onBack} />

      {error && <p className="alert" role="alert">{error}</p>}

      {loading ? (
        <div className="tiles">
          {[0, 1, 2].map((i) => <div className="tile" key={i}><div className="skel skel--row" style={{ width: `${70 - i * 12}%` }} /></div>)}
        </div>
      ) : list.length === 0 ? (
        <div className="empty">
          <h3>No recipes yet</h3>
          <p>Save a dish you cook often, and log a bowl of it without weighing each ingredient.</p>
          <button className="btn" onClick={builder.show}>Build your first recipe</button>
        </div>
      ) : (
        <div className="tiles" aria-label="Saved recipes">
          {list.map((r) => (
            <BoardRow key={r.id} glyph="pot" tone="cook" fresh={fresh.has(r.id)}
              title={r.name}
              sub={r.ingredients.slice(0, 3).map((i) => i.description).join(", ")
                + (r.ingredients.length > 3 ? ` +${r.ingredients.length - 3}` : "")}
              // The written batch, not a promise about the next one.
              figure={Math.round(r.yield_g).toLocaleString()} unit="g"
              onClick={() => row.show(r.id)} />
          ))}
          <AddRow label="New recipe" onClick={builder.show} />
        </div>
      )}

      <RowSheet open={picked !== null} onClose={row.hide} title={picked?.name ?? ""}
        actions={picked ? [
          // The primary action on a recipe is to cook it. Logging straight off
          // the written batch is still there in Add food.
          { label: "Cook this", glyph: "pot", onClick: () => p.onCook(picked.id) },
          { label: "Delete", glyph: "bin", danger: true, onClick: () => { row.hide(); remove(picked.id, picked.name); } },
        ] : []}>
        {picked && (
          <div className="info__body" style={{ marginBottom: "var(--s4)" }}>
            {/* The servings count is shown only where the user gave one, and
                reads as their note rather than a property of the dish: never
                write `?? 4` here to make the sentence tidier. */}
            <p className="tnum">
              Comes out at {Math.round(picked.yield_g).toLocaleString()} g,{" "}
              {plural(picked.ingredients.length, "ingredient")}
              {picked.ingredients.some((i) => i.optional) && `, ${picked.ingredients.filter((i) => i.optional).length} optional`}
              {picked.servings !== null && `, usually feeds ${picked.servings}`}.
            </p>
            <p>{picked.ingredients.map((i) => i.description).join(", ")}</p>
            {picked.ingredients.some((i) => i.fdc_id === null) && (
              <p>
                {plural(picked.ingredients.filter((i) => i.fdc_id === null).length, "ingredient")} without
                composition data, so what they add counts as unmeasured.
              </p>
            )}
          </div>
        )}
      </RowSheet>
    </div>
  );
}
