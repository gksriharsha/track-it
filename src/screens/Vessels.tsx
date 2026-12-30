import { useCallback, useEffect, useState } from "react";
import { deleteVessel, humanDate, listVessels, saveVessel, todayIso } from "../api";
import type { Vessel } from "../types";
import Info from "../components/Info";
import Ladles from "../components/Ladles";
import { AddRow, BoardRow, useFresh } from "../components/Board";
import ScreenHead from "../components/ScreenHead";
import Sheet from "../components/Sheet";
import { useHashSheetValue } from "../lib/hashSheet";

interface Props {
  /**
   * Reached from both the weight field in Add food and from Library, so
   * the label stays neutral rather than naming one destination that would be
   * wrong from the other. Falls back to the hash the router reads.
   */
  onBack: () => void;
}

/**
 * The vessel library: every plate, bowl, katori and pot with a known empty weight.
 *
 * A row is one physical object, not a type of object. Two steel katoris off the same
 * shelf differ by three or four grams, so a weight keyed by "katori" would put back
 * the error the tare exists to remove.
 */
export default function Vessels(p: Props) {
  const [vessels, setVessels] = useState<Vessel[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [grams, setGrams] = useState("");
  /** Set while re-weighing or renaming an existing row: the same two fields serve both. */
  const [editing, setEditing] = useState<Vessel | null>(null);
  const [saving, setSaving] = useState(false);

  const back = p.onBack;
  /** The form's sheet: "new", or the id of the row being re-weighed. In the hash, so Back closes it. */
  const form = useHashSheetValue("form");
  const fresh = useFresh(vessels.map((x) => `${x.id}:${x.name}:${x.grams}`));

  const load = useCallback(async () => {
    try {
      setVessels(await listVessels());
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (form.value === null || form.value === "new") {
      if (editing !== null) {
        setEditing(null);
        setName("");
        setGrams("");
      }
      return;
    }
    if (editing?.id === form.value) return;
    const match = vessels.find((v) => v.id === form.value);
    if (match) {
      setEditing(match);
      setName(match.name);
      setGrams(String(match.grams));
      setError(null);
    }
  }, [form.value, vessels, editing]);

  function edit(v: Vessel) {
    setEditing(v);
    setName(v.name);
    setGrams(String(v.grams));
    setError(null);
  }

  function cancelEdit() {
    setEditing(null);
    setName("");
    setGrams("");
    setError(null);
  }

  async function save() {
    setError(null);
    if (!name.trim()) return setError("Give the vessel a name.");
    const g = Number(grams);
    if (!grams.trim() || !Number.isFinite(g) || g <= 0) {
      return setError("Enter the empty weight in grams, greater than zero.");
    }
    setSaving(true);
    try {
      await saveVessel(name.trim(), g, editing?.id ?? null);
      cancelEdit();
      form.hide();
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  async function remove(v: Vessel) {
    if (
      !window.confirm(
        `Delete “${v.name}”? Days that already used it keep the weight they were logged with.`,
      )
    ) return;
    try {
      await deleteVessel(v.id);
      cancelEdit();
      form.hide();
      await load();
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <div className="screen">
      <ScreenHead title="Bowls and ladles" onBack={back} />

      {error && form.value === null && <p className="alert" role="alert">{error}</p>}

      {loading ? (
        <div className="tiles">
          {[0, 1, 2].map((i) => <div className="tile" key={i}><div className="skel skel--row" style={{ width: `${80 - i * 12}%` }} /></div>)}
        </div>
      ) : (
        <>
          {vessels.length === 0 && (
            <div className="empty">
              <h3>Nothing weighed yet</h3>
          <p>Weigh a bowl empty once, then weigh food in it.</p>
            </div>
          )}
          {/* Most recently used first, as the list comes. */}
          <div className="tiles">
            {vessels.map((v) => (
              <BoardRow key={v.id} glyph="bowl" fresh={fresh.has(`${v.id}:${v.name}:${v.grams}`)}
                title={v.name}
                sub={v.last_used_at ? `Last used ${humanDate(localDay(v.last_used_at)).toLowerCase()}` : "Not used yet"}
                figure={fmt(v.grams)} unit="g"
                onClick={() => { edit(v); form.show(v.id); }} />
            ))}
            <AddRow label="Weigh a new bowl or plate" onClick={() => { cancelEdit(); form.show("new"); }} />
          </div>
          <Ladles />
        </>
      )}

      <Sheet open={form.value !== null} onClose={form.hide}
        title={editing ? `Re-weigh ${editing.name}` : "Weigh a new bowl or plate"}>
        {error && <p className="alert" role="alert">{error}</p>}
        <div className="bform">
          <label className="vform__cell">
            <span className="group__name">Name</span>
            <input
              className="field"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Small blue bowl"
              aria-label="Vessel name"
            />
          </label>
          <label className="vform__cell vform__cell--g">
            <span className="group__name">Empty weight</span>
            <input
              className="field tnum"
              type="number"
              min="1"
              inputMode="decimal"
              value={grams}
              onChange={(e) => setGrams(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && save()}
              placeholder="86"
              aria-label="Empty weight in grams"
            />
          </label>
        </div>
        <div className="commit">
          {editing && <button className="btn btn--danger" onClick={() => remove(editing)}>Delete</button>}
          <Info title="Weighing a bowl or plate">
            <p>
              Each row here is one physical object, weighed empty once — not a kind of vessel. Two
              bowls off the same shelf differ by a few grams, and naming them apart (“blue bowl,
              chipped rim”) is what keeps the subtraction honest.
            </p>
            <p>
              Where your scale has a tare button, use it — zeroing the empty vessel is exact. This
              is for the plate that is already served, and for the day a bowl is sitting on a
              plate and both of them have to come off.
            </p>
          </Info>
          <button className="btn" style={{ marginLeft: "auto" }} onClick={save} disabled={saving}>
            {saving ? "Saving…" : editing ? "Update" : "Save"}
          </button>
        </div>
      </Sheet>
    </div>
  );
}

/** One decimal at most. A scale that reads tenths is worth keeping; two are noise. */
const fmt = (n: number) => (Math.round(n * 10) / 10).toLocaleString();

/**
 * `last_used_at` is a UTC instant, and `humanDate` compares against the local
 * calendar day — so the string cannot simply be sliced. West of UTC an evening
 * meal is already tomorrow in UTC, and the row would read "thu, sep 4" for a
 * vessel used minutes ago.
 */
const localDay = (instant: string) => todayIso(new Date(instant));
