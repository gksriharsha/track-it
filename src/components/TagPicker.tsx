import { useEffect, useState } from "react";
import { listCuisines } from "../api";
import type { Origin } from "../types";
import { CUISINE_SUGGESTIONS, ORIGINS } from "../types";
import { Field } from "./Label";
import "./Entry.css";

interface Props {
  origin: Origin | null;
  cuisine: string | null;
  onChange: (origin: Origin | null, cuisine: string | null) => void;
  /**
   * Where a pre-filled value came from, when it was not typed here — "from the
   * last time you logged this". Shown so a recalled answer reads as something
   * to confirm rather than something written on the user's behalf.
   */
  recalledNote?: string | null;
  /**
   * The origins worth offering, when a choice already made rules the rest out:
   * a restaurant dish was never made at home. All four when not given; none,
   * and the question is not asked, where what the thing is already answers it
   * — a barcode, a recipe, a pot.
   */
  origins?: Origin[];
}

/**
 * Where a dish came from, and what the user calls it.
 *
 * Two dimensions, neither ever inferred. Origin is a closed set — who cooked it
 * and where has few stable answers. Cuisine is free text, because a fixed list
 * forces a wrong answer on the dishes eaten most: gobi manchurian is neither
 * "Indian" nor "Chinese", pav bhaji is not either of them, and one "Indian" bar
 * covering four fifths of every period is a constant rather than a chart.
 *
 * Both can be left blank, and blank is a real answer meaning "not recorded" —
 * distinct from every value they could hold, the same way
 * `NutrientValue::Absent` is distinct from a zero. Nothing here fills one in,
 * and pressing an answer again takes it back: "not recorded" has to stay
 * reachable, or a mis-tap becomes permanent.
 */
export default function TagPicker(p: Props) {
  const [mine, setMine] = useState<string[]>([]);
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState("");

  useEffect(() => {
    listCuisines().then(setMine).catch(() => setMine([]));
  }, []);

  // The user's own vocabulary, once they have one. The starter suggestions are
  // only ever a cold-start affordance and are never written anywhere until
  // picked, so they cannot show up in the chart as a cuisine never eaten.
  const suggestions = mine.length >= 6 ? mine.slice(0, 8) : [...mine, ...CUISINE_SUGGESTIONS.filter((c) => !mine.some((m) => m.toLowerCase() === c.toLowerCase()))].slice(0, 8);
  // A cuisine already chosen that is not in the list still has to show as
  // chosen, or editing an old entry would look like it had no answer.
  const cuisines = p.cuisine && !suggestions.some((c) => c.toLowerCase() === p.cuisine!.toLowerCase())
    ? [...suggestions, p.cuisine] : suggestions;

  const pickCuisine = (c: string | null) => {
    setTyping(false);
    p.onChange(p.origin, c);
  };

  const asks = !p.origins || p.origins.length > 0;
  const originHint = p.origin === null ? "Can be left blank" : "Press it again to take it back";
  const cuisineHint = p.cuisine === null ? "Can be left blank" : "Press it again to take it back";

  return (
    <div>
      <div className="fields">
        {asks && (
          <Field label="Where it came from" hint={originHint} tall group>
            <div className="keys entry-tight">
              {ORIGINS.filter((o) => !p.origins || p.origins.includes(o.id)).map((o) => (
                <button key={o.id} type="button" className="keys__k" aria-pressed={p.origin === o.id}
                  onClick={() => p.onChange(p.origin === o.id ? null : o.id, o.id === "packaged" ? null : p.cuisine)}>
                  {o.label}
                </button>
              ))}
            </div>
          </Field>
        )}

        {/* A pack has no cuisine worth keeping: Coke Zero is not "American". */}
        {p.origin !== "packaged" && (
          <Field label="Cuisine" hint={asks && cuisineHint === originHint ? undefined : cuisineHint} tall group>
            <div className="keys keys--wrap">
              {cuisines.map((c) => {
                const on = p.cuisine?.toLowerCase() === c.toLowerCase();
                return (
                  <button key={c} type="button" className="keys__k" aria-pressed={on} onClick={() => pickCuisine(on ? null : c)}>
                    {c}
                  </button>
                );
              })}
              {typing ? (
                <input
                  className="field entry-cuisine"
                  autoFocus
                  value={draft}
                  placeholder="Type a cuisine"
                  aria-label="Another cuisine"
                  onChange={(e) => setDraft(e.target.value)}
                  onBlur={() => {
                    const v = draft.trim();
                    setDraft("");
                    setTyping(false);
                    // An empty box is someone changing their mind, not an answer.
                    // Committing `p.cuisine` back here would re-fire onChange with a
                    // value nothing had changed, and pressing a suggestion (which
                    // blurs this input first) would apply the typed text over the
                    // one they actually pressed.
                    if (v !== "") pickCuisine(v);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                    if (e.key === "Escape") {
                      // Answered here: the cuisine being typed is what Escape
                      // dismisses, not the screen it is typed on.
                      e.preventDefault();
                      setDraft("");
                      setTyping(false);
                    }
                  }}
                />
              ) : (
                <button type="button" className="keys__k" onClick={() => setTyping(true)}>Another…</button>
              )}
            </div>
          </Field>
        )}
      </div>
      {p.recalledNote && <p className="panel__note">{p.recalledNote}</p>}
    </div>
  );
}
