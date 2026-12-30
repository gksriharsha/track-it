import type { CSSProperties } from "react";
import { ANY_FOOD } from "../api";
import { foodColour } from "../lib/foodColour";
import { pieceText } from "../lib/pieces";
import type { Cook, Measure } from "../types";

/** What a pot is counted by: its own first measure, else a ladle, else nothing. */
export function potMeasure(c: Cook, measures: Measure[]): Measure | null {
  const key = c.recipe_id ? `recipe:${c.recipe_id}` : `cook:${c.id}`;
  return measures.find((m) => m.food === key) ?? measures.find((m) => m.food === ANY_FOOD) ?? null;
}

/** How much of what was made is left, from 0 to 1, with any water stirred in counted as made. */
export function potLevel(c: Cook): number {
  const made = (c.weighed_yield_g ?? c.expected_yield_g) + c.water_g;
  return made > 0 ? Math.min(1, Math.max(0, c.remaining_g / made)) : 0;
}

/** "6 ladles", from what is left and what one weighs. Null where nothing counts it. */
export function potHelpings(c: Cook, measures: Measure[]): string | null {
  const m = potMeasure(c, measures);
  return m ? pieceText(Math.floor(c.remaining_g / m.grams), m.noun) : null;
}

/**
 * The open pots as keys, each filled to what is left of it in the food's own
 * colour. Pressing one serves from it.
 */
export default function Pots(p: { pots: Cook[]; measures: Measure[]; onOpen: (c: Cook) => void }) {
  return (
    <div className="pots">
      {p.pots.map((c) => {
        const helpings = potHelpings(c, p.measures);
        return (
          <button key={c.id} type="button" className="pot" onClick={() => p.onOpen(c)}
            style={{ "--food": foodColour(c.name), "--level": `${Math.round(potLevel(c) * 100)}%` } as CSSProperties}
            aria-label={`Serve from ${c.name}, about ${Math.round(c.remaining_g)} grams left`}>
            <span className="pot__name">{c.name}</span>
            <span className="pot__left tnum">
              {Math.round(c.remaining_g).toLocaleString()} g{helpings && `, ${helpings}`}
            </span>
          </button>
        );
      })}
    </div>
  );
}
