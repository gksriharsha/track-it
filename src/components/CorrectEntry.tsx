/**
 * Correcting what a day already recorded.
 *
 * A logged entry keeps the nutrition it had when it was logged, so nothing
 * changes it by accident. That is only honest if a real mistake can still be
 * fixed, which is what this is: the deliberate way in. Every change here is
 * stored as a correction and dated, rather than blended into the original.
 *
 * Different mistakes get different remedies, because they are not the same
 * mistake: the amount was wrong, one ingredient was, one figure was, or the
 * food itself was wrong and has since been fixed. One is asked about at a
 * time, and each is set as two columns: what it was, and what it will be.
 */
import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import {
  correctComponent,
  correctEntryAmount,
  correctEntryValue,
  getEntrySnapshot,
  listNutrients,
  refreezeEntry,
} from "../api";
import type {
  CorrectableKind,
  DailyTotal,
  EntryPartView,
  EntrySnapshotView,
  NutrientMeta,
  NutrientValue,
} from "../types";
import { partsTotal } from "../lib/energy";
import { provenanceText } from "../lib/entryText";
import { displayName } from "../lib/foodForms";
import { displayUnit, fmtAmount, stateOf } from "../lib/nutrient";
import { nounFor } from "../lib/pieces";
import { Field } from "./Label";
import Ruler from "./Ruler";
import "./Entry.css";

const ENERGY = 1008;

/** The recorded value in words, so the user can see what they are replacing. */
function said(v: NutrientValue | undefined, magnitude: string): string {
  if (!v) return "nothing recorded";
  const unit = displayUnit(magnitude);
  switch (v.kind) {
    case "measured":
      return `${round(v.amount)} ${unit}`;
    case "measured_zero":
    case "assumed_zero":
      return "none";
    case "below_loq":
      return `less than ${round(v.upper)} ${unit}`;
    case "label_zero":
      return `a label zero, under ${round(v.upper)} ${unit}`;
    case "trace":
      return `a trace, under ${round(v.upper)} ${unit}`;
    default:
      return "nobody knew";
  }
}

function round(n: number): string {
  if (!Number.isFinite(n)) return "—";
  return n >= 100 ? n.toFixed(0) : n >= 1 ? n.toFixed(1) : n.toFixed(3);
}

/** An amount as it is spoken of: 285, 45, 1.5. */
const plain = (n: number) => String(Math.round(n * 100) / 100);

/** What an imported row with no weight is stored as (`NOMINAL_G` in store.rs): one portion of itself. */
const NOMINAL_G = 100;

/**
 * How much was had, in the unit it is corrected in: ml for a drink, where the
 * grams beside them are only what its sums ran on, and portions for an import
 * that gave no weight.
 */
const recordedIn = (s: EntrySnapshotView) =>
  s.ml ?? s.pieces ?? (s.nominal_g && s.grams !== null ? s.grams / NOMINAL_G : s.grams) ?? s.units ?? 0;

/** A total over the whole entry, by the rule every total follows: never 0 for what is not known. */
function came(t: DailyTotal | null, unit: string): string {
  if (t === null || stateOf(t) === "unknown") return "—";
  if (t.lower === 0 && t.upper !== 0) return t.upper === null ? "—" : `under ${fmtAmount(t.upper, unit)}`;
  return `${stateOf(t) === "partial" ? "≥" : ""}${fmtAmount(t.lower, unit)}`;
}

const KINDS: { id: CorrectableKind; label: string }[] = [
  { id: "measured", label: "A number" },
  { id: "label_zero", label: "The pack says 0" },
  { id: "below_loq", label: "Less than" },
  { id: "trace", label: "A trace" },
  { id: "unknown", label: "Nobody knew" },
];

type Remedy = "amount" | "part" | "value" | "again";

export default function CorrectEntry({
  entryId,
  onChanged,
  onBack,
  showProvenance,
  about,
  hasEnergy,
  sure,
}: {
  entryId: string;
  onChanged: () => void;
  /** Back to the entry. */
  onBack: () => void;
  /** Whether to open on the history of these numbers. False where the sheet already says it. */
  showProvenance: boolean;
  /** What the amount leans on, in words: "of a 1,680 g pot, weighed in Steel katori". */
  about: string;
  /** False for water and a tablet that states none, which have no energy to say anything of. */
  hasEnergy: boolean;
  /** How much of its energy is known, when it is not simply a figure. */
  sure: string | null;
}) {
  const [snap, setSnap] = useState<EntrySnapshotView | null>(null);
  const [nutrients, setNutrients] = useState<NutrientMeta[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** What the last correction did, until something else is typed or pressed. */
  const [done, setDone] = useState<string | null>(null);
  const [remedy, setRemedy] = useState<Remedy>("amount");

  const [amount, setAmount] = useState("");
  const [part, setPart] = useState(0);
  const [nutrientId, setNutrientId] = useState<number | null>(null);
  const [kind, setKind] = useState<CorrectableKind>("measured");
  const [figure, setFigure] = useState("");
  /** Which ingredient of the helping is being changed, and to how much: null while it is as recorded. */
  const [inPart, setInPart] = useState(0);
  const [inGrams, setInGrams] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const s = await getEntrySnapshot(entryId);
      setSnap(s);
      setAmount(String(recordedIn(s)));
      setError(null);
      return s;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    }
  }, [entryId]);

  useEffect(() => {
    void load();
    listNutrients().then(setNutrients, () => {});
  }, [load]);

  useEffect(() => {
    if (!snap) return;
    const weighed = snap.parts.filter((x) => x.grams !== null);
    setInPart((cur) => (weighed.some((x) => x.ordinal === cur) ? cur : (weighed[0]?.ordinal ?? 0)));
  }, [snap]);

  const back = <button type="button" className="key entry-back" onClick={onBack}>Back</button>;
  if (!snap) {
    return (
      <>
        {error ? <p className="alert" role="alert">{error}</p>
          : <p className="note" role="status">Reading what this day recorded…</p>}
        <div className="entry-foot">{back}</div>
      </>
    );
  }

  const counted = snap.units != null;
  const measured = snap.ml != null;
  // Pieces off a pack that counts its serving are corrected as a count, in
  // the name the piece had when they were logged.
  const pieced = snap.pieces != null && !!snap.piece_noun;
  const unweighed = !!snap.nominal_g;
  const nounAt = (n: number) => counted
    ? nounFor(n, snap.unit_noun ?? "unit")
    : pieced ? nounFor(n, snap.piece_noun ?? "") : measured ? "ml" : unweighed ? nounFor(n, "portion") : "g";
  const recorded = recordedIn(snap);
  const weighedParts = snap.parts.filter((x) => x.grams !== null);
  const ingredient = weighedParts.find((x) => x.ordinal === inPart) ?? weighedParts[0];
  const inWas = ingredient?.grams ?? 0;
  const inText = inGrams ?? plain(inWas);
  const chosen = snap.parts[part] ?? snap.parts[0];
  // Values are stored on the basis their part is measured in, and a person
  // typing a figure has to be told which. Getting this wrong by a factor of the
  // serving size is the easiest mistake available here.
  // A drink's values were divided by its serving counted at a gram a ml, so
  // per 100 g of it is per 100 ml — the unit it is measured in.
  const basis = chosen?.servings != null ? "per serving" : measured ? "per 100 ml" : unweighed ? "per portion" : "per 100 g";
  const meta = nutrients.find((n) => n.id === nutrientId);
  const current = chosen?.values.find((v) => v.nutrient_id === nutrientId)?.value;

  /** The entry's parts as they would be, or null while what is typed cannot be used. */
  const next = ((): EntryPartView[] | null => {
    if (remedy === "amount") {
      const n = Number(amount);
      const by = recorded > 0 ? n / recorded : 0;
      return by > 0 ? snap.parts.map((x) => ({
        ...x,
        grams: x.grams === null ? null : x.grams * by,
        servings: x.servings === null ? null : x.servings * by,
      })) : null;
    }
    if (remedy === "part") {
      const n = Number(inText);
      return n > 0 ? snap.parts.map((x) => (x === ingredient ? { ...x, grams: n } : x)) : null;
    }
    if (remedy === "again" || !chosen || nutrientId === null) return null;
    const n = Number(figure);
    if (kind !== "unknown" && (figure.trim() === "" || !(n >= 0))) return null;
    const value: NutrientValue = kind === "unknown" ? { kind: "absent" }
      : kind === "measured" ? { kind, amount: n } : { kind, upper: n };
    const others = chosen.values.filter((v) => v.nutrient_id !== nutrientId);
    return snap.parts.map((x) => (x === chosen ? { ...x, values: [...others, { nutrient_id: nutrientId, value }] } : x));
  })();
  const totalId = remedy === "value" ? nutrientId ?? ENERGY : ENERGY;
  const totalUnit = remedy === "value" ? meta?.magnitude ?? "" : "kcal";
  const total = came(partsTotal(snap.parts, totalId), totalUnit);
  const willTotal = next && came(partsTotal(next, totalId), totalUnit);

  async function run(work: () => Promise<void>, say: (s: EntrySnapshotView) => string) {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await work();
      const s = await load();
      if (s) setDone(say(s));
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  /** Anything typed or pressed answers what was said about the last correction. */
  const fresh = () => { setDone(null); setError(null); };

  const correctAmount = () => {
    const n = Number(amount);
    const was = `${plain(recorded)} ${nounAt(recorded)}`;
    void run(async () => {
      if (!Number.isFinite(n) || n <= 0) throw new Error("Enter an amount above zero.");
      await correctEntryAmount(
        entryId,
        counted || measured || pieced ? null : unweighed ? n * NOMINAL_G : n,
        counted ? n : null,
        measured ? n : null,
        pieced ? n : null,
      );
    }, () => `Amount corrected. It was ${was} and is now ${plain(n)} ${nounAt(n)}.`);
  };

  const correctPart = (leaveOut: boolean) => {
    const n = Number(inText);
    const target = ingredient;
    if (!target) return;
    void run(async () => {
      if (leaveOut) {
        await correctComponent(entryId, target.ordinal, null);
        setInPart(weighedParts.find((x) => x !== target)?.ordinal ?? 0);
      } else {
        if (!Number.isFinite(n) || n <= 0) throw new Error("Enter an amount above zero, or leave it out.");
        await correctComponent(entryId, target.ordinal, n);
      }
      setInGrams(null);
    }, () => leaveOut
      ? `${displayName(target)} left out. There was ${plain(inWas)} g of it.`
      : `${displayName(target)} corrected. It was ${plain(inWas)} g and is now ${plain(n)} g.`);
  };

  const correctValue = () => {
    if (!chosen || nutrientId === null || !meta) return;
    const was = said(current, meta.magnitude);
    void run(async () => {
      const n = kind === "unknown" ? null : Number(figure);
      if (n !== null && (!Number.isFinite(n) || n < 0)) throw new Error("Enter a number, zero or above.");
      await correctEntryValue(
        entryId,
        chosen.ordinal,
        nutrientId,
        kind,
        kind === "measured" ? n : null,
        kind === "measured" || kind === "unknown" ? null : n,
      );
      setFigure("");
    }, (s) => {
      const now = s.parts.find((x) => x.ordinal === chosen.ordinal)?.values.find((v) => v.nutrient_id === nutrientId)?.value;
      return `${meta.short_name} corrected, ${basis}. It was: ${was}. It is now: ${said(now, meta.magnitude)}.`;
    });
  };

  const workOut = () => void run(
    () => refreezeEntry(entryId),
    (s) => hasEnergy
      ? `Worked out again. It was ${total} and is now ${came(partsTotal(s.parts, ENERGY), "kcal")}.`
      : "Worked out again from the current data.",
  );

  const remedies: { id: Remedy; label: string }[] = [
    { id: "amount", label: "Amount" },
    ...(weighedParts.length > 1 ? [{ id: "part" as const, label: "Ingredient" }] : []),
    { id: "value", label: "One figure" },
    { id: "again", label: "Everything" },
  ];
  const n = Number(amount);

  return (
    <>
      {showProvenance && <p className="note">{provenanceText(snap)}</p>}

      <div>
        <h3 className="entry-ask__q" id={`wrong-${entryId}`}>What was wrong?</h3>
        <div className="keys entry-tight" role="group" aria-labelledby={`wrong-${entryId}`}>
          {remedies.map((r) => (
            <button key={r.id} type="button" className="keys__k" aria-pressed={remedy === r.id}
              onClick={() => { setRemedy(r.id); fresh(); }}>{r.label}</button>
          ))}
        </div>
      </div>

      {remedy === "amount" && (
        <>
          <Pairs>
            <Pair name={`How much ${counted ? "was taken" : measured || pieced ? "was had" : "was eaten"}`}
              was={<>{plain(recorded)} <small>{nounAt(recorded)}</small></>} say={about}>
              <input className="field tnum" inputMode="decimal" value={amount}
                aria-label={`How much it will say ${counted ? "was taken" : measured || pieced ? "was had" : "was eaten"}, in ${nounAt(2)}`}
                onChange={(ev) => { setAmount(ev.target.value); fresh(); }} />
              <small>{nounAt(n)}</small>
            </Pair>
            {hasEnergy && <Total name="Energy" was={total} will={willTotal} say={sure} />}
          </Pairs>
          {recorded > 0 && (
            <Ruler value={n > 0 ? n : 0} step={counted || pieced || unweighed ? 0.5 : recorded >= 500 ? 5 : 1}
              max={Math.max(n || 0, Math.ceil(recorded * 3), 10)}
              notches={[recorded]} label="The amount it will be" text={`${plain(n || 0)} ${nounAt(n)}`}
              onChange={(v) => { setAmount(plain(v)); fresh(); }} />
          )}
          <p className="panel__note">
            Everything it was made of is rescaled by the same amount. The figures
            themselves are left exactly as they were recorded.
          </p>
        </>
      )}

      {/* More or less of one ingredient, or none, for the day something was
          swapped or left out. What went in instead is an entry of its own. */}
      {remedy === "part" && ingredient && (
        <>
          <div className="fields">
            <Field label="Which ingredient" hint="This once">
              <select className="field entry-pick" value={ingredient.ordinal}
                onChange={(ev) => { setInPart(Number(ev.target.value)); setInGrams(null); fresh(); }}>
                {weighedParts.map((x) => (
                  <option key={x.ordinal} value={x.ordinal}>{displayName(x)}</option>
                ))}
              </select>
            </Field>
          </div>
          <Pairs>
            <Pair name={displayName(ingredient)} was={<>{plain(inWas)} <small>g</small></>}>
              <input className="field tnum" inputMode="decimal" aria-label="Grams of it in this helping"
                value={inText} onChange={(ev) => { setInGrams(ev.target.value); fresh(); }} />
              <small>g</small>
            </Pair>
            {hasEnergy && <Total name="Energy" was={total} will={willTotal} say={sure} />}
          </Pairs>
          <Ruler value={Number(inText) > 0 ? Number(inText) : 0} step={inWas < 20 ? 0.5 : 1}
            max={Math.max(Number(inText) || 0, Math.ceil(inWas * 3), 10)}
            notches={[inWas]} label={`Grams of ${displayName(ingredient)} it will be`} text={`${inText} grams`}
            onChange={(v) => { setInGrams(plain(v)); fresh(); }} />
          <button type="button" className="key" onClick={() => correctPart(true)} disabled={busy}>
            Leave out {displayName(ingredient)}
          </button>
        </>
      )}

      {remedy === "value" && (
        <>
          <div className="fields">
            {snap.parts.length > 1 && (
              <Field label="Which part">
                <select className="field entry-pick" value={snap.parts.indexOf(chosen)}
                  onChange={(ev) => { setPart(Number(ev.target.value)); fresh(); }}>
                  {snap.parts.map((x, i) => <option key={x.ordinal} value={i}>{displayName(x)}</option>)}
                </select>
              </Field>
            )}
            <Field label="Which nutrient">
              <select className="field entry-pick" value={nutrientId ?? ""}
                onChange={(ev) => { setNutrientId(ev.target.value === "" ? null : Number(ev.target.value)); fresh(); }}>
                <option value="">Choose a nutrient…</option>
                {nutrients.map((x) => <option key={x.id} value={x.id}>{x.short_name}</option>)}
              </select>
            </Field>
            {nutrientId != null && meta && (
              <Field label="What it should say" tall group>
                <div className="keys keys--wrap">
                  {KINDS.map((k) => (
                    <button key={k.id} type="button" className="keys__k" aria-pressed={kind === k.id}
                      onClick={() => { setKind(k.id); fresh(); }}>{k.label}</button>
                  ))}
                </div>
              </Field>
            )}
          </div>
          {nutrientId != null && meta && (
            <Pairs>
              <Pair name={`${meta.short_name}, ${basis}`}
                was={current?.kind === "measured"
                  ? <>{round(current.amount)} <small>{displayUnit(meta.magnitude)}</small></>
                  : said(current, meta.magnitude)}
                long={!current || current.kind !== "measured"}>
                {kind === "unknown" ? <span className="entry-pairs__words">nobody knew</span> : (
                  <>
                    {kind !== "measured" && <small>under</small>}
                    <input className="field tnum" inputMode="decimal" value={figure}
                      aria-label={`${kind === "measured" ? "Amount" : "Upper limit"} in ${displayUnit(meta.magnitude)} ${basis}`}
                      onChange={(ev) => { setFigure(ev.target.value); fresh(); }} />
                    <small>{displayUnit(meta.magnitude)}</small>
                  </>
                )}
              </Pair>
              <Total name="In the whole entry" was={total} will={willTotal} say={nutrientId === ENERGY && hasEnergy ? sure : null} />
            </Pairs>
          )}
        </>
      )}

      {remedy === "again" && (
        <>
          <Pairs>
            <Pair name={hasEnergy ? "Energy, and every other figure" : "Every figure"}
              was={hasEnergy ? `${total}, as recorded` : "as recorded"} long say={sure && sure.charAt(0).toUpperCase() + sure.slice(1)} sayOfWas>
              <span className="entry-pairs__words">from the current data</span>
            </Pair>
          </Pairs>
          <p className="note">
            If you have since fixed the food or the recipe this came from, this
            works the entry out again from what it says now. Every other day stays
            as it is.
          </p>
        </>
      )}

      <div className="entry-foot">
        {error && <p className="alert" role="alert">{error}</p>}
        <p className={done ? "entry-said" : "vh"} role="status">{done}</p>
        <div className="entry-foot__pair">
          {back}
          {remedy === "amount" && (
            <button type="button" className="key key--main" onClick={correctAmount}
              disabled={busy || amount.trim() === "" || n === recorded}>
              {n > 0 && n !== recorded ? `Correct to ${plain(n)} ${nounAt(n)}` : "Correct the amount"}
            </button>
          )}
          {remedy === "part" && ingredient && (
            <button type="button" className="key key--main" onClick={() => correctPart(false)}
              disabled={busy || inText.trim() === "" || inText === plain(inWas)}>
              {Number(inText) > 0 && inText !== plain(inWas)
                ? `Correct to ${plain(Number(inText))} g` : "Correct the ingredient"}
            </button>
          )}
          {remedy === "value" && (
            <button type="button" className="key key--main" onClick={correctValue}
              disabled={busy || !meta || !chosen || (kind !== "unknown" && figure.trim() === "")}>
              Correct the figure
            </button>
          )}
          {remedy === "again" && (
            <button type="button" className="key key--main" onClick={workOut} disabled={busy}>
              Work this entry out again
            </button>
          )}
        </div>
      </div>
    </>
  );
}

/** Two columns, as a pack prints per serving beside per container. */
function Pairs({ children }: { children: ReactNode }) {
  return (
    <div className="entry-pairs">
      <div className="entry-pairs__head" aria-hidden><span>Was</span><span>Will be</span></div>
      {children}
    </div>
  );
}

function Pair(p: {
  name: string;
  was: ReactNode;
  long?: boolean;
  say?: string | null;
  /** The note is about the recorded figure only, so it stays in that column. */
  sayOfWas?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="entry-pairs__row" role="group" aria-label={p.name}>
      <span className="entry-pairs__name">{p.name}</span>
      <span className={p.long ? "entry-pairs__words" : "entry-pairs__fig fig"}><span className="vh">Was </span>{p.was}</span>
      <span className="entry-pairs__fig entry-pairs__will fig">{p.children}</span>
      {p.say && <span className={p.sayOfWas ? "entry-pairs__say is-was" : "entry-pairs__say"}>{p.say}</span>}
    </div>
  );
}

/** What the change does to the whole entry. */
function Total(p: { name: string; was: string; will: string | null; say: string | null }) {
  const [was, will] = [p.was, p.will ?? "—"].map((text) => {
    const at = text.lastIndexOf(" ");
    return at === -1 ? text : <>{text.slice(0, at)} <small>{text.slice(at + 1)}</small></>;
  });
  return (
    <Pair name={p.name} was={was} say={p.say && p.say.charAt(0).toUpperCase() + p.say.slice(1)} sayOfWas>
      <span aria-live="polite"><span className="vh">Will be </span>{will}</span>
    </Pair>
  );
}
