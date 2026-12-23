import type { Cook, Measure } from "../types";
import { ANY_FOOD } from "../api";
import { foodColour } from "../lib/foodColour";
import { pieceText } from "../lib/pieces";

/** What a pot is counted by: its own first measure, else a ladle, else nothing. */
export function potMeasure(c: Cook, measures: Measure[]): Measure | null {
  const key = c.recipe_id ? `recipe:${c.recipe_id}` : `cook:${c.id}`;
  return measures.find((m) => m.food === key) ?? measures.find((m) => m.food === ANY_FOOD) ?? null;
}

/**
 * The pots in the fridge, each a lidded jar on a shelf: filled to what is
 * left of it in the food's own colour, its name on a strip of tape. A pot
 * with water stirred in stands that much fuller, and paler, and says how much:
 * an amount, since the batter stiffens again and the water is still in it.
 * A tap serves from it.
 */
export default function Jars(p: { pots: Cook[]; measures: Measure[]; onOpen: (c: Cook) => void }) {
  return (
    <div className="jars">
      {p.pots.map((c) => {
        const made = (c.weighed_yield_g ?? c.expected_yield_g) + c.water_g;
        const level = made > 0 ? Math.min(1, c.remaining_g / made) : 0;
        const m = potMeasure(c, p.measures);
        return (
          <button key={c.id} className={`jar${c.water_g > 0 ? " is-thin" : ""}`} onClick={() => p.onOpen(c)}
            aria-label={`${c.name}, about ${Math.round(c.remaining_g)} grams left${c.water_g > 0 ? `, with ${Math.round(c.water_g)} millilitres of water added` : ""}`}>
            <span className="jar__lid" aria-hidden />
            <span className="jar__glass" aria-hidden>
              <span className="jar__fill" style={{ height: `${Math.round(level * 100)}%`, background: foodColour(c.name) }} />
              <span className="jar__tape">{c.name}</span>
            </span>
            <span className="jar__left tnum">{Math.round(c.remaining_g).toLocaleString()} g</span>
            {m && <span className="jar__by">{pieceText(1, m.noun)}</span>}
            {c.water_g > 0 && <span className="jar__water tnum">+{Math.round(c.water_g)} ml water</span>}
          </button>
        );
      })}
    </div>
  );
}
