import { useCallback, useEffect, useMemo, useState } from "react";
import { exportLog, saveExportedFile, shiftIso, todayIso } from "../api";
import { buildExportFile, exportFileName } from "../lib/exportSheet";
import type { ExportKind } from "../lib/exportSheet";
import type { ExportLog } from "../types";
import { plural } from "../lib/nutrient";
import Info from "../components/Info";
import { Field, Line, Panel } from "../components/Label";
import ScreenHead from "../components/ScreenHead";
import "./Data.css";

interface Props {
  onBack: () => void;
}

type Preset = "7" | "30" | "month" | "custom";

/** Not a cosmetic choice: a csv is one sheet, so it carries the food and nothing else. */
const KINDS: { id: ExportKind; label: string }[] = [
  { id: "xlsx", label: "Spreadsheet (.xlsx)" },
  { id: "csv", label: "CSV" },
];

/**
 * Take the log away as a file.
 *
 * The screen has one job beyond the button: saying what the file will contain
 * BEFORE it is written, so a gap in it is known rather than discovered in a
 * spreadsheet a month later. Three of those statements are the ones that
 * matter: how many figures were left blank and why, that the kitchen behind
 * the log is not in here, and that importing this file back onto this device
 * adds a second copy of every entry rather than replacing anything.
 */
export default function ExportData({ onBack }: Props) {
  const today = todayIso();
  const [preset, setPreset] = useState<Preset>("30");
  const month = today.slice(0, 7);
  const [customFrom, setCustomFrom] = useState(shiftIso(today, -29));
  const [customTo, setCustomTo] = useState(today);
  const [kind, setKind] = useState<ExportKind>("xlsx");

  const [log, setLog] = useState<ExportLog | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** Null before a save, a name after one that wrote a file, and the empty
   * string when none was written. Why is not known: a cancelled panel and a
   * failed one look the same from here on Android. */
  const [saved, setSaved] = useState<string | null>(null);

  // The same four presets and the same `range` shape History uses, rather than
  // a second vocabulary for the same idea.
  const range = useMemo(() => {
    if (preset === "7") return { from: shiftIso(today, -6), to: today };
    if (preset === "30") return { from: shiftIso(today, -29), to: today };
    if (preset === "month") return { from: `${month}-01`, to: lastDayOf(month) };
    return { from: customFrom, to: customTo };
  }, [preset, month, customFrom, customTo, today]);

  const invalidRange = !range.from || !range.to || range.from > range.to;

  const load = useCallback(async () => {
    setSaved(null);
    if (invalidRange) {
      setLog(null);
      setLoading(false);
      setError("Start date must be on or before end date.");
      return;
    }
    setLoading(true);
    try {
      setLog(await exportLog(range.from, range.to));
      setError(null);
    } catch (e) {
      setLog(null);
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [range.from, range.to, invalidRange]);

  useEffect(() => {
    load();
  }, [load]);

  async function save() {
    if (invalidRange) {
      setError("Start date must be on or before end date.");
      return;
    }
    if (!log) return;
    setSaving(true);
    setError(null);
    setSaved(null);
    try {
      // The file is built here and handed over as bytes. The backend never
      // decides a column and this screen never decides a number — see the
      // header of `exportSheet.ts`.
      const file = buildExportFile(log, kind);
      const where = await saveExportedFile(file.name, file.kind, file.dataBase64);
      setSaved(where ? where : "");
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  const entries = log ? log.rows.length + log.doses.length + log.water.length : 0;
  const nothingToWrite = !!log && entries === 0;

  return (
    <div className="screen">
      <ScreenHead title="Export your log" onBack={onBack} />

      <div className="exp">
        <div className="keys exp__when" role="group" aria-label="Which days">
          {(["7", "30", "month", "custom"] as Preset[]).map((p) => (
            <button type="button" key={p} className="keys__k" aria-pressed={preset === p} onClick={() => setPreset(p)}>
              {presetLabel(p, month)}
            </button>
          ))}
        </div>
        {preset === "custom" && (
          <div className="fields">
            <Field label="From">
              <input className="field" type="date" value={customFrom} max={customTo || today}
                onChange={(e) => setCustomFrom(e.target.value)} />
            </Field>
            <Field label="To">
              <input className="field" type="date" value={customTo} min={customFrom} max={today}
                onChange={(e) => setCustomTo(e.target.value)} />
            </Field>
          </div>
        )}
        {error && <p className="alert" role="alert">{error}</p>}
        {!invalidRange && <h2 className="exp__span">{spanText(range.from, range.to)}</h2>}
        {log && !invalidRange && !nothingToWrite && <Filled log={log} />}
      </div>

      <Panel title="What kind of file">
        <div className="keys exp__as" role="group" aria-label="Which file">
          {KINDS.map((k) => (
            <button type="button" key={k.id} className="keys__k" aria-pressed={kind === k.id}
              onClick={() => { setKind(k.id); setSaved(null); }}>
              {k.label}
            </button>
          ))}
        </div>
        <p className="note exp__left">
          {kind === "csv" ? "A csv is one sheet, so it holds the food and nothing else." : "The food is on the first sheet, and everything else on sheets of its own."}
        </p>
      </Panel>

      {(log || loading) && (
        <Panel
          title="What is in the file"
          note={log && !nothingToWrite ? exportFileName(log.from, log.to, kind) : undefined}
          action={log && !nothingToWrite && (
            <Info title="What is in the file">
              <p>
                Each row carries the fifteen figures a nutrition label prints: energy, the
                macronutrients, sodium, vitamin D, calcium, iron and potassium. Anything else a
                pack or a panel told this app is not in the file.
              </p>
              {log.blanks > 0 && (
                <p>
                  {log.blanks.toLocaleString()} cells are left blank, because those entries were
                  not exactly known for that nutrient. A blank is not a zero, on the way out or on
                  the way back in.
                </p>
              )}
              {log.rows_without_values > 0 && (
                <p>
                  {log.rows_without_values === 1
                    ? "One row names what was eaten with no figures at all. It is written down anyway; read back in, it is reported and nothing is added."
                    : `${log.rows_without_values.toLocaleString()} rows name what was eaten with no figures at all. They are written down anyway; read back in, they are reported and nothing is added.`}
                </p>
              )}
              <p>
                Your recipes, own foods, supplements, bowls and bottles are not in it, and there is
                no separate export for them yet. Only the first sheet is read back by this app.
              </p>
              <p>
                Reading this file back in on this device adds a second copy of every entry in it. It
                does not replace what is already here. It is for keeping, and for a device that
                does not have this log.
              </p>
            </Info>
          )}
        >
          {!log ? (
            <p className="note" role="status">Reading the log…</p>
          ) : nothingToWrite ? (
            <p className="note">No food, supplements or water were logged in this period, so there is nothing to write.</p>
          ) : (
            <>
              <div className="lines" aria-busy={loading}>
                <Line name="Food" figure={count(log.rows.length, "row", "rows")} sub={foodNote(log)} />
                {sheets(log).map((x) => (
                  <Line key={x.name} name={x.name} old={kind === "csv"}
                    figure={kind === "csv" ? <s>{x.figure}</s> : x.figure} />
                ))}
                <Line old name="Your kitchen" sub="Recipes, own foods, supplements, bowls and bottles have no export yet." figure="Not in it" />
              </div>
              {log.unexportable > 0 && (
                <p className="alert exp__left">
                  {log.unexportable} {log.unexportable === 1 ? "entry is" : "entries are"} left out:
                  no stored nutrition. Reopening its day fixes that.
                </p>
              )}
              {/* The importer's duplicate guard only recognises days that already
                  carry an import, so a re-import here doubles every day it covers. */}
              <p className="note exp__left">Importing it back here adds a second copy.</p>
            </>
          )}
        </Panel>
      )}

      <div className="foot exp__foot">
        <p className="exp__saved" role="status">
          {saved === null ? "" : saved === "" ? "No file was saved." : <>Saved as <b>{saved}</b></>}
        </p>
        <button type="button" className="key key--main" onClick={save} disabled={loading || saving || nothingToWrite || invalidRange}>
          {saving ? "Saving…" : "Save the file"}
        </button>
      </div>
    </div>
  );
}

/**
 * How many rows of food each day of the period puts in the file, so a stretch
 * with nothing in it is known before the file is opened. One path, because a
 * period can be years long.
 */
function Filled({ log }: { log: ExportLog }) {
  const by = new Map<string, number>();
  for (const r of log.rows) by.set(r.logged_on, (by.get(r.logged_on) ?? 0) + 1);
  const n = daysBetween(log.from, log.to);
  const top = Math.max(1, ...by.values());
  const gap = n > 120 ? 0 : 0.16;
  let d = "";
  for (const [iso, rows] of by) {
    const x = daysBetween(log.from, iso) - 1;
    d += `M${x + gap / 2} ${top}V${top - rows}h${1 - gap}V${top}z`;
  }
  return (
    <figure className="exp__days">
      <figcaption>
        <b className="fig">{log.days.toLocaleString()} of {count(n, "day", "days")}</b>{" "}
        {log.days === 1 ? "has" : "have"} food, supplements or water logged.
        {log.rows.length > 0 && ` Each bar is a day’s rows of food, up to ${top}.`}
      </figcaption>
      {log.rows.length > 0 && (
        <>
          <svg viewBox={`0 0 ${n} ${top}`} preserveAspectRatio="none" aria-hidden><path d={d} /></svg>
          <p className="exp__ends" aria-hidden><span>{shortDay(log.from)}</span><span>{n > 1 && shortDay(log.to)}</span></p>
        </>
      )}
    </figure>
  );
}

/** The sheets after the first. One with nothing for it is not worth a line. */
function sheets(log: ExportLog): { name: string; figure: string }[] {
  return [
    { name: "Supplements", n: log.doses.length, one: "dose" },
    { name: "Water", n: log.water.length, one: "drink" },
    { name: "Activity", n: log.activities.length, one: "session" },
    { name: "Sets", n: log.sets.length, one: "set" },
  ].filter((x) => x.n > 0).map((x) => ({ name: x.name, figure: count(x.n, x.one, `${x.one}s`) }));
}

function foodNote(log: ExportLog): string {
  return log.blanks > 0
    ? `Fifteen label figures a row. ${plural(log.blanks, "cell")} left blank, where the figure was not exactly known.`
    : "Fifteen label figures a row.";
}

/** The plural decided once rather than at every call. */
function count(n: number, one: string, many: string): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

/** Both ends counted. In UTC, where every day is the same length. */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
}

const asDate = (iso: string) => new Date(`${iso}T00:00:00`);
const shortDay = (iso: string) => asDate(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });

/** "Nov 30 to Dec 29, 2026", the year on both ends only when they differ. */
function spanText(from: string, to: string): string {
  const full = (iso: string) => asDate(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  if (from === to) return full(from);
  return `${from.slice(0, 4) === to.slice(0, 4) ? shortDay(from) : full(from)} to ${full(to)}`;
}

function presetLabel(p: Preset, month: string): string {
  if (p === "7") return "Last 7 days";
  if (p === "30") return "Last 30 days";
  if (p === "month") return monthName(month);
  return "Pick the days";
}

function monthName(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

/** Day 0 of the next month is the last day of this one, which avoids a table
 * of month lengths and a leap-year rule — the same trick History uses. */
function lastDayOf(month: string): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(y, m, 0);
  return todayIso(d);
}
