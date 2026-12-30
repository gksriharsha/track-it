import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  copyEntries, dayWord, deleteLogEntry, frequentFoods, getDay, getEntrySnapshot, listMeasures, listOpenCooks,
  moveEntries, reorderEntries, restoreLogEntry, shiftIso, todayIso, usualTogether,
} from "../api";
import type {
  Cook, DailyTotal, DayView, EntryBreakdown, EntryPartView, FrequentFood, LogEntry, Meal, Measure,
} from "../types";
import { MEALS } from "../types";
import { dayFigure, mealFigure, partsTotal, rowFigure } from "../lib/energy";
import { stateOf } from "../lib/nutrient";
import { useMedia } from "../lib/desktop";
import { foodColours } from "../lib/foodColour";
import { quantityText, rowSub } from "../lib/entryText";
import { chosenFasts, fastsOn } from "../lib/fasts";
import { displayName, oneTapName } from "../lib/foodForms";
import { useHashSheet, useHashSheetValue } from "../lib/hashSheet";
import { byPlace, repeatable, shifted } from "../lib/rearrange";
import { against } from "../lib/reference";
import type { DaySessions } from "../lib/useSessions";
import DayActivity from "../components/DayActivity";
import DayNote from "../components/DayNote";
import { SelectBar, TargetSheet } from "../components/DaySelect";
import DaySheet, { Measured } from "../components/DaySheet";
import DayWater from "../components/DayWater";
import { Plus } from "../components/Dock";
import EntrySheet from "../components/EntrySheet";
import Info from "../components/Info";
import { Panel } from "../components/Label";
import { useDaySources } from "../components/NutrientFoods";
import NutrientList from "../components/NutrientList";
import Pots from "../components/Pots";
import { useQuickLog } from "../components/QuickLog";
import Tape from "../components/Tape";
import { useAnnounce } from "../components/UndoBar";
import WeekStrip, { stripDays } from "../components/WeekStrip";
import "./Today.css";

interface Props {
  day: DayView | null;
  loading: boolean;
  date: string;
  label: string;
  did: DaySessions;
  canGoForward: boolean;
  onToday: () => void;
  /** Any of the days in the strip. */
  onPickDate: (iso: string) => void;
  /** Something was written to the day — re-read it. */
  onChanged: () => void;
  /** Add, opened on a sitting when one is given. */
  onAddFood: (meal?: Meal) => void;
  /** A bottle weighed on the scale. */
  onAddWater: () => void;
  /** About you, when there is no energy figure to read the day against. */
  onOpenProfile: () => void;
  onOpenActivity: (id: string) => void;
  /** Add, opened on a pot, to serve from it. */
  onServePot: (cookId: string) => void;
}

const ENERGY = 1008;

/** What a day can be measured by. Energy is read with the day; the rest from each entry's own record. */
const LENSES = [
  { id: ENERGY, name: "Energy", unit: "kcal" },
  { id: 1003, name: "Protein", unit: "g" },
  { id: 1005, name: "Carbs", unit: "g" },
  { id: 1004, name: "Fat", unit: "g" },
  { id: 1079, name: "Fibre", unit: "g" },
] as const;

/**
 * The day leaves a tablet that is not food out of its energy and its
 * macronutrients (`collect_day` in lib.rs), so a sitting does too: a vitamin
 * that lists no protein does not make breakfast's protein uncertain.
 */
const MACROS: readonly number[] = [1003, 1004, 1005];
const isFood = (parts: readonly EntryPartView[]) =>
  parts.some((x) => x.grams !== null) || [ENERGY, ...MACROS].some((id) => (partsTotal(parts, id)?.lower ?? 0) > 0);

/** The entries each day showed last, so one logged since lights up once. */
const SEEN = new Map<string, Set<string>>();
/** An entry is lifted, and the page under the finger holds still. Read by a listener, so not state. */
let LIFTED = false;
/** Where a lifted entry would land: a sitting, and the entry it would stand before (null: last). */
type Drag = { id: string; meal: Meal; before: string | null };

const mealName = (m: Meal) => m.charAt(0).toUpperCase() + m.slice(1);

/**
 * A day: what was eaten, beside a tape measuring it.
 *
 * The tape and the log are one thing. Each food is a line of the log and a
 * length of the tape, joined by a ribbon, so what made up the day is read
 * without a legend. The lens above decides what is being measured: press
 * Protein and the lengths and the figures all change to protein.
 *
 * A long press lifts an entry, to drag it within its sitting or into another.
 * Let go where it was, it starts picking instead: entries are ticked, then
 * copied, moved or removed together. Nothing unfolds in place, so the day
 * never moves under a thumb.
 */
export default function Today(p: Props) {
  const day = p.day;
  const entries = day?.entries ?? [];
  const wide = useMedia("(min-width: 1180px)");

  const loading = p.loading;
  useEffect(() => {
    if (day && !loading) SEEN.set(p.date, new Set(day.entries.map((e) => e.id)));
  }, [day, loading, p.date]);

  const entrySheet = useHashSheetValue("entry");
  const daySheet = useHashSheet("sheet", "nutrients");
  const sources = useDaySources(day);
  const announce = useAnnounce();
  /* Picking entries, and where they are being sent. Both in the hash, so Back
     shuts the sheet and then ends the picking, in that order. */
  const select = useHashSheet("sel", "1");
  const target = useHashSheetValue("to");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [selError, setSelError] = useState<string | null>(null);
  useEffect(() => { if (!select.open) { setPicked(new Set()); setSelError(null); } }, [select.open]);
  useEffect(() => { setPicked(new Set()); setSelError(null); }, [p.date]);

  const stripDates = useMemo(() => stripDays(p.date), [p.date]);

  // The latest, through a ref: an Undo can be pressed after this screen has gone.
  const changed = useRef(() => {});
  changed.current = () => p.onChanged();
  const onChanged = useCallback(() => changed.current(), []);

  /* The open pots. Read with the day: serving from one, or thinning it, moves it. */
  const [pots, setPots] = useState<Cook[]>([]);
  const [measures, setMeasures] = useState<Measure[]>([]);
  useEffect(() => {
    let live = true;
    listOpenCooks().then((c) => { if (live) setPots(c); }).catch(() => {});
    listMeasures().then((m) => { if (live) setMeasures(m); }).catch(() => {});
    return () => { live = false; };
  }, [day]);

  /* What each sitting usually holds, and what is usually had together at it.
     Read once a visit: neither changes as you step between days. */
  const [usual, setUsual] = useState<Partial<Record<Meal, FrequentFood[]>>>({});
  const [together, setTogether] = useState<Partial<Record<Meal, FrequentFood[]>>>({});
  useEffect(() => {
    let live = true;
    const read = (ask: (m: Meal) => Promise<FrequentFood[]>, set: typeof setUsual) =>
      Promise.all(MEALS.map((m) => ask(m).catch(() => [] as FrequentFood[])))
        .then((lists) => { if (live) set(Object.fromEntries(MEALS.map((m, i) => [m, lists[i]]))); });
    void read((m) => frequentFoods(2, m), setUsual);
    void read(usualTogether, setTogether);
    return () => { live = false; };
  }, []);
  const [before, setBefore] = useState<DayView | null>(null);
  useEffect(() => {
    let live = true;
    setBefore(null);
    getDay(shiftIso(p.date, -1)).then((d) => { if (live) setBefore(d); }).catch(() => {});
    return () => { live = false; };
  }, [p.date]);

  /* A touch that has lifted an entry must not also scroll the day. */
  useEffect(() => {
    const still = (ev: TouchEvent) => { if (LIFTED && ev.cancelable) ev.preventDefault(); };
    document.addEventListener("touchmove", still, { passive: false });
    return () => document.removeEventListener("touchmove", still);
  }, []);

  const breakdown = (e: LogEntry) => day?.breakdowns.find((b) => b.entry_id === e.id);
  const food = MEALS.flatMap((m) => entries.filter((e) => e.meal === m));
  // Water belongs to no sitting (the `meal` column in store.rs), so it is what has none.
  const water = entries.filter((e) => e.meal === null);

  /* ── the lens ─────────────────────────────────────────────────────────── */

  const [lens, setLens] = useState<number>(ENERGY);
  /** What each entry was recorded with, by its id and when it was last corrected. */
  const [records, setRecords] = useState<ReadonlyMap<string, readonly EntryPartView[]>>(new Map());
  const recordKey = (e: LogEntry) => `${e.id}:${breakdown(e)?.corrected_at ?? ""}`;
  const wanted = food.map(recordKey).join();
  useEffect(() => {
    if (lens === ENERGY) return;
    let live = true;
    const missing = food.filter((e) => !records.has(recordKey(e)));
    if (missing.length === 0) return;
    Promise.all(missing.map((e) => getEntrySnapshot(e.id).then((s) => [recordKey(e), s.parts] as const, () => null)))
      .then((read) => {
        if (live) setRecords((was) => new Map([...was, ...read.filter((r) => r !== null)]));
      });
    return () => { live = false; };
    // `wanted` is `food` by what matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lens, wanted]);
  // The tape and the log change together, once every entry can answer.
  const ready = lens === ENERGY || food.every((e) => records.has(recordKey(e)));
  const shown = useRef<number>(ENERGY);
  if (ready) shown.current = lens;
  const by = shown.current;

  /** What an entry holds of what is being measured. Null for a dose that states none. */
  const holds = (e: LogEntry): DailyTotal | null =>
    by === ENERGY ? breakdown(e)?.energy ?? null : partsTotal(records.get(recordKey(e)) ?? [], by);
  const mealTotal = (m: Meal): DailyTotal | null => {
    if (by === ENERGY) return day?.meals.find((x) => x.meal === m)?.energy ?? null;
    return partsTotal(food.filter((e) => e.meal === m).flatMap((e) => {
      const parts = records.get(recordKey(e)) ?? [];
      return MACROS.includes(by) && !isFood(parts) ? [] : parts;
    }), by);
  };
  const total = (id: number) => day?.totals.find((t) => t.id === id);
  const readAgainst = (id: number) => {
    const t = total(id);
    return t ? against(t, day?.energy_target ?? null) : null;
  };
  const figure = (id: number) => (food.length === 0 ? "—" : dayFigure(total(id)?.total));
  const read = readAgainst(lens);
  const measured = food.flatMap((e) => {
    const t = holds(e);
    return t === null ? [] : [{ id: e.id, name: displayName(e), value: stateOf(t) === "unknown" ? null : t.lower }];
  });
  const colours = foodColours(measured.map((x) => x.name));

  /* ── picking, and moving ──────────────────────────────────────────────── */

  /* What Copy, Move and Remove act on: the entry whose sheet is open, when
     the move was asked for there, and otherwise what is ticked. */
  const acting = entrySheet.value !== null
    ? food.filter((e) => e.id === entrySheet.value)
    : food.filter((e) => picked.has(e.id));
  const toggle = (ids: string[]) => setPicked((was) => {
    const next = new Set(was);
    const all = ids.every((id) => next.has(id));
    for (const id of ids) if (all) next.delete(id); else next.add(id);
    return next;
  });
  const startPicking = (ids: string[]) => {
    setPicked(new Set(ids));
    select.show();
  };
  const hold = (id: string) => {
    if (select.open) return toggle([id]);
    startPicking([id]);
  };

  const [drag, setDrag] = useState<Drag | null>(null);
  const dragNow = useRef(drag);
  dragNow.current = drag;
  /** The sitting under the finger, and the entry there whose middle it is above. */
  const dragAt = (id: string, x: number, y: number) => {
    const sec = document.elementsFromPoint(x, y).find((n) => !n.closest(".is-lifted"))?.closest<HTMLElement>("[data-meal]");
    if (!sec) return;
    const next = [...sec.querySelectorAll<HTMLElement>("[data-entry]")]
      .filter((t) => t.dataset.entry !== id)
      .find((t) => { const r = t.getBoundingClientRect(); return y < r.top + r.height / 2; });
    const d: Drag = { id, meal: sec.dataset.meal as Meal, before: next?.dataset.entry ?? null };
    setDrag((was) => (was && was.meal === d.meal && was.before === d.before ? was : d));
  };
  async function dragEnd(id: string, how: "hold" | "drop" | "cancel") {
    const d = dragNow.current;
    setDrag(null);
    if (how === "hold") return hold(id);
    const e = food.find((x) => x.id === id);
    if (how === "cancel" || !d || !e || e.meal === null) return;
    const from = e.meal;
    const there = food.filter((x) => x.meal === d.meal && x.id !== id).map((x) => x.id);
    const at = d.before === null ? there.length : there.indexOf(d.before);
    const next = [...there.slice(0, at), id, ...there.slice(at)];
    if (from === d.meal && next.join() === food.filter((x) => x.meal === from).map((x) => x.id).join()) return;
    setSelError(null);
    try {
      if (from !== d.meal) await moveEntries([id], p.date, d.meal);
      await reorderEntries(next);
    } catch (err) {
      setSelError(String(err));
      return;
    }
    onChanged();
    if (from !== d.meal) {
      announce({
        message: `Moved ${displayName(e)} to ${d.meal}`,
        undo: async () => { await moveEntries([id], p.date, from); onChanged(); },
      });
    }
  }
  /** Both sheets and the picking go: the day is what there is to look at next. */
  const settle = () => { target.hide(); entrySheet.hide(); select.hide(); onChanged(); };
  const many = (n: number) => `${n} ${n === 1 ? "entry" : "entries"}`;

  async function place(days: string[], meal: Meal | null, from: LogEntry[]) {
    const ids = from.map((e) => e.id);
    const where = days.length === 1 ? dayWord(days[0]) : `${days.length} days`;
    if (target.value === "copy") {
      const made: string[] = [];
      const skipped = new Set<string>();
      const completed: string[] = [];
      let failure = "";
      for (const d of days) {
        try {
          const r = await copyEntries(ids, d, meal);
          made.push(...r.ids);
          r.skipped.forEach((s) => skipped.add(s));
          completed.push(d);
        } catch (err) {
          if (made.length === 0) throw err;
          failure = ` Stopped before ${dayWord(d)}. ${String(err)}`;
          break;
        }
      }
      if (made.length === 0) throw new Error(`No entries copied. Unavailable: ${[...skipped].join(", ")}`);
      const destination = failure ? completed.map(dayWord).join(", ") : where;
      announce({
        message: `Copied ${many(made.length)} to ${destination}${meal ? `, ${meal}` : ""}.${failure}`
          + (skipped.size > 0 ? ` Unavailable: ${[...skipped].join(", ")}` : ""),
        undo: async () => {
          for (const id of made) await deleteLogEntry(id);
          onChanged();
        },
      });
    } else {
      await moveEntries(ids, days[0], meal);
      announce({
        message: `Moved ${many(ids.length)} to ${where}${meal ? `, ${meal}` : ""}`,
        // Back to the day and sitting each stood in, with the values it always had.
        undo: async () => {
          for (const g of byPlace(from)) {
            await moveEntries(g.ids, g.logged_on, g.meal);
            await reorderEntries(food.filter((e) => e.meal === g.meal).map((e) => e.id));
          }
          onChanged();
        },
      });
    }
    settle();
  }

  async function removePicked() {
    const from = acting;
    const removed: LogEntry[] = [];
    const sayRemoved = () => announce({
      message: `Removed ${many(removed.length)}`,
      undo: async () => {
        for (const e of removed) await restoreLogEntry(e.id);
        onChanged();
      },
    });
    setBusy(true);
    setSelError(null);
    try {
      for (const e of from) {
        await deleteLogEntry(e.id);
        removed.push(e);
      }
    } catch (err) {
      if (removed.length > 0) sayRemoved();
      setSelError(String(err));
      onChanged();
      return;
    } finally {
      setBusy(false);
    }
    sayRemoved();
    settle();
  }

  /* ── the page ─────────────────────────────────────────────────────────── */

  const dt = new Date(`${p.date}T00:00:00`);
  const thisYear = p.date.slice(0, 4) === todayIso().slice(0, 4);
  const written = dt.toLocaleDateString(undefined, {
    weekday: "long", day: "numeric", month: "long", ...(thisYear ? {} : { year: "numeric" as const }),
  });
  const fasts = fastsOn(p.date, chosenFasts());

  return (
    <div className="screen screen--wide today">
      <div className="today__log">
        <WeekStrip date={p.date} days={stripDates} onPick={p.onPickDate}>
          <h1 className="weeks__date">{written}{fasts.length > 0 && <small>{fasts.join(", ")}</small>}</h1>
          {p.canGoForward && !select.open && <button type="button" className="key key--sm" onClick={p.onToday}>Today</button>}
        </WeekStrip>

        {p.loading ? (
          <div aria-busy="true" aria-label="Loading the day">
            {[92, 78, 84, 60, 70].map((w) => <div className="skel" key={w} style={{ width: `${w}%` }} />)}
          </div>
        ) : day === null ? (
          // The reason is said above the screen. An empty day here would say nothing was eaten.
          <button type="button" className="key" onClick={p.onChanged}>Try again</button>
        ) : (
          <>
            <div className="lens" role="group" aria-label="Measure the day by">
              {LENSES.map((l) => (
                <button key={l.id} type="button" className="lens__k" aria-pressed={lens === l.id} onClick={() => setLens(l.id)}>
                  <span className="lens__name">{l.name}</span>
                  <span className="lens__fig fig">{figure(l.id)}{figure(l.id) !== "—" && <small>{l.unit}</small>}</span>
                </button>
              ))}
            </div>
            <p className="lens__against">
              <span>
                {read ? `The line is at ${read.said}` : "Nothing to read it against"}
                <Info title="How to read the day">
                  <p>
                    The tape is the day so far. Each food is a length of it, in that food's own colour,
                    joined to its line. Press Protein, Carbs, Fat or Fibre and the tape and the figures
                    change to that.
                  </p>
                  <p>
                    The line across the tape is the figure the day is read against, named under the
                    readings. It is a reference and not a score: a day is never marked as over or under it.
                  </p>
                  <p>
                    “≥” is at least this much, where some of a food had no figure. “—” is no figure at
                    all, which is not zero, and stands beside the tape as an empty box. Water is not in
                    it, and activity is not taken off it.
                  </p>
                </Info>
              </span>
              {day && day.energy_target === null && lens === ENERGY && (
                <button type="button" className="key key--text" onClick={p.onOpenProfile}>Work one out from About you</button>
              )}
              {!wide && <button type="button" className="key key--text" aria-haspopup="dialog" onClick={daySheet.show}>All nutrients</button>}
            </p>

            <Tape reference={readAgainst(by)?.value}
              items={measured.map((x, i) => ({ id: x.id, value: x.value, colour: colours[i] }))}>
              {MEALS.map((m) => (
                <Sitting
                  key={`${p.date}-${m}`}
                  meal={m}
                  date={p.date}
                  entries={food.filter((e) => e.meal === m)}
                  breakdown={breakdown}
                  holds={holds}
                  sum={mealFigure(mealTotal(m))}
                  usual={usual[m] ?? []}
                  together={together[m] ?? []}
                  before={before?.logged_on === shiftIso(p.date, -1) ? before.entries.filter((e) => e.meal === m) : []}
                  beforeBreakdown={(e) => before?.breakdowns.find((b) => b.entry_id === e.id)}
                  beforeLabel={p.date === todayIso() ? "yesterday" : "the day before"}
                  picked={select.open ? picked : null}
                  onPick={toggle}
                  onHold={hold}
                  drag={drag}
                  onDragAt={dragAt}
                  onDragEnd={dragEnd}
                  onOpen={entrySheet.show}
                  onAdd={p.onAddFood}
                  onChanged={onChanged}
                />
              ))}
            </Tape>
            {food.length > 1 && !select.open && (
              <button type="button" className="key key--wide" onClick={() => startPicking([])}>Copy, move or remove several</button>
            )}
          </>
        )}
      </div>

      <div className="today__side">
        {!p.loading && pots.length > 0 && (
          <Panel title="Pots to serve from">
            <div className="daypart__keys"><Pots pots={pots} measures={measures} onOpen={(c) => p.onServePot(c.id)} /></div>
          </Panel>
        )}
        <DayWater date={p.date} entries={water} onOpen={entrySheet.show} onWeigh={p.onAddWater} onChanged={onChanged} />
        <DayActivity did={p.did} onOpen={p.onOpenActivity} />
        <DayNote date={p.date} />
        {wide && day && !p.loading && (
          <Panel title="Every nutrient">
            <Measured day={day} />
            <NutrientList totals={day.totals} energy={day.energy_target} ranges={day.macro_ranges} onOpen={sources.open} />
          </Panel>
        )}
      </div>

      {select.open && target.value === null && (
        <SelectBar count={acting.length} busy={busy}
          onCopy={() => target.show("copy")} onMove={() => target.show("move")}
          onRemove={removePicked} onDone={select.hide} />
      )}
      {selError && <p className="alert" role="alert">{selError}</p>}
      <EntrySheet day={day} id={target.value === null ? entrySheet.value : null} onClose={entrySheet.hide}
        onChanged={onChanged} onMove={() => target.show("move")} />
      <TargetSheet mode={target.value === "copy" || target.value === "move" ? target.value : null}
        entries={acting} corrected={(e) => breakdown(e)?.basis === "corrected"}
        date={p.date} onClose={target.hide} onConfirm={place} />
      {wide ? sources.sheet : (
        <DaySheet day={day} label={p.label} open={daySheet.open} onClose={daySheet.hide} onOpenProfile={p.onOpenProfile} />
      )}
    </div>
  );
}

/**
 * One sitting: its name, what it came to, and its foods. All four are always
 * drawn, because nothing at lunch is part of the day.
 *
 * An empty one offers what is likeliest, each in one press with the amount on
 * the key: what was had at it the day before, or what is usually had together,
 * or what it usually holds. No count and no rank on any of them.
 */
function Sitting(p: {
  meal: Meal;
  date: string;
  entries: LogEntry[];
  breakdown: (e: LogEntry) => EntryBreakdown | undefined;
  /** What an entry holds of whatever the day is being measured by. */
  holds: (e: LogEntry) => DailyTotal | null;
  /** The sitting's own figure, or null for one holding nothing to total. */
  sum: string | null;
  usual: FrequentFood[];
  /** What is usually had together here: one press for the lot. */
  together: FrequentFood[];
  /** What this sitting held the day before, each one's record, and what that day is called. */
  before: LogEntry[];
  beforeBreakdown: (e: LogEntry) => EntryBreakdown | undefined;
  beforeLabel: string;
  /** An entry lifted off the day, and where it is over. */
  drag: Drag | null;
  onDragAt: (id: string, x: number, y: number) => void;
  onDragEnd: (id: string, how: "hold" | "drop" | "cancel") => void;
  /** What is ticked while entries are being picked; null when they are not. */
  picked: ReadonlySet<string> | null;
  onPick: (ids: string[]) => void;
  onHold: (id: string) => void;
  onOpen: (id: string) => void;
  onAdd: (meal: Meal) => void;
  onChanged: () => void;
}) {
  const q = useQuickLog(p.date, p.meal, p.onChanged);
  const announce = useAnnounce();
  const [error, setError] = useState<string | null>(null);
  const ids = p.entries.map((e) => e.id);
  const allPicked = ids.length > 0 && ids.every((id) => p.picked?.has(id));
  /** One place up or down its sitting, from the keyboard. */
  const step = (eid: string, by: -1 | 1) => {
    const onto = ids[ids.indexOf(eid) + by];
    if (onto !== undefined) reorderEntries(shifted(ids, eid, onto)).then(p.onChanged, (err) => setError(String(err)));
  };

  const [repeating, setRepeating] = useState(false);
  /** The day before again, or one thing from it: new entries, with one way back. */
  async function again(from: LogEntry[]) {
    if (repeating || from.length === 0) return;
    setRepeating(true);
    setError(null);
    try {
      const r = await copyEntries(from.map((e) => e.id), p.date);
      if (r.ids.length === 0) throw new Error(`No entries added. Unavailable: ${r.skipped.join(", ")}`);
      p.onChanged();
      announce({
        message: `${r.ids.length === 1 && from.length === 1 ? displayName(from[0]) : r.ids.length} added to ${p.meal}`
          + (r.skipped.length > 0 ? `. No longer there to log: ${r.skipped.join(", ")}` : ""),
        undo: async () => {
          for (const eid of r.ids) await deleteLogEntry(eid);
          p.onChanged();
        },
      });
    } catch (err) {
      setError(String(err));
    } finally {
      setRepeating(false);
    }
  }

  const prior = repeatable(p.before);
  const together = repeatable(p.together);
  const offer = p.picked !== null || p.entries.length > 0 ? null
    : prior.length > 0 ? "before" : together.length > 1 ? "together" : p.usual.length > 0 ? "usual" : null;
  const waiting = repeating || q.pending !== null;
  const over = p.drag !== null && p.drag.meal === p.meal;
  const last = ids.filter((x) => x !== p.drag?.id).pop();
  const id = `meal-${p.meal}`;

  return (
    <section className={over && !ids.includes(p.drag!.id) ? "meal is-drop" : "meal"} aria-labelledby={id} data-meal={p.meal}>
      <div className="meal__head">
        <h2 id={id} className="meal__name">{mealName(p.meal)}</h2>
        {p.sum !== null && <span className="meal__sum fig">{p.sum}</span>}
        {p.picked === null ? (
          <button type="button" className="key key--sm key--icon" onClick={() => p.onAdd(p.meal)} aria-label={`Add to ${p.meal}`}>
            <Plus size={14} />
          </button>
        ) : ids.length > 0 && (
          <button type="button" className="key key--sm" onClick={() => p.onPick(ids)}
            aria-label={`${allPicked ? "Unpick" : "Pick"} all of ${p.meal}`}>
            {allPicked ? "None" : "All"}
          </button>
        )}
      </div>

      {p.entries.map((e) => (
        <Entry key={e.id} e={e} b={p.breakdown(e)} holds={p.holds(e)} onOpen={p.onOpen} onHold={p.onHold}
          picked={p.picked === null ? null : p.picked.has(e.id)} onPick={() => p.onPick([e.id])}
          onDragAt={p.onDragAt} onDragEnd={p.onDragEnd} onStep={(by) => step(e.id, by)}
          drop={!over || p.drag!.id === e.id ? undefined
            : p.drag!.before === e.id ? "before" : p.drag!.before === null && e.id === last ? "after" : undefined}
          fresh={SEEN.has(p.date) && !SEEN.get(p.date)!.has(e.id)} />
      ))}

      {offer !== null && (
        <div className="meal__more">
          {offer === "before" && prior.length < p.before.length && (
            <p className="panel__note">Supplements are left out when a meal is repeated.</p>
          )}
          {offer === "before" && prior.some((e) => p.beforeBreakdown(e)?.basis === "corrected") && (
            <p className="panel__note">Repeats use current values without one-time ingredient or nutrient changes.</p>
          )}
          <div className="key-row again">
            {offer === "before" && prior.length > 1 && (
              <button type="button" className="key key--sm is-all" disabled={waiting} onClick={() => again(prior)}
                aria-label={`Log the same as ${p.beforeLabel} to ${p.meal}`}>
                <Plus size={13} /> Same as {p.beforeLabel}
              </button>
            )}
            {offer === "before" && prior.map((e) => (
              <button key={e.id} type="button" className="key key--sm" disabled={waiting} onClick={() => again([e])}
                aria-label={`Log ${displayName(e)}, ${rowSub(e, p.beforeBreakdown(e))}, to ${p.meal}, as ${p.beforeLabel}`}>
                <Plus size={13} /><span>{displayName(e)} <small>{quantityText(e)}</small></span>
              </button>
            ))}
            {offer === "together" && (
              <button type="button" className="key key--sm is-all" disabled={waiting} onClick={() => q.logMany(together)}
                aria-label={`Log what is usually had together to ${p.meal}`}>
                <Plus size={13} /> The usual, all {together.length}
              </button>
            )}
            {(offer === "together" ? together : offer === "usual" ? p.usual : []).map((f) => (
              <button key={f.key} type="button" className="key key--sm" disabled={waiting} aria-busy={q.pending === f.key}
                onClick={() => q.log(f)} aria-label={`Log ${oneTapName(f)}, ${f.last_amount_label}, to ${p.meal}`}>
                <Plus size={13} /><span>{oneTapName(f)} <small>{f.last_amount_label}</small></span>
              </button>
            ))}
          </div>
        </div>
      )}

      {(q.error ?? error) && <p className="alert" role="alert">{q.error ?? error}</p>}
    </section>
  );
}

/**
 * One entry: what it was, how much and what is not known about it, and what it
 * holds of whatever the day is measured by. A press opens it; a long press
 * lifts it; a right click picks it.
 */
function Entry({ e, b, holds, onOpen, onHold, picked, onPick, onDragAt, onDragEnd, onStep, drop, fresh }: {
  e: LogEntry;
  b: EntryBreakdown | undefined;
  holds: DailyTotal | null;
  fresh: boolean;
  onOpen: (id: string) => void;
  onHold: (id: string) => void;
  /** Whether it is ticked, while entries are being picked; null when they are not. */
  picked: boolean | null;
  onPick: () => void;
  /** Lifted by a long press: where the finger is, and how it was let go. */
  onDragAt: (id: string, x: number, y: number) => void;
  onDragEnd: (id: string, how: "hold" | "drop" | "cancel") => void;
  /** One place up or down, from the keyboard. */
  onStep: (by: -1 | 1) => void;
  /** A lifted entry would land before or after this one. */
  drop: "before" | "after" | undefined;
}) {
  const lift = useRef<{
    x: number; y: number; timer: number; up: boolean; moved: boolean;
    /** Where the page stood when it lifted, where the finger is now, and the frame that scrolls under it. */
    top: number; at: [number, number]; frame: number;
  } | null>(null);
  /* The click that ends a lift is the lift's, not a press on the line. */
  const lifted = useRef(false);
  const end = (el: HTMLElement, cancelled: boolean) => {
    const l = lift.current;
    if (!l) return;
    lift.current = null;
    window.clearTimeout(l.timer);
    cancelAnimationFrame(l.frame);
    if (!l.up) return;
    LIFTED = false;
    el.classList.remove("is-lifted");
    el.style.transform = "";
    lifted.current = true;
    window.setTimeout(() => { lifted.current = false; }, 300);
    onDragEnd(e.id, cancelled ? "cancel" : l.moved ? "drop" : "hold");
  };
  return (
    <button
      type="button"
      className={`meal__row${fresh ? " is-fresh" : ""}${picked ? " is-picked" : ""}`}
      data-entry={e.id} data-drop={drop} data-tape={e.id}
      aria-haspopup={picked === null ? "dialog" : undefined} aria-pressed={picked ?? undefined}
      aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
      onClick={() => { if (lifted.current) return; if (picked === null) onOpen(e.id); else onPick(); }}
      onContextMenu={(ev) => { ev.preventDefault(); if (!lift.current && !lifted.current) onHold(e.id); }}
      onPointerDown={(ev) => {
        if (ev.button !== 0) return;
        const el = ev.currentTarget;
        const id = ev.pointerId;
        const l = {
          x: ev.clientX, y: ev.clientY, up: false, moved: false,
          top: 0, at: [ev.clientX, ev.clientY] as [number, number], frame: 0,
          timer: window.setTimeout(() => {
            l.up = true;
            l.top = window.scrollY;
            LIFTED = true;
            try { el.setPointerCapture(id); } catch { /* the finger has already gone */ }
            el.classList.add("is-lifted");
            /* Held near the top or the foot, the day scrolls under the entry,
               faster the nearer the edge, so it can reach a sitting off screen.
               Deeper at the foot, where the dock takes a strip of the screen. */
            const follow = () => {
              const [x, y] = l.at;
              const edge = 110;
              const foot = window.innerHeight - 180;
              const by = !l.moved ? 0 : y < edge ? y - edge : y > foot ? y - foot : 0;
              if (by !== 0) window.scrollBy(0, by / 6);
              if (l.moved) {
                el.style.transform = `translateY(${y - l.y + window.scrollY - l.top}px)`;
                if (by !== 0) onDragAt(e.id, x, y);
              }
              l.frame = requestAnimationFrame(follow);
            };
            l.frame = requestAnimationFrame(follow);
          }, 400),
        };
        lift.current = l;
      }}
      onPointerMove={(ev) => {
        const l = lift.current;
        if (!l) return;
        const far = Math.hypot(ev.clientX - l.x, ev.clientY - l.y) > 8;
        // Moved before it lifted: a scroll, or a mouse on its way somewhere else.
        if (!l.up) { if (far) { window.clearTimeout(l.timer); lift.current = null; } return; }
        if (far) l.moved = true;
        if (!l.moved) return;
        l.at = [ev.clientX, ev.clientY];
        onDragAt(e.id, ev.clientX, ev.clientY);
      }}
      onPointerUp={(ev) => end(ev.currentTarget, false)}
      onPointerCancel={(ev) => end(ev.currentTarget, true)}
      onKeyDown={(ev) => {
        if (!ev.altKey || (ev.key !== "ArrowUp" && ev.key !== "ArrowDown")) return;
        ev.preventDefault();
        onStep(ev.key === "ArrowUp" ? -1 : 1);
      }}>
      <span>
        <span className="line__name">{displayName(e)}</span>
        <span className="line__sub">{rowSub(e, b)}</span>
      </span>
      <span className="line__fig fig">{rowFigure(holds)}</span>
    </button>
  );
}
