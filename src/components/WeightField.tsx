import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useKeepAwake } from "../lib/awake";
import type { Vessel } from "../types";
import { Field } from "./Label";
import "../screens/Cooking.css";

/** What a scale reading is made of: the whole reading, and what was under the food. */
export interface Weighed {
  grossG: number;
  vesselIds: string[];
}

interface Props {
  /** Net grams, as a string, controlled by the parent. */
  grams: string;
  /**
   * Called on every change. `weighed` is non-null only in scale mode, and carries the
   * provenance the parent should log; in direct mode the parent logs `grams` as today.
   */
  onChange: (grams: string, weighed: Weighed | null) => void;
  /** Called with whether the reading typed leaves no food once the vessels are taken off. */
  onSnag?: (snag: boolean) => void;
  vessels: Vessel[];
  /** Opens the vessel library. */
  onManageVessels: () => void;
  onSubmit?: () => void;
  /** What is going on the scale, for the wording: a plate, or a pot off the heat. */
  vesselNoun?: string;
}

type Mode = "direct" | "scale";

/**
 * The weight of the food, arrived at either way.
 *
 * In scale mode the net is DERIVED and never editable: it is the reading minus the
 * vessels, and showing it as a figure rather than a field is what makes that legible.
 * The ids — not the weights — are what the parent logs, so the backend subtracts from
 * the library rather than from anything this screen is holding. Until a reading leaves a
 * positive net, `weighed` goes out as null and the net as an empty string: there is
 * nothing to log yet, and the parent's own weight check is the one that says so.
 */
export default function WeightField(p: Props) {
  const noun = p.vesselNoun ?? "plate";
  const [chosen, setChosen] = useState<Mode | null>(null);
  const [startedBlank] = useState(p.grams.trim() === "");
  const [gross, setGross] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  /** What was typed in direct mode, so a look at scale mode and back does not lose it. */
  const [heldDirect, setHeldDirect] = useState("");
  // The scale, where there is something saved to take off its reading and no
  // figure already given.
  const mode = chosen ?? (startedBlank && p.vessels.length > 0 ? "scale" : "direct");

  // Scale mode only, and the asymmetry is the point. Scale mode is the
  // read-tick-re-read loop: the plate goes down, the gross figure is read, the
  // vessels under it are ticked, and the figure is read again — minutes in
  // which the phone is on the counter and the hands are not free to touch it.
  // Direct mode is one number typed and committed, and typing keeps the screen
  // alive by itself. Android only in effect; see lib/awake.ts.
  useKeepAwake(mode === "scale");

  // Selection is resolved against the live list every render, so a vessel deleted in
  // the library drops out of the tare instead of lingering as a weight with no name.
  const sel = p.vessels.filter((v) => picked.includes(v.id));
  const tare = sel.reduce((a, v) => a + v.grams, 0);
  const grossN = parse(gross);
  const net = grossN !== null && grossN > tare ? grossN - tare : null;

  // The parent's onChange is typically a fresh closure each render, so it is read
  // through a ref: as an effect dependency it would re-fire the effect it triggers.
  const emit = useRef(p.onChange);
  useEffect(() => { emit.current = p.onChange; });

  const snagged = mode === "scale" && grossN !== null && net === null;
  const { onSnag } = p;
  useEffect(() => { onSnag?.(snagged); }, [onSnag, snagged]);

  const selKey = sel.map((v) => v.id).join(",");
  useEffect(() => {
    if (mode !== "scale") return;
    emit.current(
      net === null ? "" : String(Math.round(net * 100) / 100),
      net === null || grossN === null ? null : { grossG: grossN, vesselIds: sel.map((v) => v.id) },
    );
    // `sel` and `net` follow from these four; `tare` is in the list so a vessel
    // re-weighed in the library cannot leave the parent holding the old net.
  }, [mode, gross, selKey, tare]);

  function toDirect() {
    if (mode === "direct") return;
    setChosen("direct");
    // The number carries across rather than resetting: the figure the user was just
    // looking at becomes the editable one.
    const carried = net !== null ? String(Math.round(net * 100) / 100) : heldDirect;
    p.onChange(carried, null);
  }

  function toScale() {
    if (mode === "scale") return;
    setHeldDirect(p.grams);
    setChosen("scale");
  }

  function toggle(id: string) {
    setPicked((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  }

  return (
    <div className="ck-weigh">
      <div className="keys" role="group" aria-label="How the food was weighed">
        <button type="button" className="keys__k" aria-pressed={mode === "scale"} onClick={toScale}>
          With the {noun}
        </button>
        <button type="button" className="keys__k" aria-pressed={mode === "direct"} onClick={toDirect}>
          Just the food
        </button>
      </div>

      {mode === "direct" ? (
        <div className="fields">
          <Field label="The food weighs" unit="g">
            <input
              className="field tnum"
              type="number"
              min="1"
              inputMode="decimal"
              value={p.grams}
              onChange={(e) => { setChosen("direct"); p.onChange(e.target.value, null); }}
              onKeyDown={(e) => e.key === "Enter" && p.onSubmit?.()}
              aria-label="Grams"
            />
          </Field>
        </div>
      ) : p.vessels.length === 0 ? (
        <div className="empty">
          <p>
            Nothing weighed yet. Put a bowl on the scale empty and save what it reads, and it comes off
            every weighing from then on.
          </p>
          <button type="button" className="key" onClick={p.onManageVessels}>Add a bowl</button>
        </div>
      ) : (
        <Subtraction gross={gross} onGross={setGross} placeholder="740" label="What the scale reads, vessels included"
          vessels={p.vessels} picked={picked} onToggle={toggle} tareG={tare} net={net} noun={noun}
          autoFocus={chosen === "scale"} onEnter={p.onSubmit}
          manage={<button type="button" className="key key--text" onClick={p.onManageVessels}>Bowls and ladles</button>}
          snag={grossN === null || net !== null ? null : grossN === tare
            ? "What is under the food accounts for the whole reading, so there is no food weight left."
            : "What is under the food weighs more than the scale reading."} />
      )}
    </div>
  );
}

/**
 * What the scale reads, less what is under the food, is the food: a sum in one
 * column, its answer under the bar. The answer is never a field, which would
 * be a second number to keep in agreement with the first.
 */
export function Subtraction(p: {
  gross: string;
  onGross: (text: string) => void;
  placeholder: string;
  /** What the reading is, for a screen reader. */
  label: string;
  vessels: readonly Vessel[];
  picked: readonly string[];
  onToggle: (id: string) => void;
  tareG: number;
  net: number | null;
  /** What it is being weighed in: "pot". */
  noun: string;
  autoFocus?: boolean;
  onEnter?: () => void;
  /** The way to the saved weights. */
  manage: ReactNode;
  /** Why the reading leaves no food. */
  snag?: string | null;
}) {
  return (
    <div className="fields">
      <Field label="The scale reads" unit="g">
        <input className="field tnum" inputMode="decimal" placeholder={p.placeholder}
          value={p.gross} onChange={(e) => p.onGross(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && p.onEnter?.()}
          aria-label={p.label} aria-invalid={!!p.snag} autoFocus={p.autoFocus} />
      </Field>
      <div className="ck-less">
        <span className="frow__k">Less the {p.noun}</span>
        <span className="ck-less__fig fig">{p.tareG > 0 ? <>−{grams(p.tareG)}<small> g</small></> : "—"}</span>
        <div className="keys keys--wrap" role="group" aria-label="What is under the food">
          {p.vessels.map((v) => (
            <button key={v.id} type="button" className="keys__k tnum" aria-pressed={p.picked.includes(v.id)}
              onClick={() => p.onToggle(v.id)}>
              {v.name}, {grams(v.grams)} g
            </button>
          ))}
        </div>
        <p className="panel__note">
          Press everything the scale is carrying. A bowl on a plate means both. {p.manage}
        </p>
      </div>
      <Total name="Just the food" figure={p.net === null ? null : grams(p.net)} />
      {p.snag && <p className="alert" role="alert">{p.snag}</p>}
    </div>
  );
}

/** What a column comes to: a bar, and the answer larger than anything above it. */
export function Total({ name, sub, figure }: { name: string; sub?: ReactNode; figure: string | null }) {
  return (
    <div className="ck-total">
      <span className="ck-total__name">{name}{sub && <small>{sub}</small>}</span>
      <span className={figure === null ? "ck-total__fig is-blank fig" : "ck-total__fig fig"} aria-live="polite">{figure ?? "—"}{figure !== null && <small> g</small>}</span>
    </div>
  );
}

function parse(s: string): number | null {
  if (!s.trim()) return null;
  const n = Number(s.trim().replace(",", "."));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** One decimal at most: scales read to a gram, and a katori's tare to half of one. */
const grams = (n: number) => (Math.round(n * 10) / 10).toLocaleString();
