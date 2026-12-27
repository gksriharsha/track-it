import { useCallback, useEffect, useMemo, useState } from "react";
import { deleteCustomFood, listCustomFoods } from "../api";
import { nameHas } from "../lib/foodForms";
import { plural } from "../lib/nutrient";
import type { CustomFood } from "../types";
import Info from "../components/Info";
import { AddRow, BoardRow, RowSheet, useFresh } from "../components/Board";
import ScreenHead from "../components/ScreenHead";
import { useHashSheetValue } from "../lib/hashSheet";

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

/**
 * The user's own foods: what the pack in front of them actually says.
 *
 * These rank above the bundled reference data in search, and one of them can
 * replace a generic entry outright — so this list is where a wrong override
 * gets found and corrected. Everything a pack does not print is either borrowed
 * from the entry it replaces or left unmeasured, and the row says which by
 * counting what came off the label.
 */
export default function CustomFoods(p: Props) {
  const [foods, setFoods] = useState<CustomFood[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");

  const back = p.onBack;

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

  const shown = useMemo(() => {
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
    if (
      !window.confirm(
        `Delete “${f.name}”? Days that already used it keep the values they were ` +
          `logged with, and the generic entry it replaced comes back in search.`,
      )
    ) return;
    try {
      await deleteCustomFood(f.id);
      await load();
    } catch (e) {
      setError(String(e));
    }
  }

  /** The food whose row was tapped, in the hash so Back closes its sheet. */
  const row = useHashSheetValue("row");
  const picked = foods.find((f) => f.id === row.value) ?? null;
  const fresh = useFresh(foods.map((f) => f.id));

  return (
    <div className="screen">
      <ScreenHead title="Foods you added" onBack={back} />

      {error && <p className="alert" role="alert">{error}</p>}

      {loading ? (
        <div className="tiles">
          {[0, 1, 2].map((i) => <div className="tile" key={i}><div className="skel skel--row" style={{ width: `${84 - i * 11}%` }} /></div>)}
        </div>
      ) : foods.length === 0 ? (
        <div className="empty">
          <h3>No foods of your own yet</h3>
          <p>Add a pack from a photo of its label.</p>
          <button className="btn" onClick={() => p.onEdit(null)}>Add your first food</button>
        </div>
      ) : (
        <section>
          {/* Always the whole count, filtered or not: it says how many foods
              you have, and the rows under it say which ones match. */}
          <h2 className="kit__h">
            {foods.length} saved
            <Info title="Foods you added">
              <p>
                A serving weight is what makes these usable: the pack prints its figures per serving
                and the rest of the app works per 100 g.
              </p>
              <p>
                Edit a food to see how many of its 47 nutrients came off the label, how many were
                borrowed, and how many nothing measured.
              </p>
            </Info>
          </h2>
          {/* A filter rather than a search command: these are the user's own foods,
              a few hundred at most, and all of them are already in memory. */}
          {foods.length > 8 && (
            <input
              className="field"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter by name, brand or barcode"
              aria-label="Filter my foods"
              style={{ marginBottom: "var(--s3)" }}
            />
          )}

          {shown.length === 0 && <p className="rangenote">Nothing here matches “{filter.trim()}”.</p>}
          <div className="tiles">
            {shown.map((f) => (
              <BoardRow key={f.id} glyph="tag" fresh={fresh.has(f.id)}
                title={f.name}
                sub={`${f.brand ? `${f.brand}, ` : ""}${plural(f.nutrients.length, "value")} off the pack${f.overrides_fdc_id !== null ? ", replaces a generic entry" : ""}`}
                // A can is listed by the volume its pack printed, never by the
                // grams its sums are counted at.
                figure={fmt(f.serving_ml ?? f.serving_g)} unit={f.serving_ml != null ? "ml" : "g"}
                onClick={() => row.show(f.id)} />
            ))}
            <AddRow label="Add a food from its pack" onClick={() => p.onEdit(null)} />
          </div>
        </section>
      )}

      <RowSheet open={picked !== null} onClose={row.hide} title={picked?.name ?? ""}
        actions={picked ? [
          { label: "Edit", glyph: "pencil", onClick: () => p.onEdit(picked.id) },
          { label: "Delete", glyph: "bin", danger: true, onClick: () => { row.hide(); remove(picked); } },
        ] : []}>
        {picked?.serving_label && <p className="info__body" style={{ marginBottom: "var(--s4)" }}>A serving is {picked.serving_label}.</p>}
      </RowSheet>
    </div>
  );
}

/** One decimal at most — a serving weight printed to tenths is worth keeping, two are noise. */
const fmt = (n: number) => (Math.round(n * 10) / 10).toLocaleString();
