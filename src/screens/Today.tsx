import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  copyEntries, deleteLogEntry, frequentFoods, getDay, humanDate, listMeasures, listOpenCooks, moveEntries,
  reorderEntries, restoreLogEntry, shiftIso, todayIso, usualTogether,
} from "../api";
import type { Cook, DayView, EntryBreakdown, FrequentFood, LogEntry, Meal, Measure } from "../types";
import { MEALS } from "../types";
import { mealFigure, rowFigure } from "../lib/energy";
import { isAndroid } from "../lib/desktop";
import { foodColour } from "../lib/foodColour";
import { leadOf, rowSub } from "../lib/entryText";
import { chosenFasts, fastsOn } from "../lib/fasts";
import { displayName, oneTapName } from "../lib/foodForms";
import { useHashSheet, useHashSheetValue } from "../lib/hashSheet";
import { byPlace, repeatable, shifted } from "../lib/rearrange";
import ActivityCard from "../components/ActivityCard";
import DayNote from "../components/DayNote";
import { SelectBar, TargetSheet } from "../components/DaySelect";
import DaySheet from "../components/DaySheet";
import DayWater, { PlusGlyph } from "../components/DayWater";
import EntrySheet from "../components/EntrySheet";
import Flap from "../components/Flap";
import Glyph from "../components/Glyph";
import Info from "../components/Info";
import Jars from "../components/Jars";
import Plate from "../components/Plate";
import { useQuickLog } from "../components/QuickLog";
import { useAnnounce } from "../components/UndoBar";
import WeekStrip, { stripDays } from "../components/WeekStrip";
import "./Today.android.css";

interface Props {
  day: DayView | null;
  loading: boolean;
  date: string;
  label: string;
  canGoForward: boolean;
  onToday: () => void;
  /** Any of the days in the strip. */
  onPickDate: (iso: string) => void;
  /** Something was written to the day — re-read it. */
  onChanged: () => void;
  /** Add, opened on a sitting when one is given. */
  onAddFood: (meal?: Meal) => void;
  /** Add's Water tab, for part of a bottle weighed on the scale. */
  onAddWater: () => void;
  /** About you, reached from the day's sheet when there is no energy figure to read against. */
  onOpenProfile: () => void;
  /** The Add screen's Activity tab, and a session already on this day. */
  onAddActivity: () => void;
  onOpenActivity: (id: string) => void;
  /** Add, opened on a pot in the fridge, to serve from it. */
  onServePot: (cookId: string) => void;
}

/**
 * The day, as a kitchen: a plate, what is in the fridge, and what was eaten.
 *
 * The look was chosen by the user from rendered options (December 2026), in
 * place of the "departure board" of white cells on a grey page. It keeps that
 * screen's order and its honesty:
 *
 * - The plate leads: the day's energy as a ring of the foods that made it,
 *   protein inside it, and one figure in the middle — energy, or whichever
 *   ring was pressed (`Plate`). The middle opens the day's nutrients as a
 *   sheet (`DaySheet`). Water and activity are the two tiles beside it.
 * - The pots in the fridge stand under it as jars, each one tap from serving.
 * - The sittings are set on one sheet. Each food is a row, led by a dot of
 *   its own colour — the colour of its segment on the plate and of its jar.
 *   Its state — "≥", "—", "pot not weighed" — is on its line, and the whole
 *   row opens it (`EntrySheet`).
 * - Logging again is one tap from the meal it belongs to: an empty sitting
 *   offers what is usually had at it.
 * - What each figure means and how it was arrived at is behind an (i).
 * - A long press lifts an entry: dragged, it goes where it is let go, up or
 *   down its sitting or into another one. Let go where it was (or right
 *   clicked, with a mouse), it starts picking instead: entries are then
 *   ticked, a sitting's by its "All", and the bar at the foot copies them to
 *   other days, moves them, or removes them.
 *
 * Nothing unfolds in place, so the day never moves under your thumb.
 */
/** The entries each day showed last, so one logged since can turn over into its meal. */
const SEEN = new Map<string, Set<string>>();
/** An entry is lifted: the page under the finger holds still. Read by a listener, so not state. */
let LIFTED = false;
/** Where a lifted entry would land: a sitting, and the entry it would stand before (null: last). */
type Drag = { id: string; meal: Meal; before: string | null };

export default function Today(p: Props) {
  const day = p.day;
  const android = isAndroid();
  const entries = day?.entries ?? [];

  // After the day is drawn, so an entry not in it last time is drawn fresh once.
  const loading = p.loading;
  useEffect(() => {
    if (day && !loading) SEEN.set(p.date, new Set(day.entries.map((e) => e.id)));
  }, [day, loading, p.date]);

  const entrySheet = useHashSheetValue("entry");
  const daySheet = useHashSheet("sheet", "nutrients");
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

  /* The days the strip is going to draw. `stripDays` is the single definition
     of its reach, decided here from the day being read. */
  const stripDates = useMemo(() => stripDays(p.date), [p.date]);

  /*
    The latest `onChanged`, through a ref: an Undo can be pressed from the
    app's bar after this screen has gone.
  */
  const changed = useRef(() => {});
  changed.current = () => p.onChanged();
  const onChanged = useCallback(() => changed.current(), []);

  /* The pots in the fridge and what each is counted by, for the shelf under
     the plate. Re-read with the day: serving from one, or thinning it, moves it. */
  const [pots, setPots] = useState<Cook[]>([]);
  const [measures, setMeasures] = useState<Measure[]>([]);
  useEffect(() => {
    let live = true;
    listOpenCooks().then((c) => { if (live) setPots(c); }).catch(() => {});
    listMeasures().then((m) => { if (live) setMeasures(m); }).catch(() => {});
    return () => { live = false; };
  }, [day]);

  /* What each sitting usually holds, two foods apiece. Read once per visit:
     it does not change as you step between days, and re-reading it on every
     date change would put a round trip in front of a tap that should feel
     instant. */
  const [usual, setUsual] = useState<Partial<Record<Meal, FrequentFood[]>>>({});
  useEffect(() => {
    let live = true;
    Promise.all(MEALS.map((m) => frequentFoods(2, m).catch(() => [] as FrequentFood[])))
      .then((lists) => { if (live) setUsual(Object.fromEntries(MEALS.map((m, i) => [m, lists[i]]))); });
    return () => { live = false; };
  }, []);

  /* What is usually had together at each sitting, and the day before this
     one: the two things an empty sitting offers in one tap beside its usual. */
  const [together, setTogether] = useState<Partial<Record<Meal, FrequentFood[]>>>({});
  useEffect(() => {
    let live = true;
    Promise.all(MEALS.map((m) => usualTogether(m).catch(() => [] as FrequentFood[])))
      .then((lists) => { if (live) setTogether(Object.fromEntries(MEALS.map((m, i) => [m, lists[i]]))); });
    return () => { live = false; };
  }, []);
  const [before, setBefore] = useState<DayView | null>(null);
  useEffect(() => {
    let live = true;
    setBefore(null);
    getDay(shiftIso(p.date, -1)).then((d) => { if (live) setBefore(d); }).catch(() => {});
    return () => { live = false; };
  }, [p.date]);

  /* A touch that has lifted an entry must not also scroll the day. Not
     `touch-action`, which would stop a scroll from ever starting on a tile. */
  useEffect(() => {
    const still = (ev: TouchEvent) => { if (LIFTED && ev.cancelable) ev.preventDefault(); };
    document.addEventListener("touchmove", still, { passive: false });
    return () => document.removeEventListener("touchmove", still);
  }, []);

  /* What Copy, Move and Remove act on: the entry whose sheet is open, when
     the move was asked for there, and otherwise what is ticked, in day order. */
  const food = entries.filter((e) => e.meal !== null);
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
  const dayWord = (iso: string) => {
    const h = humanDate(iso);
    return h === "Today" || h === "Yesterday" ? h.toLowerCase() : h;
  };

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
    setBusy(true);
    setSelError(null);
    try {
      for (const e of from) {
        await deleteLogEntry(e.id);
        removed.push(e);
      }
    } catch (err) {
      if (removed.length > 0) {
        announce({
          message: `Removed ${many(removed.length)}`,
          undo: async () => {
            for (const e of removed) await restoreLogEntry(e.id);
            onChanged();
          },
        });
      }
      setSelError(String(err));
      onChanged();
      return;
    } finally {
      setBusy(false);
    }
    announce({
      message: `Removed ${many(from.length)}`,
      undo: async () => {
        for (const e of from) await restoreLogEntry(e.id);
        onChanged();
      },
    });
    settle();
  }

  const breakdown = (e: LogEntry) => day?.breakdowns.find((b) => b.entry_id === e.id);
  // Water is the one thing on the day that belongs to no sitting — see the
  // `meal` column in store.rs, which enforces it. Keyed on the missing meal
  // rather than on `source_kind`, so anything else that turns out to have no
  // sitting lands here without this needing to know about it.
  const water = entries.filter((e) => e.meal === null);
  const isToday = p.date === todayIso();
  // A day of nothing but water has nothing eaten to add up: the bottles carry
  // no energy, so its figure would be a dash over an empty bar. It is said in
  // a sentence instead, and the water is right there in its own row below.
  const onlyWater = entries.length > 0 && water.length === entries.length;

  /* The title names the day as it is spoken — Today, Yesterday, Thursday —
     and the line under it gives the date, so the month is always on screen. */
  const dt = new Date(`${p.date}T00:00:00`);
  const relative = isToday || p.date === shiftIso(todayIso(), -1);
  const thisYear = p.date.slice(0, 4) === todayIso().slice(0, 4);
  const title = relative ? p.label : dt.toLocaleDateString(undefined, { weekday: "long" });
  const dateLine = dt.toLocaleDateString(undefined, {
    ...(relative ? { weekday: "long" as const } : {}),
    day: "numeric", month: "long",
    ...(thisYear ? {} : { year: "numeric" as const }),
  });

  return (
    // screen--today: hook for the desktop-only two-column layout in
    // styles.css. No other screen uses it, and it does nothing below 1080px.
    <div className="screen screen--today">
      {/* The day IS the page title on mobile — a separate heading would just
          repeat it. Desktop shows the date in App.tsx's own toolbar instead
          (see styles.css, `.daybar` is hidden there). */}
      <div className="daybar">
        <div className="daybar__row">
          {/* While entries are picked the title is how many, with the way out of it. */}
          {select.open && (
            <button className="daybar__close" onClick={select.hide} aria-label="Stop picking">
              <Glyph name="close" size={22} />
            </button>
          )}
          <div className="daybar__title">
            <h1 aria-live="polite">{select.open ? `${acting.length} picked` : title}</h1>
            <p className="daybar__date">{[dateLine, ...fastsOn(p.date, chosenFasts())].join(", ")}</p>
          </div>
          {p.canGoForward && !select.open && (
            <button className="btn btn--quiet daybar__today" onClick={p.onToday}>Today</button>
          )}
        </div>
        <WeekStrip date={p.date} days={stripDates} onPick={p.onPickDate} />
      </div>

      <div className="day-log">
        {p.loading ? (
          <Skeleton />
        ) : (
          /* The plate, and beside it the two things a day holds that are not
             food. Drawn on an empty day too: water and a walk can be on it. */
          <div className={android && day ? "bento bento--metrics" : "bento"}>
            <div className="bento__plate">
              {day && (
                <Plate day={day} entries={entries.filter((e) => e.meal !== null)} breakdown={breakdown}
                  empty={entries.length === 0 || onlyWater ? (isToday && !android ? "No food logged yet today" : "No food logged") : null}
                  onOpen={daySheet.show} />
              )}
              <Info title="Reading the plate">
                {android ? (
                  <>
                    <p>
                      Choose Energy for the outer ring or Protein for the inner ring. Each fills
                      toward its own reference amount. A dashed ring means there’s no target or
                      no measurement yet. Tap Nutrients for the full breakdown.
                    </p>
                    <p>
                      Each color in the energy ring matches a food in the log. “≥” means the
                      amount shown is a minimum. A dash means there’s no figure. Water and
                      activity are counted separately.
                    </p>
                  </>
                ) : (
                  <>
                    <p>
                      The outer ring is the day's energy, a segment for each food in that food's own
                      colour. The inner ring is protein. Press a ring to put its figure in the middle;
                      press the middle for every nutrient.
                    </p>
                    <p>
                      Each ring fills toward what your day is read against in About you, and is not a
                      score. Where a day is only partly measured the figure reads “≥”, at least this
                      much, and where nothing could be measured, “—”. Neither is counted as zero.
                      Water is not in it, and activity is not taken off it.
                    </p>
                  </>
                )}
              </Info>
            </div>
            <DayWater date={p.date} entries={water} onOpen={entrySheet.show}
              onAdd={p.onAddWater} onChanged={onChanged} />
            {/* On an empty day too: a day with nothing eaten on it can still have had a walk in it. */}
            <ActivityCard date={p.date} canAdd onAdd={p.onAddActivity} onOpen={p.onOpenActivity} />
            {android && day && (
              <button className="plate__all" aria-haspopup="dialog" onClick={daySheet.show}>
                Nutrients <Glyph name="move" size={18} />
              </button>
            )}
          </div>
        )}

        {!p.loading && pots.length > 0 && (
          <section className="day-fridge" aria-labelledby="day-fridge">
            <h2 id="day-fridge" className="sf-h">In the fridge</h2>
            <Jars pots={pots} measures={measures} onOpen={(c) => p.onServePot(c.id)} />
          </section>
        )}

        {/* The sittings, typeset on one sheet. */}
        {!p.loading && (
          <div className="meals">
            {MEALS.map((m) => (
              <MealGroup
                key={`${p.date}-${m}`}
                meal={m}
                date={p.date}
                entries={entries.filter((e) => e.meal === m)}
                breakdown={breakdown}
                subtotal={day?.meals.find((x) => x.meal === m)?.energy ?? null}
                usual={usual[m] ?? []}
                together={together[m] ?? []}
                before={before?.logged_on === shiftIso(p.date, -1) ? before.entries.filter((e) => e.meal === m) : []}
                beforeBreakdown={(e) => before?.breakdowns.find((b) => b.entry_id === e.id)}
                beforeLabel={isToday ? "yesterday" : "the day before"}
                picked={select.open ? picked : null}
                onSelect={() => startPicking([])}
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
          </div>
        )}
      </div>

      <div className="day-side">
        {/* A footnote to the day and not a headline; and there on an empty day
            too, which is exactly when there may be most to say. */}
        <DayNote date={p.date} />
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
      <DaySheet day={day} label={p.label} open={daySheet.open} onClose={daySheet.hide}
        onOpenProfile={p.onOpenProfile} />
    </div>
  );
}

/**
 * One sitting: its name, a + that opens Add on it, what it came to, and its
 * entries — or, when nothing has been had at it yet, what usually is.
 *
 * All four are always drawn, because "nothing at lunch" is part of the day,
 * and an empty one is one line. Its usual foods are one tap each, through the
 * same path as Add's own "Had it before": the weight is printed on the chip
 * before it is pressed, and the app's bar says what was written with a way
 * back. They go the moment the sitting has something in it.
 *
 * Still a shortcut, and drawn as one: no count on a chip, no rank, no
 * "favourites" — a tally beside a food name is a leaderboard of your own
 * eating. "Usually" is the whole of what it says about why these two, so the
 * backend offers only a food had at this sitting on more than one day.
 */
function MealGroup(p: {
  meal: Meal;
  date: string;
  entries: LogEntry[];
  breakdown: (e: LogEntry) => EntryBreakdown | undefined;
  /**
   * Null for a sitting with nothing, or nothing but a tablet: no subtotal,
   * never 0. Read by the day's rule (`mealFigure`), so a sitting of nothing
   * but softgels has none either.
   */
  subtotal: NonNullable<EntryBreakdown["energy"]> | null;
  usual: FrequentFood[];
  /** What is usually had together here: one tap for the lot. Empty, or two and more. */
  together: FrequentFood[];
  /** What this sitting held the day before, each one's figures, and what that day is called. */
  before: LogEntry[];
  beforeBreakdown: (e: LogEntry) => EntryBreakdown | undefined;
  beforeLabel: string;
  /** An entry lifted off the day, and where it is over. */
  drag: Drag | null;
  onDragAt: (id: string, x: number, y: number) => void;
  onDragEnd: (id: string, how: "hold" | "drop" | "cancel") => void;
  /** What is ticked while entries are being picked; null when they are not. */
  picked: ReadonlySet<string> | null;
  onSelect: () => void;
  onPick: (ids: string[]) => void;
  onHold: (id: string) => void;
  onOpen: (id: string) => void;
  onAdd: (meal: Meal) => void;
  onChanged: () => void;
}) {
  const q = useQuickLog(p.date, p.meal, p.onChanged);
  const android = isAndroid();
  const announce = useAnnounce();
  const [error, setError] = useState<string | null>(null);
  const ids = p.entries.map((e) => e.id);
  const allPicked = ids.length > 0 && ids.every((id) => p.picked?.has(id));
  /** One place up or down its sitting, from the keyboard. */
  const step = (eid: string, by: -1 | 1) => {
    const onto = ids[ids.indexOf(eid) + by];
    if (onto !== undefined) reorderEntries(shifted(ids, eid, onto)).then(p.onChanged, (err) => setError(String(err)));
  };
  /** The day before, again, or one thing from it: new entries, with one way back. */
  const [repeating, setRepeating] = useState(false);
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
  /* An empty meal offers the previous day's food first, then the usual group. */
  const priorFood = repeatable(p.before);
  const together = repeatable(p.together);
  const ghost = p.picked !== null || p.entries.length > 0 ? null
    : priorFood.length > 0 ? "before" : together.length > 1 ? "usual" : null;
  // Over this sitting, from another one: the whole of it is where it lands.
  const over = p.drag !== null && p.drag.meal === p.meal;
  const last = ids.filter((x) => x !== p.drag?.id).pop();
  // Capitalised here rather than by CSS: the heading is sentence case, so
  // "breakfast" would print as the meal's id.
  const name = p.meal.charAt(0).toUpperCase() + p.meal.slice(1);
  const id = `meal-${p.meal}`;
  const fig = mealFigure(p.subtotal);
  return (
    <section className={over && !ids.includes(p.drag!.id) ? "day-sec meal is-drop" : "day-sec meal"}
      aria-labelledby={id} data-meal={p.meal}>
      <div className="day-sec__head">
        <span className="meal__glyph"><Glyph name={p.meal} size={18} /></span>
        <h2 id={id}>{name}</h2>
        {p.picked !== null ? ids.length > 0 && (
          <button className="link meal__select" onClick={() => p.onPick(ids)}
            aria-label={`${allPicked ? "Deselect" : "Select"} all of ${p.meal}`}>
            {allPicked ? "None" : "All"}
          </button>
        ) : (
          <>
            <button className="day-add" onClick={() => p.onAdd(p.meal)} aria-label={`Add to ${p.meal}`}>
              <PlusGlyph />
            </button>
            {ids.length > 0 && (
              <button className="link meal__select" onClick={p.onSelect}
                aria-label={`Select entries in ${p.meal}`}>Select</button>
            )}
          </>
        )}
        {/* A dash alone, not "— kcal": a unit beside no figure reads as a figure. */}
        {fig !== null && <span className="day-sec__fig tnum">{fig === "—" ? fig : <><Flap value={fig} id={id} /> kcal</>}</span>}
        {ghost !== null && (
          <button className="link meal__again" disabled={repeating || q.pending !== null}
            onClick={() => (ghost === "before" ? again(priorFood) : q.logMany(together))}
            aria-label={ghost === "before" ? `Log the same as ${p.beforeLabel} to ${p.meal}` : `Log what is usually had together to ${p.meal}`}>
            {ghost === "before" ? "Same again" : "The usual"}
          </button>
        )}
      </div>

      {ghost === "before" && priorFood.length < p.before.length && (
        <p className="day-sec__note">Same again skips supplements.</p>
      )}
      {ghost === "before" && priorFood.some((e) => p.beforeBreakdown(e)?.basis === "corrected") && (
        <p className="day-sec__note">Repeats use current values without one-time ingredient or nutrient changes.</p>
      )}
      {p.entries.length > 0 ? (
        <div className="tiles">
          {p.entries.map((e) => (
            <EntryTile key={e.id} e={e} b={p.breakdown(e)} onOpen={p.onOpen} onHold={p.onHold}
              picked={p.picked === null ? null : p.picked.has(e.id)} onPick={() => p.onPick([e.id])}
              onDragAt={p.onDragAt} onDragEnd={p.onDragEnd} onStep={(by) => step(e.id, by)}
              drop={!over || p.drag!.id === e.id ? undefined
                : p.drag!.before === e.id ? "before" : p.drag!.before === null && e.id === last ? "after" : undefined}
              fresh={SEEN.has(p.date) && !SEEN.get(p.date)!.has(e.id)} />
          ))}
        </div>
      ) : ghost === "before" ? (
        <div className="tiles tiles--ghost">
          {priorFood.map((e) => {
            const b = p.beforeBreakdown(e);
            const amount = rowSub(e, b);
            const food = displayName(e);
            const source = p.beforeLabel === "yesterday" ? "Yesterday" : "Previous day";
            return (
              <button key={e.id} className="tile entry" disabled={repeating} onClick={() => again([e])}
                aria-label={`Log ${food}${android ? `, ${amount},` : ""} to ${p.meal}, as ${p.beforeLabel}`}>
                {android ? <span className="meal__log"><PlusGlyph /></span> : <Lead e={e} />}
                <span className="row__main">
                  <span className="row__title">{food}</span>
                  <span className="row__sub entry__sub">{amount}{android && ` · ${source}`}</span>
                </span>
                <span className="entry__fig tnum">{rowFigure(b?.energy ?? null)}</span>
              </button>
            );
          })}
        </div>
      ) : ghost === "usual" ? (
        <div className="tiles tiles--ghost">
          {together.map((f) => (
            <button key={f.key} className="tile entry" onClick={() => q.log(f)} disabled={q.pending !== null}
              aria-label={`Log ${oneTapName(f)}, ${f.last_amount_label}, to ${p.meal}`}>
              <span className={android ? "meal__log" : "lead lead--bought"} aria-hidden><PlusGlyph /></span>
              <span className="row__main">
                <span className="row__title">{oneTapName(f)}</span>
                <span className="row__sub entry__sub">{f.last_amount_label}</span>
              </span>
            </button>
          ))}
        </div>
      ) : p.picked === null && p.usual.length > 0 && (
        <div className="usual">
          <span className="usual__label">Usually</span>
          {/* Their own box, so a chip that wraps lines up under the first
              chip rather than under the word. */}
          <div className="usual__chips">
            {p.usual.map((f) => (
              <button
                key={f.key}
                className="usual__chip"
                onClick={() => q.log(f)}
                disabled={q.pending !== null}
                aria-busy={q.pending === f.key}
                aria-label={`Log ${oneTapName(f)}, ${f.last_amount_label}, to ${p.meal}`}
              >
                <PlusGlyph />
                <span className="usual__name">{oneTapName(f)}</span>
                <span className="usual__amt tnum">{f.last_amount_label}</span>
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
 * One entry, as its own tile: a mark of where it came from, what it was, a
 * quiet line of how much and what is not known about it, and its energy on
 * the right. No chevron and no ×: the tile is the target, and removing is one
 * of the things its sheet does — with an Undo.
 *
 * Tiles rather than ruled rows: each food a white cell 2px from the next, the
 * run of them rounder at its ends, so a meal reads as one group without a
 * line drawn between every pair of foods.
 */
function EntryTile({ e, b, onOpen, onHold, picked, onPick, onDragAt, onDragEnd, onStep, drop, fresh }: {
  fresh: boolean;
  e: LogEntry;
  b: EntryBreakdown | undefined;
  onOpen: (id: string) => void;
  /** A right click: start picking with this one. */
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
  /* The click that ends a lift is the lift's, not a press on the tile. */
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
      className={`tile entry${fresh ? " is-fresh" : ""}${picked ? " is-picked" : ""}`}
      data-entry={e.id} data-drop={drop}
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
               faster the nearer the edge, so it can reach a sitting off screen. */
            const follow = () => {
              const [x, y] = l.at;
              // Deeper at the foot, where the app's bar already takes a strip of the screen.
              const edge = 96;
              const foot = window.innerHeight - 170;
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
      {picked ? <span className="lead lead--picked" aria-hidden>✓</span> : <Lead e={e} />}
      <span className="row__main">
        <span className="row__title">{displayName(e)}</span>
        <span className="row__sub entry__sub">{rowSub(e, b)}</span>
      </span>
      <span className="entry__fig tnum">{rowFigure(b?.energy ?? null)}</span>
    </button>
  );
}

/** The mark a tile leads with. Decoration to a screen reader: the sheet says it in words. */
function Lead({ e }: { e: LogEntry }) {
  const l = leadOf(e);
  return (
    <span className={`lead lead--${l.kind}`} style={{ ["--food" as string]: foodColour(displayName(e)) }} aria-hidden>
      {"initials" in l ? l.initials : <Glyph name={l.glyph} size={20} />}
    </span>
  );
}

function Skeleton() {
  return (
    <div aria-busy="true" aria-label="Loading the day">
      <div className="skel" style={{ height: 24, width: 260, marginBottom: "var(--s5)" }} />
      {[0, 1, 2, 3, 4].map((i) => (
        <div className="skel skel--row" key={i} style={{ width: `${90 - i * 10}%` }} />
      ))}
    </div>
  );
}
