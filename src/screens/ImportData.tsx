import { useMemo, useRef, useState } from "react";
import { datesWithExistingImports, importLogRows, loggedDates, todayIso } from "../api";
import { parseSpreadsheet } from "../lib/spreadsheet";
import type { ParseReport } from "../lib/spreadsheet";
import { LABEL_NUTRIENTS } from "../types";
import type { ImportRowInput, ImportSummary } from "../types";
import { useMedia } from "../lib/desktop";
import { fmtAmount, plural } from "../lib/nutrient";
import Info from "../components/Info";
import { Line, Panel } from "../components/Label";
import ScreenHead from "../components/ScreenHead";
import "./Data.css";

interface Props {
  onDone: () => void;
  /** Rows were written, and the day on screen may be one they went into. */
  onImported: () => void;
  onBack: () => void;
}

/** Enough rows to catch a wrong read, not a second spreadsheet. */
const PREVIEW_ROWS = 10;
/** How many nutrients each of them shows, so they stand in columns on a phone. */
const PREVIEW_NUTRIENTS = 5;
/** Past this many months the calendar opens short. */
const FEW_MONTHS = 12;

/**
 * Import a spreadsheet of past days.
 *
 * Choosing a file only reads it. Everything on the way down to the key exists
 * to make a wrong read visible before it is written: a swapped day and month, a
 * column nobody could place, a date an earlier import already filled. Nothing
 * here re-derives what `parseSpreadsheet` decided.
 */
export default function ImportData(p: Props) {
  const fileInput = useRef<HTMLInputElement>(null);
  /**
   * Which pick the screen is currently showing. Every await below re-checks it
   * before setting state, so a slow parse, overlap check or import belonging to
   * a file the user has already moved on from is dropped rather than landing on
   * the screen for a different file. Bumped by `reset`, which every new pick
   * runs first.
   */
  const pickId = useRef(0);

  const [fileName, setFileName] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [report, setReport] = useState<ParseReport | null>(null);

  const [checkingOverlap, setCheckingOverlap] = useState(false);
  /** Null until checked (or the check itself failed — see the catch below). */
  const [existingDates, setExistingDates] = useState<string[] | null>(null);
  const [ackOverlap, setAckOverlap] = useState(false);
  /** Every day holding anything, from the file's first day on. Null when it could not be read. */
  const [held, setHeld] = useState<string[] | null>(null);
  const [allMonths, setAllMonths] = useState(false);
  const mouse = useMedia("(hover: hover) and (pointer: fine)");

  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [summary, setSummary] = useState<ImportSummary | null>(null);

  function reset() {
    pickId.current += 1;
    setFileName(null);
    setDragging(false);
    setParsing(false);
    setParseError(null);
    setReport(null);
    setCheckingOverlap(false);
    setExistingDates(null);
    setAckOverlap(false);
    setHeld(null);
    setAllMonths(false);
    setImporting(false);
    setImportError(null);
    setSummary(null);
  }

  async function pick(file: File) {
    reset();
    const mine = pickId.current;
    setFileName(file.name);
    setParsing(true);
    let r: ParseReport;
    try {
      r = await parseSpreadsheet(file);
      if (pickId.current !== mine) return;
      setReport(r);
    } catch (e) {
      if (pickId.current !== mine) return;
      setParseError(msg(e));
      setParsing(false);
      return;
    }
    setParsing(false);

    if (r.rows.length === 0) return;
    setCheckingOverlap(true);
    const dates = Array.from(new Set(r.rows.map((row) => row.logged_on as string))).sort();
    // Both are for seeing, not a gate, so either may fail on its own: a
    // transient error never blocks a legitimate import, it only means a real
    // overlap goes unflagged this one time.
    const [found, logged] = await Promise.all([
      datesWithExistingImports(dates).catch(() => null),
      loggedDates(dates[0]).catch(() => null),
    ]);
    if (pickId.current !== mine) return;
    setExistingDates(found);
    setHeld(logged);
    setCheckingOverlap(false);
  }

  async function doImport() {
    if (!report) return;
    const mine = pickId.current;
    setImporting(true);
    setImportError(null);
    try {
      const rows: ImportRowInput[] = report.rows.map((r) => ({
        logged_on: r.logged_on as string,
        meal: r.meal,
        description: r.description,
        nutrients: r.nutrients,
        source_row: r.sourceRow,
      }));
      const result = await importLogRows(rows);
      p.onImported();
      if (pickId.current !== mine) return;
      setSummary(result);
    } catch (e) {
      if (pickId.current !== mine) return;
      setImportError(msg(e));
    } finally {
      if (pickId.current === mine) setImporting(false);
    }
  }

  const overlapBlocking = existingDates !== null && existingDates.length > 0 && !ackOverlap;
  const canImport =
    !!report && report.rows.length > 0 && !checkingOverlap && !importing && !overlapBlocking;

  const nutrientCols = report ? presentNutrientIds(report).slice(0, PREVIEW_NUTRIENTS) : [];
  const picking = !fileName || parseError !== null;
  const choose = () => fileInput.current?.click();
  const importable = report !== null && report.rows.length > 0;

  return (
    <div
      className="screen imp"
      onDragOver={(e) => {
        if (!picking) return;
        e.preventDefault();
        if (!parsing && !dragging) setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!picking) return;
        e.preventDefault();
        setDragging(false);
        if (parsing) return;
        const f = e.dataTransfer.files?.[0];
        if (f) void pick(f);
      }}
    >
      <ScreenHead title="Import a tracking file" onBack={p.onBack} />

      <input
        ref={fileInput}
        className="vh"
        type="file"
        accept=".csv,.xlsx,.xls"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void pick(f);
        }}
      />

      {parseError && <p className="alert" role="alert">{parseError}</p>}

      {picking && (
        <>
          <p className="imp__lead">
            Choosing a file only reads it. You see how its columns were read and which days it would
            touch before anything is added.
          </p>
          <Panel title="What a file needs" action={<Dates />}
            note="A .csv or .xlsx file with one row for each day, or each meal, you already tracked.">
            <dl className="imp__needs">
              <div className="is-must"><dt>Date</dt><dd>On every row</dd></div>
              <div className="is-must"><dt>Nutrients</dt><dd>At least one on a row, from the {LABEL_NUTRIENTS.length} a label prints</dd></div>
              <div><dt>Meal</dt><dd>Snack, when the file does not say</dd></div>
              <div><dt>Description</dt><dd>“Imported entry”, when the file does not say</dd></div>
            </dl>
          </Panel>
          {mouse && (
            <div className={`imp__drop${dragging ? " is-over" : ""}`}>
              {dragging ? "Drop to read this file" : "Or drop the file here"}
            </div>
          )}
        </>
      )}

      {!picking && !summary && (
        <div className="imp__file">
          <h2 className="imp__name">{fileName}</h2>
          {parsing && <p className="note" role="status">Reading…</p>}
          {report && importable && (
            <button type="button" className="key key--sm" onClick={choose} disabled={checkingOverlap || importing}>
              Choose a different file
            </button>
          )}
        </div>
      )}

      {report && !summary && (
        <>
          {!importable && (
            <div className="empty">
              <h3>Nothing to import</h3>
              <p>
                Every row either had no date this could read, or had a date but no nutrient
                values under it. Fix the file and choose it again.
              </p>
            </div>
          )}

          <Columns report={report} />
          <Rows report={report} />

          {importable && (
            <>
              <Panel title="The days it would touch">
                {report.futureRows.length > 0 && (
                  <p className="alert" role="alert">
                    {plural(report.futureRows.length, "row")} {report.futureRows.length === 1 ? "was" : "were"} read as a date after today. That is
                    usually a day and month swapped, not a real future log. Check {rowList(report.futureRows)} in
                    the file before importing.
                  </p>
                )}
                {checkingOverlap ? (
                  <p className="note" role="status">Checking whether any of these dates were already imported…</p>
                ) : (
                  <Days report={report} held={held} again={existingDates} all={allMonths} onAll={() => setAllMonths(true)} />
                )}
              </Panel>

              <Panel title="Check a few rows" action={<Dates />}
                note={`The first ${Math.min(PREVIEW_ROWS, report.rows.length)} of ${report.rows.length}, as they were read.`}>
                <Preview report={report} cols={nutrientCols} />
              </Panel>
            </>
          )}

        </>
      )}

      {summary && report && (
        <>
          <div className="imp__done" role="status">
            <span className="imp__count fig">{summary.imported.toLocaleString()}</span>
            <h2 className="imp__name">row{summary.imported === 1 ? "" : "s"} imported</h2>
            <p className="note">From {fileName}</p>
          </div>
          {summary.failed.length + report.datelessRows.length + report.emptyRows.length > 0 && (
            <Panel title="Left out" figure={(summary.failed.length + report.datelessRows.length + report.emptyRows.length).toLocaleString()}
              note="By the row they are on in the file.">
              <div className="lines">
                {summary.failed.map((f) => <Line key={f.row} name={`Row ${f.row}`} sub={f.reason} />)}
                {report.datelessRows.length > 0 && <Line name={capitalize(rowList(report.datelessRows))} sub="No date this could read." />}
                {report.emptyRows.length > 0 && <Line name={capitalize(rowList(report.emptyRows))} sub="A date, but no nutrient values under it." />}
              </div>
            </Panel>
          )}
        </>
      )}

      <div className="foot imp__foot">
        {summary ? (
          <>
            <button type="button" className="key" onClick={reset}>Import another file</button>
            <button type="button" className="key key--main" onClick={p.onDone}>Done</button>
          </>
        ) : !importable ? (
          <button type="button" className="key key--main" onClick={choose} disabled={parsing}>
            {parsing ? "Reading…" : report ? "Choose a different file" : "Choose a file"}
          </button>
        ) : (
          <>
            {existingDates !== null && existingDates.length > 0 && !importing && (
              <label className="imp__ack">
                <input type="checkbox" checked={ackOverlap} onChange={(e) => setAckOverlap(e.target.checked)} />
                <span>Import anyway, and add to the {plural(existingDates.length, "day")} already imported</span>
              </label>
            )}
            {importError && <p className="alert" role="alert">{importError}</p>}
            {importing && (
              <p className="note" role="status">This can take a moment for a large file. Leave this screen open.</p>
            )}
            <button type="button" className="key key--main" onClick={doImport} disabled={!canImport}>
              {importing ? "Importing…" : `Import ${plural(report.rows.length, "row")}`}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function Dates() {
  return (
    <Info title="How dates are read">
      <p>
        Dates written as 3/4/2024 are read as March 4, not April 3, because spreadsheet exports from
        the US write the month first. An ISO date like 2024-03-04 has no such ambiguity and is read
        as written.
      </p>
    </Info>
  );
}

/** Each column of the file, and what it was taken to be. */
function Columns({ report }: { report: ParseReport }) {
  if (report.matchedHeaders.length + report.unmatchedHeaders.length === 0) return null;
  return (
    <Panel title="How its columns were read"
      note={report.unmatchedHeaders.length > 0 ? "A column that was not understood is left out rather than guessed." : undefined}>
      <table className="cols">
        <thead><tr><th scope="col">In the file</th><th scope="col">Read as</th></tr></thead>
        <tbody>
          {report.matchedHeaders.map((m) => (
            <tr key={m.header}><th scope="row">{m.header}</th><td>{m.label}</td></tr>
          ))}
          {report.unmatchedHeaders.map((h) => {
            const note = unmatchedNote(h);
            return (
              <tr key={h} className="is-out">
                <th scope="row">{h}{note && <small>{capitalize(note)}.</small>}</th>
                <td>Left out</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Panel>
  );
}

/** Every row of the file, by what becomes of it. */
function Rows({ report }: { report: ParseReport }) {
  const { rows, datelessRows, emptyRows, unreadableCells } = report;
  const total = rows.length + datelessRows.length + emptyRows.length;
  if (total === 0) return null;
  const skipped = datelessRows.length + emptyRows.length;
  return (
    <Panel title="Its rows" figure={total.toLocaleString()}>
      {skipped > 0 && (
        <div className="rowbar" aria-hidden>
          {rows.length > 0 && <i style={{ flexGrow: rows.length }} />}
          <i className="is-out" style={{ flexGrow: skipped }} />
        </div>
      )}
      <div className="lines">
        <Line name="Will import" figure={rows.length.toLocaleString()} />
        {datelessRows.length > 0 && (
          <Line old name="Left out, no readable date" sub={capitalize(rowList(datelessRows))} figure={datelessRows.length.toLocaleString()} />
        )}
        {emptyRows.length > 0 && (
          <Line old name="Left out, no data on the row" sub={capitalize(rowList(emptyRows))} figure={emptyRows.length.toLocaleString()} />
        )}
      </div>
      {unreadableCells > 0 && (
        <p className="note imp__cells">
          {plural(unreadableCells, "cell")} had text that did not read as a number and{" "}
          {unreadableCells === 1 ? "was" : "were"} left out rather than guessed at.
        </p>
      )}
    </Panel>
  );
}

/** The first rows as the app understood them, the date written out so a swapped day and month shows. */
function Preview({ report, cols }: { report: ParseReport; cols: number[] }) {
  const meta = cols.map((id) => LABEL_NUTRIENTS.find((x) => x.id === id)!);
  return (
    <table className="peek">
      <thead>
        <tr>{meta.map((n) => <th scope="col" key={n.id}>{n.name}</th>)}</tr>
      </thead>
      {report.rows.slice(0, PREVIEW_ROWS).map((r) => (
        <tbody key={r.sourceRow}>
          <tr>
            <th scope="rowgroup" colSpan={cols.length}>
              {r.description}
              <small>{longDate(r.logged_on as string)}, {r.meal}, row {r.sourceRow}</small>
            </th>
          </tr>
          <tr>
            {meta.map((n) => {
              const hit = r.nutrients.find((x) => x.nutrient_id === n.id);
              return <td className="fig" key={n.id}>{hit ? fmtAmount(hit.amount, n.unit) : "—"}</td>;
            })}
          </tr>
        </tbody>
      ))}
    </table>
  );
}

type Mark = "held" | "new" | "adds" | "again";

/**
 * The months the file reaches, each day marked by what is there already and
 * what the file would put there.
 */
function Days(p: {
  report: ParseReport;
  held: string[] | null;
  /** Days an earlier import already wrote to. */
  again: string[] | null;
  all: boolean;
  onAll: () => void;
}) {
  const { months, marks, count } = useMemo(() => {
    const file = new Set(p.report.rows.map((r) => r.logged_on as string));
    const held = new Set(p.held ?? []);
    const again = new Set(p.again ?? []);
    const marks = new Map<string, Mark>();
    for (const d of held) marks.set(d, "held");
    const count = { new: 0, adds: 0, again: 0 };
    for (const d of file) {
      const m = again.has(d) ? "again" : held.has(d) ? "adds" : "new";
      marks.set(d, m);
      count[m] += 1;
    }
    return { months: [...new Set([...file].map((d) => d.slice(0, 7)))].sort(), marks, count };
  }, [p.report, p.held, p.again]);
  const shown = p.all ? months : months.slice(0, FEW_MONTHS);
  const hidden = months.length - shown.length;
  const again = [...(p.again ?? [])].sort();

  return (
    <>
      <ul className="imp__key">
        {count.new > 0 && (
          <li>
            <i className="cal__d is-new" aria-hidden />
            <span>{p.held === null ? "In the file" : "Nothing logged there yet"}</span>
            <b className="fig">{plural(count.new, "day")}</b>
          </li>
        )}
        {count.adds > 0 && (
          <li>
            <i className="cal__d is-adds" aria-hidden />
            <span>Something logged already, and this adds to it</span>
            <b className="fig">{plural(count.adds, "day")}</b>
          </li>
        )}
        {count.again > 0 && (
          <li>
            <i className="cal__d is-again" aria-hidden />
            <span>
              Imported before. Importing again adds to them rather than replacing them.
              <small>{again.slice(0, 8).map(shortDate).join(", ")}{again.length > 8 ? `, and ${again.length - 8} more` : ""}</small>
            </span>
            <b className="fig">{plural(count.again, "day")}</b>
          </li>
        )}
        <li className="is-quiet"><i className="cal__d is-held" aria-hidden /><span>Logged already, and not in the file</span></li>
      </ul>
      <div className={`cal${shown.length === 1 ? " cal--one" : shown.length > 4 ? " cal--many" : ""}`} aria-hidden>
        {shown.map((m) => {
          const [y, mo] = m.split("-").map(Number);
          return (
            <div key={m}>
              <p className="cal__m">{new Date(y, mo - 1, 1).toLocaleDateString(undefined, { month: "short", year: "numeric" })}</p>
              <div className="cal__grid">
                {Array.from({ length: new Date(y, mo, 0).getDate() }, (_, i) => {
                  const mark = marks.get(`${m}-${String(i + 1).padStart(2, "0")}`);
                  return (
                    <i key={i} className={`cal__d${mark ? ` is-${mark}` : ""}`}
                      style={i === 0 ? { gridColumnStart: new Date(y, mo - 1, 1).getDay() + 1 } : undefined}>
                      {i + 1}
                    </i>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      {hidden > 0 && (
        <button type="button" className="key key--sm" onClick={p.onAll}>Show the other {plural(hidden, "month")}</button>
      )}
    </>
  );
}

const asDate = (iso: string) => new Date(`${iso}T00:00:00`);
const longDate = (iso: string) =>
  asDate(iso).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "long", year: "numeric" });
/** The year only when it is not this one. */
const shortDate = (iso: string) =>
  asDate(iso).toLocaleDateString(undefined, {
    day: "numeric", month: "short", year: iso.slice(0, 4) === todayIso().slice(0, 4) ? undefined : "numeric",
  });

/** "row 4", "rows 4, 9 and 12", and past twelve of them how many more there are. */
function rowList(rows: number[]): string {
  if (rows.length === 1) return `row ${rows[0]}`;
  if (rows.length > 12) return `rows ${rows.slice(0, 12).join(", ")} and ${rows.length - 12} more`;
  return `rows ${rows.slice(0, -1).join(", ")} and ${rows[rows.length - 1]}`;
}

/** The nutrient ids present anywhere in the parsed rows, in the label's own display order. */
function presentNutrientIds(report: ParseReport): number[] {
  const ids = new Set<number>();
  for (const r of report.rows) for (const n of r.nutrients) ids.add(n.nutrient_id);
  return LABEL_NUTRIENTS.filter((n) => ids.has(n.id)).map((n) => n.id);
}

/** Why a header was left alone on purpose. Any other is simply not recognised, and gets no note. */
function unmatchedNote(header: string): string | null {
  const h = header.toLowerCase();
  if (/\bnet\s*carbs?\b/.test(h)) {
    return "net carbs is total carbohydrate minus fibre, a different number from total carbohydrate";
  }
  if (/\(iu\)/.test(h) || /\bunits\b/.test(h)) {
    return "IU is not a unit this can convert to grams";
  }
  if (/\bsalt\b/.test(h)) {
    return "salt and sodium differ by about 2.5×, so this was not guessed at";
  }
  const paren = h.match(/\(([^)]+)\)/);
  if (paren && !/^(g|mg|µg|mcg|ug)$/.test(paren[1].trim())) {
    return `the unit in parentheses ("${paren[1].trim()}") is not one this can convert`;
  }
  return null;
}

function capitalize(s: string): string {
  return s.length === 0 ? s : s[0].toUpperCase() + s.slice(1);
}

function msg(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return "That file could not be read.";
}
