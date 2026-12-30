import { useEffect, useState } from "react";
import { humanDate, nutrientFoods, shiftIso, todayIso } from "../api";
import type { DayView, FoodShare, NutrientTotal } from "../types";
import { useHashSheetValue } from "../lib/hashSheet";
import { inTauri } from "../lib/bridge";
import { foodColour, foodColours } from "../lib/foodColour";
import { displayName } from "../lib/foodForms";
import { fmtAmount } from "../lib/nutrient";
import { Line, Panel } from "./Label";
import Sheet from "./Sheet";
import Tape from "./Tape";

/** A day's nutrients open on where they came from, the same sheet from every list of them. */
export function useDaySources(day: DayView | null) {
  const foods = useHashSheetValue("nutrient");
  return {
    open: (t: NutrientTotal) => () => foods.show(String(t.id)),
    sheet: day && <NutrientFoods t={day.totals.find((t) => String(t.id) === foods.value) ?? null}
      from={day.logged_on} to={day.logged_on} days={1} onClose={foods.hide} />,
  };
}

/** How far back "what you eat" reaches for the helpings list. */
const EATEN_DAYS = 90;
/** Foods drawn one by one; the rest are one length together. */
const NAMED = 8;

/**
 * Where one nutrient came from, as a tape of the foods that carried it, and,
 * where there is a figure to reach, which of the foods you already eat hold
 * most of it in a helping. Both are read from your own entries: nothing here
 * suggests a food you have not logged.
 */
export default function NutrientFoods(p: {
  t: NutrientTotal | null;
  from: string;
  to: string;
  /** The logged days the period's figures are averaged over, as the line that opened this is. */
  days: number;
  onClose: () => void;
}) {
  const id = p.t?.id ?? null;
  const [period, setPeriod] = useState<FoodShare[] | null>(null);
  const [eaten, setEaten] = useState<FoodShare[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (id === null) return;
    let live = true;
    setPeriod(null); setEaten(null); setError(null);
    const today = todayIso();
    Promise.all([nutrientFoods(id, p.from, p.to), nutrientFoods(id, shiftIso(today, -(EATEN_DAYS - 1)), today)])
      .then(([a, b]) => { if (live) { setPeriod(a); setEaten(b); } })
      .catch((e) => { if (live) setError(String(e)); });
    return () => { live = false; };
  }, [id, p.from, p.to]);

  const t = p.t;
  const single = p.from === p.to;
  const days = Math.max(1, p.days);
  const all = period ?? [];
  const sum = all.reduce((n, f) => n + f.amount, 0);
  const share = (n: number) => `${sum > 0 ? Math.round((n / sum) * 100) : 0}%`;
  const named = all.slice(0, NAMED);
  const colours = foodColours(named.map(displayName));
  const rest = all.slice(NAMED);
  const others = rest.reduce((n, f) => n + f.amount, 0);
  // A limit is not something to find more of.
  const helpings = t && !t.is_limit
    ? (eaten ?? []).filter((f) => f.source_kind !== "supplement").sort((a, b) => b.amount / b.times - a.amount / a.times).slice(0, 5)
    : [];
  const most = helpings.length > 0 ? helpings[0].amount / helpings[0].times : 1;

  return (
    <Sheet open={t !== null} onClose={p.onClose} title={t ? `Where ${t.name.toLowerCase()} came from` : ""}>
      {t && (
        <div className="sheet__stack">
          {import.meta.env.DEV && !inTauri() && (
            <p className="note">Browser demo with sample sources. Only selected nutrients have per-entry data.</p>
          )}
          {error && <p className="alert" role="alert">{error}</p>}
          {period === null && !error && <div className="skel" />}
          {period !== null && all.length === 0 && (
            <p className="note">
              No measured contribution {single ? `for ${humanDate(p.from)}` : `between ${humanDate(p.from)} and ${humanDate(p.to)}`}.
            </p>
          )}
          {all.length > 0 && (
            <Panel title={single ? humanDate(p.from) : `A day on average, ${humanDate(p.from)} – ${humanDate(p.to)}`}>
              <Tape items={[
                ...named.map((f, i) => ({ id: keyOf(f), colour: colours[i], value: f.amount / days })),
                ...(others > 0 ? [{ id: "rest", colour: "var(--rule)", value: others / days }] : []),
              ]}>
                {named.map((f) => (
                  <div key={keyOf(f)} className="line" data-tape={keyOf(f)}>
                    <span>
                      <span className="line__name">{displayName(f)}</span>
                      <span className="line__sub tnum">
                        {[f.source_kind === "supplement" && "supplement", f.times === 1 ? "once" : `${f.times} times`, share(f.amount)]
                          .filter(Boolean).join(", ")}
                      </span>
                    </span>
                    <span className="line__fig fig">{fmtAmount(f.amount / days, t.magnitude)}</span>
                  </div>
                ))}
                {others > 0 && (
                  <div className="line" data-tape="rest">
                    <span>
                      <span className="line__name">{rest.length === 1 ? "One more food" : `${rest.length} more foods`}</span>
                      <span className="line__sub tnum">{share(others)}</span>
                    </span>
                    <span className="line__fig fig">{fmtAmount(others / days, t.magnitude)}</span>
                  </div>
                )}
              </Tape>
            </Panel>
          )}
          {helpings.length > 0 && (
            <Panel title="Most in a helping, of what you eat"
              note={`What a helping of each came to on average over the last ${EATEN_DAYS} days, counting only what had a figure.`}>
              <div className="lines">
                {helpings.map((f) => {
                  const each = f.amount / f.times;
                  return (
                    <Line key={keyOf(f)} name={displayName(f)} figure={fmtAmount(each, t.magnitude)}
                      sub={<span className="amountbar" aria-hidden><i style={{ width: `${(each / most) * 100}%`, background: foodColour(displayName(f)) }} /></span>} />
                  );
                })}
              </div>
            </Panel>
          )}
        </div>
      )}
    </Sheet>
  );
}

const keyOf = (f: FoodShare): string => `${f.source_kind}:${f.description}`;
