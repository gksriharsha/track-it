import { useEffect, useState } from "react";
import { humanDate, nutrientFoods, shiftIso, todayIso } from "../api";
import type { FoodShare, NutrientTotal } from "../types";
import { displayName } from "../lib/foodForms";
import { fmtAmount } from "../lib/nutrient";
import Sheet from "./Sheet";

/** How far back "what you eat" reaches for the helpings list. */
const EATEN_DAYS = 90;

/**
 * Where one nutrient came from over the period Days is showing, and, for one
 * there is a figure to reach, which of the foods you already eat carry most of
 * it in a helping. Both are read from your own entries: nothing here suggests
 * a food you have not logged.
 */
export default function NutrientFoods(p: {
  t: NutrientTotal | null;
  from: string;
  to: string;
  /** The logged days the period's figures are averaged over, as the row that opened this is. */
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
  const sum = (period ?? []).reduce((n, f) => n + f.amount, 0);
  // A limit is not something to find more of.
  const helpings = t && !t.is_limit
    ? [...(eaten ?? [])].sort((a, b) => b.amount / b.times - a.amount / a.times).slice(0, 5)
    : [];

  return (
    <Sheet open={t !== null} onClose={p.onClose} title={t ? `Where ${t.name.toLowerCase()} came from` : ""}>
      {t && (
        <div className="daysheet">
          {error && <p className="alert" role="alert">{error}</p>}
          {period === null && !error && <div className="skel skel--row" />}
          {period !== null && period.length === 0 && (
            <p className="daysheet__note">
              Nothing logged between {humanDate(p.from)} and {humanDate(p.to)} had a figure for it.
            </p>
          )}
          {period !== null && period.length > 0 && (
            <div className="group">
              <div className="group__name">A day, {humanDate(p.from)} – {humanDate(p.to)}</div>
              <div className="rows">
                {period.slice(0, 8).map((f) => (
                  <div className="row nrow" key={f.description}>
                    <span className="row__main">
                      <span className="row__title">{displayName(f)}</span>
                      <span className="row__sub tnum">
                        {f.times === 1 ? "once" : `${f.times} times`}
                      </span>
                    </span>
                    <span className="nval">
                      <span className="nval__amt tnum">{fmtAmount(f.amount / Math.max(1, p.days), t.magnitude)}</span>
                      <span className="nval__ref tnum">{Math.round((f.amount / sum) * 100)}%</span>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {helpings.length > 0 && (
            <div className="group">
              <div className="group__name">Most in a helping, of what you eat</div>
              <div className="rows">
                {helpings.map((f) => (
                  <div className="row nrow" key={f.description}>
                    <span className="row__main">
                      <span className="row__title">{displayName(f)}</span>
                    </span>
                    <span className="nval">
                      <span className="nval__amt tnum">{fmtAmount(f.amount / f.times, t.magnitude)}</span>
                    </span>
                  </div>
                ))}
              </div>
              <p className="daysheet__note">
                What a helping of each came to on average over the last {EATEN_DAYS} days, counting
                only what had a figure.
              </p>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}
