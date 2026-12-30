import { useEffect, useRef, useState } from "react";
import type { CSSProperties, Dispatch, ReactNode, SetStateAction } from "react";
import type { DailyTotal, DayView, FoodForm, Meal, Origin, Per100g, ServingUnit, Vessel } from "../types";
import { MEALS, ORIGIN_LABEL } from "../types";
import { addPortionLabel, atGrams, digitsOf, pasted, press, ticking, weighing } from "../lib/amount";
import type { Readout } from "../lib/amount";
import { useKeepAwake } from "../lib/awake";
import { rowFigure } from "../lib/energy";
import { foodColour, foodColours } from "../lib/foodColour";
import { displayName, formLabel } from "../lib/foodForms";
import { stateOf } from "../lib/nutrient";
import { nounFor, pluralNoun } from "../lib/pieces";
import { against } from "../lib/reference";
import Info from "./Info";
import Reading, { Keypad } from "./Reading";
import Ruler from "./Ruler";
import TagPicker from "./TagPicker";
import "./Amount.css";

/** A serving to start from: what its key says ("1 cup, 185 g"), and how much it is in the food's own unit. */
export interface Serving {
  label: string;
  amount: number;
}

interface Props {
  name: string;
  /** What it is, under its name. */
  sub: ReactNode;
  /** Draw the name over the reading. A sheet carries it in its own title instead. */
  head: boolean;
  /** Put the food down: only where the panel stands beside the list. */
  onClose?: () => void;
  /** The day it is going into, to show what it adds. */
  day: DayView | null;
  /**
   * The reading and the bowls under the food, held by the screen rather than
   * here: a trip to weigh a bowl unmounts a sheet, and a reading typed before
   * it must still be there after.
   */
  readout: Readout;
  setReadout: Dispatch<SetStateAction<Readout>>;
  ticked: string[];
  setTicked: Dispatch<SetStateAction<string[]>>;
  servings: Serving[];
  /** Grams for nearly everything; millilitres for a can or a carton, which is measured and never weighed. */
  unit?: ServingUnit;
  /**
   * What the food can be counted in instead: a pack's own piece, a bowl of
   * the user's own, a ladle. `each` is how much of `unit` one is. `about`
   * marks one nobody weighed, a handful, and says what its figure rests on.
   */
  piece?: { noun: string; each: number; of?: string; about?: string };
  /** Every measure it can be counted by, where it has several, and the one to switch `piece` to. */
  pieces?: { noun: string }[];
  onPiece?: (noun: string) => void;
  /** `piece` is a ladle: the count can be named a piece of this dish, one ladle of batter being one "dosa". */
  onNameLadles?: (noun: string, ladles: number) => void;
  counting?: boolean;
  onCounting?: (counting: boolean, noun?: string) => void;
  /** What the amount can be remembered as one of: "bowl", "ladle". */
  measureNouns?: string[];
  onRemember?: (noun: string, grams: number) => void;
  /** Drop the measure being counted by. */
  onForget?: () => void;
  /** The food's forms, raw or boiled, where search showed them as one (D31). */
  forms?: FoodForm[];
  form?: number;
  onForm?: (fdcId: number) => void;
  /** The food per 100 of `unit`; undefined while it is read. */
  per100: Per100g | null | undefined;
  vessels: Vessel[];
  onManageVessels: () => void;
  meal: Meal;
  saving: boolean;
  error?: string | null;
  onCommit: () => void;
  origin: Origin | null;
  cuisine: string | null;
  onTags: (origin: Origin | null, cuisine: string | null) => void;
  /** Where it came from when what it is already says so, and only the cuisine is asked. */
  implied?: Origin | null;
  /** Said when the tags were recalled rather than chosen here. */
  recalledNote: string | null;
  /** What only this kind of food has: a pot's keys, a pack's values. */
  foot?: ReactNode;
  /** The keys, where there is no keyboard. */
  keypad: boolean;
  /** Take the keyboard on arrival, where there is one. */
  autoFocus: boolean;
}

/**
 * How much: the number as a scale shows it, a ruler under it to slide, and the
 * day with this helping added, so its size is seen before it is written.
 *
 * What is typed is always what the scale reads. With a bowl under the food the
 * bowl comes off it, and the big number is the food alone, which is what is
 * logged (lib/amount.ts).
 */
export default function Amount(p: Props) {
  const { readout: r, setReadout: setR, setTicked } = p;
  const unit = p.unit ?? "g";
  const measured = unit === "ml";
  const counting = !!p.piece && !!p.counting;
  const [bowls, setBowls] = useState(false);
  const [tagging, setTagging] = useState(false);
  const [naming, setNaming] = useState(false);
  const [called, setCalled] = useState("");
  const forms = useRef<HTMLDivElement>(null);

  const w = weighing(r, p.ticked, p.vessels);
  const under = p.vessels.filter((v) => w.vesselIds.includes(v.id));
  const { reading, net, tareG: tare } = w;
  const tared = under.length > 0;

  // Weighing with a bowl is reading, ticking and reading again with the phone
  // on the counter and the hands full, so the screen stays on for it.
  useKeepAwake(tared);

  // The panel can open on any form, so the one about to be logged is brought
  // into the row's view. Only the row scrolls.
  const formCount = p.forms?.length ?? 0;
  useEffect(() => {
    const row = forms.current;
    const key = row?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!row || !key || row.scrollWidth <= row.clientWidth) return;
    const a = row.getBoundingClientRect();
    const b = key.getBoundingClientRect();
    if (b.right > a.right) row.scrollLeft += Math.min(b.right - a.right, b.left - a.left);
    else if (b.left < a.left) row.scrollLeft += b.left - a.left;
  }, [p.form, formCount]);

  function serve(amount: number) {
    // A serving is the food on its own, so nothing is under it.
    setTicked([]);
    setR({ digits: digitsOf(amount), from: "serving" });
  }

  const guess = !tared && r.from === "guess" && net !== null;
  const shown = tared ? (net === null ? "" : digitsOf(net)) : r.digits;
  const off = listed(under.map((v) => v.name));
  const what = counting && p.piece ? nounFor(Number(shown) || 0, p.piece.noun) : unit;

  // A count is worth that many of its measure, in the unit the figures per 100 are in.
  const amount = net === null ? null : counting && p.piece ? net * p.piece.each : net;
  const energy = amount !== null && p.per100 ? atGrams(p.per100.energy, amount) : null;
  const protein = amount !== null && p.per100 ? atGrams(p.per100.protein, amount) : null;
  /** Counted by something nobody weighed: every figure from it is a guess. */
  const about = counting && !!p.piece?.about;

  const from = p.implied ?? p.origin;
  const tags = [from && ORIGIN_LABEL[from], p.cuisine].filter(Boolean).join(", ");
  // Sliding is for a plain weight. With a bowl under it, the scale is what is being read.
  const step = counting ? 0.5 : measured ? 10 : 5;
  const max = counting ? 40 : 2000;

  return (
    <div className="amount">
      {p.head && (
        <header className="amount__bar">
          <AmountTitle name={p.name} sub={p.sub} />
          {p.onClose && <button type="button" className="key key--sm" onClick={p.onClose}>Put it back</button>}
        </header>
      )}

      {p.forms && p.forms.length >= 2 && (
        <div className="amount__slide" role="group" aria-label="Form" ref={forms} data-no-swipe>
          {p.forms.map((f) => (
            <button type="button" key={f.fdc_id} className="keys__k" aria-pressed={f.fdc_id === p.form}
              onClick={() => p.onForm?.(f.fdc_id)}>
              {formLabel(f)}
            </button>
          ))}
        </div>
      )}

      <div>
        <Reading text={shown} unit={what} keypad={p.keypad} autoFocus={p.autoFocus} faint={guess && !p.keypad}
          label={tared ? "What the scale reads, bowl and all, in grams"
            : counting && p.piece ? `How many ${pluralNoun(p.piece.noun)}`
            : measured ? "Millilitres" : "Grams of food"}
          onKey={(k) => setR((x) => press(x, k))}
          onPaste={(text) => { const d = pasted(text); if (d !== null) setR({ digits: d, from: "typed" }); }}
          onEnter={() => { if (net !== null && !p.saving) p.onCommit(); }} />
        {!tared && (
          <Ruler value={net ?? 0} step={step} max={max} notches={p.servings.map((s) => s.amount)}
            label={counting && p.piece ? `How many ${pluralNoun(p.piece.noun)}` : measured ? "Millilitres" : "Grams of food"}
            text={`${digitsOf(net ?? 0)} ${what}`} onChange={(n) => serve(n)} />
        )}
      </div>

      {p.piece && p.onCounting && (
        <div className="amount__slide" role="group" aria-label="Count or weigh" data-no-swipe>
          {(p.pieces && p.pieces.length > 1 ? p.pieces : [p.piece]).map((x) => (
            <button type="button" key={x.noun} className="keys__k" aria-pressed={counting && x.noun === p.piece?.noun}
              onClick={() => { p.onPiece?.(x.noun); p.onCounting?.(true, x.noun); }}>
              {pluralNoun(x.noun)}
            </button>
          ))}
          <button type="button" className="keys__k" aria-pressed={!counting} onClick={() => p.onCounting?.(false)}>
            {measured ? "millilitres" : "grams"}
          </button>
        </div>
      )}

      {p.servings.length > 0 && !tared && (
        <div className="amount__slide" role="group" aria-label="Servings" data-no-swipe>
          {p.servings.map((s, i) => (
            <button type="button" key={`${i}-${s.label}`} className="keys__k"
              aria-pressed={reading !== null && reading === Math.round(s.amount * 10) / 10}
              onClick={() => serve(s.amount)}>
              {s.label}
            </button>
          ))}
        </div>
      )}

      <Effect name={p.name} day={p.day} energy={energy} about={about} meal={p.meal}
        protein={protein && stateOf(protein) !== "unknown" ? `${rowFigure(protein)} g protein` : null} />

      {p.keypad && <Keypad onKey={(k) => setR((x) => press(x, k))} />}

      {about && p.piece && (
        <p className="note">
          One {p.piece.noun} taken as about {g(p.piece.each)} g{" "}
          <Info title="How a handful is guessed">
            <p>{p.piece.about}</p>
            <p>
              Hands differ, so it can be out by half either way. To use your own, weigh one
              handful once: switch to grams, type what it weighs, then choose Remember as one
              handful. It is counted at that weight from then on.
            </p>
          </Info>
        </p>
      )}
      {counting && p.piece && p.onForget && (
        <p className="note">
          One {p.piece.noun} is {p.piece.of ? `${p.piece.of}, ${g(p.piece.each)} g.` : `${g(p.piece.each)} g, as you weighed it.`}{" "}
          <button type="button" className="key key--text" onClick={p.onForget}>Forget it</button>
        </p>
      )}
      {counting && p.piece && p.onNameLadles && net !== null && net > 0 && (
        <form className="key-row amount__call"
          onSubmit={(e) => {
            e.preventDefault();
            const noun = called.trim().toLowerCase();
            if (!noun) return;
            setNaming(false); setCalled("");
            p.onNameLadles?.(noun, net);
          }}>
          {naming ? (
            <>
              <input className="field" value={called} maxLength={30} autoFocus
                onChange={(e) => setCalled(e.target.value)} placeholder="dosa" aria-label="What to call it" />
              <button type="submit" className="key" disabled={!called.trim()}>Save</button>
            </>
          ) : (
            <button type="button" className="key key--sm" onClick={() => setNaming(true)}>
              Call {g(net)} {nounFor(net, p.piece.noun)} one…
            </button>
          )}
        </form>
      )}

      {!measured && !counting && (
        <section className="amount__under" aria-label="Under the food">
          {tared && (
            <p className="sum tnum" aria-live="polite">
              <span>{reading === null ? "Type what the scale reads" : `${g(reading)} g on the scale`}</span>
              <span>less {off}, {g(tare)} g</span>
              {reading !== null && net === null && <b>That is no more than what is under it.</b>}
            </p>
          )}
          <div className="key-row">
            {!bowls && !tared && (
              <button type="button" className="key key--sm" aria-expanded={false} onClick={() => setBowls(true)}>
                Take off a bowl
              </button>
            )}
            {(bowls || tared) && p.vessels.map((v) => (
              <button type="button" key={v.id} className="keys__k amount__bowl" aria-pressed={p.ticked.includes(v.id)}
                onClick={() => {
                  setTicked((ids) => (ids.includes(v.id) ? ids.filter((x) => x !== v.id) : [...ids, v.id]));
                  setR(ticking);
                }}>
                {v.name}, <span className="tnum">{g(v.grams)} g</span>
              </button>
            ))}
            {(bowls || tared) && (
              <button type="button" className="key key--sm" onClick={p.onManageVessels}>
                {p.vessels.length === 0 ? "Weigh a bowl empty" : "Your bowls"}
              </button>
            )}
            {!!p.measureNouns?.length && p.onRemember && net !== null && r.from !== "guess" && (
              naming ? p.measureNouns.map((n) => (
                <button type="button" key={n} className="key key--sm" onClick={() => { setNaming(false); p.onRemember?.(n, net); }}>
                  one {n}
                </button>
              )) : (
                <button type="button" className="key key--sm" aria-expanded={false} onClick={() => setNaming(true)}>
                  Remember {g(net)} g as one…
                </button>
              )
            )}
          </div>
        </section>
      )}

      {/* Not asked of a snack, which is nearly always out of a pack, nor of a
          pack with a barcode, which has no cuisine. */}
      {p.meal !== "snack" && p.implied !== "packaged" && (
        <section className="amount__from" aria-label="Where it came from, and its cuisine">
          <button type="button" className="line" aria-expanded={tagging} onClick={() => setTagging((t) => !t)}>
            <span>
              <span className="line__name">{tags || "Where it came from, and its cuisine"}</span>
              <span className="line__sub">{!tags ? "Not said" : p.recalledNote ? "As last time" : "For this helping"}</span>
            </span>
            <span className="key key--sm" aria-hidden>{tagging ? "Done" : tags ? "Change" : "Say"}</span>
          </button>
          {tagging && (
            <TagPicker origin={p.origin} cuisine={p.cuisine} onChange={p.onTags} recalledNote={p.recalledNote}
              origins={p.implied ? [] : undefined} />
          )}
        </section>
      )}

      {p.foot && <div className="amount__foot">{p.foot}</div>}

      <div className="amount__action">
        {p.error && <p className="alert" role="alert">{p.error}</p>}
        <button type="button" className="key key--main key--wide" onClick={p.onCommit} disabled={p.saving || net === null}>
          {p.saving ? "Adding…" : addPortionLabel(p.meal, net, unit, counting ? p.piece?.noun : undefined)}
        </button>
      </div>
    </div>
  );
}

/** The food the amount is for, and a line under it. */
export function AmountTitle(p: { name: string; sub: ReactNode }) {
  return (
    <span className="amount__title">
      <span className="amount__name">{p.name}</span>
      {p.sub && <span className="amount__sub">{p.sub}</span>}
    </span>
  );
}

/**
 * The day with this helping in it: what is there already, then what this adds,
 * against the figure the day is read by. In its place among the meals, so it
 * is the length it will be on Today.
 */
function Effect({ name, day, energy, protein, about, meal }: {
  name: string;
  day: DayView | null;
  energy: DailyTotal | null;
  protein: string | null;
  about: boolean;
  meal: Meal;
}) {
  const adds = energy === null || stateOf(energy) === "unknown" ? 0 : energy.lower;
  const total = day?.totals.find((t) => t.id === 1008);
  const line = total ? against(total, day?.energy_target ?? null) : null;
  const had = day === null ? [] : MEALS.flatMap((m) => [
    ...day.entries.filter((e) => e.meal === m).map((e) => ({
      id: e.id, name: displayName(e), kcal: day.breakdowns.find((b) => b.entry_id === e.id)?.energy?.lower ?? 0,
    })),
    ...(m === meal ? [{ id: "new", name, kcal: adds }] : []),
  ]).filter((x) => x.kcal > 0);
  const sum = had.reduce((n, x) => n + x.kcal, 0);
  const max = Math.max(sum, line?.value ?? 0) * 1.04;
  const colours = foodColours(had.map((x) => x.name));

  return (
    <section className="effect" aria-live="polite">
      <p className="effect__words">
        <b className="fig">{energy ? `${about ? "about " : ""}${rowFigure(energy)}` : ""}</b>
        {energy && rowFigure(energy) !== "—" && " kcal"}
        {protein && <span>, {protein}</span>}
        {energy && rowFigure(energy) === "—" && <span> No energy figure for this food</span>}
      </p>
      {/* With nothing to read it against and nothing else in the day, a full bar would say nothing. */}
      {day !== null && max > 0 && (line !== null || had.length > 1) && (
        <>
          <div className="effect__day" aria-hidden>
            {had.map((x, i) => (
              <i key={x.id} className={x.id === "new" ? "is-new" : undefined}
                style={{ width: `${(x.kcal / max) * 100}%`, background: x.id === "new" ? foodColour(name) : colours[i] }} />
            ))}
            {line && <span className="effect__line" style={{ "--x": `${(line.value / max) * 100}%` } as CSSProperties} />}
          </div>
          <p className="effect__sum tnum">
            <span>{Math.round(sum).toLocaleString()} kcal in the day with this</span>
            {line && <span>{line.said}</span>}
          </p>
        </>
      )}
    </section>
  );
}

/**
 * A supplement, counted and never weighed. Whole ones a press at a time, and a
 * half below one, for a tablet split in two.
 */
export function Dose(p: {
  units: string;
  onUnits: (units: string) => void;
  noun: string;
  /** How many units the panel is written per. */
  perUnits: number;
  meal: Meal;
  saving: boolean;
  error?: string | null;
  onCommit: () => void;
  head?: ReactNode;
}) {
  const n = Number(p.units);
  const count = Number.isFinite(n) && n > 0 ? n : 1;
  const unit = `${p.noun}${count === 1 ? "" : "s"}`;
  return (
    <div className="amount">
      {p.head}
      <div className="dose">
        <button type="button" className="key dose__step" aria-label={`One ${p.noun} fewer`}
          disabled={count <= 0.5} onClick={() => p.onUnits(String(count > 1 ? count - 1 : 0.5))}>
          <svg width="24" height="24" viewBox="0 0 18 18" aria-hidden><path d="M2 7.6h14v2.8H2z" fill="currentColor" /></svg>
        </button>
        <span className="dose__n" aria-live="polite">
          <span className="fig">{count === 0.5 ? "½" : String(count)}</span>
          <span className="dose__u">{unit}</span>
        </span>
        <button type="button" className="key dose__step" aria-label={`One ${p.noun} more`}
          onClick={() => p.onUnits(String(count < 1 ? 1 : count + 1))}>
          <svg width="24" height="24" viewBox="0 0 18 18" aria-hidden>
            <path d="M7.6 2h2.8v5.6H16v2.8h-5.6V16H7.6v-5.6H2V7.6h5.6z" fill="currentColor" />
          </svg>
        </button>
      </div>
      {p.perUnits !== 1 && <p className="note">Its panel is written per {p.perUnits} {p.noun}s.</p>}
      <div className="amount__action">
        {p.error && <p className="alert" role="alert">{p.error}</p>}
        <button type="button" className="key key--main key--wide" onClick={p.onCommit} disabled={p.saving}>
          {p.saving ? "Adding…" : `Add ${count} ${unit} to ${p.meal}`}
        </button>
      </div>
    </div>
  );
}

/** "Steel katori", "Steel katori and Dinner thali". */
function listed(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** One decimal at most: scales read to a gram, and a katori's weight to half of one. */
const g = (n: number) => (Math.round(n * 10) / 10).toLocaleString();
