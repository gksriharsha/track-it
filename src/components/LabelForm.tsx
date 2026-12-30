import { Fragment, useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { labelPercentTable } from "../api";
import type { CustomNutrient, DvBasis, LabelForm as Compound, PercentBasis, PercentLine, ServingUnit } from "../types";
import {
  BLANK, COMPOUND, OLDER_AMOUNTS, borrowed, brief, build, fig, linesFor, offer, percentOf, reseed, resolve, rowOf,
  says, seed, setting, tidy, usable,
} from "../lib/labelLine";
import type { Base, Offer, Row } from "../lib/labelLine";
import { plural } from "../lib/nutrient";
import { inPrintedOrder } from "../lib/printedOrder";
import { Plus } from "./Dock";
import Glyph from "./Glyph";
import "../screens/Pack.css";

interface Props {
  /** The serving as typed upstairs — the basis every figure here is per. */
  serving: string;
  /** What that serving is measured in: grams, or millilitres for a can. */
  unit: ServingUnit;
  nutrients: CustomNutrient[];
  onChange: (n: CustomNutrient[]) => void;
  /**
   * The generic entry this food overrides, if one was chosen, so a line left blank
   * can say what it takes from there instead of leaving the user to guess.
   */
  base: Base | null;
  /**
   * What a photo of the panel was read as. Deliberately a separate prop from
   * `nutrients`: a reading is a machine's guess at 6pt type, and a misread "1.5"
   * as "15" logged as a measurement would be wrong on every day it appears in.
   * Nothing here reaches `nutrients` except through an accept below.
   */
  suggestions?: CustomNutrient[] | null;
  /**
   * One reading confirmed by the user. The parent puts it into `nutrients` and
   * retires it from the set; this form does not also write it through `onChange`,
   * or the same figure would land twice. Left unwired, the form takes the reading
   * into its own lines instead, so it still works on its own.
   */
  onAcceptSuggestion?: (n: CustomNutrient) => void;
  /**
   * A reading no longer on offer: typed over, which makes the line the user's,
   * or the same as what the line already said.
   */
  onDropSuggestion?: (nutrientId: number) => void;
  /**
   * Which readings are on screen right now, tinted in their boxes or set under a
   * figure they disagree with, so the one confirm upstairs takes exactly what
   * the user could see and nothing a line was missing for.
   */
  onShown?: (shown: { tinted: number[]; clashes: number[] }) => void;
  /**
   * The order the pack prints its lines in, when it is known: from a photo just
   * read, or as the food was saved. Lines it names come first, in that order.
   */
  order?: readonly number[] | null;
  /**
   * Which Daily Values the pack's percentages are of. A statement about the
   * pack, owned by the food, so it is a prop rather than state here: it is
   * saved with the food and decides every percentage line at once.
   */
  dvBasis: DvBasis;
  onDvBasisChange: (b: DvBasis) => void;
}

/**
 * Transcribe a nutrition panel.
 *
 * Four things a pack can say about a nutrient, and the whole component exists to
 * keep them apart:
 *
 *   (blank)        not printed — no row saved, so the value stays unknown
 *   13             printed — a measurement, per serving
 *   0              printed as zero — which under FDA rounding means "under the
 *                  threshold", so it is stored as that BOUND and never as none
 *   less than 1    printed as a bound already
 *
 * Blank is the default and the common case: a panel prints about fifteen figures
 * and this app tracks forty-seven. The state is read off what is typed rather than
 * from a mode control per line — an empty box is already the clearest way to say
 * "the pack does not print this", and forty-five extra buttons on the way to a
 * number would tax the case that happens on nearly every line.
 *
 * A photo of the panel can be READ into a fifth thing — a suggestion — which is
 * none of the four until the user says it is.
 */
export default function LabelForm(p: Props) {
  const [rows, setRows] = useState<Map<number, Row>>(() => seed(p.nutrients));
  /**
   * What 1% of each Daily Value is, current and older, from the backend — the
   * same functions that convert a percentage when the food is saved, so the
   * figure shown here is the figure stored. Null until it arrives; without it
   * the form is exactly the amounts-only form it always was.
   */
  const [table, setTable] = useState<PercentLine[] | null>(null);
  /** Lines added by hand beyond the fifteen: Vitamin A, B12, zinc. */
  const [added, setAdded] = useState<Set<number>>(() => new Set());
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    let live = true;
    labelPercentTable()
      .then((t) => { if (live) setTable(t); })
      .catch(() => { /* percentages unavailable; amounts still work */ });
    return () => { live = false; };
  }, []);

  /** This line's percentage arithmetic under the pack's basis, if it has any. */
  const infoOf = (id: number): PercentBasis | null =>
    table?.find((t) => t.nutrient_id === id)?.[p.dvBasis] ?? null;
  /** Whether a line nobody has typed in starts in %: on an older pack, its vitamins and minerals. */
  const startsInPercent = (id: number): boolean =>
    p.dvBasis === "older" && !OLDER_AMOUNTS.has(id) && infoOf(id) !== null;
  const blankFor = (id: number): Row => (startsInPercent(id) ? { ...BLANK, pct: true } : BLANK);
  /** 1% of a line in the unit the app stores, under the compound named if it needs one. */
  const perPercent = (id: number, form: Compound | null): number | null => {
    const info = infoOf(id);
    if (!info) return null;
    return info.per_percent ?? info.forms.find((f) => f.form === form)?.per_percent ?? null;
  };
  /** The zero threshold for a line typed as an amount that is not on the spine. */
  const fallbackCeiling = (id: number): number | null => {
    const per = table?.find((t) => t.nutrient_id === id)?.current?.per_percent;
    return per != null ? 2 * per : null;
  };
  /**
   * What we last sent up, compared by VALUE. A parent that rebuilds the array on
   * every render — `nutrients={food?.nutrients ?? []}` is enough to do it — would
   * otherwise look like an outside edit on every keystroke and reseed the lines
   * out from under whoever is typing.
   */
  const mine = useRef(JSON.stringify(p.nutrients));
  const incoming = JSON.stringify(p.nutrients);

  /**
   * Readings the user has already answered, accepted or waved off, so an answer
   * stands even if the parent keeps offering the set unchanged.
   */
  const [handled, setHandled] = useState<Set<number>>(() => new Set());
  /**
   * What was on offer last render, by value. A reading that is NEW — a second
   * photo, or a different figure for the same nutrient — is asked again; one that
   * merely disappeared from the set (because the parent retired it) is not.
   */
  const offered = useRef<Map<number, string>>(new Map());
  const offerKey = JSON.stringify(p.suggestions ?? []);

  useEffect(() => {
    // `p.nutrients` is what `incoming` is a serialisation of; depending on the
    // array itself would put this effect back on identity.
    if (incoming === mine.current) return;
    // Genuinely different from what we sent: the parent loaded a food, or restored
    // a draft. Re-read the lines from it.
    mine.current = incoming;
    setRows((was) => reseed(was, p.nutrients, resolveRow, blankFor));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incoming]);

  useEffect(() => {
    const now = new Map<number, string>();
    const fresh: number[] = [];
    for (const s of p.suggestions ?? []) {
      const json = JSON.stringify(s);
      now.set(s.nutrient_id, json);
      if (offered.current.get(s.nutrient_id) !== json) fresh.push(s.nutrient_id);
    }
    offered.current = now;
    if (fresh.length === 0) return;
    setHandled((h) => {
      if (!fresh.some((id) => h.has(id))) return h;
      const next = new Set(h);
      for (const id of fresh) next.delete(id);
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offerKey]);

  const serving = Number(p.serving);
  const per100 = Number.isFinite(serving) && serving > 0 ? 100 / serving : null;
  /** What a line's converted figure is per: the app's basis, in the serving's own unit. */
  const basis = `per 100 ${p.unit}`;

  // Which lines are on screen: the fifteen, then anything this pack also
  // prints — always Vitamins A and C on an older panel, plus any line with a
  // figure in it or added by hand.
  const have = new Set<number>(p.nutrients.map((n) => n.nutrient_id));
  for (const [id, r] of rows) if (r.text.trim() !== "" || r.lt) have.add(id);
  // A line the photo read gets a line too, so a reading never waits unseen.
  for (const s of p.suggestions ?? []) have.add(s.nutrient_id);
  const lines = inPrintedOrder(linesFor(p.dvBasis, table, added, have), (l) => l.id, p.order);
  const lineIds = new Set(lines.map((l) => l.id));

  // Anything the food carries that this form has no line for — a nutrient
  // with no Daily Value, or any extra line while the table has not arrived. A
  // line this form cannot show is not a line it may silently drop on the next
  // keystroke.
  const kept = p.nutrients.filter((n) => !lineIds.has(n.nutrient_id));

  const resolveRow = (id: number, row: Row) => resolve(id, row, infoOf(id), fallbackCeiling(id));

  /** Send a whole set of lines up, and remember what we sent. */
  function commit(next: Map<number, Row>) {
    setRows(next);
    const built = [...build(lines, next, resolveRow), ...kept];
    mine.current = JSON.stringify(built);
    p.onChange(built);
  }

  // A percentage is worth a different amount under the other basis, and is
  // worth nothing until the table arrives — so both re-derive every line.
  const derivedKey = `${p.dvBasis}|${table === null ? 0 : table.length}`;
  useEffect(() => {
    const built = [...build(lines, rows, resolveRow), ...kept];
    if (JSON.stringify(built) === mine.current) return;
    mine.current = JSON.stringify(built);
    p.onChange(built);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [derivedKey]);

  // A line nobody has typed in follows the pack's notation, so an older
  // panel's "Calcium 30%" is typed as it reads, without a toggle first. A
  // line with a figure in it keeps whatever it was written in.
  useEffect(() => {
    if (!table) return;
    setRows((was) => {
      let next: Map<number, Row> | null = null;
      for (const t of table) {
        const row = was.get(t.nutrient_id);
        const pct = startsInPercent(t.nutrient_id);
        if (row && row.text.trim() === "" && !row.lt && row.pct !== pct) {
          next ??= new Map(was);
          next.set(t.nutrient_id, { ...row, pct, form: null });
        }
      }
      return next ?? was;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.dvBasis, table]);

  /** What a line shows: its reading while one waits in it, else what is typed. */
  const rowFor = (id: number): Row => {
    const s = tinted.get(id);
    return s ? rowOf(s) : rows.get(id) ?? blankFor(id);
  };

  /**
   * Change a line. On a line holding a reading, the change starts from the
   * reading and makes the line the user's: typing over a tinted figure is
   * taking it, corrected.
   */
  function edit(id: number, patch: Partial<Row>) {
    const s = tinted.get(id);
    if (s) {
      setHandled((h) => new Set(h).add(id));
      p.onDropSuggestion?.(id);
    }
    const next = new Map(rows);
    next.set(id, { ...rowFor(id), ...patch });
    commit(next);
  }

  /**
   * Amount or percentage: a change in how a figure is written, never in what
   * it comes to. 300 mg of calcium becomes 30% on an older pack, not 300%.
   * With nothing to convert by — a compound not named yet — the box is emptied
   * rather than left to mean something else.
   */
  function writeAs(id: number, pct: boolean) {
    const row = rowFor(id);
    if (row.pct === pct) return;
    const t = row.text.trim();
    const n = Number(t);
    const per = perPercent(id, row.form);
    const text = t !== "" && Number.isFinite(n) && per !== null && per > 0 ? tidy(pct ? n / per : n * per) : "";
    edit(id, { pct, text });
  }

  const resolved = lines.map((n) => ({ n, r: resolveRow(n.id, rows.get(n.id) ?? blankFor(n.id)) }));
  const snags = resolved.filter((x) => x.r.state === "snag").length;

  // Readings still awaiting an answer.
  const live = new Map<number, CustomNutrient>();
  for (const s of p.suggestions ?? []) {
    // A reading with no figure in it cannot be confirmed, so it is not offered.
    if (!lineIds.has(s.nutrient_id) || handled.has(s.nutrient_id) || !usable(s)) continue;
    live.set(s.nutrient_id, s);
  }
  const offers = new Map<number, Offer>();
  for (const { n, r } of resolved) {
    const s = live.get(n.id);
    if (s) offers.set(n.id, offer(s, r, n.unit));
  }
  /** Readings sitting in an empty line's box, tinted, until confirmed. */
  const tinted = new Map<number, CustomNutrient>();
  for (const [id, o] of offers) if (o.clash === null && !o.agrees) tinted.set(id, o.s);
  const clashIds = [...offers].filter(([, o]) => o.clash !== null).map(([id]) => id);
  const agreeIds = [...offers].filter(([, o]) => o.agrees).map(([id]) => id);

  // A reading that says what the line already says is not a question.
  const agreeKey = agreeIds.join(",");
  useEffect(() => {
    if (agreeIds.length === 0) return;
    setHandled((h) => new Set([...h, ...agreeIds]));
    for (const id of agreeIds) p.onDropSuggestion?.(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agreeKey]);

  const shownKey = `${[...tinted.keys()].join(",")}|${clashIds.join(",")}`;
  useEffect(() => {
    p.onShown?.({ tinted: [...tinted.keys()], clashes: clashIds });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownKey]);

  /**
   * Put the photo's figure on a line that already had one typed.
   *
   * The parent owns the food and the set of readings, so when it is listening the
   * value goes in through it and comes back down as an ordinary outside edit —
   * writing it here as well would put the same figure in twice. The local path is
   * what runs when this form is used without a scan wired up at all.
   */
  function accept(s: CustomNutrient) {
    setHandled((h) => new Set(h).add(s.nutrient_id));
    if (p.onAcceptSuggestion) {
      p.onAcceptSuggestion(s);
      return;
    }
    const next = new Map(rows);
    next.set(s.nutrient_id, rowOf(s));
    commit(next);
  }

  /*
    Which line is being typed in: the one whose keys are open. It stays open when
    focus leaves the panel, so nothing moves under a press somewhere else.
  */
  const [open, setOpen] = useState<number | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  /** Opens a line's keys and shuts the last one's, with the field held where the finger found it. */
  function arrive(id: number, el: HTMLElement) {
    if (open === id) return;
    const top = el.getBoundingClientRect().top;
    flushSync(() => setOpen(id));
    const moved = el.getBoundingClientRect().top - top;
    if (moved !== 0) window.scrollBy(0, moved);
  }
  /** Enter goes to the next line, as the eye does down a pack. */
  function next(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const boxes = [...(panel.current?.querySelectorAll<HTMLInputElement>("[data-nutrient]") ?? [])];
    const after = boxes[boxes.indexOf(e.currentTarget) + 1];
    if (after) after.focus();
    else e.currentTarget.blur();
  }
  function addLine(id: number) {
    flushSync(() => {
      setAdded((a) => new Set(a).add(id));
      setAdding(false);
    });
    panel.current?.querySelector<HTMLInputElement>(`[data-nutrient="${id}"]`)?.focus();
  }

  const more = (table ?? []).filter((t) => !lineIds.has(t.nutrient_id));
  const set = setting(lines);
  const percents = table !== null && <span className="pcols__dv">% Daily Value</span>;
  const energyLeads = lines[0]?.id === ENERGY;

  return (
    <div className="plines" ref={panel}>
      <div className="pcols"><span>Amount per serving</span>{!energyLeads && percents}</div>
      {resolved.map(({ n, r: typed }, i) => {
        const o = offers.get(n.id);
        const read = tinted.has(n.id);
        const row = rowFor(n.id);
        const r = read ? resolveRow(n.id, row) : typed;
        const info = infoOf(n.id);
        const from = p.base ? borrowed(p.base, n.id, per100, basis) : null;
        const isOpen = open === n.id;
        const energy = n.id === ENERGY;
        const short = isOpen ? null : brief(r, n.unit, per100, basis, from);
        const forms = row.pct && info && info.forms.length > 0 && (isOpen || r.state === "snag") ? info.forms : null;
        const state = [
          energy && "pline--energy", row.pct && "is-pct", r.state === "none" && !row.lt && "is-blank",
        ].filter(Boolean).join(" ");
        const snagged = r.state === "snag";
        const full = isOpen ? says(r, n.unit, per100, basis, p.base, from, row.pct ? info : null) : null;
        /* The other column: what a typed percentage comes to, or the percentage an amount comes to. */
        const other = row.pct
          ? r.state === "printed" ? `${fig(r.amount)} ${n.unit}` : null
          : percentOf(r, perPercent(n.id, row.form));
        return (
          <Fragment key={n.id}>
            <div data-reveal className={`pline${set[i]} ${state}`}>
              <label className="pline__name" htmlFor={`pack-n${n.id}`}>
                {n.name}
                {short && <small className={snagged ? "is-snag" : undefined}>{short}</small>}
              </label>

              <span className="pline__box">
                {/* A bound, not a figure: "contains less than 1 g of fat" is a ceiling
                    with no floor under it, and storing it as 1 g would invent one. */}
                {row.lt && <span className="pline__lt">{row.ltKind === "trace" ? "trace, under" : "less than"}</span>}
                {read && <span className="pline__cam"><Glyph name="camera" size={17} /></span>}
                <input
                  id={`pack-n${n.id}`}
                  data-nutrient={n.id}
                  className={`field tnum${read ? " is-read" : ""}`}
                  type="number"
                  min="0"
                  step="any"
                  inputMode="decimal"
                  enterKeyHint="next"
                  placeholder="—"
                  value={row.text}
                  onFocus={(e) => arrive(n.id, e.currentTarget)}
                  onKeyDown={next}
                  onChange={(e) => edit(n.id, { text: e.target.value })}
                  aria-invalid={r.state === "snag" || undefined}
                  aria-label={
                    (read ? "Read from the photo, not yet confirmed: " : "") +
                    (row.pct
                      ? `${n.name} on the pack, as a percentage of the Daily Value`
                      : `${n.name} on the pack, in ${n.unit} per serving`)
                  }
                />
                <span className="pline__unit">{row.pct ? "%" : n.unit}</span>
              </span>
              {other && <span className="pline__other tnum">{other}</span>}

              {/* Pressing one leaves the field focused, so the phone's keyboard stays up. */}
              {isOpen && (
                <div className="pline__keys" onMouseDown={(e) => e.preventDefault()}>
                  <button
                    className="keys__k"
                    type="button"
                    aria-pressed={row.lt}
                    aria-label={`The pack prints ${n.name} as "less than"`}
                    onClick={() => edit(n.id, { lt: !row.lt })}
                  >
                    Less than
                  </button>
                  {(info || row.pct) && (
                    <div className="keys" role="group" aria-label={`${n.name} is printed as`}>
                      <button
                        type="button"
                        className="keys__k"
                        aria-pressed={!row.pct}
                        onClick={() => writeAs(n.id, false)}
                        aria-label={`${n.name} as an amount in ${n.unit}`}
                      >
                        In {n.unit}
                      </button>
                      <button
                        type="button"
                        className="keys__k"
                        aria-pressed={row.pct}
                        onClick={() => writeAs(n.id, true)}
                        aria-label={`${n.name} as a percentage of the Daily Value`}
                      >
                        As %
                      </button>
                    </div>
                  )}
                </div>
              )}

              {forms && (
                <div className="keys keys--wrap pline__forms" role="group" aria-label={`Which ${n.name}`}>
                  {forms.map((f) => (
                    <button
                      key={f.form}
                      className="keys__k"
                      type="button"
                      aria-pressed={row.form === f.form}
                      onClick={() => edit(n.id, { form: f.form })}
                    >
                      {COMPOUND[f.form] ?? f.form}
                    </button>
                  ))}
                </div>
              )}

              {full && <span className={snagged ? "pline__says is-snag" : "pline__says"}>{full}</span>}

              {/* A figure typed before the photo was read stays; the photo's
                  sits under it, to take or to leave. */}
              {o && o.clash !== null && (
                <span className="pline__photo" role="group" aria-label={`Read from the photo for ${n.name}`}>
                  <Glyph name="camera" size={17} />
                  <span>The photo reads {o.reads}</span>
                  <button
                    className="key key--sm"
                    type="button"
                    onClick={() => accept(o.s)}
                    aria-label={`Use the photo's ${n.name}, ${o.reads}`}
                  >
                    Use {o.reads}
                  </button>
                </span>
              )}
            </div>
            {energy && i === 0 && <div className="pcols pcols--bar">{percents}</div>}
          </Fragment>
        );
      })}

      {snags > 0 && (
        <p className="alert" role="alert">
          {plural(snags, "line")} cannot be read as printed, and will be saved as not printed.
        </p>
      )}

      {more.length > 0 && (adding ? (
        <div className="pmore">
          <div className="keys keys--wrap" role="group" aria-label="Add a line the pack prints">
            {more.map((t) => (
              <button key={t.nutrient_id} className="keys__k" type="button" onClick={() => addLine(t.nutrient_id)}>
                {t.name}
              </button>
            ))}
          </div>
          <button className="key key--sm" type="button" onClick={() => setAdding(false)}>Cancel</button>
        </div>
      ) : (
        <button className="key key--wide pmore" type="button" onClick={() => setAdding(true)}>
          <Plus size={13} /> Add a line the pack prints
        </button>
      ))}

      {table !== null && (
        <div className="pkind">
          <span className="pkind__q">Its % Daily Values are from</span>
          <div className="keys" role="group" aria-label="Kind of label">
            <button className="keys__k" type="button" aria-pressed={p.dvBasis === "current"}
              onClick={() => p.onDvBasisChange("current")}>
              A current label
            </button>
            <button className="keys__k" type="button" aria-pressed={p.dvBasis === "older"}
              onClick={() => p.onDvBasisChange("older")}>
              One before 2020
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

const ENERGY = 1008;
