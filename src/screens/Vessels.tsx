import { useCallback, useEffect, useState } from "react";
import { deleteVessel, dayWord, listVessels, saveVessel, todayIso } from "../api";
import type { Vessel } from "../types";
import Info from "../components/Info";
import { Field, useFresh } from "../components/Label";
import Ladles, { Weighed, Weights } from "../components/Ladles";
import ScreenHead from "../components/ScreenHead";
import Sheet from "../components/Sheet";
import { useHashSheetValue } from "../lib/hashSheet";
import "./Pantry.css";

interface Props {
  /**
   * Reached from both the weight field in Add food and from Library, so
   * the label stays neutral rather than naming one destination that would be
   * wrong from the other. Falls back to the hash the router reads.
   */
  onBack: () => void;
}

/**
 * The vessel library: every plate, bowl, katori and pot with a known empty
 * weight, drawn to that weight.
 *
 * Each is one physical object, not a type of object. Two steel katoris off the same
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
  const [wrong, setWrong] = useState<{ at: "name" | "grams"; say: string } | null>(null);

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
      setWrong(null);
    }
  }, [form.value, vessels, editing]);

  function edit(v: Vessel) {
    setEditing(v);
    setName(v.name);
    setGrams(String(v.grams));
    setError(null);
    setWrong(null);
  }

  function cancelEdit() {
    setEditing(null);
    setName("");
    setGrams("");
    setError(null);
    setWrong(null);
  }

  async function save() {
    setError(null);
    setWrong(null);
    if (!name.trim()) return setWrong({ at: "name", say: "Give the vessel a name." });
    const g = Number(grams);
    if (!grams.trim() || !Number.isFinite(g) || g <= 0) {
      return setWrong({ at: "grams", say: "Enter the empty weight in grams, greater than zero." });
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

  const most = Math.max(0, ...vessels.map((x) => x.grams));

  return (
    <div className="screen">
      <ScreenHead title="Bowls and ladles" onBack={back}
        action={vessels.length > 0 && (
          <button type="button" className="key key--sm" onClick={() => { cancelEdit(); form.show("new"); }}>Weigh a new one</button>
        )} />

      {error && form.value === null && <p className="alert" role="alert">{error}</p>}

      {loading ? (
        <div>
          {[0, 1, 2].map((i) => <div className="skel" key={i} style={{ width: `${80 - i * 12}%` }} />)}
        </div>
      ) : (
        <>
          {vessels.length === 0 ? (!error && (
            <div className="empty">
              <h3>Nothing weighed yet</h3>
              <p>Weigh a bowl empty once, then weigh food in it.</p>
              <button type="button" className="key key--main" onClick={() => { cancelEdit(); form.show("new"); }}>
                Weigh a bowl or plate
              </button>
            </div>
          )) : (
            // Most recently used first, as the list comes.
            <Weights most={most}>
              {(ticks) => vessels.map((x) => (
                <Weighed key={x.id} fresh={fresh.has(`${x.id}:${x.name}:${x.grams}`)}
                  name={x.name} sub={usedOn(x.last_used_at)} grams={x.grams} ticks={ticks}
                  shape={<i className="wt__dish" style={{ width: `${(x.grams / most) * 100}%` }} />}
                  onClick={() => { edit(x); form.show(x.id); }} />
              ))}
            </Weights>
          )}
          <Ladles most={most} />
        </>
      )}

      <Sheet open={form.value !== null} onClose={form.hide}
        title={editing ? `Weigh ${editing.name} again` : "Weigh a new bowl or plate"}>
        <div className="sheet__stack">
          {error && <p className="alert" role="alert">{error}</p>}
          <p className="note">
            Weighing a bowl or plate{" "}
            <Info title="Weighing a bowl or plate">
              <p>
                Each line here is one physical object, weighed empty once — not a kind of vessel. Two
                bowls off the same shelf differ by a few grams, and naming them apart (“blue bowl,
                chipped rim”) is what keeps the subtraction honest.
              </p>
              <p>
                Where your scale has a tare button, use it — zeroing the empty vessel is exact. This
                is for the plate that is already served, and for the day a bowl is sitting on a
                plate and both of them have to come off.
              </p>
            </Info>
          </p>
          <div className="fields">
            <Field label="Name" error={wrong?.at === "name" ? wrong.say : null}>
              <input className="field" value={name} onChange={(e) => setName(e.target.value)}
                placeholder="Small blue bowl" aria-label="Vessel name" aria-invalid={wrong?.at === "name"} />
            </Field>
            <Field label="Empty weight" unit="g" error={wrong?.at === "grams" ? wrong.say : null}>
              <input className="field tnum" type="number" min="1" inputMode="decimal" value={grams}
                onChange={(e) => setGrams(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()}
                aria-label="Empty weight in grams" aria-invalid={wrong?.at === "grams"} />
            </Field>
          </div>
          <div className="acts">
            <button type="button" className="key key--main acts__main" onClick={save} disabled={saving}>
              {saving ? "Saving…" : "Save weight"}
            </button>
            {editing && <button type="button" className="key key--danger" onClick={() => remove(editing)}>Delete</button>}
          </div>
        </div>
      </Sheet>
    </div>
  );
}

/**
 * `last_used_at` is a UTC instant, and `dayWord` compares against the local
 * calendar day — so the string cannot simply be sliced. West of UTC an evening
 * meal is already tomorrow in UTC, and the row would read "thu, sep 4" for a
 * vessel used minutes ago.
 */
const localDay = (instant: string) => todayIso(new Date(instant));

function usedOn(instant: string | null): string {
  return instant === null ? "Not used yet" : `Last used ${dayWord(localDay(instant))}`;
}
