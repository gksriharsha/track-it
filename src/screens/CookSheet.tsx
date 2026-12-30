import { useCallback, useEffect, useRef, useState } from "react";
import { draftCook, getCook, listVessels, saveCook, searchFoods } from "../api";
import { Plus } from "../components/Dock";
import FormChips from "../components/FormChips";
import Info from "../components/Info";
import IngredientDial, {
  driftText, fmtG, ingredientColours, PlanBar, roundHalf, shownG, Strip,
} from "../components/IngredientDial";
import { Field, Line, Panel } from "../components/Label";
import ScreenHead from "../components/ScreenHead";
import Sheet from "../components/Sheet";
import TagPicker from "../components/TagPicker";
import WeightField, { type Weighed } from "../components/WeightField";
import { pasted, press } from "../lib/amount";
import type { Key } from "../lib/amount";
import { useKeepAwake } from "../lib/awake";
import { useMedia } from "../lib/desktop";
import { foodColour } from "../lib/foodColour";
import { displayName, ingredientOf, rawFirst } from "../lib/foodForms";
import { useHashSheetValue } from "../lib/hashSheet";
import { pct, plural } from "../lib/nutrient";
import type { Cook, CookIngredient, FoodForm, FoodHit, Origin, Vessel } from "../types";
import "./Cooking.css";

/**
 * The cook sheet: what actually went in the pot.
 *
 * A recipe is what the dish should be. This is the one screen where an
 * ingredient amount is a *measurement* — scaled for how many are eating,
 * moved up or down line by line, with what you skipped recorded as a skip and
 * what you swapped recorded as a swap.
 *
 * Two jobs, hours apart: what goes in, then what the pot weighs. On a phone
 * one is shown at a time, each a press from the other.
 *
 * Every line is a RAW weight, because that is the one state an ingredient can
 * be put on a scale in — once it is cooked it is part of one mixed dish. The
 * cooked side of the arithmetic is a single number: what the pot weighs when it
 * comes off the heat.
 *
 * So the pot goes on the scale. What you weighed wins: a reading is the pot
 * itself, while the expected yield is only what the recipe says this dish comes
 * out at, scaled. Every portion logged afterwards is divided by whichever of
 * those the pot actually has — never by the lines, which are raw and add to a
 * quite different number.
 *
 * Editing here is safe at any time, including after the pot has been eaten
 * from. An entry's nutrition was frozen when it was written and no read path
 * reaches back through this screen.
 */
interface Props {
  /** An existing pot to re-open, or null when starting one from a recipe. */
  cookId: string | null;
  /** The recipe to open a fresh pot from. Ignored when `cookId` is set. */
  recipeId: string | null;
  onBack: () => void;
  onSaved: (cookId: string) => void;
  onManageVessels: () => void;
}

/** The batch multipliers worth one tap. */
const SCALES = [0.5, 1, 1.5, 2, 3];

/**
 * A pot half adjusted is real work, and losing it is worse than losing a
 * half-typed recipe: the amounts are a record of something that already
 * happened at the stove and cannot be re-read off the ingredients.
 *
 * The Android back gesture drives WebView history, and the vessel library is a
 * screen away — either unmounts this one. So the sheet is mirrored to
 * sessionStorage, keyed by which pot it is, and restored on return.
 */
const DRAFT_KEY = "trackit.cook-draft";

type Persisted = {
  key: string;
  /** Keep the original recipe's yield together with its ingredient amounts. */
  base?: Pick<Cook, "name" | "scale" | "expected_yield_g">;
  rows: CookIngredient[];
  scale: number;
  origin: Origin | null;
  cuisine: string | null;
  notes: string;
  yieldG: string;
};

function loadDraft(key: string, storageKey = `${DRAFT_KEY}.${key}`): Persisted | null {
  try {
    const raw = sessionStorage.getItem(storageKey);
    if (!raw) return null;
    const d = JSON.parse(raw) as Persisted;
    // Keyed, so a draft of one pot can never be restored onto another.
    return d.key === key ? d : null;
  } catch {
    return null;
  }
}

function clearDraft(key: string) {
  try {
    sessionStorage.removeItem(`${DRAFT_KEY}.${key}`);
    // Older versions kept a single draft for the entire kitchen.
    if (loadDraft(key, DRAFT_KEY)) sessionStorage.removeItem(DRAFT_KEY);
  } catch { /* storage disabled */ }
}

function initialWeight(cook: Cook) {
  return cook.weighed_yield_g === null ? "" : String(Math.round(cook.weighed_yield_g));
}

export default function CookSheet(p: Props) {
  const [cook, setCook] = useState<Cook | null>(null);
  const [rows, setRows] = useState<CookIngredient[]>([]);
  const [scale, setScale] = useState(1);
  const [origin, setOrigin] = useState<Origin | null>(null);
  const [cuisine, setCuisine] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  /** The pot's weight: a scale reading with vessels, or a figure typed in. */
  const [yieldG, setYieldG] = useState("");
  const [snagged, setSnagged] = useState(false);
  const [weighed, setWeighed] = useState<Weighed | null>(null);
  const [vessels, setVessels] = useState<Vessel[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The line whose amount is open, by its place in the list, or "add" for one the recipe never had. */
  const sheet = useHashSheetValue("line");
  const at = sheet.value === null || sheet.value === "add" ? null : Number(sheet.value);
  /** The open line is being swapped for something else. */
  const [swapping, setSwapping] = useState(false);
  const [job, setJob] = useState<"in" | "out">("in");
  const wide = useMedia("(min-width: 1180px)");
  const [restored, setRestored] = useState(false);
  const [rawDrafts, setRawDrafts] = useState<Record<number, string>>({});
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<FoodHit[]>([]);
  /** The search `hits` answers, so an empty answer is told from one still being read. */
  const [asked, setAsked] = useState("");
  const seq = useRef(0);

  /** Which pot this sheet is on, for keying the draft. */
  const draftKey = p.cookId ?? `r:${p.recipeId ?? ""}`;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const c = p.cookId
        ? await getCook(p.cookId)
        : p.recipeId
          ? await draftCook(p.recipeId, 1)
          : null;
      if (!c) throw new Error("nothing to cook — open this from a recipe");
      setOrigin(c.default_origin);
      setCuisine(c.default_cuisine);

      // A draft is what the user last had on screen, so it wins over what the
      // backend says — the stored pot is either older than these edits or, for
      // a fresh cook, has never existed at all.
      const d = loadDraft(draftKey) ?? loadDraft(draftKey, DRAFT_KEY);
      setCook(d?.base && !p.cookId ? { ...c, ...d.base } : c);
      setRestored(!!d);
      setWeighed(null);
      setRawDrafts({});
      if (d) {
        setRows(d.rows);
        setScale(d.scale);
        setOrigin(d.origin);
        setCuisine(d.cuisine);
        setNotes(d.notes);
        setYieldG(d.yieldG);
      } else {
        setRows(c.ingredients);
        setScale(c.scale);
        setNotes(c.notes ?? "");
        // Only a weighed pot pre-fills the field. The expected yield must not
        // appear in a box labelled "what it weighed" — typing it back would
        // turn what the recipe says into a reading off a scale.
        setYieldG(initialWeight(c));
      }
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [p.cookId, p.recipeId, draftKey]);

  useEffect(() => { load(); }, [load]);

  // The whole sheet holds the screen open, not only its weight field. The pot
  // is on the heat and the dialling happens in bursts across a long stretch —
  // a line skipped, a stir, a line swapped — with the phone propped up and
  // nobody's hands free. Above the early returns below, so a sheet that is
  // still loading or that failed to load holds nothing. Android only in
  // effect; see lib/awake.ts.
  useKeepAwake(!loading && cook !== null);

  // Mirrored on every change. Not while still loading, or the initial empty
  // state would overwrite the very draft being restored.
  useEffect(() => {
    if (loading || !cook || (cook.id || `r:${cook.recipe_id}`) !== draftKey) return;
    // A visit without changes must not mask later edits to this recipe.
    if (rows === cook.ingredients && scale === cook.scale && notes === (cook.notes ?? "")
      && origin === cook.default_origin && cuisine === cook.default_cuisine
      && yieldG === initialWeight(cook) && !weighed) {
      clearDraft(draftKey);
      return;
    }
    const draft: Persisted = {
      key: draftKey, rows, scale, origin, cuisine, notes, yieldG,
      base: p.cookId ? undefined : {
        name: cook.name, scale: cook.scale, expected_yield_g: cook.expected_yield_g,
      },
    };
    try {
      sessionStorage.setItem(`${DRAFT_KEY}.${draftKey}`, JSON.stringify(draft));
    } catch {
      // Private mode or blocked storage: the draft simply is not kept.
    }
  }, [loading, cook, draftKey, rows, scale, origin, cuisine, notes, yieldG, weighed, p.cookId]);

  useEffect(() => { listVessels().then(setVessels).catch(() => { /* the picker simply stays empty */ }); }, []);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setHits([]); setAsked(""); return; }
    const mine = ++seq.current;
    const t = setTimeout(() => {
      searchFoods(q, 6)
        .then((r) => {
          if (mine !== seq.current) return;
          // Own foods included, and ranked first by the backend. A swap at
          // the stove is exactly where the brand actually in the fridge beats
          // the generic entry the recipe was written against. A food with a
          // form to weigh raw comes before one only ever cooked.
          setHits(rawFirst(r));
          setAsked(q);
        })
        .catch((e) => setError(String(e)));
    }, 160);
    return () => clearTimeout(t);
  }, [query]);

  /**
   * Re-scale every line to a new batch multiplier.
   *
   * Applied to the *planned* amounts, and the actual amounts follow only where
   * the user has not moved them. A line already dialled by hand is their
   * decision about this pot; silently rescaling it would discard that.
   */
  function rescale(next: number) {
    if (!cook || !(next > 0)) return;
    const factor = next / scale;
    setRawDrafts({});
    setRows((rs) =>
      rs.map((r) => {
        const planned = r.planned_g * factor;
        // A line still sitting on its planned amount follows the batch. One
        // the user has moved — including one they left out — keeps what they
        // gave it: that is a decision about this pot, not a number to rescale.
        // A to-taste line keeps its correction: the pot gets the new written
        // amount times the same factor the containers gave it.
        if (r.to_taste) {
          const ratio = r.planned_g > 0 ? r.raw_g / r.planned_g : 1;
          return { ...r, planned_g: planned, raw_g: r.raw_g === 0 ? 0 : planned * ratio };
        }
        const untouched = Math.abs(r.raw_g - r.planned_g) < 0.05;
        if (!untouched) return { ...r, planned_g: planned };
        return { ...r, planned_g: planned, raw_g: roundHalf(planned) };
      }),
    );
    setScale(next);
  }

  /**
   * Set a line's amount: what went into the pot, weighed raw.
   *
   * One number, because there is only one. What the dish weighs afterwards is
   * asked once, below, about the whole pot.
   */
  function setRaw(i: number, rawG: number) {
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, raw_g: rawG } : r)));
  }

  function clearRawDraft(i: number) {
    setRawDrafts((d) => {
      if (!(i in d)) return d;
      const next = { ...d };
      delete next[i];
      return next;
    });
  }

  /** One key of the open line's reading. A figure not typed here yet is replaced, not added to. */
  function onRawKey(i: number, k: Key) {
    const text = rawDrafts[i];
    onRawInput(i, press({ digits: text ?? fmtG(rows[i].raw_g), from: text === undefined ? "guess" : "typed" }, k).digits);
  }

  function onRawInput(i: number, text: string) {
    setRawDrafts((d) => ({ ...d, [i]: text }));
    const trimmed = text.trim();
    if (trimmed === "") return;
    const n = Number(trimmed);
    if (Number.isFinite(n) && n > 0) setRaw(i, n);
  }

  function commitRawDraft(i: number) {
    const text = rawDrafts[i];
    if (text === undefined) return;
    clearRawDraft(i);
    const trimmed = text.trim();
    if (trimmed === "") {
      setRaw(i, 0);
      return;
    }
    const n = Number(trimmed);
    if (Number.isFinite(n) && n >= 0) setRaw(i, n);
  }

  // Leaving a line, by any way out of its sheet, settles what was typed on it
  // and drops a search left half made.
  useEffect(() => {
    setSwapping(false); setQuery(""); setHits([]);
    for (const i of Object.keys(rawDrafts).map(Number)) if (i !== at) commitRawDraft(i);
    // Only when the open line changes: the drafts are read as they stood then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheet.value]);

  function toggleOut(i: number) {
    clearRawDraft(i);
    setRows((rs) =>
      rs.map((r, j) => {
        if (j !== i) return r;
        // Putting a line back restores what the recipe says, not whatever it
        // was dialled to before it was zeroed: that amount is not something
        // this pot ever had, and re-offering it would invent a measurement.
        if (r.raw_g === 0) return { ...r, raw_g: r.planned_g };
        return { ...r, raw_g: 0 };
      }),
    );
  }

  /** Take off a line the recipe never had. With nothing written, there is no amount to put it back at. */
  function dropLine(i: number) {
    setRawDrafts({});
    setRows((rs) => rs.filter((_, j) => j !== i));
    sheet.hide();
  }

  function swapIn(i: number, h: FoodHit) {
    // A food in several forms comes in as its uncooked one, or the one the
    // words typed name: every line here is weighed raw.
    const food = ingredientOf(h, query);
    if (food.fdcId === null && food.ownId === null) return;
    setRows((rs) =>
      rs.map((r, j) =>
        j === i
          ? {
              ...r,
              // One or the other, always cleared together: a line left holding
              // both would be two claims about what was eaten.
              fdc_id: food.fdcId,
              custom_food_id: food.ownId,
              description: food.description,
              // Keep the first thing this line ever was. Swapping twice must
              // still say what the dish was meant to have, not what the last
              // substitute was.
              substituted_for: r.substituted_for ?? r.description,
              // A different food has a different correction; saving finds it.
              taste_factor: r.to_taste ? null : r.taste_factor,
            }
          : r,
      ),
    );
    setSwapping(false); setQuery(""); setHits([]);
  }

  function addLine(h: FoodHit) {
    // Raw, as every line is: the uncooked form of a food in several, unless
    // the words typed named another.
    const food = ingredientOf(h, query);
    if (food.fdcId === null && food.ownId === null) return;
    setRows((rs) => [
      ...rs,
      {
        id: "", position: rs.length, fdc_id: food.fdcId,
        custom_food_id: food.ownId, description: food.description,
        // The recipe never called for this: its written amount is genuinely zero.
        planned_g: 0, raw_g: 10, substituted_for: null,
      },
    ]);
    // On to how much of it went in.
    sheet.show(String(rows.length));
  }

  /**
   * Another form of the food on a line: canned chickpeas where the recipe
   * says dry. The grams stay — they are what went in — and it is a swap like
   * any other, said against what the recipe wrote, unless it goes back to
   * exactly that; a line added at the stove had nothing written to be
   * instead of.
   */
  function switchForm(i: number, f: FoodForm) {
    setRows((rs) =>
      rs.map((r, j) => {
        if (j !== i || r.fdc_id === f.fdc_id) return r;
        const written = r.substituted_for ?? (r.planned_g > 0 ? r.description : null);
        return {
          ...r,
          fdc_id: f.fdc_id,
          custom_food_id: null,
          description: f.description,
          substituted_for: written === f.description ? null : written,
          taste_factor: r.to_taste ? null : r.taste_factor,
        };
      }),
    );
    setSwapping(false); setQuery(""); setHits([]);
  }

  /** What went in, added up. A raw total: never a yield, and never a divisor. */
  const rawInG = rows.reduce((a, r) => a + r.raw_g, 0);
  /**
   * What the recipe says this dish comes out at, at this batch size. Scaled off
   * the figure the draft was opened with, so ×2 of a 900 g dish expects 1,800 g.
   */
  const expectedG = cook ? (cook.expected_yield_g / cook.scale) * scale : 0;
  const typedYield = Number(yieldG);
  const haveYield = weighed !== null || (yieldG.trim() !== "" && typedYield > 0);
  const effectiveYield = weighed
    ? weighed.grossG - vessels.filter((v) => weighed.vesselIds.includes(v.id)).reduce((a, v) => a + v.grams, 0)
    : haveYield
      ? typedYield
      : expectedG;
  const left = rows.filter((r) => r.raw_g === 0).length;
  const swapped = rows.filter((r) => r.substituted_for !== null).length;
  const dirty = cook !== null && (
    restored
    || rows !== cook.ingredients
    || scale !== cook.scale
    || notes !== (cook.notes ?? "")
    || origin !== cook.default_origin
    || cuisine !== cook.default_cuisine
    || yieldG !== initialWeight(cook)
    || weighed !== null
    || Object.keys(rawDrafts).length > 0
  );

  async function save() {
    if (!cook) return;
    setError(null);
    const live = rows.filter((r) => r.raw_g > 0);
    if (live.length === 0) {
      return setError("Every ingredient is left out — there is no pot to save.");
    }
    if (snagged) {
      return setError("The scale reading leaves no food once the pot is taken off. Correct it, or clear it to save without a weight.");
    }
    setSaving(true);
    try {
      const id = await saveCook(
        {
          recipeId: cook.recipe_id,
          name: cook.name,
          cookedOn: cook.cooked_on,
          scale,
          grossG: weighed?.grossG ?? null,
          vesselIds: weighed?.vesselIds ?? [],
          // A typed figure is only sent when there is no reading: a reading
          // carries its own provenance, and two sources for one number is how
          // they drift apart.
          weighedYieldG: weighed ? null : haveYield ? typedYield : null,
          // Carried even when the pot was weighed: it is what the recipe said
          // this batch would come out at, and re-opening the sheet must show
          // the same figure rather than re-deriving it from a rewritten recipe.
          expectedYieldG: expectedG,
          notes: notes.trim() || null,
          origin,
          cuisine,
          ingredients: rows,
        },
        p.cookId,
      );
      clearDraft(draftKey);
      // Still "Saving…" after it has saved: the screen closes by going back a
      // step, which lands a moment later, and a Save live again in that moment
      // could write the same thing twice.
      p.onSaved(id);
    } catch (e) {
      setError(String(e));
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="screen" aria-busy="true" aria-label="Loading the pot">
        {[0, 1, 2].map((i) => <div className="skel" key={i} style={{ width: `${80 - i * 12}%` }} />)}
      </div>
    );
  }

  if (!cook) {
    return (
      <div className="screen">
        <ScreenHead title="Cook" onBack={p.onBack} />
        {error && <p className="alert" role="alert">{error}</p>}
      </div>
    );
  }

  const colours = ingredientColours(rows.map((r) => ({
    name: r.description, known: r.fdc_id !== null || r.custom_food_id !== null,
  })));
  const tally = [
    plural(rows.length - left, "ingredient"),
    left > 0 && `${left} left out`,
    swapped > 0 && `${swapped} swapped`,
  ].filter(Boolean).join(", ");
  const open = at === null ? null : rows[at] ?? null;
  const most = Math.max(rawInG, effectiveYield, expectedG);
  const search = (
    <Search query={query} onQuery={setQuery} hits={hits} none={asked !== "" && asked === query.trim()}
      placeholder={open ? `Instead of ${open.description}…` : "Search an ingredient"}
      onPick={(h) => (at === null ? addLine(h) : swapIn(at, h))} />
  );

  return (
    <div className="screen screen--wide ck-task ck-pot">
      <ScreenHead title={cook.name} />

      {restored && (
        <div className="ck-pot__back">
          <p className="note">Your unsaved pot is back. Check its amounts and yield before saving.</p>
          {!p.cookId && (
            <button type="button" className="key key--sm" disabled={saving} onClick={() => {
              if (!window.confirm("Discard this pot's unsaved changes and start with the latest recipe?")) return;
              clearDraft(draftKey);
              setQuery("");
              load();
            }}>Start from latest recipe</button>
          )}
        </div>
      )}

      {!wide && (
        <div className="keys" role="group" aria-label="What you are doing">
          <button type="button" className="keys__k ck-job" aria-pressed={job === "in"} onClick={() => setJob("in")}>
            <span className="ck-job__name">What went in</span>
            <span className="ck-job__fig fig">{shownG(rawInG)}<small> g raw</small></span>
            <span className="ck-job__said">{tally}</span>
          </button>
          <button type="button" className="keys__k ck-job" aria-pressed={job === "out"} onClick={() => setJob("out")}>
            <span className="ck-job__name">What came out</span>
            <span className="ck-job__fig fig">{Math.round(effectiveYield).toLocaleString()}<small> g</small></span>
            <span className="ck-job__said">{haveYield ? "What you weighed" : "As written, not weighed"}</span>
          </button>
        </div>
      )}

      <div className="ck-pot__in" hidden={!wide && job !== "in"}>
        <Panel title={wide ? "What went in" : "Batch"} note={wide ? tally : undefined}>
          <div className="keys ck-scales" role="group" aria-label="How much of the recipe">
            {SCALES.map((s) => (
              <button type="button" key={s} className="keys__k tnum" aria-pressed={Math.abs(scale - s) < 0.001}
                onClick={() => rescale(s)}>
                {s === 1 ? "As written" : `×${s}`}
              </button>
            ))}
          </div>
          <p className="panel__note">Lines you changed by hand keep their amount.</p>
        </Panel>

        <div className="ck-lines">
          <p className="ck-lines__scale" aria-hidden><span>Written amount</span></p>
          {rows.map((r, i) => {
            const out = r.raw_g === 0;
            // A bar that ends at its mark already says it is as written.
            const said = [
              r.to_taste && !out ? "to taste" : roundHalf(r.raw_g - r.planned_g) !== 0 && driftText(r.raw_g, r.planned_g),
              r.custom_food_id !== null && "yours",
              r.custom_food_id === null && r.fdc_id === null && "no composition data",
            ].filter(Boolean).join(", ");
            return (
              <div className={out ? "ck-went is-out" : "ck-went"} key={`${r.id}-${i}`}>
                <button type="button" className="ck-went__open" aria-haspopup="dialog" onClick={() => sheet.show(String(i))}>
                  <span className="ck-went__name">
                    <span className="line__name">{r.description}</span>
                    {r.substituted_for !== null && <span className="line__sub">instead of {r.substituted_for}</span>}
                  </span>
                  {!out && (
                    <span className={r.to_taste ? "ck-went__amt fig" : "ck-went__amt ck-went__amt--key fig"}>
                      {r.to_taste && "about "}{shownG(r.raw_g)}<small> g</small>
                    </span>
                  )}
                  <PlanBar plannedG={r.planned_g} usedG={r.raw_g} colour={colours[i]} />
                  {said && <span className="line__sub tnum ck-went__said">{said}</span>}
                </button>
                {out && r.planned_g > 0 && (
                  <button type="button" className="key key--sm ck-went__put" aria-label={`Put back ${r.description}`}
                    onClick={() => toggleOut(i)}>Put back</button>
                )}
              </div>
            );
          })}
          <button type="button" className="key ck-lines__add" aria-haspopup="dialog" onClick={() => sheet.show("add")}>
            <Plus size={14} /> Something else went in
          </button>
        </div>
      </div>

      <div className="ck-pot__out">
        <div hidden={!wide && job !== "out"}>
          <Panel title="Weigh the pot" action={
            <Info title="Why the pot will not match what went in">
              <p>
                Portions are divided by what the pot weighed. It will not match what went in, and should not: dry
                rajma roughly triples on the water it takes up, while a reduced dal comes out lighter.
              </p>
              <p>Nutrients stay where they are either way. Only what they are dissolved in moves.</p>
            </Info>
          }>
            <WeightField
              grams={yieldG}
              onChange={(g, w) => { setYieldG(g); setWeighed(w); setError(null); }}
              onSnag={setSnagged}
              vessels={vessels}
              onManageVessels={p.onManageVessels}
              vesselNoun="pot"
            />
          </Panel>
          <div className="ck-yield ck-yield--pot">
            <span className="frow__k">Went in, raw</span>
            <span className="fig ck-yield__fig">{shownG(rawInG)}<small> g</small></span>
            <span className="ck-yield__bar">
              <span style={{ width: `${most > 0 ? (rawInG / most) * 100 : 0}%` }}>
                <Strip parts={rows.map((r, i) => ({ colour: colours[i], grams: r.raw_g }))} />
              </span>
            </span>
            <span className="frow__k">{haveYield ? "Came out" : "Expected out"}</span>
            <span className="fig ck-yield__fig">{Math.round(effectiveYield).toLocaleString()}<small> g</small></span>
            <span className="ck-yield__bar">
              <i className={haveYield ? undefined : "is-open"} style={{ width: `${most > 0 ? (effectiveYield / most) * 100 : 0}%` }} />
              {haveYield && expectedG > 0 && <span className="ck-plan__mark" style={{ left: `${(expectedG / most) * 100}%` }} />}
            </span>
            <p className="panel__note tnum">
              {haveYield
                ? `The mark is the ${Math.round(expectedG).toLocaleString()} g this dish is written to come out at. What you weighed wins.`
                : `No weight yet, so portions are divided by the ${Math.round(expectedG).toLocaleString()} g this dish is written to come out at. Weighing the pot replaces that with a measurement of this one.`}
            </p>
          </div>
        </div>

        <Panel title="About this pot">
          <TagPicker
            origin={origin}
            cuisine={cuisine}
            // A pot is made at home, so only its cuisine is asked.
            origins={[]}
            onChange={(o, c) => { setOrigin(o); setCuisine(c); }}
            recalledNote={
              cook.recipe_id !== null && !p.cookId
                ? "Carried over from the recipe. Change it if today was different."
                : null
            }
          />
          <div className="fields ck-pot__note">
            <Field label="Notes" tall>
              <input
                className="field"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Reduced it further than usual"
              />
            </Field>
          </div>
        </Panel>
      </div>

      <div className="foot ck-foot">
        {error && <p className="alert" role="alert">{error}</p>}
        <button
          type="button"
          className="key key--fit"
          onClick={() => {
            if (dirty && !window.confirm("Leave this pot? The amounts you adjusted will be lost.")) return;
            clearDraft(draftKey);
            p.onBack();
          }}
        >
          Cancel
        </button>
        <button type="button" className="key key--main" onClick={save} disabled={saving}>
          {saving ? "Saving…" : p.cookId ? "Save changes" : "Save this pot"}
        </button>
      </div>

      <Sheet open={sheet.value === "add"} onClose={sheet.hide} size="full" title="Something else went in">
        <div className="ck-find">{search}</div>
      </Sheet>

      <Sheet open={open !== null} onClose={sheet.hide} size={swapping ? "full" : "auto"} title={swapping ? "Swap" : open?.description ?? ""}>
        {open !== null && at !== null && (swapping ? (
          <div className="ck-find">
            <p className="note">Instead of {open.description}</p>
            {/* The same food in another form, one tap; something else
                altogether, searched for under it. */}
            {open.fdc_id !== null && <FormChips fdcId={open.fdc_id} onForm={(f) => switchForm(at, f)} />}
            {search}
            <button type="button" className="key" onClick={() => { setSwapping(false); setQuery(""); setHits([]); }}>
              Keep it as it is
            </button>
          </div>
        ) : (
          <div className="ck-set">
            <p className="note tnum">
              {[open.substituted_for !== null && `Instead of ${open.substituted_for}.`,
                open.raw_g === 0
                  ? `${driftText(0, open.planned_g)}.`
                  : rawInG > 0 && `${pct(open.raw_g / rawInG)} of what goes in.`].filter(Boolean).join(" ")}
            </p>
            {open.to_taste && open.raw_g > 0 && (
              // By feel: the amount is the written one times what the pantry
              // has shown, so there is nothing here to weigh.
              <p className="note">To taste, about {shownG(open.raw_g)} g: the written amount times what your pantry shows.</p>
            )}
            {!open.to_taste && (open.raw_g > 0 || open.planned_g === 0) && (
              <IngredientDial
                key={at}
                plannedG={open.planned_g}
                valueG={open.raw_g}
                text={rawDrafts[at] ?? fmtG(open.raw_g)}
                label={open.description}
                onKey={(k) => onRawKey(at, k)}
                onPaste={(t) => { const g = pasted(t); if (g !== null) onRawInput(at, g); }}
                onChange={(g) => { clearRawDraft(at); setRaw(at, g); }}
                onEnter={sheet.hide}
              />
            )}
            <div className="ck-set__keys">
              {!open.to_taste && open.raw_g > 0 && open.planned_g > 0 && (
                <button type="button" className="key" disabled={roundHalf(open.raw_g - open.planned_g) === 0}
                  onClick={() => { clearRawDraft(at); setRaw(at, open.planned_g); }}>
                  As written
                </button>
              )}
              {open.planned_g > 0 ? (
                <button type="button" className="key" onClick={() => toggleOut(at)}>
                  {open.raw_g === 0 ? "Put back" : "Leave out"}
                </button>
              ) : (
                <button type="button" className="key key--danger" onClick={() => dropLine(at)}>Remove</button>
              )}
              <button type="button" className="key" onClick={() => setSwapping(true)}>Swap</button>
            </div>
            <button type="button" className="key key--main key--wide" onClick={sheet.hide}>Done</button>
          </div>
        ))}
      </Sheet>
    </div>
  );
}

/**
 * What a swap or an extra line could be: one row a food, by its short name —
 * a food in several forms goes in raw, and its other forms are on the line's
 * swap, once it is in — and "yours" on the user's own, the one thing about a
 * row worth saying at the stove. The dataset a reference row came from is not.
 */
function Search(p: {
  query: string;
  onQuery: (q: string) => void;
  hits: FoodHit[];
  /** The search has answered, so no hits means there are none. */
  none: boolean;
  placeholder: string;
  onPick: (h: FoodHit) => void;
}) {
  return (
    <>
      <input className="field" autoFocus data-results-below placeholder={p.placeholder} aria-label={p.placeholder}
        value={p.query} onChange={(e) => p.onQuery(e.target.value)} />
      {p.hits.length > 0 && (
        <div className="lines">
          {p.hits.map((h) => (
            <Line key={h.fdc_id ?? h.custom_food_id ?? h.description} colour={foodColour(displayName(h))}
              name={displayName(h)} sub={h.custom_food_id !== null && "yours"} onClick={() => p.onPick(h)} />
          ))}
        </div>
      )}
      {p.none && p.hits.length === 0 && <p className="note">Nothing matches “{p.query.trim()}”. Try a plainer name.</p>}
    </>
  );
}
