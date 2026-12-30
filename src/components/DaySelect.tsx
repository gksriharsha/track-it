import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { dayWord, shiftIso, todayIso } from "../api";
import type { LogEntry, Meal } from "../types";
import { MEALS } from "../types";
import { quantityText } from "../lib/entryText";
import { displayName } from "../lib/foodForms";
import { plural } from "../lib/nutrient";
import { chooseDay, initialDays, repeatable } from "../lib/rearrange";
import { Line, Panel } from "./Label";
import Sheet from "./Sheet";
import "./Entry.css";

/**
 * Rearranging a day: the bar that stands where the dock does while entries are
 * picked, and the sheet that asks where they go. Today writes the changes and
 * offers Undo.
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
  // On the body: inside the screen it would stand under the dock.
  return createPortal(
    <div className="entry-bar" role="toolbar" aria-label="Picked entries">
      <div className="entry-bar__in">
        <p className="entry-bar__n" aria-live="polite"><span className="fig">{p.count}</span> picked</p>
        <button type="button" className="key key--sm entry-bar__done" onClick={p.onDone}>Done</button>
        <button type="button" className="key" onClick={p.onCopy} disabled={none}>Copy</button>
        <button type="button" className="key" onClick={p.onMove} disabled={none}>Move</button>
        <button type="button" className="key key--danger" onClick={p.onRemove} disabled={none}>Remove</button>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Where to: a day, or for a copy several, and a sitting. The week ending
 * today is one tap each; an earlier day is the system's date picker. No day
 * after today, because the app has no way to open one.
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
  const [listing, setListing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const earlier = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (p.mode === null) return;
    setDays(initialDays(p.mode, p.date));
    setMultiple(false);
    setIncluded([]);
    setMeal(null);
    setListing(false);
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
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const what = `${from.length} ${from.length === 1 ? "entry" : "entries"}`;
  const date = (iso: string) => new Date(`${iso}T00:00:00`);
  // Yesterday is last year's on the first of January, and is still said as yesterday.
  const label = (iso: string) => iso.slice(0, 4) === today.slice(0, 4) || iso === shiftIso(today, -1) ? dayWord(iso)
    : date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  const before = days.filter((d) => !week.includes(d));
  return (
    <Sheet open={p.mode !== null} onClose={p.onClose}
      title={copy ? (from.length ? `Copy ${what}` : "Choose supplements to copy") : `Move ${what}`}>
      <div className="sheet__stack">
        <Panel title={<span id="target-days">{copy && multiple ? "Which days" : "Which day"}</span>} action={copy && (
          <span className="keys entry-tight entry-many">
            {[false, true].map((many) => (
              <button key={String(many)} type="button" className="keys__k" aria-pressed={multiple === many}
                onClick={() => { setMultiple(many); if (!many && days.length > 1) setDays([]); }}>
                {many ? "Several days" : "One day"}
              </button>
            ))}
          </span>
        )}>
          <div className="entry-week" role="group" aria-labelledby="target-days">
            {week.map((iso) => (
              <button key={iso} type="button" className="week__day" aria-pressed={days.includes(iso)} onClick={() => toggle(iso)}
                aria-label={date(iso).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}>
                <span className="week__wd">{date(iso).toLocaleDateString(undefined, { weekday: "short" }).slice(0, 2)}</span>
                <span className="week__n fig">{date(iso).getDate()}</span>
              </button>
            ))}
          </div>
          <div className="keys keys--wrap entry-earlier">
            {/* Days from before the week, named in full; a press takes one off again. */}
            {before.map((iso) => (
              <button key={iso} type="button" className="keys__k" aria-pressed onClick={() => setDays(days.filter((d) => d !== iso))}>
                {label(iso)}
              </button>
            ))}
            <button type="button" className="keys__k" onClick={() => {
              const field = earlier.current;
              if (field?.showPicker) field.showPicker();
              else field?.click();
            }}>An earlier day…</button>
            <input ref={earlier} className="entry-earlier__date" type="date" tabIndex={-1} aria-label="An earlier day"
              value="" max={today} onChange={(ev) => { if (ev.target.value) toggle(ev.target.value); }} />
          </div>
        </Panel>

        <Panel title={<span id="target-meal">Which meal</span>}>
          <div className="keys entry-tight entry-meals" role="group" aria-labelledby="target-meal">
            {MEALS.map((m) => (
              <button key={m} type="button" className="keys__k" aria-pressed={meal === m} onClick={() => setMeal(m)}>{m.charAt(0).toUpperCase() + m.slice(1)}</button>
            ))}
          </div>
          <button type="button" className="keys__k entry-same" aria-pressed={meal === null} onClick={() => setMeal(null)}>
            {from.length === 1 && from[0].meal ? `Same meal, ${from[0].meal}` : "Same meal as now"}
          </button>
        </Panel>

        {copy && (food.length > 0 || supplements.length > 0) && (
          <Panel title="What is copied">
            {supplements.length > 0 && <p className="panel__note">Supplements are left out unless you include them.</p>}
            {from.some(p.corrected) && (
              <p className="panel__note">Copies use current values. One-time ingredient and nutrient changes won’t carry over.</p>
            )}
            <div className="lines">
              {food.length > 0 && (
                <Line name={plural(food.length, "food")} control={(
                  <button type="button" className="key key--sm" aria-expanded={listing} onClick={() => setListing((x) => !x)}
                    aria-label={`${listing ? "Hide" : "Show"} the foods and their portions`}>
                    {listing ? "Hide" : "Show"}
                  </button>
                )} />
              )}
              {listing && food.map((e) => <Line key={e.id} name={displayName(e)} figure={quantityText(e)} />)}
              {supplements.map((e) => {
                const on = included.includes(e.id);
                return (
                  <Line key={e.id} name={displayName(e)} sub={quantityText(e)} old={!on} control={(
                    <button type="button" className="keys__k entry-include" aria-pressed={on} aria-label={`Include ${displayName(e)}`}
                      onClick={() => setIncluded((ids) => (on ? ids.filter((id) => id !== e.id) : [...ids, e.id]))}>
                      {on ? "Included" : "Include"}
                    </button>
                  )} />
                );
              })}
            </div>
          </Panel>
        )}

        <div className="entry-foot">
          {error && <p className="alert" role="alert">{error}</p>}
          {days.length > 1 && (
            <p className="small" aria-live="polite">
              {/* A day's own name holds a comma: "Sun, Dec 27". */}
              {days.slice(0, -1).map(label).join("; ")} and {label(days[days.length - 1])}. {[
                food.length > 0 && plural(food.length, "food"),
                totalSupplements > 0 && plural(totalSupplements, "supplement"),
              ].filter(Boolean).join(" and ")} per day, {from.length * days.length} entries in all.
            </p>
          )}
          <button type="button" className="key key--main key--wide" onClick={confirm} disabled={busy || nowhere}>
            {days.length === 0 ? "Choose a day"
              : `${copy ? "Copy" : "Move"} to ${days.length === 1 ? label(days[0]) : `${days.length} days`}${meal ? `, ${meal}` : ""}`}
          </button>
        </div>
      </div>
    </Sheet>
  );
}
