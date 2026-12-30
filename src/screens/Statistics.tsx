import { useEffect, useMemo, useState } from "react";
import { getRange, shiftIso, todayIso } from "../api";
import type { DaySummary, GoalsView, RangeView } from "../types";
import { perDay, plural } from "../lib/nutrient";
import { against } from "../lib/reference";
import { ENOUGH_FOR_SPREAD, summarise } from "../lib/spread";
import ActivityTrends from "../components/ActivityTrends";
import { Averages, PeriodKeys, Sources, lastSpan, readGoals } from "../components/Period";
import type { Span } from "../components/Period";
import PeriodChart from "../components/PeriodChart";
import "./Trends.css";

interface Props {
  onOpenCalendar: () => void;
  /** A day read off the chart, opened on Today. */
  onPickDate: (iso: string) => void;
  onImport: () => void;
  /** About you, from the activity section's comparison with its level. */
  onOpenProfile: () => void;
  onAddFood: () => void;
}

const ENERGY = 1008;

/** What a day of the period can be measured by. A day without a figure is left out, never read as none. */
const MEASURES: {
  id: string;
  name: string;
  /** Its name with room for it. */
  full: string;
  unit: string;
  colour: string;
  of: (d: DaySummary) => number | null;
  figure: (n: number) => string;
}[] = [
  {
    id: "kcal", name: "Energy", full: "Energy", unit: "kcal", colour: "var(--ink-2)",
    of: (d) => (d.food_items > 0 ? d.kcal : null), figure: (n) => Math.round(n).toLocaleString(),
  },
  {
    id: "grams", name: "Weight", full: "Food by weight", unit: "g", colour: "var(--ink-2)",
    of: (d) => (d.food_items > 0 && d.grams > 0 ? d.grams : null), figure: (n) => Math.round(n).toLocaleString(),
  },
  // Water has no meal, and is kept on days with no food. A day with none logged does not establish a zero.
  { id: "water", name: "Water", full: "Water drunk", unit: "L", colour: "var(--water)", of: (d) => d.water_ml || null, figure: (n) => (n / 1000).toFixed(1) },
];

/**
 * How the weeks have gone.
 *
 * One day says almost nothing: intake is noisy, and the figure to trust is
 * where the middle of the noise sits and how wide it is. So this leads with a
 * middle day and the days themselves, and nothing here is a score. No streak,
 * no run of days, no badge.
 */
export default function Statistics(p: Props) {
  const [span, setSpan] = useState<Span>(lastSpan);
  const [by, setBy] = useState(MEASURES[0].id);
  const [data, setData] = useState<{ span: Span; view: RangeView } | null>(null);
  const [goals, setGoals] = useState<GoalsView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { let live = true; void readGoals().then((g) => { if (live) setGoals(g); }); return () => { live = false; }; }, []);
  useEffect(() => {
    let live = true;
    const to = todayIso();
    getRange(shiftIso(to, 1 - span), to)
      .then((view) => { if (live) { setData({ span, view }); setError(null); } })
      // Not left standing: it is the last period's, under the key of the one just chosen.
      .catch((e) => { if (live) { setData(null); setError(String(e)); } });
    return () => { live = false; };
  }, [span]);

  const view = data?.view ?? null;
  const read = useMemo(() => MEASURES.map((m) => {
    const days = (view?.days ?? []).flatMap((d) => { const value = m.of(d); return value === null ? [] : [{ iso: d.date, value }]; });
    return { ...m, days, spread: summarise(days.map((d) => d.value)) };
  }), [view]);
  const m = read.find((x) => x.id === by) ?? read[0];
  const logged = view?.days_logged ?? 0;
  const energy = view?.totals.find((t) => t.id === ENERGY);
  // The person's own figure, as Today reads a day against, where the period's totals carry only the Daily Value.
  const reference = m.id === "kcal" && energy && logged > 0 ? against(perDay(energy, logged), goals?.energy_target ?? null) : null;
  const anything = read.some((x) => x.days.length > 0);

  return (
    <div className="screen screen--wide trends">
      <div className="trends__when">
        <PeriodKeys on={span} onSpan={setSpan} onCalendar={p.onOpenCalendar} />
        {data && <p className="muted small">Food logged on {logged} of the last {data.span} days.</p>}
      </div>
      {error && <p className="alert" role="alert">{error}</p>}
      {view === null && !error && <div aria-busy="true">{[70, 90, 90, 40].map((w, i) => <div key={i} className="skel" style={{ width: `${w}%` }} />)}</div>}

      {data && !anything && (
        <div className="empty">
          <h3>No food logged in this period</h3>
          <p>
            Log a few days and this fills in: how much you usually eat, how much that varies from day to
            day, and where your food has been coming from.
          </p>
          <button type="button" className="key key--main" onClick={p.onAddFood}>Add food</button>
        </div>
      )}

      {data && anything && (
        <section className="trends__days">
          <div className="lens" role="group" aria-label="Measure the days by">
            {read.map((x) => (
              <button key={x.id} type="button" className="lens__k" aria-pressed={x.id === by} onClick={() => setBy(x.id)}>
                <span className="lens__name">{x.id === by ? x.full : x.name}</span>
                <span className="lens__fig fig">
                  {x.spread ? <>{x.figure(x.spread.median)}<small>{x.unit}</small></> : x.days.length === 0 ? "—" : ""}
                </span>
              </button>
            ))}
          </div>
          <p className="trends__said">
            {m.spread ? (
              <>
                On a middle day. Half your days were between <b className="tnum">{m.figure(m.spread.q1)}</b> and{" "}
                <b className="tnum">{m.figure(m.spread.q3)} {m.unit}</b>.
                {reference && <> The solid line is <b className="tnum">{reference.said}</b>.</>}
              </>
            ) : m.days.length === 0 ? `None logged in these ${data.span} days.`
              : `${plural(m.days.length, "day")} measured this. ${ENOUGH_FOR_SPREAD} would be enough to show how much it varies.`}
          </p>
          {m.days.length > 0 && (
            <PeriodChart key={m.id} name={m.full} from={data.view.from} span={data.span} days={m.days} colour={m.colour}
              reference={reference} figure={m.figure} unit={m.unit} onOpen={p.onPickDate} />
          )}
        </section>
      )}

      {view && logged > 0 && (
        <div className="trends__side">
          <Averages data={view} goals={goals} />
          <Sources data={view} />
        </div>
      )}

      {/* Not behind the food: a period with none logged can still have walks in it (D26). */}
      {view && (
        <div className="trends__did">
          <ActivityTrends from={view.from} to={view.to} onOpenProfile={p.onOpenProfile} />
          <button type="button" className="key key--sm" onClick={p.onImport}>Import a log kept elsewhere</button>
        </div>
      )}
    </div>
  );
}
