import { useState } from "react";
import { thinCook } from "../api";
import type { Cook, Measure } from "../types";
import type { GlyphName } from "./Glyph";
import Info from "./Info";
import "../screens/Kitchen.css";

/**
 * A pot's keys, with adding water among them. Water loosens a pot gone stiff
 * in the fridge: the ladle then holds the same weight and less of the dish, so
 * every helping after it is valued thinner, and what was eaten before does not
 * move.
 */
export default function ThinPot(p: {
  cook: Cook;
  /** A ladle of the user's own, where they have one: water is often added by it. */
  ladle: Measure | null;
  onChange: (c: Cook) => void;
  onError: (e: string) => void;
  /** The pot's other keys. The `main` one stands first, and is lit until water is being added. */
  actions: readonly { label: string; glyph?: GlyphName; main?: boolean; onClick: () => void }[];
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
  const keys = (main: boolean) => p.actions.filter((a) => Boolean(a.main) === main).map((a) => (
    <button type="button" key={a.label} className={main && !open ? "key key--main" : "key"} onClick={a.onClick}>{a.label}</button>
  ));
  const amounts = [
    ...[50, 100, 200].map((n) => ({ label: String(n), ml: n })),
    ...(p.ladle ? [{ label: `1 ${p.ladle.noun}`, ml: Math.round(p.ladle.grams) }] : []),
  ];
  return (
    <div className="thin">
      {c.water_g > 0 && (
        <p className="note">
          {Math.round(c.water_g)} ml of water added so far, so a helping carries{" "}
          {Math.round(100 / c.thin)}% of what it did.{" "}
          <button type="button" className="key key--text" onClick={() => void stir(null)}>Take it all out</button>
        </p>
      )}
      <div className="thin__keys">
        {keys(true)}
        {c.remaining_g > 0 && (
          <button type="button" className="key" aria-expanded={open} onClick={() => setOpen((o) => !o)}>Add water</button>
        )}
        {keys(false)}
      </div>
      {open && (
        <form className="thin__form" onSubmit={(e) => { e.preventDefault(); if (g > 0) void stir(g); }}>
          <div className="thin__set">
            <span className="thin__ask">
              Water to add
              <Info title="Adding water" id={`water-${c.id}`}>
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
            </span>
            <input className="field tnum thin__ml" type="number" min="1" step="any" inputMode="decimal" autoFocus
              value={text} onChange={(e) => setText(e.target.value)} placeholder="0"
              aria-label="Water added, in millilitres" />
            <span className="thin__unit">ml</span>
          </div>
          <div className="keys" role="group" aria-label="Common amounts of water">
            {amounts.map((a) => (
              <button type="button" key={a.label} className="keys__k tnum" aria-pressed={text === String(a.ml)}
                onClick={() => setText(String(a.ml))}>{a.label}</button>
            ))}
          </div>
          <button type="submit" className="key key--main key--wide" disabled={!(g > 0)}>
            {g > 0 ? `Stir in ${g.toLocaleString()} ml` : "Stir in"}
          </button>
        </form>
      )}
    </div>
  );
}
