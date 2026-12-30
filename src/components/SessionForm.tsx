import { useEffect, useState } from "react";
import type { CSSProperties, FormEvent } from "react";
import { dayWord, shiftIso } from "../api";
import { EFFORTS, KINDS, deleteSession, getActivityRange, minutesText, saveSession, sayActivityChanged } from "../lib/activity";
import type { ActivityKind, Effort, RecentSession, Session } from "../lib/activity";
import { press, readingOf } from "../lib/amount";
import type { Readout } from "../lib/amount";
import { Field } from "./Label";
import Reading, { Keypad } from "./Reading";
import Ruler from "./Ruler";
import "./Amount.css";

/** Minutes worth stopping the ruler at. */
const LENGTHS = [15, 30, 45, 60];
/** The WHO's 2020 range for adults: minutes a week of moderate activity. */
const WHO = [150, 300] as const;

/** What a session adds to the WHO's minutes: a hard minute is two, and it counts neither easy ones nor strength. */
const counted = (effort: Effort | null, minutes: number) =>
  minutes * (effort === "vigorous" ? 2 : effort === "moderate" ? 1 : 0);

/**
 * How long, and how hard: the same step a food's amount is, with the week it
 * lands in underneath in place of the day.
 */
export default function SessionForm(p: {
  kind: ActivityKind;
  /** The session being corrected, or null for a new one. */
  session: Session | null;
  /** The day it goes into. */
  day: string;
  /** The last one of its kind, for where to start. */
  last: RecentSession | null;
  keypad: boolean;
  onSaved: (id: string, name: string, minutes: number) => void;
  onRemoved?: () => void;
}) {
  const [kind, setKind] = useState(p.kind);
  const info = KINDS.find((k) => k.id === kind) ?? KINDS[0];
  const was = p.session;
  const [readout, setReadout] = useState<Readout>(() => ({
    digits: was ? String(was.minutes ?? "") : String(p.last?.minutes ?? 30), from: was ? "typed" : "guess",
  }));
  const [effort, setEffort] = useState<Effort>(was?.effort ?? p.last?.effort ?? info.effort);
  const [label, setLabel] = useState(was?.label ?? "");
  const [note, setNote] = useState(was?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const minutes = readingOf(readout.digits);
  const add = minutes === null ? 0 : counted(effort, minutes);
  const slide = (n: number) => setReadout({ digits: String(n), from: "serving" });

  async function commit(e?: FormEvent) {
    e?.preventDefault();
    if (busy) return;
    if (minutes === null) { setError("Say how many minutes it was."); return; }
    setBusy(true);
    setError(null);
    try {
      const id = await saveSession({
        id: was?.id ?? null, logged_on: p.day, kind, label: label.trim() || null, minutes, effort, note: note.trim() || null,
      });
      sayActivityChanged();
      p.onSaved(id, label.trim() || info.label, minutes);
    } catch (err) {
      setError(String(err));
      setBusy(false);
    }
  }

  async function remove() {
    if (was === null) return;
    setBusy(true);
    try {
      await deleteSession(was.id);
      sayActivityChanged();
      p.onRemoved?.();
    } catch (err) {
      setError(String(err));
      setBusy(false);
    }
  }

  const lengths = [...new Set([...LENGTHS, ...(p.last?.minutes ? [p.last.minutes] : [])])].sort((a, b) => a - b);
  return (
    <form className="amount" onSubmit={commit}>
      {was !== null && (
        <div className="amount__slide" role="group" aria-label="Kind of activity" data-no-swipe>
          {/* A strength session is made of sets, so one cannot become the other. */}
          {KINDS.filter((k) => k.id !== "strength").map((k) => (
            <button key={k.id} type="button" className="keys__k" aria-pressed={k.id === kind} onClick={() => setKind(k.id)}>
              {k.label}
            </button>
          ))}
        </div>
      )}
      <div>
        <Reading text={readout.digits} unit="min" label="Minutes" keypad={p.keypad} autoFocus={!p.keypad && was === null}
          faint={readout.from === "guess"} onKey={(k) => setReadout((r) => press(r, k))} onEnter={() => void commit()} />
        <Ruler value={minutes ?? 0} step={5} max={600} notches={lengths} label="Minutes" text={`${minutes ?? 0} minutes`} onChange={slide} />
      </div>
      <div className="amount__slide" role="group" aria-label="Usual lengths" data-no-swipe>
        {lengths.map((n) => (
          <button key={n} type="button" className="keys__k" aria-pressed={minutes === n} onClick={() => slide(n)}>
            {minutesText(n)}{n === p.last?.minutes && ", last time"}
          </button>
        ))}
      </div>

      <div>
        <div className="keys" role="group" aria-label="How hard">
          {EFFORTS.map((x) => (
            <button key={x.id} type="button" className="keys__k" aria-pressed={effort === x.id} onClick={() => setEffort(x.id)}>
              {x.label}
            </button>
          ))}
        </div>
        <p className="note howhard">{EFFORTS.find((x) => x.id === effort)?.test}</p>
      </div>

      <Week day={p.day} add={add} less={was ? counted(was.effort, was.minutes ?? 0) : 0} easy={effort === "light"} />

      {p.keypad && <Keypad onKey={(k) => setReadout((r) => press(r, k))} />}

      <div className="fields">
        {info.name && (
          <Field label="What it was">
            <input className="field" value={label} maxLength={80} placeholder={info.name} onChange={(e) => setLabel(e.target.value)} />
          </Field>
        )}
        <Field label="Note" hint="Optional">
          <input className="field" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>

      {was === null ? (
        <div className="amount__action">
          {error && <p className="alert" role="alert">{error}</p>}
          <button type="submit" className="key key--main key--wide" disabled={busy || minutes === null}>
            {busy ? "Adding…" : `Add ${minutes === null ? "" : `${minutesText(minutes)} `}to ${dayWord(p.day)}`}
          </button>
        </div>
      ) : (
        <>
          {error && <p className="alert" role="alert">{error}</p>}
          <div className="foot">
            <button type="button" className="key key--danger key--fit" onClick={() => void remove()} disabled={busy}>Remove</button>
            <button type="submit" className="key key--main" disabled={busy || minutes === null}>Save changes</button>
          </div>
        </>
      )}
    </form>
  );
}

/**
 * The week with this in it, beside the range the WHO gives for one. By the week
 * and never by the day, because activity is had on some days and not others.
 * Not drawn for anyone under 18, whose guideline is a different one.
 */
function Week({ day, add, less, easy }: { day: string; add: number; less: number; easy: boolean }) {
  const [week, setWeek] = useState<{ minutes: number; adult: boolean } | null>(null);
  useEffect(() => {
    let live = true;
    getActivityRange(shiftIso(day, -6), day)
      .then((r) => {
        const age = r.birth_year === null ? null : new Date().getFullYear() - r.birth_year;
        if (live) setWeek({ minutes: r.weeks[0]?.aerobic_minutes ?? 0, adult: age === null || age >= 18 });
      })
      .catch(() => {});
    return () => { live = false; };
  }, [day]);
  if (week === null || !week.adult) return null;

  const had = Math.max(0, week.minutes - less);
  const sum = had + add;
  const max = Math.max(sum, WHO[1]) * 1.06;
  const at = (n: number) => `${(n / max) * 100}%`;
  return (
    <section className="effect" aria-live="polite">
      <p className="effect__words">
        <b className="fig">{Math.round(sum).toLocaleString()}</b> min in the 7 days to {dayWord(day)}
      </p>
      <div className="effect__day" aria-hidden>
        <span className="effect__band" style={{ "--x": at(WHO[0]), "--w": at(WHO[1] - WHO[0]) } as CSSProperties} />
        <i style={{ width: at(had), background: "var(--act)" }} />
        {add > 0 && <i className="is-new" style={{ width: at(add), background: "var(--act)" }} />}
        {WHO.map((n) => <span key={n} className="effect__line" style={{ "--x": at(n) } as CSSProperties} />)}
      </div>
      <p className="effect__sum">
        {easy ? "The WHO’s 150 to 300 minutes a week does not count easy ones, so this is left out."
          : "The WHO suggests adults have 150 to 300 a week, a hard minute counting as two."}
      </p>
    </section>
  );
}
