import { useEffect, useState } from "react";
import { listBottles, logWater } from "../api";
import type { Bottle } from "../types";
import { describeVolume } from "../types";
import { press } from "../lib/amount";
import type { Readout } from "../lib/amount";
import { Line } from "./Label";
import Reading, { Keypad } from "./Reading";
import Ruler from "./Ruler";

/**
 * Water by the scale: what a bottle weighed full, less what it reads now, is
 * what was drunk. It belongs to the day and to no meal: a bottle is refilled
 * and sipped from across all of it.
 */
export default function WeighBottle(p: {
  date: string;
  keypad: boolean;
  onLogged: () => void;
  /** The bottle library. */
  onManage: () => void;
}) {
  const [bottles, setBottles] = useState<Bottle[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [readout, setReadout] = useState<Readout>({ digits: "", from: "guess" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listBottles().then(setBottles).catch((e) => { setBottles([]); setError(String(e)); });
  }, []);

  const b = bottles?.find((x) => x.id === chosen) ?? (bottles?.length === 1 ? bottles[0] : null);
  const empty = b?.empty_g ?? 0;
  const now = readout.digits === "" ? null : Number(readout.digits);
  const drunk = b !== null && now !== null && now >= empty && now < b.full_g ? b.full_g - now : null;
  const wrong = b === null || now === null ? null
    : now < empty ? `${b.name} weighs ${Math.round(empty)} g empty, so it cannot read less than that.`
    : now >= b.full_g ? `${b.name} weighs ${Math.round(b.full_g)} g full, so nothing has been drunk at this reading.`
    : null;

  async function commit() {
    if (b === null || now === null || drunk === null) return;
    setSaving(true);
    setError(null);
    try {
      await logWater(p.date, b.id, now);
      p.onLogged();
    } catch (e) {
      setError(String(e));
      setSaving(false);
    }
  }

  if (bottles === null) return <div className="skel" />;
  if (bottles.length === 0) {
    return (
      <div className="empty">
        <h3>No bottles yet</h3>
        <p>
          Weigh a full bottle once, then weigh it again to log what you drank. To enter
          millilitres directly, go back to Water and use a glass.
        </p>
        <button type="button" className="key key--main" onClick={p.onManage}>Add a bottle</button>
      </div>
    );
  }
  if (b === null) {
    return (
      <div>
        <div className="lines">
          {bottles.map((x) => (
            <Line key={x.id} name={x.name} figure={Math.round(x.full_g).toLocaleString()} unit="g full"
              onClick={() => { setChosen(x.id); setReadout({ digits: String(Math.round(x.empty_g ?? 0) || ""), from: "guess" }); }} />
          ))}
        </div>
        <button type="button" className="key key--sm daypart__keys" onClick={p.onManage}>Your bottles</button>
      </div>
    );
  }
  return (
    <>
      <div className="pour">
        <p className="note">
          {b.name} weighed {Math.round(b.full_g).toLocaleString()} g full
          {b.empty_g !== null && `, ${Math.round(b.empty_g).toLocaleString()} g empty`}. What does it read now?
        </p>
        <Reading text={readout.digits} unit="g" faint={readout.from === "guess"} keypad={p.keypad} autoFocus={!p.keypad}
          label="What the bottle reads now, in grams" onKey={(k) => setReadout((r) => press(r, k))} onEnter={() => void commit()} />
        <Ruler value={now ?? 0} step={5} max={Math.round(b.full_g)} label="What the bottle reads now" text={`${now ?? 0} grams`}
          onChange={(n) => setReadout({ digits: String(n), from: "typed" })} />
        <p className="effect__words">
          {drunk !== null && <><b className="fig">{describeVolume(volumeOf(b, drunk))}</b> of water drunk</>}
          {wrong && <span role="alert">{wrong}</span>}
        </p>
        {p.keypad && <Keypad onKey={(k) => setReadout((r) => press(r, k))} />}
        {error && <p className="alert" role="alert">{error}</p>}
        {bottles.length > 1 && (
          <button type="button" className="key key--sm" onClick={() => { setChosen(null); setError(null); }}>Another bottle</button>
        )}
      </div>
      <div className="foot">
        <button type="button" className="key key--main" onClick={() => void commit()} disabled={saving || drunk === null}>
          {saving ? "Adding…" : drunk === null ? "Add to the day" : `Add ${describeVolume(volumeOf(b, drunk))} to the day`}
        </button>
      </div>
    </>
  );
}

/**
 * What a weight of water out of this bottle comes to in millilitres, ahead of
 * the round trip: `trackit_core::water::volume_of` is the definition. Without
 * an empty weight and a stated volume it falls back to the density of water.
 */
function volumeOf(b: Bottle, grams: number): number {
  if (b.empty_g !== null && b.volume_ml !== null && b.full_g > b.empty_g) {
    return (grams * b.volume_ml) / (b.full_g - b.empty_g);
  }
  return grams / 0.9982;
}
