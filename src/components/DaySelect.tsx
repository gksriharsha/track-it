import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { shiftIso, todayIso } from "../api";
import type { Meal } from "../types";
import { MEALS } from "../types";
import Glyph from "./Glyph";
import Sheet from "./Sheet";

/**
 * Rearranging a day: the bar that takes the app's own bar's place while
 * entries are picked, and the sheet that asks where they go. Both chosen by
 * the user from rendered options (December 2026).
 *
 * Picking starts with a long press on an entry (a right click, with a mouse),
 * as it does in every list on a phone, and Back ends it. Nothing here writes:
 * Today does, and says what it wrote in the app's bar with a way back.
 */
export function SelectBar(p: {
  count: number;
  busy: boolean;
  onCopy: () => void;
  onMove: () => void;
  onRemove: () => void;
  onDone: () => void;
}) {
  const none = p.count === 0 || p.busy;
  // On the body: inside the screen it would stand under the app's bar and its round +.
  return createPortal(
    <div className="selbar" role="toolbar" aria-label="Picked entries">
      {/* A phone says these two at the top of the day, where its title was. */}
      <span className="selbar__n tnum">{p.count} picked</span>
      <button className="selbar__act" onClick={p.onCopy} disabled={none}><Glyph name="copy" />Copy</button>
      <button className="selbar__act" onClick={p.onMove} disabled={none}><Glyph name="move" />Move</button>
      <button className="selbar__act selbar__act--del" onClick={p.onRemove} disabled={none}><Glyph name="bin" />Remove</button>
      <button className="selbar__act selbar__done" onClick={p.onDone}><Glyph name="close" />Done</button>
    </div>,
    document.body,
  );
}

/**
 * Where to: a day, or for a copy several, and a sitting. The week ending
 * today is drawn as Today's own row of days, one tap each; an earlier day is
 * the system's date picker. No day after today, because the app has no way
 * to open one.
 */
export function TargetSheet(p: {
  /** What is being done, or null while shut. */
  mode: "copy" | "move" | null;
  count: number;
  /** The day the entries stand on. */
  date: string;
  onClose: () => void;
  onConfirm: (days: string[], meal: Meal | null) => Promise<void>;
}) {
  const today = todayIso();
  const [days, setDays] = useState<string[]>([]);
  const [meal, setMeal] = useState<Meal | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const earlier = useRef<HTMLInputElement | null>(null);

  // Opens on today when the entries are another day's: the usual reason to be here.
  useEffect(() => {
    if (p.mode === null) return;
    setDays(p.date === today ? [] : [today]);
    setMeal(null);
    setError(null);
  }, [p.mode, p.date, today]);

  const copy = p.mode === "copy";
  const week = [-6, -5, -4, -3, -2, -1, 0].map((n) => shiftIso(today, n));
  const toggle = (iso: string) =>
    setDays((d) => (!copy ? [iso] : d.includes(iso) ? d.filter((x) => x !== iso) : [...d, iso].sort()));
  // A move to where it already is moves nothing.
  const nowhere = days.length === 0 || (!copy && days[0] === p.date && meal === null);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await p.onConfirm(days, meal);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const what = `${p.count} ${p.count === 1 ? "entry" : "entries"}`;
  const date = (iso: string) => new Date(`${iso}T00:00:00`);
  return (
    <Sheet open={p.mode !== null} onClose={p.onClose} title={copy ? `Copy ${what}` : `Move ${what}`}>
      <div className="target">
        <div>
          <div className="target__label">
            <span id="target-days">To</span>
            <button className="link" onClick={() => earlier.current?.showPicker()}>Earlier</button>
            <input ref={earlier} className="target__date" type="date" tabIndex={-1} aria-label="An earlier day"
              value="" max={today} onChange={(ev) => { if (ev.target.value) toggle(ev.target.value); }} />
          </div>
          <div className="target__week" role="group" aria-labelledby="target-days">
            {week.map((iso) => (
              <button key={iso} className="week__day" aria-pressed={days.includes(iso)} onClick={() => toggle(iso)}
                aria-label={date(iso).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}>
                <span className="week__wd">{date(iso).toLocaleDateString(undefined, { weekday: "short" }).slice(0, 2)}</span>
                <span className={iso === today ? "week__n tnum is-today" : "week__n tnum"}>{date(iso).getDate()}</span>
              </button>
            ))}
          </div>
          {/* Days from before the week: named in full, and a tap takes one off again. */}
          {days.some((d) => !week.includes(d)) && (
            <div className="chips target__more">
              {days.filter((d) => !week.includes(d)).map((iso) => (
                <button key={iso} className="chip" aria-pressed onClick={() => toggle(iso)}>
                  {date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" })}
                </button>
              ))}
            </div>
          )}
        </div>
        <div>
          <div className="target__label"><span id="target-meal">Meal</span></div>
          <div className="target__seg" role="group" aria-labelledby="target-meal">
            <button aria-pressed={meal === null} onClick={() => setMeal(null)}>Same meal</button>
            {MEALS.map((m) => (
              <button key={m} aria-pressed={meal === m} onClick={() => setMeal(m)}>
                {m.charAt(0).toUpperCase() + m.slice(1)}
              </button>
            ))}
          </div>
        </div>
        {error && <p className="alert" role="alert">{error}</p>}
        <button className="btn target__go" onClick={confirm} disabled={busy || nowhere}>
          {copy ? (days.length > 1 ? `Copy to ${days.length} days` : "Copy") : "Move"}
        </button>
      </div>
    </Sheet>
  );
}
