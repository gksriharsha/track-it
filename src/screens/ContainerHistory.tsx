import { useCallback, useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { deleteContainerEvent, getContainer, tasteFactors, todayIso } from "../api";
import Info from "../components/Info";
import { Panel } from "../components/Label";
import ReadingSheet from "../components/ReadingSheet";
import ScreenHead from "../components/ScreenHead";
import { foodColour } from "../lib/foodColour";
import { useHashSheet } from "../lib/hashSheet";
import { ago, amount, figure, howRead, shortDate, used } from "../lib/pantry";
import { niceStep } from "../lib/scale";
import type { Container, ContainerEvent, ContainerStretch, FoodTasteFactor } from "../types";
import "./Pantry.css";

interface Props {
  id: string;
  onBack?: () => void;
  onEdit: (id: string) => void;
}

/** Records listed before "Show all" is pressed. */
const SHOWN = 10;

/**
 * One container: what it holds against the date, and under that every record
 * of it, each with its own dates drawn on the chart's axis. A record carries
 * what the stretch it closed used, or why that is not counted.
 *
 * "Record a reading" opens the same sheet the pantry's key does, held in the
 * hash the same way, as `reading=<this container's id>`, so the Android back
 * gesture closes the sheet rather than leaving the container's page.
 */
export default function ContainerHistory(p: Props) {
  const [c, setC] = useState<Container | null>(null);
  const [factor, setFactor] = useState<FoodTasteFactor | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reading = useHashSheet("reading", p.id);
  const [all, setAll] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [got, factors] = await Promise.all([getContainer(p.id), tasteFactors()]);
      setC(got);
      setFactor(
        factors.find((f) => f.food.fdc_id === got.food.fdc_id && f.food.custom_food_id === got.food.custom_food_id) ?? null,
      );
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, [p.id]);

  useEffect(() => { load(); }, [load]);

  async function remove(e: ContainerEvent) {
    try {
      await deleteContainerEvent(e.id);
      setConfirming(null);
      setOpened(null);
      await load();
    } catch (err) {
      setError(String(err));
    }
  }

  if (!c) {
    return (
      <div className="screen">
        <ScreenHead title="Container" onBack={p.onBack} />
        {error ? <p className="alert" role="alert">{error}</p> : <div className="skel" />}
      </div>
    );
  }

  // The container's own figure, over its counted stretches only: said in ml
  // for a container read by its marks when every one of them can say it. No
  // rate over less than a day: two readings minutes apart close a real
  // stretch, and dividing it by a sliver of a day describes nothing.
  const counted = c.stretches.filter((s) => s.status === "counted");
  const days = counted.reduce((a, s) => a + (s.days ?? 0), 0);
  const unit = c.read_by === "marks" && counted.every((s) => s.used_ml !== null) ? "ml" : "g";
  const total = counted.reduce((a, s) => a + ((unit === "ml" ? s.used_ml : s.used_g) ?? 0), 0);
  const perDay = days >= 1 ? total / days : null;
  const f = factor && factor.factor.stretches > 0 && factor.typical_written_g !== null ? factor : null;

  const levels = levelsOf(c);
  const now = levels.steps[levels.steps.length - 1];
  const x = dateAxis(c.events);
  const pours = c.events.filter((e) => e.kind === "poured_in").map((e) => x(e.happened_on));
  const records = recordsOf(c).reverse();
  const open = c.stretches.find((s) => s.status === "open");
  const listed = all ? records : records.slice(0, SHOWN);

  return (
    <div className="screen" style={{ "--food": foodColour(c.description) } as CSSProperties}>
      <ScreenHead
        title={c.name}
        onBack={p.onBack}
        action={<button type="button" className="key key--sm" onClick={() => p.onEdit(c.id)}>Edit</button>}
      />

      {error && <p className="alert" role="alert">{error}</p>}

      <div className="wt__lead">
        {perDay !== null && (
          <p className="wt__rate">
            <span className="fig">{amount(perDay)}</span>
            <span>{unit} a day<small>over {Math.round(days)} counted {Math.round(days) === 1 ? "day" : "days"}</small></span>
          </p>
        )}
        <p className="note">
          {c.description}. {howRead(c.read_by)}.
          {f && ` Your ${amount(f.typical_written_g!)}\u00a0g comes to about ${amount(f.typical_written_g! * f.factor.factor)}\u00a0g.`}
        </p>
      </div>

      <Panel
        title={c.finished ? "Finished" : levels.withJar ? "On the scale, container included" : "What is left"}
        figure={!c.finished && now && now.after !== null ? amount(now.after) : undefined}
        unit={levels.unit}
        action={c.events.length > 0 && (
          <Info title="How to read this chart">
            <p>
              The level is held at one record until the next. Each drop is what went between two
              readings, and an upright line is a pack poured in.
            </p>
            {levels.withJar && (
              <p>
                It is striped because the container has not been weighed empty, so its own weight is
                in every reading. Two readings still compare without it.
              </p>
            )}
            <p>
              A bar under the chart covers the days between two readings. Solid is counted, stripes are
              waiting for a weight, and an outline is not counted or still open.
            </p>
          </Info>
        )}
      >
        {c.events.length > 0 && <LevelChart c={c} levels={levels} x={x} picked={opened} />}
        <button type="button" className="key key--main key--wide wt__record" onClick={reading.show}>Record a reading</button>
      </Panel>

      <Panel title="Between readings">
        {records.length === 0 ? (
          <p className="note">Nothing yet. Record the pack you poured in, then a reading now and then.</p>
        ) : (
          <ul className="wt__records">
            {open && (
              <li className="wt__rec">
                <span className="wt__words">
                  <span className="line__name">Since {shortDate(open.from_on)}</span>
                  <span className="line__sub">Open, {openLine(c)}</span>
                </span>
                <Span x={x} s={open} pours={pours} />
              </li>
            )}
            {listed.map(({ e, s }) => {
              const isOpen = opened === e.id;
              const u = s && used(s, c.read_by);
              return (
                <li key={e.id} className={`wt__rec${e.kind === "poured_in" ? " is-pour" : ""}`}>
                  <button type="button" className="wt__open" aria-expanded={isOpen}
                    onClick={() => { setOpened(isOpen ? null : e.id); setConfirming(null); }}>
                    <span className="wt__words">
                      <span className="line__name">{eventTitle(e)}</span>
                      {u && s && (
                        <span className="line__fig fig">
                          {amount(Math.abs(u.raw))}<small> {u.unit} {GONE[s.status]}</small>
                        </span>
                      )}
                      <span className="line__sub">
                        {shortDate(e.happened_on)}{e.spilled && s?.status !== "spilled" ? ", after a spill" : ""}
                        {s && `, ${stretchLine(s, c)}`}
                      </span>
                    </span>
                    <Span x={x} s={s} pours={pours} e={e} />
                  </button>
                  {isOpen && (
                    <div className="wt__do">
                      {confirming === e.id ? (
                        <>
                          <span className="note">Delete it?</span>
                          <button type="button" className="key key--sm key--danger" onClick={() => remove(e)}>Delete</button>
                          <button type="button" className="key key--sm" onClick={() => setConfirming(null)}>Keep</button>
                        </>
                      ) : (
                        <button type="button" className="key key--sm key--danger" onClick={() => setConfirming(e.id)}
                          aria-label={`Delete ${eventTitle(e).toLowerCase()} on ${shortDate(e.happened_on)}`}>
                          Delete
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {records.length > listed.length && (
          <button type="button" className="key key--wide wt__all" onClick={() => setAll(true)}>
            Show all {records.length} records
          </button>
        )}
      </Panel>

      {/* Saving closes the sheet the way every other close does, a step back.
          The container it hands back is shown at once, and the taste factor,
          which that reading may have moved, is read again behind it. */}
      {reading.open && (
        <ReadingSheet
          target={{
            id: c.id, name: c.name, description: c.description, read_by: c.read_by, cup_ml: c.cup_ml,
            last: lastRead(c.events),
          }}
          onClose={reading.hide}
          onSaved={(next) => { setC(next); reading.hide(); load(); }}
        />
      )}
    </div>
  );
}

/** The width of "5,000 g in" on the chart, in per cent. */
const LABEL = 22;

/** What is in the container against the date. Decoration to a screen reader: the records say the same. */
function LevelChart({ c, levels, x, picked }: {
  c: Container;
  levels: Levels;
  x: (iso: string) => number;
  picked: string | null;
}) {
  const full = levels.unit === "ml" ? c.capacity_ml : null;
  const peak = Math.max(full ?? 0, ...levels.steps.flatMap((s) => [s.left ?? 0, s.after ?? 0]));
  // Room above the highest level for what was poured in.
  const max = (peak || 1) * 1.2;
  const y = (v: number) => (1 - v / max) * 100;
  const step = niceStep(peak / 3);
  const ticks: number[] = [];
  // The figure beside "Full" gives way to it.
  for (let v = step; step > 0 && v <= peak; v += step) if (full === null || Math.abs(y(v) - y(full)) > 8) ticks.push(v);

  // Where the level cannot be worked out the line stops, and starts again at the next record that can.
  const runs: [number, number][][] = [];
  let run: [number, number][] | null = null;
  for (const s of levels.steps) {
    const at = x(s.e.happened_on);
    if (run) {
      run.push([at, run[run.length - 1][1]]);
      if (s.left !== null) run.push([at, y(s.left)]);
    }
    if (s.after === null) { run = null; continue; }
    if (!run) { run = []; runs.push(run); }
    run.push([at, y(s.after)]);
    if (s.e.kind === "emptied") run = null;
  }
  if (run) run.push([100, run[run.length - 1][1]]);

  // A pack's amount is written beside its line, on whichever side has room, unless the one before it is there.
  let written = 0;
  const pours = levels.steps.filter((s) => s.e.kind === "poured_in").map((s) => {
    const at = x(s.e.happened_on);
    const late = at > 100 - LABEL;
    const named = (late ? at - LABEL : at) >= written;
    if (named) written = late ? at : at + LABEL;
    return { ...s, at, late, named };
  });
  const first = c.events[0].happened_on;

  return (
    <div className="wt__chart" aria-hidden>
      <div className="wt__plot">
        {ticks.map((v) => (
          <span key={v} className="wt__tick" style={{ top: `${y(v)}%` }}><b>{v.toLocaleString()}</b></span>
        ))}
        {runs.map((r, i) => (
          <i key={i} className={`wt__area${levels.withJar ? " is-withjar" : ""}`} style={{
            clipPath: `polygon(${r[0][0]}% 100%, ${r.map(([px, py]) => `${px}% ${py}%`).join(", ")}, ${r[r.length - 1][0]}% 100%)`,
          }} />
        ))}
        {full !== null && <span className="wt__full" style={{ top: `${y(full)}%` }}><b>Full</b></span>}
        <svg className="wt__edge" viewBox="0 0 100 100" preserveAspectRatio="none">
          {runs.map((r, i) => (
            <path key={i} d={`M${r.map(([px, py]) => `${px} ${py}`).join("L")}`} vectorEffect="non-scaling-stroke" />
          ))}
        </svg>
        {pours.map((s) => (
          <span key={s.e.id} className={`wt__pour${s.late ? " is-late" : ""}`} style={{ left: `${s.at}%` }}>
            {s.named && s.e.amount !== null && s.e.unit !== null && <b>{figure(s.e.amount, s.e.unit)} in</b>}
          </span>
        ))}
        {levels.steps.map((s) => {
          const v = s.left ?? s.after;
          if (s.e.kind === "poured_in" || v === null) return null;
          return (
            <i key={s.e.id} className={`wt__mark${s.e.spilled ? " is-spill" : ""}${picked === s.e.id ? " is-picked" : ""}`}
              style={{ left: `${x(s.e.happened_on)}%`, top: `${y(v)}%` }} />
          );
        })}
        {picked && levels.steps.filter((s) => s.e.id === picked).map((s) => (
          <i key={s.e.id} className="wt__at" style={{ left: `${x(s.e.happened_on)}%` }} />
        ))}
      </div>
      <p className="wt__dates">
        {first !== todayIso() && <span>{shortDate(first)}</span>}
        <span>Today</span>
      </p>
    </div>
  );
}

/** One record's days, on the chart's axis, with the refills marked. */
function Span({ x, s, pours, e }: {
  x: (iso: string) => number;
  s: ContainerStretch | null;
  pours: number[];
  e?: ContainerEvent;
}) {
  const from = s ? x(s.from_on) : 0;
  const to = s ? (s.to_on ? x(s.to_on) : 100) : 0;
  return (
    <span className="wt__span" aria-hidden>
      {pours.map((at, i) => <i key={i} className="wt__refill" style={{ left: `${at}%` }} />)}
      {s && <i className="wt__days" data-status={s.status} style={{ left: `${from}%`, width: `${to - from}%` }} />}
      {e?.kind === "poured_in" && <i className="wt__in" style={{ left: `${x(e.happened_on)}%` }} />}
    </span>
  );
}

/** What a stretch's figure is, said after it. */
const GONE: Record<ContainerStretch["status"], string> = {
  counted: "used", spilled: "gone", awaiting_tare: "used", awaiting_density: "used", inconsistent: "too much", open: "",
};

/** How a stretch was worked out, or why it is not counted. */
function stretchLine(s: ContainerStretch, c: Container): string {
  switch (s.status) {
    case "open": return "still open";
    case "spilled": return "spilled, not counted";
    case "awaiting_tare": return "waiting for the container's empty weight";
    case "awaiting_density": return `waiting for ${c.description.toLowerCase()}'s weight per ml`;
    case "inconsistent": return "more than was in it, not counted";
    case "counted": {
      const n = s.days !== null ? Math.round(s.days) : null;
      const length = n === null ? "counted" : n === 0 ? "same day" : `over ${n} ${n === 1 ? "day" : "days"}`;
      const u = used(s, c.read_by);
      return u && s.days !== null && s.days >= 1 ? `${length}, ${amount(u.raw / s.days)} ${u.unit} a day` : length;
    }
  }
}

/** What the open stretch started from: the last reading, or the pack. */
function openLine(c: Container): string {
  const last = [...c.events].reverse().find((e) => e.kind !== "emptied" && e.amount !== null);
  if (!last || last.amount === null || last.unit === null) return "nothing read yet";
  const fig = figure(last.amount, last.unit);
  if (last.kind === "poured_in") return `${fig} poured in`;
  return last.unit === "g" ? `${fig} on the scale ${ago(last.happened_on)}` : `${fig} by the marks ${ago(last.happened_on)}`;
}

function eventTitle(e: ContainerEvent): string {
  const fig = e.amount !== null && e.unit !== null ? figure(e.amount, e.unit) : null;
  switch (e.kind) {
    case "poured_in": return `Poured in ${fig ?? ""}`.trim();
    case "reading": return e.unit === "ml" ? `Read ${fig} by the marks` : `Weighed ${fig}`;
    case "emptied": return fig ? `Finished, ${fig} left` : "Finished";
  }
}

/** The last reading since the container was last filled, where the next one starts from. */
export function lastRead(events: readonly ContainerEvent[]): { amount: number; unit: "g" | "ml"; on: string } | null {
  const e = events[events.length - 1];
  return e?.kind === "reading" && e.amount !== null && e.unit !== null
    ? { amount: e.amount, unit: e.unit, on: e.happened_on } : null;
}

/** Each record with the stretch it closed, oldest first. Closed stretches come in the order of the records that ended them. */
function recordsOf(c: Container): { e: ContainerEvent; s: ContainerStretch | null }[] {
  const closed = c.stretches.filter((s) => s.to_on !== null);
  let next = 0;
  // Nothing is closed by a record of a container that was empty before it.
  let started = false;
  return c.events.map((e) => {
    const s = started && e.kind !== "poured_in" && closed[next]?.to_on === e.happened_on ? closed[next++] : null;
    started = e.kind !== "emptied";
    return { e, s };
  });
}

/** Where a date falls between the first record and today, in per cent. */
function dateAxis(events: readonly ContainerEvent[]): (iso: string) => number {
  const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
  const end = day(todayIso());
  const start = Math.min(end - 1, ...events.map((e) => day(e.happened_on)));
  return (iso) => Math.min(100, ((day(iso) - start) / (end - start)) * 100);
}

export interface LevelStep {
  e: ContainerEvent;
  /** What was still in it when it was finished and the rest thrown out. */
  left: number | null;
  /** The level once this happened, or null where it cannot be worked out. */
  after: number | null;
}

export interface Levels {
  unit: "g" | "ml";
  /** Its empty weight is not known, so every level is the food and the container together. */
  withJar: boolean;
  steps: LevelStep[];
}

/**
 * The level after each record, in the unit the container is read in. Held as
 * `g + ml × weight per ml − jars × empty weight`, the sum `container.rs` keeps,
 * so a level is only missing where a number it needs is.
 */
export function levelsOf(c: Container): Levels {
  const unit = c.read_by === "marks" ? "ml" : "g";
  const withJar = unit === "g" && c.empty_g === null;
  const rho = c.density?.g_per_ml ?? null;
  let g = 0;
  let ml = 0;
  let jars = 0;

  const level = (): number | null => {
    if (unit === "ml" && g === 0 && jars === 0) return ml;
    if (ml !== 0 && rho === null) return null;
    const mass = g + (ml !== 0 ? ml * rho! : 0);
    if (withJar) return jars === 1 ? mass : null;
    if (jars === 1 && c.empty_g === null) return null;
    const food = mass - (jars === 1 ? c.empty_g! : 0);
    if (unit === "g") return Math.max(0, food);
    return rho === null ? null : Math.max(0, food / rho);
  };
  const read = (e: ContainerEvent) => {
    g = e.unit === "g" ? e.amount ?? 0 : 0;
    ml = e.unit === "ml" ? e.amount ?? 0 : 0;
    jars = e.unit === "g" ? 1 : 0;
  };

  const steps = c.events.map((e): LevelStep => {
    let left: number | null = null;
    if (e.kind === "poured_in") {
      if (e.unit === "ml") ml += e.amount ?? 0;
      else g += e.amount ?? 0;
    } else if (e.kind === "reading") {
      read(e);
    } else {
      if (e.amount !== null) { read(e); left = level(); }
      g = 0; ml = 0; jars = 0;
    }
    return { e, left, after: level() };
  });
  return { unit, withJar, steps };
}
