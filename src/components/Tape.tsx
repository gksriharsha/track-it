import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { niceStep } from "../lib/scale";

/**
 * What something is made of, measured against the list of what is in it.
 *
 * A graduated tape runs down the side of a list. Each row owns a length of it,
 * in proportion to what that row contributed, and a ribbon joins the two, so
 * the chart needs no legend and the list needs no percentages. A day reads
 * this way, and so do the foods behind one nutrient and the lines of a recipe.
 *
 * The rows are the caller's own: anything inside with `data-tape={id}` is
 * joined to the item of that id. Decoration to a screen reader, which gets the
 * same figures from the rows.
 */
interface TapeItem {
  id: string;
  colour: string;
  /** What it contributed. Null where nothing is known, which is drawn as a gap and never as zero. */
  value: number | null;
}

/* From the left edge of the page: the figures, the tape, the ribbons, the rows. */
const NUM = 24;
const X0 = 28;
const X1 = 50;
const ROW = 78;
const WIDTH = 82;

interface Box { h: number; at: Record<string, { y: number; h: number }> }

export default function Tape(p: {
  items: TapeItem[];
  /** What the whole is read against, drawn as a line across the tape. */
  reference?: number | null;
  children: ReactNode;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Box>({ h: 0, at: {} });

  const measure = useCallback(() => {
    const el = wrap.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top;
    const h = Math.round(el.clientHeight);
    setBox((was) => {
      const at: Box["at"] = {};
      let same = was.h === h;
      for (const row of el.querySelectorAll<HTMLElement>("[data-tape]")) {
        const id = row.dataset.tape as string;
        const r = row.getBoundingClientRect();
        // A row being dragged keeps the place it was lifted from.
        at[id] = row.classList.contains("is-lifted") && was.at[id]
          ? was.at[id]
          : { y: Math.round(r.top - top + r.height / 2), h: Math.round(r.height) };
        if (was.at[id]?.y !== at[id].y || was.at[id]?.h !== at[id].h) same = false;
      }
      return same && Object.keys(was.at).length === Object.keys(at).length ? was : { h, at };
    });
  }, []);
  // After every render, since any of them can move a row; state only changes when one did.
  useLayoutEffect(measure);
  useEffect(() => {
    const seen = new ResizeObserver(measure);
    if (wrap.current) seen.observe(wrap.current);
    return () => seen.disconnect();
  }, [measure]);

  const total = p.items.reduce((n, i) => n + (i.value ?? 0), 0);
  const ref = p.reference ?? 0;
  const max = Math.max(total, ref) * 1.03;
  const target: Record<string, number> = { ref: max > 0 ? ref / max : 0 };
  for (const i of p.items) target[`i:${i.id}`] = max > 0 ? (i.value ?? 0) / max : 0;
  const now = useTween(target);

  const { h, at } = box;
  let y = 0;
  const parts = p.items.map((i) => {
    const y0 = y;
    y += (now[`i:${i.id}`] ?? 0) * h;
    return { ...i, y0, y1: y, row: at[i.id] };
  });
  const refY = now.ref * h;
  const step = max > 0 && h > 0 ? niceStep(max / Math.max(2, h / 78)) : 0;
  const ticks: number[] = [];
  for (let v = step; step > 0 && v < max; v += step) ticks.push(v);

  return (
    <div className="tape" ref={wrap}>
      <svg className="tape__svg" width={WIDTH} height={h} aria-hidden>
        <rect x={X0} y={0} width={X1 - X0} height={h} fill="var(--well)" />
        {ticks.map((v) => {
          const ty = (v / max) * h;
          return (
            <g key={v}>
              <line x1={X0 - 3} x2={X0} y1={ty} y2={ty} stroke="var(--rule)" />
              {(ref === 0 || Math.abs(ty - refY) > 13) && ty > 6 && (
                <text className="tape__num" x={NUM} y={ty + 3.6} textAnchor="end">{v.toLocaleString()}</text>
              )}
            </g>
          );
        })}
        {parts.map((s) => {
          if (!s.row) return null;
          const ry = s.row.y;
          if (s.value === null) {
            return <rect key={s.id} x={ROW - 2} y={ry - 3} width={6} height={6} fill="none" stroke="var(--ink-3)" strokeWidth={1.25} />;
          }
          const tall = s.y1 - s.y0;
          const half = Math.max(0.75, Math.min(tall, s.row.h - 14) / 2);
          const mid = (X1 + ROW) / 2;
          return (
            <g key={s.id} fill={s.colour}>
              {tall > 0.4 && <rect x={X0} y={s.y0 + 0.5} width={X1 - X0} height={Math.max(1, tall - 1)} />}
              <path
                opacity={0.3}
                d={`M${X1} ${s.y0}C${mid} ${s.y0} ${mid} ${ry - half} ${ROW} ${ry - half}V${ry + half}C${mid} ${ry + half} ${mid} ${s.y1} ${X1} ${s.y1}Z`}
              />
              <rect x={ROW} y={ry - half} width={4} height={half * 2} />
            </g>
          );
        })}
        {ref > 0 && (
          <g>
            <rect x={X0 - 4} y={refY - 2} width={X1 - X0 + 8} height={4} fill="var(--bg)" />
            <rect x={X0 - 4} y={refY - 1} width={X1 - X0 + 8} height={2} fill="var(--ink)" />
            <text className="tape__num is-ref" x={NUM - 1} y={refY + 4} textAnchor="end">{Math.round(ref).toLocaleString()}</text>
          </g>
        )}
      </svg>
      {p.children}
    </div>
  );
}

/**
 * Numbers that travel to their new values instead of jumping, so that changing
 * what the tape measures shows each food growing or shrinking. A key seen for
 * the first time grows from nothing; the first set of all is drawn as it is.
 */
function useTween(target: Record<string, number>): Record<string, number> {
  const shown = useRef(target);
  const [, draw] = useState(0);
  const key = Object.entries(target).map(([k, v]) => `${k}=${v.toFixed(5)}`).join();
  const last = useRef(key);
  useEffect(() => {
    if (last.current === key) return;
    last.current = key;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      shown.current = target;
      draw((n) => n + 1);
      return;
    }
    const from = shown.current;
    const t0 = performance.now();
    let frame = 0;
    const tick = (t: number) => {
      const k = Math.min(1, (t - t0) / 340);
      const eased = 1 - (1 - k) ** 3;
      shown.current = Object.fromEntries(
        Object.entries(target).map(([id, v]) => [id, (from[id] ?? 0) + (v - (from[id] ?? 0)) * eased]),
      );
      draw((n) => n + 1);
      if (k < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
    // `target` is rebuilt every render; `key` is what it says.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return shown.current;
}
