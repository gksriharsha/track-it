import { useEffect, useMemo, useRef, useState } from "react";
import { putAway, searchFoods } from "../api";
import { foodColour } from "../lib/foodColour";
import { displayName } from "../lib/foodForms";
import { guess, nameOf, placeOf, refOf, usual } from "../lib/kitchen";
import { keyOf } from "../lib/useKitchen";
import type { FoodHit, FoodRef, KitchenFood, Place } from "../types";
import { PLACES } from "./AtHome";
import { Panel } from "./Label";
import Sheet from "./Sheet";

/** Moves a copy of `from` into `to` and gives `to` a nudge. Nothing with Reduce Motion on. */
function fly(from: HTMLElement, to: HTMLElement | undefined) {
  if (!to || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const a = from.getBoundingClientRect();
  const b = to.getBoundingClientRect();
  const ghost = from.cloneNode(true) as HTMLElement;
  Object.assign(ghost.style, { position: "fixed", left: `${a.left}px`, top: `${a.top}px`, width: `${a.width}px`, height: `${a.height}px`, margin: "0", zIndex: "1000", pointerEvents: "none" });
  document.body.appendChild(ghost);
  const dx = b.left + b.width / 2 - (a.left + a.width / 2);
  const dy = b.top + b.height / 2 - (a.top + a.height / 2);
  ghost
    .animate([{ transform: "none", opacity: 1 }, { transform: `translate(${dx}px, ${dy}px)`, opacity: 0.2 }], { duration: 520, easing: "cubic-bezier(.4,0,.2,1)" })
    .finished.finally(() => ghost.remove());
  to.animate([{ transform: "none" }, { transform: "scale(1.25)" }, { transform: "none" }], { duration: 280, delay: 460 });
}

/**
 * Putting a shop away: one press a thing. What has been at home before stands
 * as keys under the place each goes back to, finished or greyed-back things
 * first, and the place counts up as they go in. Anything new is found with the
 * search. All of it is optional; cooking with something puts it at home anyway.
 */
export default function Unpack(p: {
  open: boolean;
  onClose: () => void;
  foods: KitchenFood[];
  today: string;
  counts: Record<Place, number> | null;
  onChanged: () => void;
}) {
  // Taken when the sheet opens, so keys do not move under a finger as the
  // kitchen is read again after each one.
  const loaded = p.foods.length > 0;
  const before = useMemo(() => (p.open ? usual(p.foods, p.today) : []), [p.open, loaded]);
  const [done, setDone] = useState<Record<string, Place>>({});
  const [query, setQuery] = useState("");
  /** What the search found, or null before it has answered. */
  const [hits, setHits] = useState<FoodHit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const targets = useRef<Partial<Record<Place, HTMLElement | null>>>({});

  useEffect(() => {
    if (!p.open) { setDone({}); setQuery(""); setHits(null); setError(null); }
  }, [p.open]);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setHits(null); return; }
    let live = true;
    const t = setTimeout(() => searchFoods(q, 8).then(
      (h) => { if (live) { setHits(h); setError(null); } },
      (e) => { if (live) { setHits(null); setError(String(e)); } },
    ), 200);
    return () => { live = false; clearTimeout(t); };
  }, [query]);

  async function put(food: FoodRef, description: string, place: Place, from: HTMLElement) {
    const key = keyOf(food);
    if (done[key]) return;
    try {
      await putAway(food, description, place, p.today);
      setDone((d) => ({ ...d, [key]: place }));
      setError(null);
      fly(from, targets.current[place] ?? undefined);
      p.onChanged();
    } catch (e) {
      setError(String(e));
    }
  }

  const thing = (food: FoodRef, name: string, description: string, place: Place, said: string | null) => {
    const key = keyOf(food);
    return (
      <button key={key} type="button" className="keys__k unpack__thing" aria-pressed={Boolean(done[key])}
        onClick={(e) => put(food, description, place, e.currentTarget.querySelector<HTMLElement>(".unpack__swatch")!)}>
        <i className="unpack__swatch" style={{ background: foodColour(name) }} aria-hidden />
        <span>{name}{said && <small className="unpack__said">{said}</small>}</span>
      </button>
    );
  };

  return (
    <Sheet open={p.open} onClose={p.onClose} title="Put away" size="full" head={
      <label>
        <span className="vh">Something else</span>
        <input className="field" type="search" placeholder="Search for something else" value={query}
          onChange={(e) => setQuery(e.target.value)} />
      </label>
    }>
      <div className="sheet__stack unpack">
        {error && <p className="alert" role="alert">{error}</p>}

        {hits?.length === 0 && <p className="note" role="status">No food found for “{query.trim()}”.</p>}
        {hits && hits.length > 0 && (
          <div className="keys keys--wrap unpack__hits">
            {hits.map((h) => {
              const food = { fdc_id: h.fdc_id, custom_food_id: h.custom_food_id };
              const name = displayName(h);
              const key = keyOf(food);
              // Somewhere it was moved to wins over the guess.
              const known = p.foods.find((f) => keyOf(f) === key);
              const place = known ? placeOf(known) : guess(name).place;
              return thing(food, name, h.description, place, `${done[key] ? "In" : "Goes in"} the ${place}`);
            })}
          </div>
        )}

        {PLACES.map(([place, label]) => {
          const here = before.filter((f) => placeOf(f) === place);
          return (
            <Panel key={place} title={label}
              figure={p.counts && <span className="unpack__n" ref={(el) => { targets.current[place] = el; }}>{p.counts[place]}</span>}>
              {here.length > 0 && (
                <div className="keys keys--wrap unpack__usual" role="group" aria-label={`Usually in the ${place}`}>
                  {here.map((f) => thing(refOf(f), nameOf(f), f.description, place, null))}
                </div>
              )}
            </Panel>
          );
        })}
      </div>
    </Sheet>
  );
}
