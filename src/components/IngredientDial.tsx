import { useState } from "react";
import type { KeyboardEvent } from "react";
import type { Key } from "../lib/amount";
import { useMedia } from "../lib/desktop";
import { foodColours } from "../lib/foodColour";
import Reading, { Keypad } from "./Reading";
import Ruler from "./Ruler";
import "../screens/Cooking.css";

/** Where the written amount stands on every plan bar, in percent of its width. */
const PLAN = 62;

/** What a kitchen scale's graduations go up in. */
const STEPS = [0.5, 1, 2, 5, 10, 20, 50];

/**
 * How far one graduation moves a line: about 2% of what the recipe says, so
 * the ruler has the same travel on 250 g of beans and on 8 g of garam masala,
 * and never finer than the half gram a kitchen scale shows.
 */
function stepFor(plannedG: number): number {
  return STEPS.filter((s) => s <= plannedG * 0.02).pop() ?? STEPS[0];
}

/** Kitchen-scale resolution: nothing here is finer than half a gram. */
export function roundHalf(g: number): number {
  return Math.round(g * 2) / 2;
}

/** The digits of a weight, without a trailing ".0". */
export function fmtG(g: number): string {
  const r = roundHalf(g);
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

/** The same, as it is read rather than typed: "1,200". */
export const shownG = (g: number): string => roundHalf(g).toLocaleString();

/**
 * How far a line sits from what the recipe says, in words. More onion than
 * written is information and not an error, so nothing here warns.
 */
export function driftText(valueG: number, plannedG: number): string {
  if (plannedG <= 0) return valueG === 0 ? "Not in the recipe, left out" : "Not in the recipe";
  if (valueG === 0) return `Left out, ${shownG(plannedG)} g written`;
  const drift = roundHalf(valueG - plannedG);
  if (drift === 0) return "As written";
  return `${shownG(Math.abs(drift))} g ${drift > 0 ? "more" : "less"} than the ${shownG(plannedG)} g written`;
}

/**
 * One colour a line, in order. A line with no composition data takes no food's
 * colour, so what is not known about a dish is grey wherever the dish is drawn.
 */
export function ingredientColours(lines: readonly { name: string; known: boolean }[]): string[] {
  const own = foodColours(lines.map((l) => l.name));
  return lines.map((l, i) => (l.known ? own[i] : "var(--rule)"));
}

/** Ingredients end to end, each a length by weight. */
export function Strip({ parts }: { parts: readonly { colour: string; grams: number }[] }) {
  return (
    <span className="ck-strip" aria-hidden>
      {parts.map((x, i) => x.grams > 0 && <i key={i} style={{ flexGrow: x.grams, background: x.colour }} />)}
    </span>
  );
}

/**
 * What was used against what was written. The written amount is a slot, the
 * same length on every line and closed by a mark; what was used fills it,
 * falls short of the mark or runs past it, so the difference is a distance.
 */
export function PlanBar({ plannedG, usedG, colour }: { plannedG: number; usedG: number; colour: string }) {
  if (plannedG <= 0) return null;
  const to = (usedG / plannedG) * PLAN;
  return (
    <span className="ck-plan" aria-hidden>
      <span className="ck-plan__slot" style={{ width: `${PLAN}%` }} />
      {usedG > 0 && <i className={to > 100 ? "is-off" : undefined} style={{ width: `${Math.min(100, to)}%`, background: colour }} />}
      <span className="ck-plan__mark" style={{ left: `${PLAN}%` }} />
    </span>
  );
}

/**
 * How much of one ingredient went in: the reading, a ruler with the written
 * amount as its notch, and the keys to type it.
 */
export default function IngredientDial(p: {
  /** What the recipe calls for at this batch's size. Zero for a line it never had. */
  plannedG: number;
  valueG: number;
  /** The digits as typed so far. Empty while one is being typed over. */
  text: string;
  /** For the accessible name: "Beans, kidney", not "ingredient 3". */
  label: string;
  onKey: (k: Key) => void;
  onPaste: (text: string) => void;
  /** Set outright, by sliding. */
  onChange: (grams: number) => void;
  onEnter: () => void;
}) {
  const keypad = !useMedia("(hover: hover) and (pointer: fine)");
  // Held while it is open: a line the recipe never had has only its own
  // weight to go by, and a scale that changed as it was slid could not be aimed.
  const [step] = useState(() => (p.plannedG > 0 ? stepFor(p.plannedG) : 1));
  const written = p.plannedG > 0;

  /** Five graduations with Shift, and Home or 0 back to what is written. */
  function keys(e: KeyboardEvent<HTMLDivElement>) {
    if ((e.target as Element).getAttribute("role") !== "slider") return;
    const by = { ArrowRight: 5, ArrowUp: 5, ArrowLeft: -5, ArrowDown: -5 }[e.key];
    if (e.shiftKey && by !== undefined) {
      p.onChange(Math.max(step, Math.round(p.valueG / step + by) * step));
    } else if (written && (e.key === "0" || e.key === "Home")) {
      p.onChange(p.plannedG);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  return (
    <div className="ck-dial">
      <Reading text={p.text} unit="g" label={`Raw grams of ${p.label}`} keypad={keypad} autoFocus={!keypad}
        onKey={p.onKey} onPaste={p.onPaste} onEnter={p.onEnter} />
      <p className="ck-dial__said tnum" aria-live="polite">
        {Number(p.text) > 0 ? driftText(p.valueG, p.plannedG) : "With no amount, it is left out"}
      </p>
      <div onKeyDownCapture={keys}>
        <Ruler value={p.valueG} step={step} max={Math.max(p.plannedG * 4, p.valueG, step * 500)}
          label={written ? `${p.label}, against ${shownG(p.plannedG)} g as written` : p.label}
          text={`${shownG(p.valueG)} grams. ${driftText(p.valueG, p.plannedG)}`}
          notches={written ? [p.plannedG] : undefined} onChange={p.onChange} />
      </div>
      {keypad && <Keypad onKey={p.onKey} />}
    </div>
  );
}
