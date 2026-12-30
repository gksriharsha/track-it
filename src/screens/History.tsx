import { useEffect, useMemo, useState } from "react";
import type { CSSProperties } from "react";
import { getRange, humanDate, shiftIso, todayIso } from "../api";
import { ACTIVITY_CHANGED, listActivityDays } from "../lib/activity";
import { FASTS, chosenFasts, fastsOn, saveChosenFasts } from "../lib/fasts";
import { useHashSheet } from "../lib/hashSheet";
import { plural } from "../lib/nutrient";
import type { DaySummary, GoalsView, RangeView } from "../types";
import { ORIGIN_LABEL } from "../types";
import Info from "../components/Info";
import { Field } from "../components/Label";
import { Averages, PeriodKeys, Sources, readGoals } from "../components/Period";
import Sheet from "../components/Sheet";
import "./Trends.css";

interface Props {
  onPickDate: (iso: string) => void;
  /** The spreadsheet importer. This is where past days are seen, so it is where they are added. */
  onImport: () => void;
  /** Trends, on the stretch just pressed. */
  onOpenTrends: () => void;
}

/** The ways a dish can come, in the order a day stacks them: the two ways of not cooking stand together. */
const ORIGINS = ["home", "ordered_in", "eaten_out", "packaged"] as const;

/**
 * Any month, a key to a day, each filled as high as the day's energy or divided
 * by where its dishes came from. Under it, the month read as a period, or any
 * dates at all.
 */
export default function History({ onPickDate, onImport, onOpenTrends }: Props) {
  const today = todayIso();
  const thisMonth = today.slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const [by, setBy] = useState<"energy" | "origin">("energy");
  const [monthData, setMonthData] = useState<RangeView | null>(null);
  const [activeDays, setActiveDays] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [goals, setGoals] = useState<GoalsView | null>(null);
  /** Dates of the person's own choosing, in place of the month. */
  const [own, setOwn] = useState<{ from: string; to: string } | null>(null);
  const [ownData, setOwnData] = useState<RangeView | null>(null);
  const fastSheet = useHashSheet("sheet", "fasts");
  const [fasts, setFasts] = useState(chosenFasts);

  useEffect(() => { let live = true; void readGoals().then((g) => { if (live) setGoals(g); }); return () => { live = false; }; }, []);

  // Read again when a session changes: one can be undone from the bar after coming here.
  useEffect(() => {
    let request = 0;
    const start = `${month}-01`;
    // This month is read as far as it has gone.
    const end = month === thisMonth ? today : lastDayOf(month);
    const load = async () => {
      const mine = ++request;
      try {
        const [m, active] = await Promise.all([getRange(start, end), listActivityDays(start, end)]);
        if (mine !== request) return;
        setMonthData(m);
        setActiveDays(new Set(active));
        setError(null);
      } catch (e) {
        if (mine === request) setError(String(e));
      }
    };
    setMonthData(null);
    setActiveDays(new Set());
    void load();
    window.addEventListener(ACTIVITY_CHANGED, load);
    return () => {
      request++;
      window.removeEventListener(ACTIVITY_CHANGED, load);
    };
  }, [month, thisMonth, today]);

  useEffect(() => {
    if (own === null) return;
    let live = true;
    getRange(own.from, own.to)
      .then((r) => { if (live) { setOwnData(r); setError(null); } })
      .catch((e) => { if (live) setError(String(e)); });
    return () => { live = false; };
  }, [own]);

  const days = useMemo(() => new Map((monthData?.days ?? []).map((d) => [d.date, d])), [monthData]);
  const most = Math.max(1, ...(monthData?.days ?? []).map((d) => d.kcal ?? 0));
  const data = own === null ? monthData : ownData;
  const noFood = [...days.values()].some(isNoFood);
  const month_ = monthName(month, thisMonth);

  function toggleFast(id: string) {
    const next = fasts.includes(id) ? fasts.filter((f) => f !== id) : [...fasts, id];
    saveChosenFasts(next);
    setFasts(next);
  }
  function setDate(end: "from" | "to", v: string) {
    if (own === null || !isIsoDate(v)) return;
    const next = { ...own, [end]: v };
    if (next.from <= next.to && next.to <= today) setOwn(next);
  }

  return (
    <div className="screen screen--wide trends">
      <div className="trends__when">
        <PeriodKeys on="calendar" onSpan={onOpenTrends} onCalendar={() => {}} />
      </div>
      {error && <p className="alert" role="alert">{error}</p>}

      <section className="trends__days">
        <div className="month">
          <button type="button" className="key key--icon" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Previous month">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden><path d="M15 5l-7 7 7 7" /></svg>
          </button>
          <h2 className="month__name">{month_}</h2>
          <button type="button" className="key key--icon" onClick={() => setMonth(shiftMonth(month, 1))} disabled={month >= thisMonth} aria-label="Next month">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden><path d="M9 5l7 7-7 7" /></svg>
          </button>
        </div>
        <div className="keys" role="group" aria-label="Show on the calendar">
          <button type="button" className="keys__k" aria-pressed={by === "energy"} onClick={() => setBy("energy")}>Energy</button>
          <button type="button" className="keys__k" aria-pressed={by === "origin"} onClick={() => setBy("origin")}>Where it came from</button>
        </div>
        <div className="monthkeys">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((w) => <span key={w} className="cal__wd">{w}</span>)}
          {monthGrid(month).map((iso, i) => (iso === null ? <span key={`pad-${i}`} /> : (
            <Day key={iso} iso={iso} today={today} day={days.get(iso) ?? null} by={by} most={most}
              active={activeDays.has(iso)} fasts={fastsOn(iso, fasts)} onPick={onPickDate} />
          )))}
        </div>
        <div className="cal__key">
          {by === "origin" && [...ORIGINS, "none" as const].map((o) => (
            <span key={o}><i className={`from from--${o}`} aria-hidden />{o === "none" ? "Not recorded" : ORIGIN_LABEL[o]}</span>
          ))}
          {activeDays.size > 0 && <span><i className="cal__act" aria-hidden />Activity</span>}
          {noFood && <span><i className="cal__none" aria-hidden />Water or supplements, no food</span>}
          {fasts.length > 0 && <span><i className="cal__fast" aria-hidden />Fasting day</span>}
          <button type="button" className="key key--text" onClick={fastSheet.show} aria-haspopup="dialog">Fasting days</button>
        </div>
      </section>

      <div className="trends__side">
        <div>
          <div className="keys" role="group" aria-label="Which dates to read">
            <button type="button" className="keys__k" aria-pressed={own === null} onClick={() => setOwn(null)}>{month_}</button>
            <button type="button" className="keys__k" aria-pressed={own !== null}
              onClick={() => setOwn((o) => o ?? { from: shiftIso(today, -29), to: today })}>Other dates</button>
          </div>
          {own !== null && (
            <div className="fields">
              <Field label="From"><input className="field" type="date" value={own.from} max={own.to} onChange={(e) => setDate("from", e.target.value)} /></Field>
              <Field label="To"><input className="field" type="date" value={own.to} min={own.from} max={today} onChange={(e) => setDate("to", e.target.value)} /></Field>
            </div>
          )}
          {data && data.days_logged > 0 && <p className="muted small daypart__note">{covers(data, own === null ? activeDays.size : 0)}</p>}
        </div>
        {data === null && !error && <div aria-busy="true"><div className="skel" /><div className="skel" /></div>}
        {data !== null && (data.days_logged === 0 ? (
          <div className="empty">
            <h3>No food logged {own === null ? `in ${month_}` : "in these dates"}</h3>
            <p>Averages need at least one day with food.</p>
          </div>
        ) : (
          <>
            <Averages data={data} goals={goals} />
            <Sources data={data} keyed={by === "origin"} />
          </>
        ))}
        <button type="button" className="key key--sm trends__import" onClick={onImport}>Import a log kept elsewhere</button>
      </div>

      <Sheet open={fastSheet.open} onClose={fastSheet.hide} title="Fasting days">
        <div className="sheet__stack">
          <p className="note">
            Mark the days you keep on the calendar and on the day itself.{" "}
            <Info title="How the days are worked out">
              <p>
                Lunar days are worked out from the moon at 6 in the morning on this device's clock,
                and Ramadan from the Umm al-Qura calendar. An almanac for your town, or a moon
                sighting, can put one a day either side.
              </p>
            </Info>
          </p>
          <div className="keys keys--wrap">
            {FASTS.map((f) => (
              <button key={f.id} type="button" className="keys__k" aria-pressed={fasts.includes(f.id)} onClick={() => toggleFast(f.id)}>{f.name}</button>
            ))}
          </div>
        </div>
      </Sheet>
    </div>
  );
}

/** A day that held only water or a tablet. It is not a day of almost no food, and is never drawn as one. */
const isNoFood = (d: DaySummary) => d.food_items === 0 && (d.supplement_items > 0 || d.water_items > 0);

/** One day as a key. With nothing logged it is empty, never a zero. */
function Day(p: {
  iso: string;
  today: string;
  day: DaySummary | null;
  by: "energy" | "origin";
  /** The month's highest day, which fills its key. */
  most: number;
  active: boolean;
  /** The fasts the person keeps that fall on this day, by name. */
  fasts: string[];
  onPick: (iso: string) => void;
}) {
  const { iso, day, by } = p;
  const food = day !== null && day.food_items > 0;
  const none = day !== null && isNoFood(day);
  const said: string[] = [];
  if (day && none) said.push(noFoodWords(day));
  else if (day) {
    said.push(plural(day.items, "item"), by === "energy" ? (day.kcal === null ? "energy unmeasured" : `${Math.round(day.kcal)} kcal`) : mixWords(day));
  }
  if (p.active) said.push("activity logged");
  if (said.length === 0) said.push("nothing logged");

  return (
    <button type="button" className="cal__day" onClick={() => p.onPick(iso)} disabled={iso > p.today}
      aria-current={iso === p.today ? "date" : undefined} aria-label={[humanDate(iso), ...said, ...p.fasts].join(", ")}>
      {food && by === "energy" && day.kcal !== null && <span className="cal__fill" style={{ "--h": `${(day.kcal / p.most) * 100}%` } as CSSProperties} />}
      {food && by === "origin" && (
        <span className="cal__mix">
          {[...ORIGINS.map((k) => ({ k: k as string, n: day.origins.find((o) => o.key === k)?.entries ?? 0 })), { k: "none", n: day.untagged_origin }]
            .filter((x) => x.n > 0).map((x) => <i key={x.k} className={`from from--${x.k}`} style={{ flexGrow: x.n }} />)}
        </span>
      )}
      {p.active && <span className="cal__act" />}
      {p.fasts.length > 0 && <span className="cal__fast" />}
      {none && <span className="cal__none" />}
      <span className="cal__n fig">{Number(iso.slice(8))}</span>
      {food && by === "energy" && <span className="cal__k tnum">{day.kcal === null ? "—" : Math.round(day.kcal).toLocaleString()}</span>}
    </button>
  );
}

function noFoodWords(d: DaySummary): string {
  return `${[d.supplement_items > 0 && "a supplement", d.water_items > 0 && "water"].filter(Boolean).join(" and ")}, no food`;
}

function mixWords(d: DaySummary): string {
  const bits = d.origins.map((o) => `${o.entries} ${ORIGIN_LABEL[o.key as keyof typeof ORIGIN_LABEL] ?? o.key}`);
  if (d.untagged_origin > 0) bits.push(`${d.untagged_origin} not recorded`);
  return bits.join(", ");
}

/** "26 days of food, 3 with a supplement, 20 with water, 12 with activity." */
function covers(r: RangeView, active: number): string {
  return `${[
    `${plural(r.days_logged, "day")} of food`,
    r.days_with_supplements > 0 && `${r.days_with_supplements} with a supplement`,
    r.days_with_water > 0 && `${r.days_with_water} with water`,
    active > 0 && `${active} with activity`,
  ].filter(Boolean).join(", ")}.`;
}

/* ── dates, in the device's own calendar and never in UTC ──────────────── */

function lastDayOf(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`;
}

function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(y, m - 1 + by, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function isIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

/** "December", with the year when it is not this one. */
function monthName(month: string, now: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: "long", ...(month.slice(0, 4) === now.slice(0, 4) ? {} : { year: "numeric" }) });
}

/** Weeks start on Monday, with blanks before the first so the columns line up. */
function monthGrid(month: string): (string | null)[] {
  const [y, m] = month.split("-").map(Number);
  const lead = (new Date(y, m - 1, 1).getDay() + 6) % 7;
  return [
    ...Array<null>(lead).fill(null),
    ...Array.from({ length: new Date(y, m, 0).getDate() }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`),
  ];
}
