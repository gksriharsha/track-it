import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { humanDate, shiftIso, todayIso } from "../api";
import type { LogEntry, Meal } from "../types";
import { chooseDay, initialDays, repeatable } from "../lib/rearrange";
import { displayName } from "../lib/foodForms";
import { quantityText } from "../lib/entryText";
import { MEALS } from "../types";
import Glyph from "./Glyph";
import Sheet from "./Sheet";

/**
 * Rearranging a day: the bar that takes the app's own bar's place while
 * entries are picked, and the sheet that asks where they go. Both chosen by
 * the user from rendered options (December 2026).
 *
 * Select, a long press or a right click starts picking. Today writes the
 * changes and offers Undo.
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
  entries: LogEntry[];
  corrected: (e: LogEntry) => boolean;
  /** The day the entries stand on. */
  date: string;
  onClose: () => void;
  onConfirm: (days: string[], meal: Meal | null, entries: LogEntry[]) => Promise<void>;
}) {
  const today = todayIso();
  const [days, setDays] = useState(() => initialDays(p.mode, p.date));
  const [multiple, setMultiple] = useState(false);
  const [included, setIncluded] = useState<string[]>([]);
  const [meal, setMeal] = useState<Meal | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const earlier = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (p.mode === null) return;
    setDays(initialDays(p.mode, p.date));
    setMultiple(false);
    setIncluded([]);
    setMeal(null);
    setError(null);
  }, [p.mode, p.date]);

  const copy = p.mode === "copy";
  const week = [-6, -5, -4, -3, -2, -1, 0].map((n) => shiftIso(today, n));
  const toggle = (iso: string) => setDays((d) => chooseDay(d, iso, copy && multiple));
  const supplements = p.entries.filter((e) => e.source_kind === "supplement");
  const food = repeatable(p.entries);
  const from = copy ? repeatable(p.entries, included) : p.entries;
  const totalSupplements = from.length - food.length;
  const nowhere = days.length === 0 || from.length === 0 ||
    (!copy && days[0] === p.date && from.every((e) => meal === null || e.meal === meal));

  async function confirm() {
    if (busy || nowhere) return;
    setBusy(true);
    setError(null);
    try {
      await p.onConfirm(days, meal, from);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const what = `${from.length} ${from.length === 1 ? "entry" : "entries"}`;
  const date = (iso: string) => new Date(`${iso}T00:00:00`);
  const label = (iso: string) => iso.slice(0, 4) === today.slice(0, 4) ? humanDate(iso)
    : date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  const where = days.length === 1 ? label(days[0]) : `${days.length} days`;
  const title = copy ? (from.length ? `Copy ${what}` : "Choose supplements to copy") : `Move ${what}`;
  return (
    <Sheet open={p.mode !== null} onClose={p.onClose} title={title}>
      <div className="target">
        <div>
          <div className="target__label">
            <span id="target-days">To</span>
            {copy && (
              <label className="target__check">
                <input type="checkbox" checked={multiple} onChange={(ev) => {
                  setMultiple(ev.target.checked);
                  if (!ev.target.checked && days.length > 1) setDays([]);
                }} />
                Multiple days
              </label>
            )}
            <button className="link" onClick={() => {
              const field = earlier.current;
              if (field?.showPicker) field.showPicker();
              else field?.click();
            }}>Earlier</button>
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
                <button key={iso} className="chip" aria-pressed onClick={() => setDays(days.filter((d) => d !== iso))}>
                  {label(iso)} ×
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
        {copy && food.length > 0 && (
          <details className="target__review">
            <summary>Review portions ({food.length})</summary>
            {food.map((e) => (
              <div key={e.id}>
                <span>{displayName(e)}</span><span className="tnum">{quantityText(e)}</span>
              </div>
            ))}
          </details>
        )}
        {copy && supplements.length > 0 && (
          <div role="group" aria-label="Optional supplements">
            {supplements.map((e) => (
              <label key={e.id} className="target__check">
                <input type="checkbox" checked={included.includes(e.id)} onChange={(ev) => {
                  const add = ev.target.checked;
                  setIncluded((ids) => add ? [...ids, e.id] : ids.filter((id) => id !== e.id));
                }} />
                Include {displayName(e)} · {quantityText(e)}
              </label>
            ))}
          </div>
        )}
        {copy && from.some(p.corrected) && (
          <p className="amount__note">Copies use current values. One-time ingredient and nutrient changes won’t carry over.</p>
        )}
        {days.length > 1 && (
          <p className="amount__note" aria-live="polite">
            {days.map(label).join(" · ")}<br />
            {food.length} food{food.length === 1 ? "" : "s"} and {totalSupplements} supplement{totalSupplements === 1 ? "" : "s"} per day
            {" · "}{from.length * days.length} entries total
          </p>
        )}
        {error && <p className="alert" role="alert">{error}</p>}
        <button className="btn target__go" onClick={confirm} disabled={busy || nowhere}>
          {days.length === 0 ? "Choose a day" : `${copy ? "Copy" : "Move"} to ${where}${meal ? ` · ${meal[0].toUpperCase() + meal.slice(1)}` : ""}`}
        </button>
      </div>
    </Sheet>
  );
}
