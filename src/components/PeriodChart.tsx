import { useEffect, useMemo, useState } from "react";
import type { CSSProperties, KeyboardEvent, PointerEvent } from "react";
import { humanDate, shiftIso } from "../api";
import type { Against } from "../lib/reference";
import { niceStep } from "../lib/scale";
import { median, summarise } from "../lib/spread";

/** Monday first, in the phone's own language. The first of January 2024 was a Monday. */
const weekday = (i: number, length: "short" | "long") => new Date(2024, 0, 1 + i).toLocaleDateString(undefined, { weekday: length });
const weekdayOf = (iso: string) => (new Date(`${iso}T00:00:00`).getDay() + 6) % 7;

/**
 * A period, a mark for each day that was logged.
 *
 * The same marks are read three ways off one scale. Left to right they are the
 * days in order. Down the right-hand edge they are gathered up, so where they
 * bunch is how the days usually went. Pressed "By weekday", each slides to its
 * own weekday, where a heavy line marks that weekday's middle.
 *
 * A day not logged is a gap. Slide a finger along to read a day, and open it.
 */
export default function PeriodChart(p: {
  /** What is measured: "Energy". */
  name: string;
  from: string;
  span: number;
  /** The days with a figure, oldest first. */
  days: readonly { iso: string; value: number }[];
  colour: string;
  reference: Against | null;
  /** A figure as this measure writes it: "1,980", or "2.1" for litres. */
  figure: (value: number) => string;
  unit: string;
  onOpen: (iso: string) => void;
}) {
  const { days, span, from } = p;
  const write = (n: number) => `${p.figure(n)} ${p.unit}`;
  const [folded, setFolded] = useState(false);
  /** The day being read, or the weekday when folded. */
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => { setAt(null); }, [folded, days]);

  const first = useMemo(() => new Date(`${from}T00:00:00`).getTime(), [from]);
  /** Whole days from the start, rounded because two of a year's are an hour short or long. */
  const place = (iso: string) => Math.round((new Date(`${iso}T00:00:00`).getTime() - first) / 86_400_000);
  const values = useMemo(() => days.map((d) => d.value), [days]);
  const spread = useMemo(() => summarise(values), [values]);
  const byWeekday = useMemo(() => Array.from({ length: 7 }, (_, i) => days.filter((d) => weekdayOf(d.iso) === i)), [days]);

  const ref = p.reference?.value ?? 0;
  const max = Math.max(...values, ref) * 1.05;
  const up = (v: number) => (v / max) * 100;
  const step = niceStep(max / 4);
  const ticks: number[] = [];
  for (let v = step; v < max; v += step) if (ref === 0 || Math.abs(up(v) - up(ref)) > 7) ticks.push(v);

  const columns = folded ? 7 : span;
  const across = (d: { iso: string }) => ((folded ? weekdayOf(d.iso) : place(d.iso)) + 0.5) * (100 / columns);
  const stops = folded ? byWeekday.map((_, i) => i).filter((i) => byWeekday[i].length > 0) : days.map((_, i) => i);
  const centre = (stop: number) => (folded ? (stop + 0.5) * (100 / 7) : across(days[stop]));

  function pick(e: PointerEvent<HTMLDivElement>) {
    if (e.type === "pointermove" && e.pointerType !== "mouse" && e.buttons === 0) return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * 100;
    setAt(stops.reduce((best, s) => (Math.abs(centre(s) - x) < Math.abs(centre(best) - x) ? s : best), stops[0]));
  }

  function keys(e: KeyboardEvent<HTMLDivElement>) {
    const now = at === null ? -1 : stops.indexOf(at);
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const next = now === -1 ? stops.length - 1 : now + (e.key === "ArrowRight" ? 1 : -1);
      setAt(stops[Math.min(stops.length - 1, Math.max(0, next))]);
    } else if (e.key === "Enter" && !folded && at !== null) p.onOpen(days[at].iso);
  }

  const said = at === null ? null
    : folded ? {
        name: weekday(at, "long"),
        text: byWeekday[at].length === 1 ? `${write(byWeekday[at][0].value)}, once`
          : `${write(median(byWeekday[at].map((d) => d.value)))} in the middle of ${byWeekday[at].length}`,
      }
    : { name: humanDate(days[at].iso), text: write(days[at].value) };

  return (
    <div className="period">
      <div className="keys" role="group" aria-label="How the days are laid out">
        <button type="button" className="keys__k" aria-pressed={!folded} onClick={() => setFolded(false)}>Day by day</button>
        <button type="button" className="keys__k" aria-pressed={folded} onClick={() => setFolded(true)}>By weekday</button>
      </div>
      <div className="period__read" aria-live="polite">
        {said ? <p><b>{said.name}</b> {said.text}</p> : (
          <p className="muted">
            {folded ? "Each mark is a day. The heavy line is its weekday’s middle."
              : spread ? "Each mark is a day. Half of them fall in the band, and the line is the middle one."
              : "Each mark is a day."}
          </p>
        )}
        {said && !folded && at !== null && (
          <button type="button" className="key key--sm" onClick={() => p.onOpen(days[at].iso)}>Open day</button>
        )}
      </div>
      <div className="period__plot" style={{ "--ink-of": p.colour } as CSSProperties}>
        {spread && <span className="period__band" style={{ bottom: `${up(spread.q1)}%`, height: `${up(spread.q3) - up(spread.q1)}%` }} />}
        {ticks.map((v) => <span key={v} className="period__tick tnum" style={{ bottom: `${up(v)}%` }}>{p.figure(v)}</span>)}
        {ref > 0 && <span className="period__tick is-ref tnum" style={{ bottom: `${up(ref)}%` }}>{p.figure(ref)}</span>}
        <div className="period__time" role="slider" tabIndex={0} data-no-swipe data-folded={folded || undefined}
          aria-label={`${p.name}, ${folded ? "by weekday" : "day by day"}`} aria-valuemin={1} aria-valuemax={stops.length}
          aria-valuenow={at === null ? stops.length : stops.indexOf(at) + 1}
          aria-valuetext={said ? `${said.name}, ${said.text}` : "Press an arrow key to read a day"}
          onPointerDown={pick} onPointerMove={pick} onKeyDown={keys}>
          {at !== null && <span className="period__at" style={{ left: `${centre(at)}%` }} />}
          {days.map((d, i) => (
            <i key={d.iso} className={!folded && i === at ? "is-at" : undefined}
              style={{ left: `${across(d)}%`, height: `${up(d.value)}%`, "--w": `${folded ? 9 : Math.min(10, (100 / span) * 0.74)}%` } as CSSProperties} />
          ))}
          {folded && byWeekday.map((ds, i) => ds.length > 1 && (
            <u key={i} style={{ left: `${(i + 0.5) * (100 / 7)}%`, bottom: `${up(median(ds.map((d) => d.value)))}%` }} />
          ))}
        </div>
        <div className="period__gathered" aria-hidden>
          {days.map((d) => <i key={d.iso} style={{ bottom: `${up(d.value)}%` }} />)}
        </div>
        {spread && !folded && <span className="period__mid" style={{ bottom: `${up(spread.median)}%` }} />}
      </div>
      <div className={span > 45 && !folded ? "period__x is-months" : "period__x"} aria-hidden>
        {(folded ? byWeekday.map((_, i) => ({ x: (i + 0.5) * (100 / 7), text: weekday(i, "short") })) : dates(from, span)).map((l) => (
          <span key={l.text} style={{ left: `${l.x}%` }}>{l.text}</span>
        ))}
      </div>
    </div>
  );
}

/** Every day of a week, a day in each week of a month, or the months of a longer stretch. */
function dates(from: string, span: number): { x: number; text: string }[] {
  const out: { x: number; text: string }[] = [];
  for (let i = 0; i < span; i++) {
    const iso = shiftIso(from, i);
    const d = new Date(`${iso}T00:00:00`);
    const x = ((i + 0.5) / span) * 100;
    if (span <= 7) out.push({ x, text: d.toLocaleDateString(undefined, { weekday: "short" }) });
    else if (span <= 45 && (span - 1 - i) % 7 === 0) out.push({ x, text: d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) });
    else if (span > 45 && d.getDate() === 1) out.push({ x: (i / span) * 100, text: d.toLocaleDateString(undefined, { month: "long" }) });
  }
  return out;
}
