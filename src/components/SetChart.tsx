import type { CSSProperties } from "react";
import { setText } from "../lib/activity";
import type { Load, SessionSet, SetFigures } from "../lib/activity";

/** The room a set has: the width the most repetitions fill, and the height the most weight does. */
const WIDE = 60;
const TALL = 74;
/** Where nothing is lifted, every set stands the same. */
const PLAIN = 34;

/**
 * The sets of one lift, left to right as they were done: a bar for every
 * repetition, as tall as the weight. A hold is one bar, as long as it lasted.
 *
 * Last time's sets stand behind as outlines, so the two sessions are compared
 * by where one passes the other. The set being entered is drawn faint in its
 * place. Pressing a set opens it to be corrected, and pressing an outline puts
 * its figures in the fields.
 */
export default function SetChart(p: {
  load: Load;
  last: SetFigures[];
  sets: SessionSet[];
  /** What is in the fields, or null while an earlier set is being corrected. */
  next: SetFigures | null;
  editing: string | null;
  onSet: (s: SessionSet) => void;
  onLast: (s: SetFigures) => void;
}) {
  const { load, last, sets } = p;
  const next = p.next !== null && ((load === "time" ? p.next.seconds : p.next.reps) ?? 0) > 0 ? p.next : null;
  const all = [...last, ...sets, ...(next ? [next] : [])];
  if (all.length === 0) return null;
  const count = (s: SetFigures) => (load === "time" ? s.seconds : s.reps) ?? 0;
  const most = Math.max(...all.map(count));
  const heaviest = Math.max(...all.map((s) => s.load_kg ?? 0));
  const each = Math.min(6, WIDE / most);
  const size = (s: SetFigures) => ({
    "--w": `${Math.max(4, count(s) * each)}px`,
    "--h": `${heaviest > 0 ? Math.max(6, ((s.load_kg ?? 0) / heaviest) * TALL) : PLAIN}px`,
    // Bars too thin to tell apart are drawn as one.
    "--rep": load !== "time" && each >= 2.5 ? `${each}px` : undefined,
  }) as CSSProperties;
  const places = Math.max(last.length, sets.length + (next ? 1 : 0));

  return (
    <div className="sets">
      {Array.from({ length: places }, (_, i) => {
        const was = last[i];
        const done = sets[i];
        const now = done ?? (i === sets.length ? next : null);
        const text = now ?? was;
        return (
          <button key={i} type="button" className={`sets__k${done ? "" : now ? " is-next" : " is-last"}`}
            aria-pressed={done ? done.id === p.editing : undefined}
            aria-label={done ? `Change set ${i + 1}: ${setText(done, load, true)}`
              : was ? `Set ${i + 1} last time: ${setText(was, load, true)}. Use it again` : `Set ${i + 1}, not added yet`}
            disabled={!done && !was}
            onClick={() => { if (done) p.onSet(done); else if (was) p.onLast(was); }}>
            <span className="sets__plot" aria-hidden>
              {was && <i className="sets__was" style={size(was)} />}
              {now && <i className="sets__now" style={size(now)} />}
            </span>
            <span className="sets__text tnum">{text && setText(text, load)}</span>
          </button>
        );
      })}
    </div>
  );
}
