import { useMemo, useState } from "react";
import { dayWord, getGoals } from "../api";
import type { GoalsView, NutrientTotal, RangeView, TagBreakdown } from "../types";
import { ORIGIN_LABEL } from "../types";
import { useHashSheetValue } from "../lib/hashSheet";
import { perDay, plural, read, worthALook } from "../lib/nutrient";
import { against, sharedCoverage } from "../lib/reference";
import Info from "./Info";
import { Panel } from "./Label";
import NutrientFoods from "./NutrientFoods";
import NutrientList from "./NutrientList";
import NutrientRow, { NutrientScale } from "./NutrientRow";
import "../screens/Trends.css";

/*
  What Trends and the calendar share: the periods to choose from, and the two
  readings of whichever is chosen.
*/

const SPANS = [7, 30, 90] as const;
export type Span = (typeof SPANS)[number];

/** The stretch last looked at, so coming back from the calendar returns to it. */
let last: Span = 30;
export const lastSpan = () => last;

/** Three stretches up to today, or the calendar, for any month or any dates. */
export function PeriodKeys({ on, onSpan, onCalendar }: {
  on: Span | "calendar";
  onSpan: (s: Span) => void;
  onCalendar: () => void;
}) {
  return (
    <div className="keys periods" role="group" aria-label="Period">
      {SPANS.map((s) => (
        <button key={s} type="button" className="keys__k" aria-pressed={on === s} onClick={() => { last = s; onSpan(s); }}>
          {s} days
        </button>
      ))}
      <button type="button" className="keys__k" aria-pressed={on === "calendar"} onClick={onCalendar}>Calendar</button>
    </div>
  );
}

/** Only the energy figure and the ranges. A failure leaves the averages with the references they carry. */
export const readGoals = (): Promise<GoalsView | null> => getGoals().catch(() => null);

/**
 * A period's nutrients, a day on average: what stands furthest from its
 * reference first, and all of them when asked. Only here is a limit said to
 * have been passed, because this is weeks and not a day.
 */
export function Averages({ data, goals }: { data: RangeView; goals: GoalsView | null }) {
  const [all, setAll] = useState(false);
  const foods = useHashSheetValue("nutrient");
  const days = data.days_logged;
  const averages = useMemo(() => data.totals.map((t) => perDay(t, days)), [data, days]);
  const worth = useMemo(() => worthALook(averages, 6), [averages]);
  const energy = goals?.energy_target ?? null;
  const ranges = goals?.macro_ranges ?? [];
  const shared = sharedCoverage(averages, (t) => read(t).state === "measured");
  const open = (t: NutrientTotal) => () => foods.show(String(t.id));

  return (
    <Panel title="A day on average" note={(
      <>
        The totals from {dayWord(data.from)} to {dayWord(data.to)}, divided by the {plural(days, "day")} with
        food logged and by no others.
        {shared !== null && ` Read over ${shared}% of that food by weight, except where a line says otherwise.`}
      </>
    )}>
      {all ? <NutrientList totals={averages} energy={energy} ranges={ranges} verdict onOpen={open} /> : (
        <div className="nuts">
          <h3 className="nuts__name">Furthest from their reference</h3>
          {worth.length === 0 && <p className="note daypart__note">No measured nutrient is past a limit, or under 60% of its reference.</p>}
          {worth.length > 0 && <NutrientScale />}
          {worth.map(({ t }) => (
            <NutrientRow key={t.id} t={t} against={against(t, energy)} range={ranges.find((r) => r.nutrient_id === t.id)}
              saidAbove={shared === null ? null : `${shared}% measured`} onOpen={open(t)} />
          ))}
        </div>
      )}
      <button type="button" className="key key--wide daypart__keys" aria-expanded={all} onClick={() => setAll((a) => !a)}>
        {all ? "Only the furthest" : `All ${averages.length} nutrients`}
      </button>
      <NutrientFoods t={averages.find((t) => String(t.id) === foods.value) ?? null}
        from={data.from} to={data.to} days={days} onClose={foods.hide} />
    </Panel>
  );
}

/** Where a period's dishes came from, and what kind they were, a square to a dish. */
export function Sources({ data, keyed = false }: { data: RangeView; keyed?: boolean }) {
  const dishes = data.origins.reduce((n, r) => n + r.entries, 0);
  if (dishes === 0) {
    return (
      <Panel title="Where your food came from">
        <p className="note">
          Nothing tagged in this period. Say where a dish came from as you log it, or on the day it was
          logged, and this becomes a picture of how much you cook.
        </p>
      </Panel>
    );
  }
  return (
    <Panel title="Where your food came from" figure={dishes.toLocaleString()} unit={dishes === 1 ? "dish" : "dishes"} action={(
      <Info title="How dishes are counted">
        <p>
          Counted by dish, over the {plural(dishes, "dish", "dishes")} logged in this period. Supplements are not dishes
          and are left out.
        </p>
        <p>“Not recorded” is shown rather than hidden: how much you have not said is part of the picture.</p>
      </Info>
    )}>
      <Tallies rows={data.origins} label={(k) => ORIGIN_LABEL[k as keyof typeof ORIGIN_LABEL] ?? k} keyed={keyed} />
      <Panel sub title="What kind of food" className="sources__kind"><Tallies rows={data.cuisines} /></Panel>
    </Panel>
  );
}

function Tallies({ rows, label, keyed = false }: { rows: TagBreakdown[]; label?: (key: string) => string; keyed?: boolean }) {
  const total = rows.reduce((n, r) => n + r.entries, 0);
  return (
    <div className="lines">
      {rows.map((r) => (
        <Tallied key={r.key ?? "none"} n={r.entries} figure={`${Math.round((r.entries / total) * 100)}%`}
          name={r.key === null ? "Not recorded" : label ? label(r.key) : r.label ?? r.key}
          sub={`${plural(r.entries, "dish", "dishes")} on ${plural(r.days, "day")}`}
          texture={keyed ? r.key ?? "none" : undefined} />
      ))}
    </div>
  );
}

/** Squares to a row. */
const ROW = 40;

/** A line, and under it a square for each of what it counts, so shares are compared by eye before they are read. */
export function Tallied(p: {
  name: string;
  sub: string;
  figure: string;
  n: number;
  colour?: string;
  /** The pattern the calendar draws this in, so the line is its key as well. */
  texture?: string;
}) {
  const d = Array.from({ length: p.n }, (_, i) => `M${i % ROW} ${Math.floor(i / ROW)}h.76v.76h-.76z`).join("");
  const rows = Math.ceil(p.n / ROW);
  return (
    <div className="tallied">
      <span className="tallied__words">
        {p.texture && <span className={`from from--${p.texture}`} aria-hidden />}
        <span>
          <span className="line__name">{p.name}</span>
          <span className="line__sub tnum">{p.sub}</span>
        </span>
        <span className="line__fig fig">{p.figure}</span>
      </span>
      <svg viewBox={`0 0 ${ROW} ${rows}`} aria-hidden><path d={d} fill={p.colour ?? "var(--ink-2)"} /></svg>
    </div>
  );
}
