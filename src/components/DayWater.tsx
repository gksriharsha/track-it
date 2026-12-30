import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { deleteLogEntry, humanDate, listBottles, logBottleShare, logWaterMl, logWholeBottle } from "../api";
import type { Bottle, LogEntry } from "../types";
import { describeVolume } from "../types";
import { dayLitres, glassMl, shareMl, shareOf } from "../lib/bottleShare";
import { quantityText, waterNote } from "../lib/entryText";
import { useHashSheet } from "../lib/hashSheet";
import BottleShare from "./BottleShare";
import { Plus } from "./Dock";
import { Line, Panel } from "./Label";
import Ruler from "./Ruler";
import Sheet from "./Sheet";
import { useAnnounce } from "./UndoBar";

/** The glasses worth a key: a cup, a tumbler, a can, a small bottle. */
const GLASSES = [200, 250, 330, 500];

/**
 * The day's water: what each glass and bottle came to, laid end to end against
 * litres, and the bottle used last one press away.
 *
 * No line to reach. Nothing in the app says how much water a day should hold.
 * And no meal: a bottle is sipped from across the whole day, so naming a
 * sitting for it would record a fact nobody gave.
 */
export default function DayWater(p: {
  date: string;
  /** The day's water entries. */
  entries: LogEntry[];
  onOpen: (id: string) => void;
  /** Weigh a bottle on the scale instead. */
  onWeigh: () => void;
  /** Something was written to the day: re-read it. */
  onChanged: () => void;
}) {
  // Opened by the dock's Water key, from any place (App's `addWater`).
  const sheet = useHashSheet("sheet", "water");
  const [bottles, setBottles] = useState<Bottle[]>([]);
  const readBottles = useCallback(() => {
    listBottles().then(setBottles).catch(() => setBottles([]));
  }, []);
  useEffect(readBottles, [readBottles]);
  // A bottle just used moves to the front of the list.
  const { drink, pending, error } = useWaterLog(p.date, () => {
    p.onChanged();
    readBottles();
  });

  // Only a bottle weighed empty can be logged without the scale. Until then
  // what a full one holds is not known, and a guess would go into the day.
  const known = bottles.filter((b) => b.empty_g !== null);
  const usual = known[0] ?? null;
  const whole = usual && shareMl(usual, 1);
  const ml = p.entries.reduce((n, e) => n + (e.water?.ml ?? 0), 0);

  // The sheet goes once it is written: the Undo sits under any sheet.
  async function fromSheet(source: WaterSource): Promise<boolean> {
    const ok = await drink(source);
    if (ok) sheet.hide();
    return ok;
  }

  return (
    <Panel title="Water" figure={ml > 0 ? dayLitres(ml) : undefined} unit="L">
      {ml > 0 && <Litres entries={p.entries} ml={ml} />}
      {p.entries.length > 0 && (
        <div className="lines">
          {p.entries.map((e) => (
            <Line key={e.id} name={e.description} sub={waterNote(e)} figure={quantityText(e)} popup onClick={() => p.onOpen(e.id)} />
          ))}
        </div>
      )}
      <div className="key-row daypart__keys">
        {usual && whole !== null && (
          <button type="button" className="key key--sm" disabled={pending} aria-busy={pending}
            onClick={() => void drink({ bottle: usual })}>
            <Plus size={13} /> {usual.name}, {describeVolume(whole)}
          </button>
        )}
        <button type="button" className="key key--sm" aria-haspopup="dialog" onClick={sheet.show}>
          <Plus size={13} /> {usual ? "Another amount" : "Add water"}
        </button>
      </div>
      {error && !sheet.open && <p className="alert" role="alert">{error}</p>}

      <Sheet open={sheet.open} onClose={sheet.hide}
        title={`Add water${humanDate(p.date) === "Today" ? "" : ` to ${humanDate(p.date)}`}`}>
        <div className="sheet__stack">
          <Glass busy={pending} onLog={(n) => fromSheet({ ml: n })} />
          {error && <p className="alert" role="alert">{error}</p>}
          {known.length > 0 && (
            <BottleShare bottles={known.slice(0, 4)} busy={pending}
              onLog={(bottle, share) => fromSheet({ bottle, share })} />
          )}
          <button type="button" className="key key--wide" disabled={pending} onClick={p.onWeigh}>
            Weigh a bottle on the scale
          </button>
        </div>
      </Sheet>
    </Panel>
  );
}

/** Each drink a length of water, against litres. */
function Litres({ entries, ml }: { entries: LogEntry[]; ml: number }) {
  const litres = Math.max(2, Math.ceil(ml / 1000));
  return (
    <div className="litres" aria-hidden>
      <div className="litres__well">
        {entries.map((e) => <i key={e.id} style={{ width: `${((e.water?.ml ?? 0) / (litres * 1000)) * 100}%` }} />)}
      </div>
      <div className="litres__marks tnum">
        {Array.from({ length: litres + 1 }, (_, n) => <span key={n}>{n === litres ? `${n} L` : n}</span>)}
      </div>
    </div>
  );
}

/** A glass, set on the ruler or typed. It opens at 250 ml and is written only when pressed. */
function Glass({ busy, onLog }: { busy: boolean; onLog: (ml: number) => Promise<boolean> }) {
  const [text, setText] = useState("250");
  const [failed, setFailed] = useState<number | null>(null);
  const ml = glassMl(text);
  const wrong = ml === null && text !== "";
  return (
    <form className="pour" aria-label="Add a glass" onSubmit={async (e: FormEvent) => {
      e.preventDefault();
      if (ml !== null && !busy && !(await onLog(ml))) setFailed(ml);
    }}>
      <div className="reading">
        <span className={`reading__n${ml === null ? " is-faint" : ""}`}>{text === "" ? "0" : text}</span>
        <span className="reading__u">ml</span>
        <input className="reading__in" inputMode="numeric" value={text} disabled={busy}
          aria-label="Glass size in millilitres" aria-invalid={wrong}
          onFocus={(e) => e.currentTarget.select()} onChange={(e) => setText(e.target.value)} />
      </div>
      <Ruler value={ml ?? 0} step={10} max={2000} label="Glass size" text={`${ml ?? 0} millilitres`}
        notches={GLASSES} onChange={(n) => setText(String(n))} />
      <div className="keys" role="group" aria-label="Common glasses">
        {GLASSES.map((n) => (
          <button key={n} type="button" className="keys__k tnum" aria-pressed={ml === n} onClick={() => setText(String(n))}>{n}</button>
        ))}
      </div>
      {wrong && <p className="alert" role="alert">Enter a whole number of ml above zero.</p>}
      <button className="key key--main key--wide" type="submit" disabled={ml === null || busy}>
        {ml === null ? "Add water" : `${failed === ml ? "Try again:" : "Add"} ${ml.toLocaleString()} ml`}
      </button>
    </form>
  );
}

type WaterSource = { ml: number } | { bottle: Bottle; share?: number };

/** Writes a glass or a bottle to the day, says so in the app's bar, and offers the way back. */
function useWaterLog(date: string, onChanged: () => void) {
  const announce = useAnnounce();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The latest, for an Undo pressed after this screen has moved on.
  const changed = useRef(onChanged);
  changed.current = onChanged;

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
      changed.current();
      const day = humanDate(date);
      announce({
        message: `${what} added${day === "Today" ? "" : ` to ${day}`}`,
        undo: async () => {
          await deleteLogEntry(id);
          changed.current();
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
