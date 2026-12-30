import { useCallback, useEffect, useState } from "react";
import { deleteBottle, dayWord, listBottles, saveBottle, todayIso } from "../api";
import type { Bottle } from "../types";
import Info from "../components/Info";
import { Field, useFresh } from "../components/Label";
import { oneDecimal, Weighed, Weights } from "../components/Ladles";
import ScreenHead from "../components/ScreenHead";
import Sheet from "../components/Sheet";
import { useHashSheetValue } from "../lib/hashSheet";
import "./Pantry.css";

interface Props {
  /**
   * Reached from both the bottle picker in Add food and from Library, so
   * the label stays neutral rather than naming one destination that would be
   * wrong from the other. Falls back to the hash the router reads.
   */
  onBack: () => void;
}

/**
 * The bottle library: every bottle and jug with a known full weight, drawn as
 * its own weight and then the water in it.
 *
 * Each is one physical object, not a type of object. Two bottles of the same
 * model off the same shelf can differ by a few grams, so a weight keyed by
 * "1L steel bottle" would put back the error the full weight exists to remove.
 */
export default function Bottles(p: Props) {
  const [bottles, setBottles] = useState<Bottle[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [fullG, setFullG] = useState("");
  const [emptyG, setEmptyG] = useState("");
  const [volumeMl, setVolumeMl] = useState("");
  /** Set while re-weighing or renaming an existing row: the same two fields serve both. */
  const [editing, setEditing] = useState<Bottle | null>(null);
  const [saving, setSaving] = useState(false);
  const [wrong, setWrong] = useState<{ at: "name" | "full" | "empty" | "volume"; say: string } | null>(null);

  const back = p.onBack;
  /** The form's sheet: "new", or the id of the row being re-weighed. In the hash, so Back closes it. */
  const form = useHashSheetValue("form");
  const fresh = useFresh(bottles.map((x) => `${x.id}:${x.name}:${x.full_g}`));

  const load = useCallback(async () => {
    try {
      setBottles(await listBottles());
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  function edit(b: Bottle) {
    setEditing(b);
    setName(b.name);
    setFullG(String(b.full_g));
    setEmptyG(b.empty_g === null ? "" : String(b.empty_g));
    setVolumeMl(b.volume_ml === null ? "" : String(b.volume_ml));
    setError(null);
    setWrong(null);
  }

  function cancelEdit() {
    setEditing(null);
    setName("");
    setFullG("");
    setEmptyG("");
    setVolumeMl("");
    setError(null);
    setWrong(null);
  }

  async function save() {
    setError(null);
    setWrong(null);
    if (!name.trim()) return setWrong({ at: "name", say: "Give the bottle a name." });
    const g = Number(fullG);
    if (!fullG.trim() || !Number.isFinite(g) || g <= 0) {
      return setWrong({ at: "full", say: "Enter its full weight in grams, greater than zero." });
    }
    // Both figures or neither: a bottle weighed empty but never told what it is
    // called converts no better than one never weighed, and half a calibration
    // would let the app believe it had one.
    const hasEmpty = emptyG.trim() !== "";
    const hasVol = volumeMl.trim() !== "";
    if (hasEmpty !== hasVol) {
      return setWrong({
        at: hasEmpty ? "volume" : "empty",
        say: "To read this bottle in litres it needs both its empty weight and the volume printed " +
          "on it. Leave both blank and its water is read at the density of water instead.",
      });
    }
    const empty = hasEmpty ? Number(emptyG) : null;
    const vol = hasVol ? Number(volumeMl) : null;
    if (empty !== null && (!Number.isFinite(empty) || empty <= 0)) {
      return setWrong({ at: "empty", say: "Enter the empty weight in grams, greater than zero." });
    }
    if (vol !== null && (!Number.isFinite(vol) || vol <= 0)) {
      return setWrong({ at: "volume", say: "Enter the volume printed on the bottle, in millilitres." });
    }
    if (empty !== null && empty >= g) {
      return setWrong({ at: "empty", say: "A full bottle weighs more than an empty one. Check the two weights." });
    }
    setSaving(true);
    try {
      await saveBottle(name.trim(), g, empty, vol, editing?.id ?? null);
      cancelEdit();
      form.hide();
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  async function remove(b: Bottle) {
    if (
      !window.confirm(
        `Delete “${b.name}”? Days that already used it keep the amount they were logged with.`,
      )
    ) return;
    try {
      await deleteBottle(b.id);
      cancelEdit();
      form.hide();
      await load();
    } catch (e) {
      setError(String(e));
    }
  }

  const most = Math.max(0, ...bottles.map((x) => x.full_g));
  // What is typed so far, drawn once the two weights make a bottle.
  const typedFull = Number(fullG);
  const typedEmpty = Number(emptyG);
  const drawn = typedEmpty > 0 && typedFull > typedEmpty;

  return (
    <div className="screen">
      <ScreenHead title="Water bottles" onBack={back}
        action={bottles.length > 0 && (
          <button type="button" className="key key--sm" onClick={() => { cancelEdit(); form.show("new"); }}>Weigh a new one</button>
        )} />

      {error && form.value === null && <p className="alert" role="alert">{error}</p>}

      {loading ? (
        <div>
          {[0, 1, 2].map((i) => <div className="skel" key={i} style={{ width: `${80 - i * 12}%` }} />)}
        </div>
      ) : bottles.length === 0 ? (!error && (
        <div className="empty">
          <h3>Nothing weighed yet</h3>
          <p>Weigh it once full, then log water by weighing it again.</p>
          <button type="button" className="key key--main" onClick={() => { cancelEdit(); form.show("new"); }}>Weigh a bottle</button>
        </div>
      )) : (
        <div>
          <p className="wt__key">
            <span>Weighed full:</span>
            <span><i className="is-empty" />bottle</span>
            <span><i className="is-water" />water</span>
            {bottles.some((x) => x.empty_g === null) && <span><i className="is-both" />both, not told apart</span>}
          </p>
          {/* Most recently used first, as the list comes. */}
          <Weights most={most}>
            {(ticks) => bottles.map((x) => (
              <Weighed key={x.id} fresh={fresh.has(`${x.id}:${x.name}:${x.full_g}`)}
                name={x.name} grams={x.full_g} ticks={ticks}
                sub={`${x.empty_g === null ? "Never weighed empty" : `${oneDecimal(x.empty_g)} g empty`}${
                  x.volume_ml === null ? "" : `, holds ${x.volume_ml.toLocaleString()} ml`}. ${usedOn(x.last_used_at)}`}
                shape={<Bottled full={x.full_g} empty={x.empty_g} width={(x.full_g / most) * 100} />}
                onClick={() => { edit(x); form.show(x.id); }} />
            ))}
          </Weights>
        </div>
      )}

      <Sheet open={form.value !== null} onClose={() => { cancelEdit(); form.hide(); }}
        title={editing ? `Weigh ${editing.name} again` : "Weigh a new bottle"}>
        <div className="sheet__stack">
          {error && <p className="alert" role="alert">{error}</p>}
          <p className="note">
            How a bottle is weighed{" "}
            <Info title="How a bottle is weighed">
              <p>
                Weigh it empty, weigh it filled the way you normally fill it, and give the volume
                printed on the label. Those three make the bottle its own measure: what you drink is
                weighed, and read back in the unit the label puts it in — so a bottle sold as a litre
                that really takes 940 g to your fill line still reads as a litre.
              </p>
              <p>
                The empty weight and the volume are optional. Without them water is read at the
                density of water, which is right to about two parts in a thousand — the app marks
                that as an assumption rather than a measurement.
              </p>
              <p>
                A full weight can drift a little — a new cap, a scratched label — so re-weigh a
                bottle if a reading ever looks off.
              </p>
            </Info>
          </p>
          <div className="fields">
            <Field label="Name" error={wrong?.at === "name" ? wrong.say : null}>
              <input className="field" value={name} onChange={(e) => setName(e.target.value)}
                placeholder="1L steel bottle" aria-label="Bottle name" aria-invalid={wrong?.at === "name"} />
            </Field>
            <Field label="Full weight" unit="g" error={wrong?.at === "full" ? wrong.say : null}>
              <input className="field tnum" type="number" min="1" inputMode="decimal" value={fullG}
                onChange={(e) => setFullG(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()}
                aria-label="Full weight in grams" aria-invalid={wrong?.at === "full"} />
            </Field>
            <Field label="Empty weight" hint="optional" unit="g" error={wrong?.at === "empty" ? wrong.say : null}>
              <input className="field tnum" type="number" min="1" inputMode="decimal" value={emptyG}
                onChange={(e) => setEmptyG(e.target.value)}
                aria-label="Empty weight in grams" aria-invalid={wrong?.at === "empty"} />
            </Field>
            <Field label="Volume on the label" hint="optional" unit="ml" error={wrong?.at === "volume" ? wrong.say : null}>
              <input className="field tnum" type="number" min="1" inputMode="decimal" value={volumeMl}
                onChange={(e) => setVolumeMl(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()}
                aria-label="Volume in millilitres, as printed on the bottle"
                aria-invalid={wrong?.at === "volume"} />
            </Field>
          </div>
          {drawn && (
            <div className="wt__made">
              <span className="wt__draw" aria-hidden><Bottled full={typedFull} empty={typedEmpty} width={100} /></span>
              <p className="note">{oneDecimal(typedEmpty)} g of bottle, {oneDecimal(typedFull - typedEmpty)} g of water</p>
            </div>
          )}
          <div className="acts">
            <button type="button" className="key key--main acts__main" onClick={save} disabled={saving}>
              {saving ? "Saving…" : "Save bottle"}
            </button>
            {editing && <button type="button" className="key key--danger" onClick={() => remove(editing)}>Delete bottle</button>}
          </div>
        </div>
      </Sheet>
    </div>
  );
}

/** One length for a full bottle: its own weight, then the water. Striped where the two were never told apart. */
function Bottled({ full, empty, width }: { full: number; empty: number | null; width: number }) {
  return (
    <i className={empty === null ? "wt__bottle is-both" : "wt__bottle"} style={{ width: `${width}%` }}>
      {empty !== null && <i style={{ width: `${(empty / full) * 100}%` }} />}
    </i>
  );
}

/**
 * `last_used_at` is a UTC instant, and `dayWord` compares against the local
 * calendar day — so the string cannot simply be sliced. West of UTC an evening
 * refill is already tomorrow in UTC, and the row would read "thu, sep 4" for a
 * bottle used minutes ago.
 */
const localDay = (instant: string) => todayIso(new Date(instant));

function usedOn(instant: string | null): string {
  return instant === null ? "Not used yet" : `Last used ${dayWord(localDay(instant))}`;
}
