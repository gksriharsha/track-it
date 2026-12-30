import { useCallback, useEffect, useMemo, useState } from "react";
import { deleteCustomFood, getCustomFoodDetail, listCustomFoods } from "../api";
import type { CustomFood, CustomFoodDetail, CustomNutrient } from "../types";
import { LABEL_NUTRIENTS } from "../types";
import { nameHas } from "../lib/foodForms";
import { useHashSheetValue } from "../lib/hashSheet";
import { fig, setting, shown } from "../lib/labelLine";
import { plural } from "../lib/nutrient";
import { deleteQuestion } from "../lib/packDraft";
import { Plus } from "../components/Dock";
import Info from "../components/Info";
import IngredientFlags from "../components/IngredientFlags";
import { useFresh } from "../components/Label";
import ScreenHead from "../components/ScreenHead";
import Sheet from "../components/Sheet";
import "./Pack.css";

interface Props {
  /**
   * Open the editor. `null` starts a new food, an id edits that one. The router
   * carries the id in the hash, so this screen never holds it.
   */
  onEdit: (id: string | null) => void;
  /**
   * Reached from a search in Add food that came up short, and from
   * browsing Library — so the label stays neutral rather than naming one
   * destination that would be wrong from the other. Falls back to the hash
   * the router reads.
   */
  onBack: () => void;
}

const ENERGY = 1008;

/**
 * The user's own foods: what the pack in front of them actually says.
 *
 * These rank above the bundled reference data in search, and one of them can
 * replace a generic entry outright — so this list is where a wrong override
 * gets found and corrected. Beside each name stands its panel in small, a line
 * for each line a pack prints and solid where this one was filled in, so a
 * food with half its panel missing is seen without opening it.
 */
export default function CustomFoods(p: Props) {
  const [foods, setFoods] = useState<CustomFood[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");

  const load = useCallback(async () => {
    try {
      setFoods(await listCustomFoods());
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const matching = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return foods;
    return foods.filter(
      (f) =>
        nameHas(f.name, q) ||
        nameHas(f.brand ?? "", q) ||
        (f.barcode ?? "").includes(q),
    );
  }, [foods, filter]);

  async function remove(f: CustomFood) {
    if (!window.confirm(deleteQuestion(f.name))) return;
    try {
      await deleteCustomFood(f.id);
      await load();
    } catch (e) {
      setError(String(e));
    }
  }

  /** The food whose line was pressed, in the hash so Back closes its sheet. */
  const row = useHashSheetValue("row");
  const picked = foods.find((f) => f.id === row.value) ?? null;
  const fresh = useFresh(foods.map((f) => f.id));

  return (
    <div className="screen">
      <ScreenHead title="Foods you added" onBack={p.onBack}
        action={foods.length > 0 && (
          <button type="button" className="key key--sm" onClick={() => p.onEdit(null)}><Plus size={13} /> Add a food</button>
        )} />

      {error && <p className="alert" role="alert">{error}</p>}

      {loading ? (
        <div aria-busy="true" aria-label="Loading your foods">
          {[84, 73, 62].map((w) => <div className="skel" key={w} style={{ width: `${w}%` }} />)}
        </div>
      ) : foods.length === 0 ? (!error && (
        <div className="empty">
          <h3>No foods of your own yet</h3>
          <p>Add a pack from a photo of its label.</p>
          <button type="button" className="key key--main" onClick={() => p.onEdit(null)}>Add your first food</button>
        </div>
      )) : (
        <section aria-label="Foods you added">
          {/* A filter rather than a search command: these are the user's own foods,
              a few hundred at most, and all of them are already in memory. */}
          {foods.length > 8 && (
            <input
              className="field"
              type="search"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Name, brand or barcode"
              aria-label="Search my foods"
            />
          )}
          {/* Always the whole count, searched or not: it says how many foods
              you have, and the lines under it say which ones match. */}
          <p className="packs__head">
            <span>
              {foods.length} saved
              <Info title="Foods you added">
                <p>
                  A serving weight is what makes these usable: the pack prints its figures per serving
                  and the rest of the app works per 100 g.
                </p>
                <p>
                  The small panel beside a name has a line for each line a pack prints. A solid one was
                  filled in off this pack.
                </p>
                <p>
                  Open a food to see how many of its 47 nutrients came off the label, how many were
                  borrowed, and how many nothing measured.
                </p>
              </Info>
            </span>
            <span>kcal a serving</span>
          </p>

          {matching.length === 0
            ? <p className="note">Nothing here matches “{filter.trim()}”.</p>
            : (
              <div className="lines packs">
                {matching.map((f) => (
                  <button key={f.id} type="button" aria-haspopup="dialog" onClick={() => row.show(f.id)}
                    className={`line line--lead${fresh.has(f.id) ? " is-fresh" : ""}`}>
                    <Mark food={f} />
                    <span>
                      <span className="line__name">{f.name}</span>
                      <span className="line__sub">
                        {f.brand && `${f.brand}, `}{serving(f)} serving, {plural(f.nutrients.length, "value")} off the pack
                        {f.overrides_fdc_id !== null && ", replaces a generic entry"}
                      </span>
                    </span>
                    <span className="line__fig fig">{figure(f.nutrients.find((n) => n.nutrient_id === ENERGY))}</span>
                  </button>
                ))}
              </div>
            )}
        </section>
      )}

      <Sheet open={picked !== null} onClose={row.hide} title={picked?.name ?? ""}>
        {picked && (
          <>
            <Held key={picked.id} food={picked} />
            <div className="acts packs__acts">
              <button type="button" className="key key--main" onClick={() => p.onEdit(picked.id)}>Edit food</button>
              <button type="button" className="key key--danger" onClick={() => { row.hide(); remove(picked); }}>Delete food</button>
            </div>
          </>
        )}
      </Sheet>
    </div>
  );
}

/** The food's panel, small: a line for each a pack prints, solid where it was filled in. */
function Mark({ food }: { food: CustomFood }) {
  const has = new Set(food.nutrients.map((n) => n.nutrient_id));
  const lines = [...LABEL_NUTRIENTS.map((l) => has.has(l.id)),
    ...food.nutrients.filter((n) => !LABEL_NUTRIENTS.some((l) => l.id === n.nutrient_id)).map(() => true)];
  return (
    <svg className="packs__mark" viewBox={`0 0 24 ${5 + lines.length * 2.5}`} width="24" height="42" preserveAspectRatio="none" aria-hidden>
      <rect width="24" height="3" className="is-in" />
      {lines.map((on, i) => <rect key={i} y={5 + i * 2.5} width="24" height="1.3" className={on ? "is-in" : undefined} />)}
    </svg>
  );
}

/** What one food holds: its panel as the pack prints it, and what stands behind the rest. */
function Held({ food }: { food: CustomFood }) {
  const [detail, setDetail] = useState<CustomFoodDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    getCustomFoodDetail(food.id).then((d) => { if (live) setDetail(d); }, (e) => { if (live) setError(String(e)); });
    return () => { live = false; };
  }, [food.id]);

  /* The panel's own names first; a line beyond the fifteen is named once the detail arrives. */
  const named = food.nutrients.flatMap((n) => {
    const known = LABEL_NUTRIENTS.find((l) => l.id === n.nutrient_id);
    if (known) return [{ id: n.nutrient_id, n, name: known.name, unit: known.unit }];
    const row = detail?.nutrients.find((r) => r.id === n.nutrient_id);
    return row ? [{ id: n.nutrient_id, n, name: row.name, unit: shown(row.magnitude) }] : [];
  });
  const set = setting(named);

  return (
    <div className="packed">
      <p className="packed__serving">
        <span>{food.brand ?? "Serving size"}</span>
        <span>{food.serving_label ?? serving(food)}</span>
      </p>
      {named.length === 0 && food.nutrients.length === 0 && <p className="note">Nothing off the pack yet.</p>}
      <dl className="packed__lines">
        {named.map(({ id, n, name, unit }, i) => (
          <div key={id} className={`packed__line${set[i]}`} data-energy={id === ENERGY || undefined}>
            <dt>{name}</dt>
            <dd className="fig">
              {n.kind === "trace" && <small>trace, </small>}{figure(n)} <small>{unit}</small>
              {n.printed_pct != null && <small>, {n.kind === "below_loq" || n.kind === "trace" ? "under " : ""}{n.printed_pct}%</small>}
            </dd>
          </div>
        ))}
      </dl>
      {error && <p className="alert" role="alert">{error}</p>}
      {detail && (
        <p className="note">
          <b>{detail.from_label}</b> of {detail.nutrients.length} nutrients off the pack
          {detail.from_base > 0 && <>, <b>{detail.from_base}</b> borrowed from {detail.base_description ?? "the generic entry it replaces"}</>}
          , <b>{detail.unknown}</b> unmeasured.
        </p>
      )}
      {food.ingredients && (
        <div className="packed__list">
          <h3>Ingredients</h3>
          <IngredientFlags text={food.ingredients} />
          <p className="note pack__read">{food.ingredients}</p>
        </div>
      )}
      {food.barcode && <p className="note">Barcode <span className="tnum">{food.barcode}</span></p>}
    </div>
  );
}

/** A figure as the pack printed it; "—" for a line it does not have. */
function figure(n: CustomNutrient | undefined): string {
  if (!n) return "—";
  switch (n.kind) {
    case "measured": return n.amount === null ? "—" : fig(n.amount);
    case "label_zero": return "0";
    default: return n.upper === null ? "—" : `<${fig(n.upper)}`;
  }
}

/**
 * A can is given by the volume its pack printed, never by the grams its sums
 * are counted at. One decimal at most: a serving printed to tenths is worth
 * keeping, two are noise.
 */
const serving = (f: CustomFood) =>
  `${(Math.round((f.serving_ml ?? f.serving_g) * 10) / 10).toLocaleString()} ${f.serving_ml != null ? "ml" : "g"}`;
