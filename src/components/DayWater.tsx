import { useCallback, useEffect, useId, useRef, useState } from "react";
import { deleteLogEntry, humanDate, listBottles, logBottleShare, logWaterMl, logWholeBottle } from "../api";
import type { Bottle, LogEntry } from "../types";
import { describeVolume } from "../types";
import { dayLitres, glassMl, shareMl, shareOf } from "../lib/bottleShare";
import { quantityText, waterNote } from "../lib/entryText";
import { useHashSheet } from "../lib/hashSheet";
import { isAndroid } from "../lib/desktop";
import BottleShare from "./BottleShare";
import Sheet from "./Sheet";
import { useAnnounce } from "./UndoBar";

/**
 * The day's water, from glasses and bottles, with the usual bottle one tap away.
 *
 * Its own row and never a meal. A bottle is refilled and sipped from across
 * the whole day, so naming a sitting for it would record a fact the user never
 * gave — the database enforces that, and this screen draws it.
 *
 * One row because the user chose it, from rendered options, over a group with
 * a chip per bottle: water is a figure for the day, and the bottles behind it
 * are one tap away in the row's sheet, with each entry, a slider for part of a
 * bottle (see BottleShare), and the way to weigh one instead. The + logs the
 * bottle used most recently, and only one weighed empty — without the empty
 * weight, what a full one holds is not known, and a + that guessed would
 * write the guess into the day. With no such bottle it opens the glass form.
 *
 * The total is in litres, which is how a day of water is thought about.
 */
export default function DayWater(p: {
  date: string;
  /** The day's water entries, as Today groups them. */
  entries: LogEntry[];
  onOpen: (id: string) => void;
  onAdd: () => void;
  /** Something was written to the day: re-read it. */
  onChanged: () => void;
}) {
  const sheet = useHashSheet("sheet", "water");
  const [bottles, setBottles] = useState<Bottle[]>([]);

  const readBottles = useCallback(() => {
    listBottles().then(setBottles).catch(() => setBottles([]));
  }, []);
  useEffect(readBottles, [readBottles]);
  // A bottle just used moves to the front, so the list is read again too.
  const { drink, pending, error } = useWaterLog(p.date, () => {
    p.onChanged();
    readBottles();
  });

  // Most recently used first, as `listBottles` returns them. Only a bottle
  // weighed empty can be logged without the scale, whole or in part.
  const calibrated = bottles.filter((b) => b.empty_g !== null);
  const usual = calibrated[0] ?? null;
  const whole = usual && shareMl(usual, 1);
  // Summed from what each entry came to in millilitres — the bottle's own
  // scale where it has one — never from grams.
  const ml = p.entries.reduce((n, e) => n + (e.water?.ml ?? 0), 0);
  const total = dayLitres(ml);
  const title = ml > 0 ? `Water, ${total} L` : "Water";
  const names = [...new Set(p.entries.map((e) => e.ml != null ? "a glass" : e.description))];

  /*
    Logged from the sheet, the sheet goes: the bar that says what was written,
    and offers the way back, sits under any sheet, and an Undo nobody can see
    is no Undo. The row it closes onto already shows the new total.
  */
  async function logFromSheet(source: WaterSource): Promise<boolean> {
    const ok = await drink(source);
    if (ok) sheet.hide();
    return ok;
  }

  const failed = error && !sheet.open && <p className="alert water__error" role="alert">{error}</p>;
  const android = isAndroid();
  return (<>
    <section className="water btile btile--water" aria-label="Water">
      <div className="water__row">
        <button className="btile__open" onClick={sheet.show} aria-haspopup="dialog"
          aria-label={`${ml > 0 ? title : "Water, none logged yet"}${names.length > 0 ? `, from ${names.join(", ")}` : ""}`}>
          <span className="btile__name">Water</span>
          <span className="btile__fig fig tnum">
            {total}<span className="btile__u"> L</span>
          </span>
          {/* A glass, as full as the day's water against two litres of it:
              a picture of how much, not a mark to reach. */}
          <span className="glass" aria-hidden><i style={{ height: `${Math.min(100, ml / 20)}%` }} /></span>
        </button>
        <button
          className={`water__add btile__add${whole === null ? "" : " water__amount tnum"}`}
          onClick={() => (usual ? drink({ bottle: usual }) : sheet.show())}
          disabled={pending}
          aria-busy={pending}
          aria-haspopup={usual ? undefined : "dialog"}
          aria-label={usual
            ? `Log a whole ${usual.name}${whole === null ? "" : `, ${describeVolume(whole)}`}`
            : "Add water"}
        >
          <PlusGlyph />
          {whole !== null && describeVolume(whole)}
        </button>
      </div>
      {!android && failed}

      <Sheet open={sheet.open} onClose={sheet.hide} title={title}
        className="water-area">
        <div className="water-sheet">
          <Glass busy={pending} onLog={(ml) => logFromSheet({ ml })} />
          {error && <p className="alert" role="alert">{error}</p>}
          {calibrated.length > 0 && (
            <BottleShare bottles={calibrated.slice(0, 4)} busy={pending}
              onLog={(bottle, share) => logFromSheet({ bottle, share })} />
          )}
          <button className="btn btn--quiet" disabled={pending} onClick={p.onAdd}>
            Weigh a bottle
          </button>
          {p.entries.length > 0 && (
            <div className="rows">
              {p.entries.map((e) => {
                const note = waterNote(e);
                return (
                  <button key={e.id} className="row entry" onClick={() => p.onOpen(e.id)}>
                    <span className="row__main">
                      <span className="row__title">{e.description}</span>
                      {note && <span className="row__sub">{note}</span>}
                    </span>
                    <span className="entry__fig tnum">{quantityText(e)}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </Sheet>
    </section>
    {/* The phone's tile has no space beside the quantity and bottle shortcut. */}
    {android && failed}
  </>);
}

/** A glass always starts at 250 ml and saves only when explicitly submitted. */
function Glass({ busy, onLog }: { busy: boolean; onLog: (ml: number) => Promise<boolean> }) {
  const [text, setText] = useState("250");
  const [failed, setFailed] = useState<number | null>(null);
  const ml = glassMl(text);
  const hint = useId();
  const invalid = ml === null && text !== "";
  return (
    <form className="water-glass" aria-label="Add a glass" onSubmit={async (e) => {
      e.preventDefault();
      if (ml !== null && !busy && !(await onLog(ml))) setFailed(ml);
    }}>
      <label>
        Glass
        <input className="field tnum" inputMode="numeric" value={text} disabled={busy}
          aria-label="Glass size in millilitres" aria-invalid={invalid}
          aria-describedby={invalid ? hint : undefined}
          onFocus={(e) => e.currentTarget.select()} onChange={(e) => setText(e.target.value)} />
        ml
      </label>
      <button className="btn" type="submit" disabled={ml === null || busy}>
        {ml === null ? "Log water" : `${failed === ml ? "Retry" : "Log"} ${ml} ml`}
      </button>
      {invalid && <p className="alert" id={hint} role="alert">Enter a whole number of ml above zero.</p>}
    </form>
  );
}

type WaterSource = { ml: number } | { bottle: Bottle; share?: number };

/** The tile, its sheet and the bar's + sheet all offer the same Undo. */
export function useWaterLog(date: string, onChanged: () => void) {
  const announce = useAnnounce();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The latest, for an Undo pressed after the screen that raised it has moved on.
  const changedRef = useRef(onChanged);
  changedRef.current = onChanged;

  /** True once it is written. */
  const drink = useCallback(async (source: WaterSource): Promise<boolean> => {
    if (pending) return false;
    setPending(true);
    setError(null);
    try {
      let id: string;
      let what: string;
      if ("ml" in source) {
        id = await logWaterMl(date, source.ml);
        what = `${source.ml} ml of water`;
      } else {
        const { bottle, share = 1 } = source;
        id = share === 1 ? await logWholeBottle(date, bottle.id) : await logBottleShare(date, bottle.id, share);
        const held = shareMl(bottle, share);
        const name = share === 1 ? bottle.name : shareOf(share, bottle.name);
        what = held === null ? name : `${name}, ${describeVolume(held)}`;
      }
      changedRef.current();
      const day = humanDate(date);
      announce({
        message: `${what} added${day === "Today" ? "" : ` to ${day}`}`,
        // Written seconds ago and nothing built on it yet, so taking it back
        // is removing it rather than rewriting history.
        undo: async () => {
          await deleteLogEntry(id);
          changedRef.current();
        },
      });
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    } finally {
      setPending(false);
    }
  }, [announce, date, pending]);

  return { drink, pending, error };
}

/** The + the app draws on every "add" — the bottom bar's own, smaller. */
export function PlusGlyph() {
  return (
    <svg className="plus" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2.4" strokeLinecap="round" aria-hidden>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}
