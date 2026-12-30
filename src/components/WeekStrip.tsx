import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { humanDate, shiftIso, todayIso } from "../api";

/** Twelve weeks, a week to a swipe. Further back than that the calendar is quicker. */
const WEEKS = 12;
const DAYS = WEEKS * 7;
/** Days shown after the anchor, which puts today in the middle of its week. */
const AHEAD = 3;

/**
 * The days the strip draws, oldest first: twelve weeks ending three days after
 * today. A day picked from further back than that becomes the anchor instead,
 * so the day being read is always on the strip. Picking a day inside it moves
 * the selection and nothing else.
 */
export function stripDays(date: string): string[] {
  const today = todayIso();
  const anchor = date >= shiftIso(today, -(DAYS - 1 - AHEAD)) ? today : date;
  const end = shiftIso(anchor, AHEAD);
  return Array.from({ length: DAYS }, (_, i) => shiftIso(end, i - (DAYS - 1)));
}

/**
 * The date, and the week it is in, a week to a swipe.
 *
 * Nothing is marked under a day: a row of marks with a gap in it is a chain
 * with a link missing, and the user asked for none. The days ahead are shown,
 * because a week has them, and cannot be pressed.
 */
export default function WeekStrip({ date, days, onPick, children }: {
  date: string;
  /** The strip's whole reach. See `stripDays`. */
  days: string[];
  onPick: (iso: string) => void;
  /** The heading beside the month. */
  children: ReactNode;
}) {
  const today = todayIso();
  const rail = useRef<HTMLDivElement>(null);
  /** The week holding the day being read, and the week on screen: scrolling looks without choosing. */
  const page = Math.max(0, Math.floor(days.indexOf(date) / 7));
  const [shown, setShown] = useState(page);
  useEffect(() => { setShown(page); }, [page]);

  // Before paint, or the strip opens twelve weeks ago and jumps to today.
  useLayoutEffect(() => {
    const el = rail.current;
    if (!el) return;
    const place = () => {
      const week = el.children[page];
      if (!week || el.clientWidth === 0) return;
      // Measured, not worked out as page × width: a page's real width has a
      // fraction, and eleven of those put today half off the edge.
      const at = week.getBoundingClientRect().left - el.getBoundingClientRect().left + el.scrollLeft;
      if (Math.abs(el.scrollLeft - at) > el.clientWidth / 2) el.scrollLeft = at;
    };
    place();
    // Again on a change of width only. Any other resize can land mid-swipe and
    // pull the strip back under the thumb.
    let width = el.clientWidth;
    const seen = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      place();
    });
    seen.observe(el);
    return () => seen.disconnect();
  }, [page, days.length]);

  const weeks = Array.from({ length: WEEKS }, (_, i) => days.slice(i * 7, i * 7 + 7));
  return (
    <div className="weeks">
      <div className="weeks__head">
        {children}
        {/* Seven bare numbers from another week need their month. */}
        {shown !== page && <span className="weeks__month">{months(weeks[shown] ?? [], today)}</span>}
      </div>
      <div className="week" ref={rail} role="group" aria-label="Pick a day" data-no-swipe
        onScroll={(e) => {
          const el = e.currentTarget;
          if (el.clientWidth > 0) setShown(Math.min(WEEKS - 1, Math.round(el.scrollLeft / el.clientWidth)));
        }}>
        {weeks.map((week) => (
          <div className="week__page" key={week[0]}>
            {week.map((iso) => {
              const d = new Date(`${iso}T00:00:00`);
              return (
                <button key={iso} type="button" className="week__day" onClick={() => onPick(iso)}
                  disabled={iso > today} aria-current={iso === date ? "date" : undefined} aria-label={humanDate(iso)}>
                  <span className="week__wd">{d.toLocaleDateString(undefined, { weekday: "short" }).slice(0, 2)}</span>
                  <span className="week__n fig">{d.getDate()}</span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

/** The month a week is in, or both when it runs over; the year only when it is not this one. */
function months(week: string[], today: string): string {
  if (week.length === 0) return "";
  const name = (iso: string) => {
    const month = new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { month: "long" });
    return iso.slice(0, 4) === today.slice(0, 4) ? month : `${month} ${iso.slice(0, 4)}`;
  };
  const [first, last] = [name(week[0]), name(week[week.length - 1])];
  return first === last ? first : `${first} – ${last}`;
}
