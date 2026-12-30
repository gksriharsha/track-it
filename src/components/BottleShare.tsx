import { useState } from "react";
import type { CSSProperties } from "react";
import type { Bottle } from "../types";
import { describeVolume } from "../types";
import { STEP_PCT, STOPS, shareMl, shareOf } from "../lib/bottleShare";

/**
 * Part of a bottle, judged by eye: a bottle on its side, filled to what was
 * drunk of it. The user asked for a slider from an empty bottle to a full one,
 * so that one partly drunk can be logged without the scale.
 *
 * It starts empty, and nothing is written until it has been moved. Only
 * bottles weighed empty are offered: without that weight, what a full one
 * holds is not known, and neither is a share of it.
 */
export default function BottleShare(p: {
  /** Bottles weighed empty, the one used last first. */
  bottles: Bottle[];
  busy: boolean;
  /** Resolves true once it is written, and the bottle goes back to empty. */
  onLog: (b: Bottle, share: number) => Promise<boolean>;
}) {
  const [chosen, setChosen] = useState<string | null>(null);
  const [pct, setPct] = useState(0);
  const b = p.bottles.find((x) => x.id === chosen) ?? p.bottles[0];
  if (!b) return null;
  const ml = shareMl(b, pct / 100);
  const amount = ml === null || pct === 0 ? null : describeVolume(ml);

  async function log() {
    if (pct === 0 || p.busy) return;
    if (await p.onLog(b, pct / 100)) setPct(0);
  }

  return (
    <section className="panel panel--sub" aria-label="Part of a bottle">
      <div className="panel__head">
        <h3 className="panel__title">{pct === 0 ? `How much of ${b.name}?` : shareOf(pct / 100, b.name)}</h3>
        {amount && <span className="panel__fig fig">{amount}</span>}
      </div>
      {p.bottles.length > 1 && (
        <div className="keys keys--wrap bottle__which" role="group" aria-label="Which bottle">
          {p.bottles.map((x) => (
            <button key={x.id} type="button" className="keys__k" aria-pressed={x.id === b.id} onClick={() => setChosen(x.id)}>
              {x.name}
            </button>
          ))}
        </div>
      )}
      <input type="range" className="bottle" min={0} max={100} step={STEP_PCT} value={pct} data-no-swipe
        style={{ "--level": `${pct}%` } as CSSProperties}
        aria-label={`How much of ${b.name} you drank`}
        aria-valuetext={amount === null ? "None yet" : `${shareOf(pct / 100, b.name)}, ${amount}`}
        onChange={(e) => setPct(Number(e.target.value))} />
      <div className="keys" role="group" aria-label="Common shares">
        {STOPS.map((s) => (
          <button key={s.pct} type="button" className="keys__k" aria-pressed={pct === s.pct}
            aria-label={shareOf(s.pct / 100, b.name)} onClick={() => setPct(s.pct)}>
            {s.label}
          </button>
        ))}
      </div>
      <button type="button" className="key key--main key--wide bottle__add" disabled={pct === 0 || p.busy} aria-busy={p.busy} onClick={log}>
        {amount === null ? "Add part of a bottle" : `Add ${amount}`}
      </button>
    </section>
  );
}
