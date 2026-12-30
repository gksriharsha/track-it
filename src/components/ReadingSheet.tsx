import { useEffect, useRef, useState } from "react";
import { addContainerEvent, previewContainerEvent, todayIso } from "../api";
import { pasted, press, readingOf } from "../lib/amount";
import type { Key, Readout } from "../lib/amount";
import { useMedia } from "../lib/desktop";
import { ago, amount as fmt, cups, figure, howRead, readingUnit, shortDate } from "../lib/pantry";
import type { Container, ContainerEventKind, ContainerStretch, ContainerUnit, ReadBy } from "../types";
import Reading, { Keypad } from "./Reading";
import Ruler from "./Ruler";
import Sheet from "./Sheet";
import "../screens/Pantry.css";

/** Just what the sheet needs to know about the container it records. */
export interface SheetTarget {
  id: string;
  name: string;
  description: string;
  read_by: ReadBy;
  cup_ml: number;
  /** Its last reading, if nothing was poured in since: the next is slid down from it. */
  last: { amount: number; unit: "g" | "ml"; on: string } | null;
}

interface Props {
  target: SheetTarget;
  /**
   * Shut the sheet. Its owner holds it in the hash as `reading=<container id>`,
   * so this is a step back, and the ×, the scrim and Escape all take it.
   */
  onClose: () => void;
  /** Saved: the container as it now reads. The owner closes the sheet. */
  onSaved: (c: Container) => void;
}

const KINDS: { id: ContainerEventKind; label: string; save: string }[] = [
  { id: "reading", label: "Reading", save: "Save reading" },
  { id: "poured_in", label: "Poured in", save: "Save pack" },
  { id: "emptied", label: "Finished", save: "Mark finished" },
];

/** The units each kind of record is typed in. A pack says kg or L; a reading says cups. */
const UNITS: Record<ContainerEventKind, ContainerUnit[]> = {
  reading: ["g", "ml", "cup"],
  poured_in: ["g", "kg", "ml", "l"],
  emptied: ["g", "ml", "cup"],
};

const UNIT_LABEL: Record<ContainerUnit, string> = { g: "g", kg: "kg", ml: "ml", l: "L", cup: "cup" };
const UNIT_WORDS: Record<ContainerUnit, string> = {
  g: "grams", kg: "kilograms", ml: "millilitres", l: "litres", cup: "cups",
};

/** The ruler under the reading: one graduation, and as far as four figures go. */
const RULER: Record<ContainerUnit, { step: number; max: number }> = {
  g: { step: 5, max: 9995 },
  ml: { step: 10, max: 9990 },
  kg: { step: 0.1, max: 25 },
  l: { step: 0.1, max: 25 },
  cup: { step: 0.25, max: 40 },
};

/** The last reading in the unit now being typed, or null where the two do not convert. */
function lastIn(target: SheetTarget, unit: ContainerUnit): number | null {
  const { last } = target;
  if (!last) return null;
  if (last.unit === unit) return last.amount;
  if (last.unit === "ml" && unit === "cup") return Math.round((last.amount / target.cup_ml) * 4) / 4;
  return null;
}

/** Where the scale starts: a reading at the last one, shown faint until it is changed. */
function start(target: SheetTarget, kind: ContainerEventKind, unit: ContainerUnit): Readout {
  const last = kind === "reading" ? lastIn(target, unit) : null;
  return last === null ? { digits: "", from: "typed" } : { digits: String(Math.round(last * 100) / 100), from: "guess" };
}

/**
 * Record what happened to a container: a reading, a pack poured in, or the
 * container finished.
 *
 * Grams are what the scale shows, container included; ml and cups are off the
 * marks. Before anything is saved, the line under the figure says what this
 * record would close, worked out by the same arithmetic that will store it.
 */
export default function ReadingSheet({ target, onClose, onSaved }: Props) {
  const [kind, setKind] = useState<ContainerEventKind>("reading");
  const [unit, setUnit] = useState<ContainerUnit>(readingUnit(target.read_by));
  const [r, setR] = useState<Readout>(() => start(target, "reading", readingUnit(target.read_by)));
  const [spilled, setSpilled] = useState(false);
  const [preview, setPreview] = useState<ContainerStretch | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // The keypad wherever there is no fine pointer to type with, as Food does.
  const keypad = !useMedia("(hover: hover) and (pointer: fine)");
  const scaleRef = useRef<HTMLDivElement>(null);
  const seq = useRef(0);

  // The last reading is only where the ruler starts. Until it is changed there is no new one to save.
  const value = r.from === "guess" ? null : readingOf(r.digits);
  const save = KINDS.find((k) => k.id === kind)!.save;

  // What this record would close, from the backend's own arithmetic.
  useEffect(() => {
    const mine = ++seq.current;
    if (kind === "poured_in" || (kind === "reading" && value === null)) { setPreview(null); return; }
    const t = setTimeout(() => {
      previewContainerEvent(target.id, kind, value, value !== null ? unit : null, spilled)
        .then((p) => { if (mine === seq.current) setPreview(p); })
        .catch(() => { if (mine === seq.current) setPreview(null); });
    }, 160);
    return () => clearTimeout(t);
  }, [target.id, kind, value, unit, spilled]);

  /** What was typed stays as the kind or the unit changes; a starting figure is found again. */
  function restart(k: ContainerEventKind, u: ContainerUnit) {
    setR((x) => (x.from === "guess" || x.digits === "" ? start(target, k, u) : x));
  }

  function pickKind(k: ContainerEventKind) {
    const u = UNITS[k].includes(unit) ? unit : readingUnit(target.read_by);
    setKind(k);
    setUnit(u);
    restart(k, u);
    setError(null);
    if (k !== "reading") setSpilled(false);
  }

  function pickUnit(u: ContainerUnit) {
    setUnit(u);
    restart(kind, u);
  }

  const key = (k: Key) => { setError(null); setR((x) => press(x, k)); };

  function onPaste(text: string) {
    const d = pasted(text);
    if (d !== null) setR({ digits: d, from: "typed" });
  }

  async function commit() {
    setError(null);
    if (saving) return;
    if (kind !== "emptied" && value === null) {
      if (kind === "poured_in") return setError("Type the amount on the pack.");
      return setError(r.from === "guess" ? "That is the last reading. Type what it reads now." : "Type what it reads.");
    }
    setSaving(true);
    try {
      const c = await addContainerEvent(
        target.id, kind, todayIso(), value, value !== null ? unit : null, kind === "reading" && spilled,
      );
      // Still "Saving…" after it has saved. The owner closes the sheet by going
      // back a step, which lands a moment later rather than at once, and a Save
      // live again in that moment could record the same reading twice.
      onSaved(c);
    } catch (e) {
      setError(String(e));
      setSaving(false);
    }
  }

  const label = kind === "reading" ? "What it reads" : kind === "poured_in" ? "The amount on the pack" : "What is left, if any";
  const shown = readingOf(r.digits) ?? 0;
  const last = kind === "reading" ? lastIn(target, unit) : null;

  return (
    <Sheet
      open
      onClose={onClose}
      title={target.name}
      initialFocus={() => (keypad ? null : scaleRef.current?.querySelector("input"))}
    >
      <div className="wt__sheet">
        <p className="note">{target.description}. {howRead(target.read_by)}.</p>

        <div className="keys" role="group" aria-label="What happened">
          {KINDS.map((k) => (
            <button key={k.id} type="button" className="keys__k" aria-pressed={kind === k.id} onClick={() => pickKind(k.id)}>
              {k.label}
            </button>
          ))}
        </div>

        <div ref={scaleRef}>
          <Reading text={r.digits} unit={UNIT_LABEL[unit]} faint={r.from === "guess"} label={label} keypad={keypad}
            onKey={key} onPaste={onPaste} onEnter={commit} />
          <p className="note wt__says" aria-live="polite">{note(kind, unit, preview, target, value)}</p>
          <Ruler {...RULER[unit]} value={shown} label={label} text={`${shown} ${UNIT_WORDS[unit]}`}
            notches={last !== null ? [last] : undefined}
            onChange={(v) => { setError(null); setR({ digits: String(Math.round(v * 100) / 100), from: "typed" }); }} />
        </div>

        <div className="keys" role="group" aria-label="Unit">
          {UNITS[kind].map((u) => (
            <button key={u} type="button" className="keys__k" aria-pressed={unit === u} onClick={() => pickUnit(u)}>
              {UNIT_LABEL[u]}
            </button>
          ))}
        </div>

        {keypad && <Keypad onKey={key} />}

        {kind === "reading" && (
          <label className="wt__spill">
            <input type="checkbox" checked={spilled} onChange={(e) => setSpilled(e.target.checked)} />
            <span>Something spilled since the last reading</span>
          </label>
        )}

        {error && <p className="alert" role="alert">{error}</p>}

        <button type="button" className="key key--main key--wide" onClick={commit} disabled={saving}>
          {saving ? "Saving…" : save}
        </button>
      </div>
    </Sheet>
  );
}

/** The line under the figure: what this record would close, or what it means. */
function note(
  kind: ContainerEventKind,
  unit: ContainerUnit,
  p: ContainerStretch | null,
  target: SheetTarget,
  typed: number | null,
): string {
  if (kind === "poured_in") return "The amount on the pack's label.";
  if (kind === "emptied" && typed === null && !p) return "Used to the end. Read what's left first if you threw some out.";
  if (kind === "reading" && !p) {
    const how = unit === "g" ? "Weigh it as it is, container and all." : "Read the marks on its side.";
    return typed === null && target.last && lastIn(target, unit) !== null
      ? `${how} It was ${figure(target.last.amount, target.last.unit)} ${ago(target.last.on)}.` : how;
  }
  if (!p) return "";
  const since = `since ${shortDate(p.from_on)}`;
  switch (p.status) {
    case "spilled":
      return `What went ${since} is left out because of the spill.`;
    case "inconsistent":
      return "That's more than was in it. Check the figure, or record the pack you added.";
    case "awaiting_tare":
      return "Saved as read. What was used waits for the container's empty weight.";
    case "awaiting_density":
      return p.used_ml !== null
        ? `${fmt(p.used_ml)} ml used ${since}. Grams wait for its weight per ml.`
        : "Saved as read. Grams wait for its weight per ml.";
    default: {
      const inMl = (unit === "ml" || unit === "cup") && p.used_ml !== null;
      const usedAny = inMl ? p.used_ml! : p.used_g;
      if (usedAny === null) return "";
      if (usedAny === 0) return `Nothing used ${since}.`;
      if (inMl) return `${fmt(p.used_ml!)} ml used ${since}, ${cups(p.used_ml!, target.cup_ml)}.`;
      return `${fmt(usedAny)} g used ${since}.`;
    }
  }
}
