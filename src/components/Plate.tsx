import { useState } from "react";
import type { KeyboardEvent } from "react";
import type { DayView, EntryBreakdown, LogEntry } from "../types";
import { dayFigure } from "../lib/energy";
import { foodColour } from "../lib/foodColour";
import { displayName } from "../lib/foodForms";
import Flap from "./Flap";

type Ring = "energy" | "protein";

/**
 * The day as a plate (chosen by the user from rendered options, December
 * 2026). Two rings: the outer is the day's energy, a segment for each food in
 * that food's own colour; the inner is protein. Each fills toward what the
 * day is read against where the profile gives one, and is otherwise only a
 * share of itself. Pressing a ring puts its figure in the middle — energy
 * until one is pressed — and the middle opens every nutrient.
 *
 * The figures keep the three states: "≥" for a day partly measured, "—" for
 * one with no figure, never 0.
 */
export default function Plate(p: {
  day: DayView;
  /** The day's food, in the order it is listed. */
  entries: LogEntry[];
  breakdown: (e: LogEntry) => EntryBreakdown | undefined;
  /** Nothing with a figure is on the day yet: the middle says so. */
  empty: string | null;
  onOpen: () => void;
}) {
  const [show, setShow] = useState<Ring>("energy");
  const total = (id: number) => p.day.totals.find((x) => x.id === id);
  const energy = total(1008);
  const protein = total(1003);
  const kcalOf = p.day.energy_target?.kcal ?? null;
  const gramsOf = protein?.target ?? null;

  const eaten = p.entries
    .map((e) => ({ id: e.id, colour: foodColour(displayName(e)), kcal: p.breakdown(e)?.energy?.lower ?? 0 }))
    .filter((s) => s.kcal > 0);
  const kcal = eaten.reduce((n, s) => n + s.kcal, 0);
  // Past the figure it is read against, the ring is full and still split by food.
  const whole = Math.max(kcalOf ?? 0, kcal);
  let at = 0;
  const arcs = eaten.map((s) => {
    const len = (s.kcal / whole) * 100;
    const arc = { ...s, len, at };
    at += len;
    return arc;
  });
  const grams = protein?.total.lower ?? 0;
  const proteinArc = grams > 0 ? Math.min(100, (grams / Math.max(gramsOf ?? 0, grams)) * 100) : 0;

  const fig = show === "energy" ? dayFigure(energy?.total) : dayFigure(protein?.total);
  const of = show === "energy"
    ? kcalOf !== null ? `of ${Math.round(kcalOf).toLocaleString()} kcal` : "kcal"
    : gramsOf !== null ? `of ${Math.round(gramsOf)} g protein` : "g protein";
  const ring = (which: Ring, label: string) => ({
    role: "button", tabIndex: 0, "aria-label": label, "aria-pressed": show === which,
    onClick: () => setShow(which),
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setShow(which); }
    },
  });

  return (
    <div className="plate" data-show={show}>
      <svg className="plate__svg" viewBox="0 0 200 200">
        <circle className="plate__rim" cx="100" cy="100" r="93" />
        <g transform="rotate(-90 100 100)" fill="none">
          <g className="plate__ring plate__ring--energy">
            <circle className="plate__track" cx="100" cy="100" r="78" strokeWidth="13" />
            {arcs.map((a) => (
              <circle key={a.id} cx="100" cy="100" r="78" strokeWidth="13" pathLength={100} stroke={a.colour}
                strokeDasharray={`${Math.max(0.3, a.len - 0.7)} 100`} strokeDashoffset={-a.at} />
            ))}
          </g>
          <g className="plate__ring plate__ring--protein">
            <circle className="plate__track" cx="100" cy="100" r="60" strokeWidth="9" />
            {proteinArc > 0 && (
              <circle className="plate__protein" cx="100" cy="100" r="60" strokeWidth="9" pathLength={100}
                strokeLinecap="round" strokeDasharray={`${proteinArc} 100`} />
            )}
          </g>
        </g>
        <circle className="plate__well" cx="100" cy="100" r="50" />
        {/* What a finger lands on: each ring's whole band, wider than it is drawn. */}
        <circle className="plate__hit" cx="100" cy="100" r="80" strokeWidth="24" {...ring("energy", "Show energy in the middle")} />
        <circle className="plate__hit" cx="100" cy="100" r="59" strokeWidth="18" {...ring("protein", "Show protein in the middle")} />
      </svg>
      <button className="plate__mid" onClick={p.onOpen} aria-haspopup="dialog"
        aria-label={`Every nutrient for the day. ${p.empty ?? `${fig} ${of}`}`}>
        {p.empty !== null ? (
          <span className="plate__of">{p.empty}</span>
        ) : (
          <>
            <span className="plate__fig fig tnum"><Flap value={fig} id="day" /></span>
            <span className="plate__of">{of}</span>
          </>
        )}
      </button>
    </div>
  );
}
