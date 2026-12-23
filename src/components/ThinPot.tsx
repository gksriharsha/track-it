import { useState } from "react";
import { thinCook } from "../api";
import type { Cook, Measure } from "../types";
import Glyph from "./Glyph";
import type { GlyphName } from "./Glyph";
import Info from "./Info";

/**
 * Water stirred into a pot gone stiff in the fridge. The ladle then holds the
 * same weight and less of the dish, so every helping after it is valued
 * thinner; what was eaten before does not move. `actions` are the other
 * things the pot offers, drawn as the sheet's tiles with this one beside them.
 */
export default function ThinPot(p: {
  cook: Cook;
  /** A ladle of the user's own, where they have one: water is often added by it. */
  ladle: Measure | null;
  onChange: (c: Cook) => void;
  onError: (e: string) => void;
  actions: readonly { label: string; glyph: GlyphName; onClick: () => void }[];
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const c = p.cook;
  const g = Number(text);
  async function stir(water: number | null) {
    try {
      p.onChange(await thinCook(c.id, water));
      setOpen(false);
      setText("");
    } catch (e) { p.onError(String(e)); }
  }
  return (
    <>
      {c.water_g > 0 && (
        <p className="amount__note">
          {Math.round(c.water_g)} ml of water added so far, so a helping carries{" "}
          {Math.round(100 / c.thin)}% of what it did.{" "}
          <button type="button" className="link" onClick={() => void stir(null)}>Take it all out</button>
        </p>
      )}
      <div className="esheet__acts">
        {p.actions.map((a) => (
          <button type="button" key={a.label} className="esheet__act" onClick={a.onClick}>
            <Glyph name={a.glyph} />{a.label}
          </button>
        ))}
        {c.remaining_g > 0 && (
          <button type="button" className="esheet__act" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            <Glyph name="drop" />Add water
          </button>
        )}
      </div>
      {open && (
        <form className="chips thin" onSubmit={(e) => { e.preventDefault(); if (g > 0) void stir(g); }}>
          <input className="field tnum thin__g" type="number" min="1" inputMode="decimal" autoFocus
            value={text} onChange={(e) => setText(e.target.value)} placeholder="100"
            aria-label="Water added, in millilitres" />
          <span className="thin__u">ml</span>
          {[50, 100, 200].map((n) => (
            <button type="button" key={n} className="chip" onClick={() => setText(String(n))}>{n}</button>
          ))}
          {p.ladle && (
            <button type="button" className="chip" onClick={() => setText(String(Math.round(p.ladle!.grams)))}>
              1 {p.ladle.noun}
            </button>
          )}
          <button type="submit" className="btn" disabled={!(g > 0)}>Stir in</button>
          <Info title="Adding water">
            <p>
              Batter stiffens in the fridge, and a little water loosens it. The ladle then holds
              the same weight and less batter, so each dosa from here on is counted as that much
              less of it.
            </p>
            <p>
              The water stays in the batter when it stiffens again, so there is nothing to undo.
              Next time you loosen it, add what you stir in and it adds up.
            </p>
            <p>What you ate before the water went in stays as it was logged.</p>
          </Info>
        </form>
      )}
    </>
  );
}
