import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { ANY_FOOD, deleteMeasure, listMeasures, saveMeasure } from "../api";
import type { Measure } from "../types";
import { Field, Panel, useFresh } from "./Label";
import Info from "./Info";
import Sheet from "./Sheet";
import { useHashSheetValue } from "../lib/hashSheet";
import { niceStep } from "../lib/scale";
import "../screens/Pantry.css";

/**
 * Things drawn to their weight along one ruler, so which is which is told by
 * length. The ruler runs to the heaviest; its marks are repeated on every line.
 */
export function Weights({ most, children }: { most: number; children: (ticks: ReactNode) => ReactNode }) {
  const step = niceStep(most / 4);
  const at: number[] = [];
  for (let v = 0; step > 0 && v <= most; v += step) at.push(v);
  return (
    <div className="wt__things">
      <div className="wt__ruler" aria-hidden>
        <span>{at.map((v) => <b key={v} style={{ left: `${(v / most) * 100}%` }}>{v.toLocaleString()}</b>)}</span>
        <small>grams</small>
      </div>
      {children(at.map((v) => <b key={v} style={{ left: `${(v / most) * 100}%` }} />))}
    </div>
  );
}

/** One of them: its shape at its own length, then its weight and its name. A press weighs it again. */
export function Weighed(p: {
  name: string;
  sub: string;
  grams: number;
  ticks: ReactNode;
  shape: ReactNode;
  fresh: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" className={`wt__thing${p.fresh ? " is-fresh" : ""}`} onClick={p.onClick} aria-haspopup="dialog">
      <span className="wt__draw" aria-hidden>{p.ticks}{p.shape}</span>
      <span className="line__fig fig">{oneDecimal(p.grams)}<small> g</small></span>
      <span>
        <span className="line__name">{p.name}</span>
        <span className="line__sub">{p.sub}</span>
      </span>
    </button>
  );
}

/** One decimal at most. A scale that reads tenths is worth keeping; two are noise. */
export const oneDecimal = (n: number) => (Math.round(n * 10) / 10).toLocaleString();

/**
 * Ladles: what one ladleful weighs, weighed once. Where a bowl is taken off a
 * reading, a ladle is the amount itself, and a piece of a dish can be counted
 * in it — one dosa is one ladle of batter, one idli half.
 */
export default function Ladles({ most }: {
  /** The heaviest bowl, so a ladleful is drawn to the same ruler as the bowls above it. */
  most: number;
}) {
  const [ladles, setLadles] = useState<Measure[]>([]);
  const [name, setName] = useState("");
  const [grams, setGrams] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [wrong, setWrong] = useState<{ at: "name" | "grams"; say: string } | null>(null);
  /** "new", or the name of the ladle being weighed again. In the hash, so Back closes it. */
  const form = useHashSheetValue("ladle");
  const fresh = useFresh(ladles.map((l) => `${l.noun}:${l.grams}`));
  const editing = ladles.find((l) => l.noun === form.value) ?? null;

  const load = useCallback(async () => {
    try { setLadles((await listMeasures()).filter((m) => m.food === ANY_FOOD)); }
    catch (e) { setError(String(e)); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  function open(l: Measure | null) {
    setName(l?.noun ?? (ladles.length === 0 ? "ladle" : ""));
    setGrams(l ? String(l.grams) : "");
    setError(null);
    setWrong(null);
    form.show(l?.noun ?? "new");
  }

  async function save() {
    const g = Number(grams);
    const noun = name.trim().toLowerCase();
    setError(null);
    setWrong(null);
    if (!noun) return setWrong({ at: "name", say: "Give the ladle a name." });
    if (!(g > 0)) return setWrong({ at: "grams", say: "Enter what one ladleful weighs, in grams." });
    try {
      // Renamed: the old name goes, and a piece counted in it keeps the weight it had.
      if (editing && editing.noun !== noun) await deleteMeasure(ANY_FOOD, editing.noun);
      await saveMeasure(ANY_FOOD, noun, g);
      form.hide();
      await load();
    } catch (e) { setError(String(e)); }
  }

  async function remove(l: Measure) {
    try {
      await deleteMeasure(ANY_FOOD, l.noun);
      form.hide();
      await load();
    } catch (e) { setError(String(e)); }
  }

  const heaviest = Math.max(most, ...ladles.map((l) => l.grams));

  return (
    <Panel title="Ladles"
      action={<button type="button" className="key key--sm" onClick={() => open(null)}>Weigh a ladleful</button>}>
      {error && form.value === null && <p className="alert" role="alert">{error}</p>}
      {ladles.length > 0 && (
        <Weights most={heaviest}>
          {(ticks) => ladles.map((l) => (
            <Weighed key={l.noun} fresh={fresh.has(`${l.noun}:${l.grams}`)}
              name={l.noun[0].toUpperCase() + l.noun.slice(1)} sub="One ladleful" grams={l.grams} ticks={ticks}
              shape={<i className="wt__dish is-ladle" style={{ width: `${(l.grams / heaviest) * 100}%` }} />}
              onClick={() => open(l)} />
          ))}
        </Weights>
      )}

      <Sheet open={form.value !== null} onClose={form.hide}
        title={editing ? `Weigh the ${editing.noun} again` : "Weigh a ladleful"}>
        <div className="sheet__stack">
          {error && <p className="alert" role="alert">{error}</p>}
          <p className="note">
            Weighing a ladleful{" "}
            <Info title="Weighing a ladleful">
              <p>
                Zero a bowl on the scale, pour in one ladleful of batter as you would for a dosa, and
                read the weight. Any pot can then be counted in ladles.
              </p>
              <p>
                To count dosas or idlis, log from the batter by ladles once and name that amount: one
                dosa is one ladle, one idli half of one. Weigh the ladle again and they follow.
              </p>
            </Info>
          </p>
          <div className="fields">
            <Field label="Name" error={wrong?.at === "name" ? wrong.say : null}>
              <input className="field" value={name} onChange={(e) => setName(e.target.value)}
                placeholder="ladle" maxLength={30} aria-label="Ladle name" aria-invalid={wrong?.at === "name"} />
            </Field>
            <Field label="One ladleful" unit="g" error={wrong?.at === "grams" ? wrong.say : null}>
              <input className="field tnum" type="number" min="1" inputMode="decimal" value={grams}
                onChange={(e) => setGrams(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void save()}
                aria-label="What one ladleful weighs, in grams" aria-invalid={wrong?.at === "grams"} />
            </Field>
          </div>
          <div className="acts">
            <button type="button" className="key key--main acts__main" onClick={() => void save()}>Save ladle</button>
            {editing && <button type="button" className="key key--danger" onClick={() => void remove(editing)}>Delete ladle</button>}
          </div>
        </div>
      </Sheet>
    </Panel>
  );
}
