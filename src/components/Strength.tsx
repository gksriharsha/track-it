import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { dayWord, humanDate, todayIso } from "../api";
import {
  addSet, byLift, deleteSession, deleteSet, findExercises, saveSession, sayActivityChanged, setText, updateSet,
} from "../lib/activity";
import type { ExerciseHit, ExerciseRef, Load, Session, SessionSet, SetFigures } from "../lib/activity";
import { artFor, creditFor, mostlyLine, muscleLine, musclesFor, nameKey } from "../lib/exerciseArt";
import { useHashSheet, useHashSheetValue } from "../lib/hashSheet";
import ExerciseSheet from "./ExerciseSheet";
import { Field } from "./Label";
import LiftFigure, { LiftFrames } from "./LiftFigure";
import ScreenHead from "./ScreenHead";
import SetChart from "./SetChart";
import Sheet from "./Sheet";

/** One lift in the session, and what is in its entry fields. */
interface LiftBlock {
  ref: ExerciseRef;
  sets: SessionSet[];
  last: SetFigures[];
  lastOn: string | null;
  kg: string;
  reps: string;
  secs: string;
  /** The set whose figures are in the fields, when one is being corrected. */
  editing: string | null;
  /**
   * Which row this is to React, for its whole life on the screen. Not the
   * exercise id: a lift never logged before has none until its first set is
   * written, and a key that changed then would remount the row.
   */
  key: string;
}

let nextBlock = 0;

const fieldsOf = (s: SetFigures | null) => ({
  kg: s?.load_kg != null ? String(s.load_kg) : "",
  reps: s?.reps != null ? String(s.reps) : "",
  secs: s?.seconds != null ? String(s.seconds) : "",
});

function blockFrom(ref: ExerciseRef, sets: SessionSet[], last: SetFigures[], lastOn: string | null,
  key: string = `lift-${(nextBlock += 1)}`): LiftBlock {
  return { ref, sets, last, lastOn, editing: null, key, ...fieldsOf(nextSet(sets, last)) };
}

/** What the next set will most likely be: last time's, while this session is following it, and otherwise the one just done. */
function nextSet(sets: SetFigures[], last: SetFigures[]): SetFigures | null {
  const done = sets[sets.length - 1];
  const following = last[sets.length] !== undefined && sets.every((s, i) => same(s, last[i]));
  return following ? last[sets.length] : done ?? last[0] ?? null;
}

/** A number typed into a field, or null. Commas as decimal points are fine. */
function num(s: string): number | null {
  const t = s.trim().replace(",", ".");
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

function figures(b: LiftBlock): SetFigures {
  const reps = num(b.reps);
  const secs = num(b.secs);
  return {
    reps: reps === null ? null : Math.round(reps),
    load_kg: num(b.kg),
    seconds: secs === null ? null : Math.round(secs),
  };
}

const same = (a: SetFigures, b: SetFigures | undefined) =>
  b !== undefined && a.reps === b.reps && a.load_kg === b.load_kg && a.seconds === b.seconds;
const isSet = (f: SetFigures, load: Load) => ((load === "time" ? f.seconds : f.reps) ?? 0) > 0;

/**
 * A strength session, one lift in hand at a time.
 *
 * Each set is written the moment it is entered, so a phone that kills the app
 * between sets loses nothing, and Done saves nothing because nothing is left to
 * save. The lift in hand is open; the rest are lines, and pressing one takes it
 * up. The key at the foot always writes the next set.
 */
export default function Strength(p: {
  /** The session being carried on with, or null for a new one. */
  session: Session | null;
  /** The lifts a new one starts on. */
  start: ExerciseRef[];
  day: string;
  onBack: () => void;
  onDone: () => void;
}) {
  // Null until the first set is written, which is what makes the session.
  const [sessionId, setSessionId] = useState<string | null>(p.session?.id ?? null);
  const [lifts, setLifts] = useState<LiftBlock[]>([]);
  /** The lift in hand. */
  const [held, setHeld] = useState<string | null>(null);
  const [minutes, setMinutes] = useState(p.session?.minutes == null ? "" : String(p.session.minutes));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const how = useHashSheetValue("how");

  // The picker is a hash param, so the back gesture closes it.
  const sheet = useHashSheet("sheet", "lift");
  const addRef = useRef<HTMLButtonElement>(null);
  /** The lift just added or returned to, which scrolls itself into view. */
  const [arrived, setArrived] = useState<string | null>(null);
  const picked = useRef(false);
  const wasOpen = useRef(false);
  useEffect(() => {
    // Closed without a choice, focus goes back where it came from. Closed by a choice, the lift takes it.
    if (wasOpen.current && !sheet.open && !picked.current) addRef.current?.focus({ preventScroll: true });
    wasOpen.current = sheet.open;
  }, [sheet.open]);

  function openSheet() {
    // Cleared on the way in, so choosing the same lift twice still arrives.
    picked.current = false;
    setArrived(null);
    sheet.show();
  }

  const session = p.session;
  const start = p.start;
  useEffect(() => {
    let live = true;
    const refs = session ? byLift(session.sets).map((g) => ({ id: g.id, name: g.name, load: g.load })) : start;
    void Promise.all(refs.map(async (r) => {
      const hits = await findExercises(r.name, session?.id ?? null).catch(() => [] as ExerciseHit[]);
      const hit = hits.find((h) => h.id !== null && h.id === r.id);
      return blockFrom(r, session?.sets.filter((s) => s.exercise_id === r.id) ?? [], hit?.last_sets ?? [], hit?.last_on ?? null);
    })).then((blocks) => {
      if (!live) return;
      setLifts(blocks);
      setHeld(blocks[0]?.key ?? null);
    });
    return () => { live = false; };
  }, [session, start]);

  const patch = useCallback((key: string, f: (b: LiftBlock) => LiftBlock) => {
    setLifts((ls) => ls.map((b) => (b.key === key ? f(b) : b)));
  }, []);

  const block = lifts.find((b) => b.key === held) ?? null;
  const fig = block ? figures(block) : null;
  const ready = block !== null && fig !== null && isSet(fig, block.ref.load);

  async function writeSet() {
    if (block === null || fig === null || !ready || busy) return;
    const { key, editing } = block;
    setError(null);
    setBusy(true);
    try {
      if (editing !== null) {
        await updateSet(editing, fig);
        patch(key, (x) => blockFrom(x.ref, x.sets.map((s) => (s.id === editing ? { ...s, ...fig } : s)), x.last, x.lastOn, key));
      } else {
        const out = await addSet(sessionId, p.day, block.ref, fig);
        setSessionId(out.activity_id);
        patch(key, (x) => blockFrom({ id: out.set.exercise_id, name: out.set.exercise_name, load: out.set.load },
          [...x.sets, out.set], x.last, x.lastOn, key));
      }
      sayActivityChanged();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function dropSet() {
    if (block === null || block.editing === null) return;
    const { key, editing } = block;
    try {
      const gone = await deleteSet(editing);
      patch(key, (x) => blockFrom(x.ref, x.sets.filter((s) => s.id !== editing), x.last, x.lastOn, key));
      if (gone) setSessionId(null);
      sayActivityChanged();
    } catch (e) {
      setError(String(e));
    }
  }

  /**
   * A lift chosen in the picker joins the session, or, if it is already in it,
   * is taken up. By name as well as by id, since a common lift has no id until
   * its first set.
   */
  function addLift(ref: ExerciseRef, hit: ExerciseHit | null) {
    picked.current = true;
    sheet.hide();
    const there = lifts.find((b) => nameKey(b.ref.name) === nameKey(ref.name));
    const next = there ?? blockFrom(ref, [], hit?.last_sets ?? [], hit?.last_on ?? null);
    if (!there) setLifts((ls) => [...ls, next]);
    setHeld(next.key);
    setArrived(next.key);
  }

  async function saveMinutes() {
    if (sessionId === null) return;
    const m = num(minutes);
    try {
      await saveSession({
        id: sessionId, logged_on: p.day, kind: "strength", label: null,
        minutes: m !== null && m > 0 ? m : null, effort: null, note: null,
      });
      sayActivityChanged();
    } catch (e) {
      setError(String(e));
    }
  }

  async function removeSession() {
    if (sessionId === null) return;
    setBusy(true);
    try {
      await deleteSession(sessionId);
      sayActivityChanged();
      p.onDone();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }

  const shownHow = how.value === null ? null : artFor(how.value);
  const muscles = how.value === null ? null : musclesFor(how.value);
  return (
    <div className="screen">
      <ScreenHead title="Strength" onBack={p.onBack} action={(
        <>
          {p.day !== todayIso() && <span className="add__day">{humanDate(p.day)}</span>}
          {sessionId !== null && (
            <button type="button" className="key key--sm" onClick={async () => { await saveMinutes(); p.onDone(); }}>Done</button>
          )}
        </>
      )} />
      {error && <p className="alert" role="alert">{error}</p>}

      {lifts.length === 0 && (
        <div className="empty">
          <h3>Which lift is first?</h3>
          <p>Each set is kept the moment you add it, so there is nothing to save at the end.</p>
        </div>
      )}
      {lifts.length > 0 && (
        <div className="session">
          {lifts.map((b) => (b.key === held ? (
            <Held key={b.key} block={b}
              // Only once the picker has gone: closing it is a step back in history, and the
              // browser puts the old scroll position back as it goes.
              arrived={!sheet.open && b.key === arrived}
              onChange={(f) => patch(b.key, f)} onEnter={() => void writeSet()} onHow={() => how.show(b.ref.name)} />
          ) : (
            <button key={b.key} type="button" className="line" onClick={() => setHeld(b.key)} aria-label={`Take up ${b.ref.name}`}>
              <span>
                <span className="line__name">{b.ref.name}</span>
                <span className="line__sub tnum">
                  {b.sets.length > 0 ? b.sets.map((s) => setText(s, b.ref.load)).join(", ")
                    : b.last.length > 0 ? `Last time ${b.last.map((s) => setText(s, b.ref.load)).join(", ")}` : "No sets yet"}
                </span>
              </span>
              <span className="line__fig fig">{b.sets.length > 0 && b.sets.length}{b.sets.length > 0 && <small> {b.sets.length === 1 ? "set" : "sets"}</small>}</span>
            </button>
          )))}
        </div>
      )}

      {/* Only once there is a session to put it on: its first set makes it. */}
      {sessionId !== null && (
        <div className="fields">
          <Field label="How long" hint="Optional" unit="min">
            <input className="field tnum" inputMode="numeric" value={minutes} aria-label="How long, in minutes (optional)"
              onChange={(e) => setMinutes(e.target.value)} onBlur={() => void saveMinutes()} />
          </Field>
        </div>
      )}
      {sessionId !== null && p.session !== null && (
        <div className="key-row">
          <button type="button" className="key key--sm key--danger" onClick={() => void removeSession()} disabled={busy}>Remove session</button>
        </div>
      )}

      <div className="foot">
        {block?.editing != null
          ? <button type="button" className="key key--danger key--fit" onClick={() => void dropSet()}>Remove set</button>
          : (
            <button ref={addRef} type="button" className={block ? "key key--fit" : "key key--main"} onClick={openSheet}>
              {lifts.length === 0 ? "Add the first exercise" : "Add exercise"}
            </button>
          )}
        {block && fig && (
          <button type="button" className="key key--main tnum" onClick={() => void writeSet()} disabled={!ready || busy}>
            {!ready ? "Add set" : `${block.editing !== null ? "Save" : same(fig, block.sets[block.sets.length - 1]) ? "Same again," : "Add"} ${setText(fig, block.ref.load)}`}
          </button>
        )}
      </div>

      <ExerciseSheet open={sheet.open} onClose={sheet.hide} session={sessionId}
        added={new Set(lifts.map((b) => nameKey(b.ref.name)))} onPick={addLift} />

      {/* Both frames side by side, the muscles it works, what the drawing is a variant of, and who drew it. */}
      <Sheet open={how.value !== null && shownHow !== null} onClose={how.hide} title={how.value}>
        {how.value !== null && shownHow !== null && (
          <div className="sheet__stack">
            <LiftFrames lift={how.value} />
            {muscles && <p>{muscleLine(muscles)}</p>}
            {shownHow.caption && <p className="note">{shownHow.caption}.</p>}
            <p className="small muted">{creditFor(shownHow)}</p>
          </div>
        )}
      </Sheet>
    </div>
  );
}

/** The lift in hand: how it is done, its sets beside last time's, and the next one's figures. */
function Held(p: {
  block: LiftBlock;
  /** Just added from the picker, or chosen there while already here. */
  arrived: boolean;
  onChange: (f: (b: LiftBlock) => LiftBlock) => void;
  onEnter: () => void;
  onHow: () => void;
}) {
  const b = p.block;
  const load = b.ref.load;
  const fig = figures(b);
  const root = useRef<HTMLElement>(null);
  const reps = useRef<HTMLInputElement>(null);
  const muscles = musclesFor(b.ref.name);

  useEffect(() => {
    if (!p.arrived) return;
    const el = root.current;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // A frame later, after the browser has restored the scroll the history step brought with it.
    const raf = requestAnimationFrame(() => {
      el?.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
      // With a keyboard, its first field, so the set can be typed at once. On a phone its
      // name, so a screen reader lands on it without the keyboard springing up.
      const keys = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
      el?.querySelector<HTMLElement>(keys ? "input" : ".held__name")?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [p.arrived]);

  const set = (k: "kg" | "reps" | "secs") => (v: string) => p.onChange((x) => ({ ...x, [k]: v }));
  return (
    <section className="held" ref={root}>
      <div className="held__head">
        <div>
          <h2 className="held__name" tabIndex={-1}>{b.ref.name}</h2>
          {muscles && <p className="line__sub">{mostlyLine(muscles)}</p>}
        </div>
        {/* A lift the person named themselves has no drawing. */}
        {artFor(b.ref.name) && (
          <button type="button" className="held__art" onClick={p.onHow} aria-label={`How ${b.ref.name} is done`} aria-haspopup="dialog">
            <LiftFigure lift={b.ref.name} />
          </button>
        )}
      </div>

      <SetChart load={load} last={b.last} sets={b.sets} next={b.editing === null ? fig : null} editing={b.editing}
        onSet={(s) => p.onChange((x) => (x.editing === s.id ? blockFrom(x.ref, x.sets, x.last, x.lastOn, x.key)
          : { ...x, editing: s.id, ...fieldsOf(s) }))}
        onLast={(s) => p.onChange((x) => ({ ...x, editing: null, ...fieldsOf(s) }))} />
      {/* An outline is hidden by a set just like it, so it is only named while one can be seen. */}
      {b.lastOn && b.last.some((s, i) => !same(s, b.sets[i])) && (
        <p className="line__sub">
          Outlined: {dayWord(b.lastOn)}.
          {b.last.length > b.sets.length && " Press one to do it again."}
        </p>
      )}

      <div className={load === "time" ? "steps steps--one" : "steps"}>
        {load === "time" ? (
          <Step label="Seconds held" unit="s" value={b.secs} by={5} onChange={set("secs")} onEnter={p.onEnter} />
        ) : (
          <>
            <Step label={load === "body" ? "Added weight, kg" : "Weight, kg"} unit={load === "body" ? "kg added" : "kg"} value={b.kg} by={2.5}
              onChange={set("kg")} onEnter={() => reps.current?.focus()} />
            <Step label="Repetitions" unit="reps" value={b.reps} by={1} onChange={set("reps")} onEnter={p.onEnter} input={reps} />
          </>
        )}
      </div>
    </section>
  );
}

/** A figure set by a key either side of it, or typed. */
function Step(p: {
  label: string;
  unit: string;
  value: string;
  by: number;
  onChange: (v: string) => void;
  onEnter: () => void;
  input?: React.RefObject<HTMLInputElement | null>;
}) {
  const now = num(p.value) ?? 0;
  // Onto the next whole step, so 61 goes to 62.5 and not 63.5.
  const move = (way: 1 | -1) => {
    const next = way > 0 ? (Math.floor(now / p.by + 1e-6) + 1) * p.by : (Math.ceil(now / p.by - 1e-6) - 1) * p.by;
    p.onChange(String(Math.max(0, Math.round(next * 100) / 100)));
  };
  return (
    <div className="step" role="group" aria-label={p.label}>
      <button type="button" className="key" onClick={() => move(-1)} disabled={now <= 0} aria-label={`${p.label}: ${p.by} less`}>
        <svg width="20" height="20" viewBox="0 0 18 18" aria-hidden><path d="M2 7.6h14v2.8H2z" fill="currentColor" /></svg>
      </button>
      <label className="step__v">
        <input ref={p.input} className="step__n fig" inputMode="decimal" value={p.value} placeholder="0" aria-label={p.label}
          onChange={(e) => p.onChange(e.target.value)} onFocus={(e) => e.target.select()}
          onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => { if (e.key === "Enter") { e.preventDefault(); p.onEnter(); } }} />
        <span className="step__u" aria-hidden>{p.unit}</span>
      </label>
      <button type="button" className="key" onClick={() => move(1)} aria-label={`${p.label}: ${p.by} more`}>
        <svg width="20" height="20" viewBox="0 0 18 18" aria-hidden><path d="M7.6 2h2.8v5.6H16v2.8h-5.6V16H7.6v-5.6H2V7.6h5.6z" fill="currentColor" /></svg>
      </button>
    </div>
  );
}
