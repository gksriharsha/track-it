import { useEffect, useRef, useState } from "react";
import { saveRecipe, searchFoods } from "../api";
import TagPicker from "../components/TagPicker";
import { pct } from "../lib/nutrient";
import { foodColour } from "../lib/foodColour";
import { displayName, familyOf, formName, formsLine, ingredientOf, rawFirst } from "../lib/foodForms";
import type { Origin } from "../types";
import type { FoodFamily, FoodForm, FoodHit, Recipe, RecipeIngredient, RecipeServing } from "../types";
import { SOURCE_LABEL } from "../types";
import { Plus } from "../components/Dock";
import FormChips from "../components/FormChips";
import Glyph from "../components/Glyph";
import Info from "../components/Info";
import { ingredientColours, shownG, Strip } from "../components/IngredientDial";
import { Line, Panel } from "../components/Label";
import ScreenHead from "../components/ScreenHead";
import Tape from "../components/Tape";
import "./Cooking.css";

interface Draft {
  key: string;
  /** A reference food. Null when this line is one of the user's own instead. */
  fdcId: number | null;
  /** One of the user's own foods. Never set alongside `fdcId`. */
  ownId: string | null;
  /** The full USDA description, or the food's own name: what is saved. */
  description: string;
  /**
   * What the line says: "Mungo beans, raw" for one form of a food that comes
   * in several. Absent on a draft saved before it existed, which shows the
   * description instead.
   */
  name?: string;
  /** Weighed before it goes in. The only weight a line has — see below. */
  raw: string;
  source: string;
  /** Whether the dish survives without this line. See `RecipeIngredient`. */
  optional: boolean;
  /**
   * Added by feel: salt, oil, ghee. The weight is then what you would write,
   * and each pot gets it times what your pantry shows. Absent on a draft
   * saved before this existed, which reads as false.
   */
  toTaste?: boolean;
}

/**
 * Build a recipe: ingredients in proportion to one another.
 *
 * A recipe here is an intention, not a measurement. It records what the dish
 * is meant to be — which ingredients, in what ratio, and which of them may be
 * skipped. How much you actually make, and what you actually put in on the
 * day, belongs to a cook.
 *
 * That is why there is no servings field. The same dal feeds two on a weeknight
 * and six when there are guests, so a count demanded here would be a number the
 * recipe cannot honestly carry.
 *
 * Every ingredient is weighed once, raw, because that is the only state in
 * which a single ingredient can be put on a scale. Once it is cooked it is part
 * of one mixed dish, and nobody can lift the rajma back out of a finished curry
 * to weigh it apart from the onions.
 *
 * The raw-to-cooked change is still real and still large — dry rajma roughly
 * triples, and a katori of cooked beans read as if it were dry overstates its
 * nutrients about threefold, the single largest avoidable error in tracking
 * Indian food. It is handled by asking for ONE cooked weight for the whole
 * dish, which is one weighing of one pot, and dividing by that. Nutrient mass
 * is conserved through cooking; concentration is not. See D22.
 */
/**
 * A half-built recipe is real work. The builder is a history entry of its own
 * (held by `Recipes`), so the Android back gesture closes it
 * and lands on the recipe list — and an accidental swipe unmounts it just the
 * same, which would lose an ingredient list someone just typed. The draft is
 * mirrored to sessionStorage and restored on return, which is kinder than a
 * confirmation dialog on every exit. Only Discard draft, which asks first, and a
 * successful save throw it away.
 *
 * The key is versioned. A draft written before ingredients could be optional
 * has rows of the wrong shape, and restoring one would put `undefined` where a
 * boolean belongs; a new key lets the old draft expire untouched rather than
 * being half-read.
 */
const DRAFT_KEY = "trackit.recipe-draft.v3";

type Persisted = {
  name: string;
  rows: Draft[];
  /** What the dish comes out at, cooked. Carried so a reload keeps it. */
  yieldG?: string;
  servingOpts: RecipeServing[];
  /** Carried in the draft too, or a reload silently forgets what was answered. */
  defaultOrigin?: Origin | null;
  defaultCuisine?: string | null;
  /** Keep the original version across Back, even if a newer one syncs in. */
  revision?: number;
  notes?: string | null;
  servings?: number | null;
};

function loadDraft(key: string): Persisted | null {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as Persisted) : null;
  } catch {
    return null;
  }
}

function fromRecipe(recipe: Recipe, copy: boolean): Persisted {
  return {
    name: copy ? `${recipe.name} (copy)` : recipe.name,
    rows: recipe.ingredients.map((i) => ({
      key: i.id, fdcId: i.fdc_id, ownId: i.custom_food_id, description: i.description,
      raw: String(i.raw_g), optional: i.optional, toTaste: i.to_taste,
      source: i.custom_food_id !== null ? "yours" : i.fdc_id === null ? "no nutrition data" : "reference",
    })),
    yieldG: String(recipe.yield_g),
    servingOpts: recipe.serving_options,
    defaultOrigin: recipe.default_origin,
    defaultCuisine: recipe.default_cuisine,
    revision: recipe.revision,
    notes: recipe.notes,
    servings: recipe.servings,
  };
}

interface Props {
  recipe?: Recipe;
  copy: boolean;
  onDone: () => void;
  onCancel: () => void;
}

export default function RecipeBuilder({ recipe, copy, onDone, onCancel }: Props) {
  const editing = recipe && !copy;
  const draftKey = recipe ? `${DRAFT_KEY}.${copy ? "copy" : "edit"}.${recipe.id}` : DRAFT_KEY;
  const [original] = useState(() => recipe ? fromRecipe(recipe, copy) : null);
  const [restored] = useState(() => loadDraft(draftKey));
  const seed = restored ?? original;
  const [name, setName] = useState(seed?.name ?? "");
  const [rows, setRows] = useState<Draft[]>(seed?.rows ?? []);
  /**
   * What the whole dish weighs once it is cooked — the one cooked measurement
   * a recipe asks for, and the figure every portion is divided by.
   */
  const [yieldG, setYieldG] = useState(seed?.yieldG ?? "");
  const [servingOpts, setServingOpts] = useState<RecipeServing[]>(seed?.servingOpts ?? []);
  const [soLabel, setSoLabel] = useState("");
  const [soGrams, setSoGrams] = useState("");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<FoodHit[]>([]);
  const [error, setError] = useState<string | null>(null);
  /** The id of the field that stopped a save, or null when the store did. */
  const [wrong, setWrong] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** The ingredient just added, whose weight is asked for next. */
  const [added, setAdded] = useState<string | null>(null);
  /** The one ingredient showing its flags and Remove. */
  const [openKey, setOpenKey] = useState<string | null>(null);
  /**
   * What this dish usually is. A DEFAULT for the picker only — it pre-fills the
   * tags the first time the recipe is logged and is never written into an entry
   * that already exists. Asking here is the user's own statement about their own
   * construct, which is why reference foods get no equivalent.
   */
  const [defaultOrigin, setDefaultOrigin] = useState<Origin | null>(seed?.defaultOrigin ?? null);
  const [defaultCuisine, setDefaultCuisine] = useState<string | null>(seed?.defaultCuisine ?? null);
  const seq = useRef(0);
  const keyPrefix = useRef(Date.now());
  const nextKey = useRef(0);

  // Merely opening an existing recipe must not leave a draft that hides
  // edits received from the household on the next visit.
  const changed = original
    ? name !== original.name || rows !== original.rows || yieldG !== original.yieldG
      || servingOpts !== original.servingOpts || defaultOrigin !== original.defaultOrigin
      || defaultCuisine !== original.defaultCuisine
    : !!(name || rows.length || yieldG || servingOpts.length || defaultOrigin || defaultCuisine);
  useEffect(() => {
    const draft: Persisted = { ...seed, name, rows, yieldG, servingOpts, defaultOrigin, defaultCuisine };
    try {
      if (changed) sessionStorage.setItem(draftKey, JSON.stringify(draft));
      else sessionStorage.removeItem(draftKey);
    } catch {
      // Private mode or blocked storage: the draft simply is not kept.
    }
  }, [draftKey, seed, changed, name, rows, yieldG, servingOpts, defaultOrigin, defaultCuisine]);

  // What stopped the last save is being put right.
  useEffect(() => { setError(null); setWrong(null); }, [name, rows, yieldG]);

  function clearDraft() {
    try { sessionStorage.removeItem(draftKey); } catch { /* nothing to clean up */ }
  }

  // An ingredient may be a reference food OR one of the user's own. Search
  // already ranks their own first, and they are the better answer for anything
  // that came out of a packet — the generic entry is a stranger's version of it.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setHits([]); return; }
    const mine = ++seq.current;
    const t = setTimeout(() => {
      // Eight foods, each one row however many forms it comes in, those
      // with a form to weigh raw ahead of those only ever cooked.
      searchFoods(q, 8)
        .then((r) => {
          if (mine !== seq.current) return;
          setHits(rawFirst(r));
        })
        .catch((e) => setError(String(e)));
    }, 160);
    return () => clearTimeout(t);
  }, [query]);

  /** What goes in, added up. Not the yield — these are raw weights. */
  const rawInG = rows.reduce((a, r) => a + (Number(r.raw) || 0), 0);
  const yieldNum = Number(yieldG);
  const haveYield = yieldG.trim() !== "" && Number.isFinite(yieldNum) && yieldNum > 0;
  /**
   * A line's share of the ingredients, which is the proportion the recipe is
   * really made of. Computed from the raw weights, because those are the
   * weights the recipe is written in — and returned as null rather than 0 while
   * the line has no weight, since a share of "0%" would read as a claim about
   * the ingredient.
   */
  const shareOf = (r: Draft): number | null =>
    Number(r.raw) > 0 ? Number(r.raw) / rawInG : null;

  function addHit(h: FoodHit) {
    // One or the other. A hit always carries exactly one of the two, and a hit
    // carrying neither is not a food anything could be stored for. A food in
    // several forms goes in as its uncooked one, unless the words typed named
    // another: every line here is weighed raw. Its line, opened, offers the
    // others.
    const { fdcId, ownId, description, name } = ingredientOf(h, query);
    if (fdcId === null && ownId === null) return;
    const key = `${fdcId ?? ownId}-${keyPrefix.current}-${++nextKey.current}`;
    setRows((rs) => [
      ...rs,
      {
        key,
        fdcId,
        ownId,
        description,
        name,
        raw: "100",
        // Said plainly rather than as a data-type code: "yours" is the fact
        // that matters about this line, and it is the reason its panel has
        // holes in it where a reference food's would not.
        source: ownId !== null
          ? h.brand ? `yours, ${h.brand}` : "yours"
          : SOURCE_LABEL[h.data_type] ?? h.data_type,
        // Required until the user says otherwise. Nothing may guess that a
        // small line is skippable — "optional" is a claim about the dish.
        optional: false,
      },
    ]);
    setAdded(key);
    setQuery(""); setHits([]);
  }

  function addUntracked() {
    const label = query.trim();
    if (!label) return;
    const key = `x-${keyPrefix.current}-${++nextKey.current}`;
    setRows((rs) => [
      ...rs,
      {
        key, fdcId: null, ownId: null, description: label,
        raw: "10", source: "no nutrition data", optional: false,
      },
    ]);
    setAdded(key);
    setQuery(""); setHits([]);
  }

  function patch(key: string, value: string) {
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, raw: value } : r)));
  }

  function toggleOptional(key: string) {
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, optional: !r.optional } : r)));
  }

  function toggleTaste(key: string) {
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, toTaste: !r.toTaste } : r)));
  }

  /**
   * Another form of the same food, for a line that was not raw after all.
   * The weight stays: it is what went on the scale, and the form only says
   * what that was.
   */
  function switchForm(key: string, family: FoodFamily, f: FoodForm) {
    setRows((rs) => rs.map((r) => (r.key === key
      ? { ...r, fdcId: f.fdc_id, description: f.description, name: formName(family, f) }
      : r)));
  }

  const soGramsNum = Number(soGrams);
  const canAddServingOption =
    soLabel.trim() !== "" && soGrams.trim() !== "" && Number.isFinite(soGramsNum) && soGramsNum > 0;

  function addServingOption() {
    if (!canAddServingOption) return;
    setServingOpts((s) => [...s, { id: "", label: soLabel.trim(), grams: soGramsNum }]);
    setSoLabel(""); setSoGrams("");
  }

  /** Say what is missing, and go to the field that fills it. */
  function stop(field: string, message: string) {
    setError(message);
    setWrong(field);
    document.getElementById(field)?.focus();
  }

  async function save(asCopy = false) {
    if (saving) return;
    setError(null);
    setWrong(null);
    if (!name.trim()) return stop("ck-name", "Give the recipe a name.");
    if (rows.length === 0) return stop("ck-add", "Add at least one ingredient.");
    // Zero belongs on a cook, not here. A recipe line at zero is not an
    // ingredient left out — it is a recipe that does not call for it.
    const bad = rows.find((r) => !Number.isFinite(Number(r.raw)) || !(Number(r.raw) > 0));
    if (bad) return stop(`ck-raw-${bad.key}`, `“${bad.name ?? bad.description}” needs a weight above zero.`);
    // The one cooked figure the recipe asks for, and the divisor for every
    // portion ever logged from it. Without it a helping cannot be valued at all.
    if (!haveYield) {
      return stop("ck-yield", "Add the cooked weight. Every helping is divided by it.");
    }

    const ingredients: RecipeIngredient[] = rows.map((r, i) => ({
      id: "", position: i, fdc_id: r.fdcId, custom_food_id: r.ownId,
      description: r.description, raw_g: Number(r.raw), optional: r.optional,
      to_taste: r.toTaste === true,
    }));

    setSaving(true);
    try {
      const savedName = asCopy && name.trim() === recipe?.name ? `${name.trim()} (copy)` : name.trim();
      const edit = editing && !asCopy ? { id: recipe.id, revision: seed?.revision ?? recipe.revision } : null;
      await saveRecipe(savedName, yieldNum, ingredients, servingOpts, seed?.notes ?? null, {
        origin: defaultOrigin,
        cuisine: defaultCuisine,
      }, seed?.servings ?? null, edit);
      clearDraft();
      // Still "Saving…" after it has saved. Recipes closes the builder by
      // going back a step, which lands a moment later rather than at once,
      // and a Save live again in that moment could save the same recipe twice.
      onDone();
    } catch (e) {
      setError(String(e));
      setSaving(false);
    }
  }

  const colours = ingredientColours(rows.map((r) => ({
    name: r.name ?? r.description, known: r.fdcId !== null || r.ownId !== null,
  })));
  const typed = query.trim();
  const most = Math.max(rawInG, haveYield ? yieldNum : 0);

  // The page keeps the fields and their state; why each one is asked for is
  // method, and sits one tap away behind an (i) beside its heading.
  return (
    <div className="screen screen--wide ck-task ck-write">
      {/* Back keeps the draft, as the Android gesture does. Throwing it away
          is the key at the end, which asks first. */}
      <ScreenHead title={editing ? "Edit recipe" : copy ? "Duplicate recipe" : "New recipe"} onBack={onCancel} />

      <div className="ck-write__name">
        <input
          id="ck-name"
          className="field ck-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Name, like Rajma chawal"
          aria-label="Recipe name"
          aria-invalid={wrong === "ck-name"}
          // Not over a draft that already has its name: the keyboard would
          // cover the ingredients someone came back to finish.
          autoFocus={!seed?.name}
        />
        {restored && <p className="note">Your unsaved draft is back.</p>}
        {editing && <p className="note">Changes apply to future meals. Existing pots and logged meals stay as they are.</p>}
        {copy && <p className="note">This makes a new recipe. The original stays as it is.</p>}
      </div>

      <Panel title="Goes in"
        figure={rawInG > 0 ? shownG(rawInG) : undefined} unit="g raw"
        action={
          <Info title="How ingredients are weighed">
            <p>
              Weigh each ingredient raw: it is the one state each of them can go on a scale in.
            </p>
            <p>
              The weights only set the proportions. You scale the whole batch, and change any
              line, when you cook it.
            </p>
            <p>
              Your own foods come first in the search. A pack that is not in it can be added
              in Kitchen, under Foods you added, from a photo of its label.
            </p>
            <p>
              An ingredient with no nutrition data stays in the dish. Days you eat it show those
              nutrients as unmeasured, never as zero.
            </p>
          </Info>
        }>
        {rows.length > 0 && (
          <div className="ck-made">
            <Tape items={rows.map((r, i) => ({ id: r.key, colour: colours[i], value: Number(r.raw) > 0 ? Number(r.raw) : null }))}>
              {rows.map((r) => {
                const share = shareOf(r);
                const open = openKey === r.key;
                const shown = r.name ?? r.description;
                const id = `ck-raw-${r.key}`;
                const sub = [
                  share !== null && pct(share),
                  r.optional && "optional",
                  r.toTaste && "to taste",
                  r.ownId !== null && r.source,
                  r.fdcId === null && r.ownId === null && "no nutrition data",
                ].filter(Boolean).join(", ");
                return (
                  <div className="ck-ing" key={r.key}>
                    <div className="ck-ing__row" data-tape={r.key}>
                      <button type="button" className="line__open" aria-expanded={open}
                        onClick={() => setOpenKey(open ? null : r.key)}>
                        <span className="line__name">{shown}</span>
                        {sub && <span className="line__sub tnum">{sub}</span>}
                      </button>
                      <label className="ck-ing__w">
                        <input id={id} className="field tnum" type="number" min="1" inputMode="decimal" value={r.raw}
                          autoFocus={added === r.key} onFocus={(e) => e.currentTarget.select()}
                          onChange={(e) => patch(r.key, e.target.value)}
                          onKeyDown={(e) => { if (e.key === "Enter") document.getElementById("ck-add")?.focus(); }}
                          aria-label={`Raw grams of ${shown}`} aria-invalid={wrong === id} />
                        <span aria-hidden>g</span>
                      </label>
                    </div>
                    {open && (
                      <div className="ck-ing__more">
                        {/* Its forms, read when the line is first opened. */}
                        {r.fdcId !== null && (
                          <FormChips fdcId={r.fdcId} small onForm={(f, family) => switchForm(r.key, family, f)} />
                        )}
                        <div className="keys keys--wrap ck-forms--sm">
                          <button type="button" className="keys__k" aria-pressed={r.optional} onClick={() => toggleOptional(r.key)}>
                            Optional
                          </button>
                          <button type="button" className="keys__k" aria-pressed={r.toTaste === true} onClick={() => toggleTaste(r.key)}>
                            To taste
                          </button>
                          <button type="button" className="key key--sm key--danger"
                            onClick={() => { setRows((rs) => rs.filter((x) => x.key !== r.key)); setOpenKey(null); }}>
                            Remove
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </Tape>
          </div>
        )}

        <input
          id="ck-add"
          className="field ck-add"
          data-results-below
          placeholder={rows.length === 0 ? "Find the first ingredient" : "Find another ingredient"}
          aria-label="Search for an ingredient"
          aria-invalid={wrong === "ck-add"}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {hits.length > 0 && (
          <div className="lines">
            {hits.map((h) => {
              // A food in several forms is one row, as on the Food screen.
              const fam = familyOf(h);
              return (
                <Line key={h.fdc_id ?? h.custom_food_id ?? h.description} colour={foodColour(displayName(h))}
                  name={displayName(h)} sub={h.note ?? (fam ? formsLine(fam.forms) : h.brand)}
                  figure={<Plus />} onClick={() => addHit(h)} />
              );
            })}
          </div>
        )}
        {typed.length >= 2 && (
          <button type="button" className="key key--sm ck-add__bare" onClick={addUntracked}>
            Add “{typed}” without nutrition data
          </button>
        )}
      </Panel>

      <div className="ck-write__rest">
        <Panel title="Comes out" action={
          <Info title="Why the cooked weight matters">
            <p>
              Weigh the whole pot once, the next time you make this. Every helping is divided by
              it.
            </p>
            <p>
              Dry beans roughly triple as they cook, so a bowl read as if it were still dry would
              count about three times over.
            </p>
            <p>
              A dish that neither soaks up water nor cooks down, like a chutney, a salad or a
              raita, weighs the same as what went in.
            </p>
          </Info>
        }>
          <div className="ck-yield">
            <span className="frow__k">Raw, together</span>
            <span className="fig ck-yield__fig">{rawInG > 0 ? <>{shownG(rawInG)}<small> g</small></> : "—"}</span>
            {most > 0 && (
              <span className="ck-yield__bar">
                <span style={{ width: `${(rawInG / most) * 100}%` }}>
                  <Strip parts={rows.map((r, i) => ({ colour: colours[i], grams: Number(r.raw) || 0 }))} />
                </span>
              </span>
            )}
            <label className="frow__k" htmlFor="ck-yield">Cooked</label>
            <span className="ck-yield__set">
              {rawInG > 0 && Math.round(rawInG) !== Math.round(yieldNum) && (
                <button type="button" className="key key--sm" onClick={() => setYieldG(String(Math.round(rawInG)))}>
                  Same as raw
                </button>
              )}
              <input
                id="ck-yield"
                className="field tnum"
                type="number"
                min="1"
                inputMode="decimal"
                placeholder="900"
                value={yieldG}
                onChange={(e) => setYieldG(e.target.value)}
                aria-label="What the whole dish weighs once cooked"
                aria-invalid={wrong === "ck-yield"}
              />
              <span aria-hidden>g</span>
            </span>
            {most > 0 && (
              <span className="ck-yield__bar">
                {haveYield && <i style={{ width: `${(yieldNum / most) * 100}%` }} />}
              </span>
            )}
          </div>
        </Panel>

        <Panel title="Portions" action={
          <Info title="What a portion is for">
            <p>
              Name a helping, like 1 bowl or 1 slice, and log it later without weighing.
            </p>
          </Info>
        }>
          {servingOpts.length > 0 && (
            <div className="lines">
              {servingOpts.map((s, i) => (
                <Line key={i} name={s.label} figure={s.grams.toLocaleString()} unit="g"
                  control={
                    <button type="button" className="key key--sm key--icon" aria-label={`Remove ${s.label}`}
                      onClick={() => setServingOpts((x) => x.filter((_, j) => j !== i))}>
                      <Glyph name="close" size={16} />
                    </button>
                  } />
              ))}
            </div>
          )}
          <div className="ck-portion">
            <input className="field" placeholder="1 bowl"
              value={soLabel} onChange={(e) => setSoLabel(e.target.value)} aria-label="Portion name" />
            <input className="field tnum" type="number" min="1" inputMode="decimal" placeholder="150"
              value={soGrams} onChange={(e) => setSoGrams(e.target.value)} aria-label="Portion grams" />
            <span aria-hidden>g</span>
            <button type="button" className="key" onClick={addServingOption} disabled={!canAddServingOption}>Add</button>
          </div>
        </Panel>

        <Panel title="Tags" action={
          <Info title="What the tags do">
            <p>
              They fill in the tags the first time you log this dish. On a day you made it
              differently, change them then.
            </p>
            <p>Editing them here later never changes a day you already logged.</p>
          </Info>
        }>
          <TagPicker
            origin={defaultOrigin}
            cuisine={defaultCuisine}
            // A recipe is made at home, so only its cuisine is asked.
            origins={[]}
            onChange={(o, c) => { setDefaultOrigin(o); setDefaultCuisine(c); }}
          />
        </Panel>

        {changed && (
          <button
            type="button"
            className="key key--danger ck-drop"
            disabled={saving}
            onClick={() => {
              if (!window.confirm("Discard your unsaved changes? Saved recipes will stay as they are.")) return;
              clearDraft();
              onCancel();
            }}
          >
            Discard draft
          </button>
        )}
      </div>

      <div className="foot ck-foot">
        {error && <p className="alert" role="alert">{error}</p>}
        {editing && (
          <button type="button" className="key key--fit" onClick={() => save(true)} disabled={saving}>
            Save as copy
          </button>
        )}
        <button type="button" className="key key--main" onClick={() => save()} disabled={saving || (editing && !changed)}>
          {saving ? "Saving…" : copy ? "Save copy" : editing ? "Save changes" : "Save recipe"}
        </button>
      </div>
    </div>
  );
}
