import { useCallback, useEffect, useState } from "react";
import { deleteRecipe, listRecipes } from "../api";
import RecipeBuilder from "./RecipeBuilder";
import { useHashSheetValue } from "../lib/hashSheet";
import { pct, plural } from "../lib/nutrient";
import type { Recipe, RecipeIngredient } from "../types";
import { Plus } from "../components/Dock";
import { ingredientColours, shownG, Strip } from "../components/IngredientDial";
import { ActionSheet, Panel, useFresh } from "../components/Label";
import ScreenHead from "../components/ScreenHead";
import Tape from "../components/Tape";
import { Total } from "../components/WeightField";
import "./Cooking.css";

/** Ingredients named on a recipe's line; the rest are counted. */
const NAMED = 3;

const known = (i: RecipeIngredient) => i.fdc_id !== null || i.custom_food_id !== null;

/** A recipe's lines heaviest first, and the colour each has on the list and on its sheet alike. */
function drawn(r: Recipe) {
  const lines = [...r.ingredients].sort((a, b) => b.raw_g - a.raw_g);
  const colours = ingredientColours(lines.map((i) => ({ name: i.description, known: known(i) })));
  return { lines, colourOf: new Map(lines.map((i, n) => [i.id, colours[n]])) };
}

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
  // One history entry for a recipe and the editor it opens. Changing the
  // value replaces the entry, so Back and Save both land on the list.
  const builder = useHashSheetValue("builder");
  const create = () => builder.show("new");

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
    try {
      await deleteRecipe(id);
      await load();
    } catch (e) {
      setError(String(e));
    }
  }

  const route = builder.value;
  const picked = recipes.find((r) => route === `view:${r.id}`);
  const source = recipes.find((r) => route === `edit:${r.id}` || route === `copy:${r.id}`);
  const fresh = useFresh(recipes.map((r) => `${r.id}:${r.revision}`));

  if (route === "new" || source) {
    return (
      <RecipeBuilder
        key={route}
        recipe={source}
        copy={route?.startsWith("copy:") === true}
        onCancel={() => { builder.hide(); if (source) load(); }}
        // Going back is what closes the builder. This screen stayed mounted
        // while it was open, so its own load on mount will not run again, and
        // the list is reloaded here to show the recipe just saved.
        onDone={() => { builder.closeIf(route); load(); }}
      />
    );
  }

  return (
    <div className="screen">
      <ScreenHead title="Recipes" onBack={p.onBack}
        action={recipes.length > 0 && <button type="button" className="key key--sm" onClick={create}><Plus size={14} /> New recipe</button>} />

      {error && <p className="alert" role="alert">{error}</p>}

      {loading ? (
        <div aria-busy="true" aria-label="Loading recipes">
          {[0, 1, 2].map((i) => <div className="skel" key={i} style={{ width: `${70 - i * 12}%` }} />)}
        </div>
      ) : recipes.length === 0 ? (!error && (
        <div className="empty">
          <h3>No recipes yet</h3>
          <p>Save a dish you cook often, and log a bowl of it without weighing each ingredient.</p>
          <button type="button" className="key key--main" onClick={create}>Write a recipe</button>
        </div>
      )) : (
        <ul className="ck-recipes" aria-label="Saved recipes">
          {recipes.map((r) => (
            <RecipeLine key={r.id} recipe={r} fresh={fresh.has(`${r.id}:${r.revision}`)}
              onOpen={() => builder.show(`view:${r.id}`)} onCook={() => p.onCook(r.id)} />
          ))}
        </ul>
      )}

      <ActionSheet open={!!picked} onClose={builder.hide} title={picked?.name ?? ""}
        actions={picked ? [
          // The primary action on a recipe is to cook it. Logging straight off
          // the written batch is still there in Add food.
          { label: "Cook this", onClick: () => p.onCook(picked.id) },
          { label: "Edit", onClick: () => builder.show(`edit:${picked.id}`) },
          { label: "Duplicate", onClick: () => builder.show(`copy:${picked.id}`) },
          { label: "Delete", danger: true, onClick: () => { builder.hide(); remove(picked.id, picked.name); } },
        ] : []}>
        {picked && <Written recipe={picked} />}
      </ActionSheet>
    </div>
  );
}

/** A recipe on the list: its proportions as one strip, and the key that cooks it. */
function RecipeLine({ recipe: r, fresh, onOpen, onCook }: {
  recipe: Recipe;
  fresh: boolean;
  onOpen: () => void;
  onCook: () => void;
}) {
  const { lines, colourOf } = drawn(r);
  return (
    <li className={fresh ? "ck-recipe is-fresh" : "ck-recipe"}>
      <button type="button" className="ck-recipe__open" aria-haspopup="dialog" onClick={onOpen}>
        <span className="ck-recipe__name">{r.name}</span>
        {/* The written batch, not a promise about the next one. */}
        <span className="line__sub tnum">Comes out at {Math.round(r.yield_g).toLocaleString()} g, {plural(lines.length, "ingredient")}</span>
        <Strip parts={lines.map((i) => ({ colour: colourOf.get(i.id)!, grams: i.raw_g }))} />
        <span className="ck-recipe__in">
          {lines.slice(0, NAMED).map((i) => (
            <span key={i.id}><i aria-hidden style={{ background: colourOf.get(i.id) }} />{brief(i.description)}</span>
          ))}
          {lines.length > NAMED && <span>and {lines.length - NAMED} more</span>}
        </span>
      </button>
      <button type="button" className="key ck-recipe__cook" aria-label={`Cook ${r.name}`} onClick={onCook}>Cook</button>
    </li>
  );
}

/** A recipe as written: what goes in on a tape by raw weight, and what it comes out at. */
function Written({ recipe: r }: { recipe: Recipe }) {
  const rawG = r.ingredients.reduce((a, i) => a + i.raw_g, 0);
  const { colourOf } = drawn(r);
  const unknown = r.ingredients.filter((i) => !known(i)).length;
  return (
    <div>
      <Panel title="Goes in, raw" figure={shownG(rawG)} unit="g">
        <div className="ck-made">
          <Tape items={r.ingredients.map((i) => ({ id: i.id, colour: colourOf.get(i.id)!, value: i.raw_g }))}>
            {r.ingredients.map((i) => (
              <div className="line" data-tape={i.id} key={i.id}>
                <span>
                  <span className="line__name">{i.description}</span>
                  <span className="line__sub tnum">
                    {[rawG > 0 && pct(i.raw_g / rawG), i.optional && "optional", i.to_taste && "to taste",
                      !known(i) && "no composition data"].filter(Boolean).join(", ")}
                  </span>
                </span>
                <span className="line__fig fig">{shownG(i.raw_g)}<small> g</small></span>
              </div>
            ))}
          </Tape>
        </div>
      </Panel>
      {/* The servings count is shown only where the user gave one, and
          reads as their note rather than a property of the dish: never
          write `?? 4` here to make the sentence tidier. */}
      <Total name="Comes out at" figure={Math.round(r.yield_g).toLocaleString()}
        sub={r.servings !== null && `Usually feeds ${r.servings}`} />
      {unknown > 0 && (
        <p className="panel__note">
          {plural(unknown, "ingredient")} without composition data, so what {unknown === 1 ? "it adds" : "they add"} counts
          as unmeasured.
        </p>
      )}
    </div>
  );
}

/** Enough of a reference name to know it by: "Tomatoes, red" of "Tomatoes, red, ripe, raw, year round average". */
const brief = (description: string) => description.split(/, /).slice(0, 2).join(", ");
