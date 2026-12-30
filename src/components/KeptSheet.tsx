import { useState } from "react";
import { finishKitchenFood, moveKitchenFood } from "../api";
import { FADE, faded, nameOf, placeOf, refOf, usedLine } from "../lib/kitchen";
import type { KitchenFood } from "../types";
import { PLACES } from "./AtHome";
import { Field } from "./Label";
import Sheet from "./Sheet";

/**
 * One thing at home: where it is, and that it is finished. Both optional;
 * the kitchen is right enough without either.
 */
export default function KeptSheet(p: { food: KitchenFood | null; today: string; onClose: () => void; onChanged: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const f = p.food;

  async function act(run: () => Promise<void>, close: boolean) {
    try {
      await run();
      setError(null);
      p.onChanged();
      if (close) p.onClose();
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <Sheet open={f !== null} onClose={p.onClose} title={f ? nameOf(f) : ""}>
      {f && (
        <div className="sheet__stack">
          <p className="note">
            {usedLine(f, p.today)}{faded(f, p.today) && `, over ${FADE[placeOf(f)]} days ago, so it is greyed back`}
          </p>
          <div className="fields">
            <Field label="Where it is" group tall>
              <div className="keys kept__places">
                {PLACES.map(([place, label]) => (
                  <button key={place} type="button" className="keys__k" aria-pressed={placeOf(f) === place}
                    onClick={() => act(() => moveKitchenFood(refOf(f), f.description, place), false)}>
                    {label}
                  </button>
                ))}
              </div>
            </Field>
          </div>
          {error && <p className="alert" role="alert">{error}</p>}
          <button type="button" className="key key--main key--wide"
            onClick={() => act(() => finishKitchenFood(refOf(f), f.description, p.today), true)}>
            Finished
          </button>
        </div>
      )}
    </Sheet>
  );
}
