import { useEffect, useRef } from "react";
import type { KeyboardEvent, PointerEvent } from "react";

/** Pixels between two graduations. */
const GAP = 9;
/** Graduations drawn either side of the needle: enough for the widest sheet. */
const SIDE = 42;

/**
 * A quantity set by sliding a graduated ruler under a fixed needle: grams of
 * food, minutes of a walk, millilitres of water.
 *
 * It snaps to `step` as it is dragged and coasts when let go. A figure typed
 * between two graduations is shown between them. `notches` mark the amounts
 * worth stopping at, such as a cup or a bowl; the keys under it name them.
 */
export default function Ruler(p: {
  value: number;
  /** The smallest move, and the space between two graduations. */
  step: number;
  max: number;
  /** What it measures, for a screen reader: "Grams of food". */
  label: string;
  /** The value in words: "150 grams". */
  text: string;
  notches?: readonly number[];
  onChange: (value: number) => void;
}) {
  const { value, step, max } = p;
  const drag = useRef<{ id: number; x: number; from: number; last: number; at: number; speed: number } | null>(null);
  const coast = useRef(0);
  const change = useRef(p.onChange);
  change.current = p.onChange;
  useEffect(() => () => cancelAnimationFrame(coast.current), []);

  const snap = (v: number) => Math.min(max, Math.max(step, Math.round(v / step) * step));

  function down(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    cancelAnimationFrame(coast.current);
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, x: e.clientX, from: value, last: e.clientX, at: e.timeStamp, speed: 0 };
  }

  function move(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dt = Math.max(1, e.timeStamp - d.at);
    d.speed = d.speed * 0.6 + ((e.clientX - d.last) / dt) * 0.4;
    d.last = e.clientX;
    d.at = e.timeStamp;
    if (Math.abs(e.clientX - d.x) < 3) return;
    const next = snap(d.from - ((e.clientX - d.x) / GAP) * step);
    if (next !== value) p.onChange(next);
  }

  function up(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    let speed = e.timeStamp - d.at > 80 ? 0 : d.speed;
    if (Math.abs(speed) < 0.25 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let at = d.from - ((e.clientX - d.x) / GAP) * step;
    let t0 = performance.now();
    const roll = (t: number) => {
      const dt = Math.min(40, t - t0);
      t0 = t;
      at -= ((speed * dt) / GAP) * step;
      speed *= 0.994 ** dt;
      change.current(snap(at));
      if (Math.abs(speed) > 0.05 && at > step && at < max) coast.current = requestAnimationFrame(roll);
    };
    coast.current = requestAnimationFrame(roll);
  }

  function keys(e: KeyboardEvent<HTMLDivElement>) {
    const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 10, PageDown: -10 }[e.key];
    if (by === undefined) return;
    e.preventDefault();
    p.onChange(snap(value + by * step));
  }

  const width = SIDE * 2 * GAP;
  const x = (v: number) => width / 2 + ((v - value) / step) * GAP;
  const first = Math.max(0, Math.ceil(value / step) - SIDE);
  const ticks = Array.from({ length: SIDE * 2 + 1 }, (_, i) => first + i).filter((n) => n * step <= max);

  return (
    <div className="ruler" data-no-swipe role="slider" tabIndex={0}
      aria-label={p.label} aria-valuemin={step} aria-valuemax={max} aria-valuenow={value} aria-valuetext={p.text}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { drag.current = null; }}
      onKeyDown={keys}>
      <svg width={width} height={58} aria-hidden>
        {ticks.map((n) => {
          const long = n % 10 === 0;
          return (
            <g key={n}>
              <rect x={x(n * step) - 0.75} y={0} width={1.5} height={long ? 24 : n % 5 === 0 ? 17 : 10}
                fill={long ? "var(--ink-2)" : "var(--rule)"} />
              {long && <text className="ruler__num" x={x(n * step)} y={44} textAnchor="middle">{(n * step).toLocaleString()}</text>}
            </g>
          );
        })}
        {p.notches?.map((v) => (
          <path key={v} d={`M${x(v) - 5} 58L${x(v)} 50L${x(v) + 5} 58Z`} fill="var(--ink-2)" />
        ))}
        <rect x={width / 2 - 1.5} y={0} width={3} height={34} fill="var(--ink)" />
        <path d={`M${width / 2 - 8} 0H${width / 2 + 8}L${width / 2} 10Z`} fill="var(--ink)" />
      </svg>
    </div>
  );
}
