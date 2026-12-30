import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { humanDate, logHomeDish } from "../api";
import { LABEL_NUTRIENTS, type Meal, type Measure, type Origin, type Vessel } from "../types";
import { copyText } from "../lib/copyText";
import { homeDishPrompt, parseUnifiedDishes } from "../lib/homeDish";
import { homeDraft, homePortion, type HomeDraft, type PortionMode } from "../lib/homePortion";
import { useKeepAwake } from "../lib/awake";
import { plural } from "../lib/nutrient";
import Glyph from "./Glyph";
import { Field } from "./Label";
import Sheet from "./Sheet";
import { Subtraction, Total } from "./WeightField";
import "../screens/Cooking.css";

interface DishItem {
  draft: HomeDraft;
  assumptions: string;
  ignored: string[];
  logged: boolean;
}

type Review = { raw: string; items: DishItem[]; active: number };

const primary = [1008, 1003, 1005, 1004];
const fields = [...primary.map(id => LABEL_NUTRIENTS.find(n => n.id === id)!),
  ...LABEL_NUTRIENTS.filter(n => !primary.includes(n.id))];
const shortNames: Record<number, string> = { 1005: "Carbs", 1004: "Fat", 1079: "Fiber" };
const ORIGINS: { id: Origin; label: string }[] = [
  { id: "home", label: "Home" },
  { id: "ordered_in", label: "Ordered in" },
  { id: "eaten_out", label: "Eaten out" },
];
const LADLE_COUNTS = ["0.5", "1", "1.5", "2"];
const format = (n: number) => n > 0 && n < 0.01 ? "<0.01" : n.toLocaleString(undefined, { maximumFractionDigits: 2 });
const readPaste = (raw: string) => ({ raw, parsed: parseUnifiedDishes(raw) });

/**
 * A dish an assistant estimated, brought in as its JSON answer.
 *
 * Four steps on one line, all named from the start: copy the prompt, paste the
 * answer, check it, weigh a helping. A step behind closes to what it holds.
 * One answer can hold several dishes, each checked, weighed and saved on its
 * own as a food per 100 g, so another helping of any size can be logged later.
 */
export default function HomeDish(p: {
  open: boolean;
  onClose: () => void;
  date: string;
  meal: Meal;
  search: string;
  vessels: Vessel[];
  ladles: Measure[];
  onManageVessels: () => void;
  onLogged: (id: string, name: string, grams: number, closeSheet?: boolean) => void;
}) {
  const [description, setDescription] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [manualCopy, setManualCopy] = useState(false);
  const [paste, setPaste] = useState(() => readPaste(""));
  const [review, setReview] = useState<Review | null>(null);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = useRef<HTMLDivElement>(null);
  const desc = description ?? p.search;
  const { raw, parsed } = paste;
  const current = review && !editing ? review.items[review.active] : null;
  const draft = current?.draft ?? null;
  const result = draft && homePortion(draft, p.vessels, p.date, p.meal, p.ladles);
  const ready = result?.input;
  const mode: PortionMode = result?.mode ?? "net";
  useKeepAwake(p.open && mode === "bowl");

  useLayoutEffect(() => {
    if (p.open) start.current?.closest(".sheet__body")?.scrollTo(0, 0);
  }, [p.open, editing, !!review, review?.active]);

  function apply({ raw, parsed: answer }: typeof paste) {
    if (!answer.ok) return;
    const defaultLadle = p.ladles[0]?.noun ?? "";
    setReview({
      raw,
      active: 0,
      items: answer.dishes.map((d) => ({
        draft: { ...homeDraft(d.dish), ladleNoun: defaultLadle },
        assumptions: d.assumptions,
        ignored: d.dish.ignored,
        logged: false,
      })),
    });
    setEditing(false);
    setError(null);
  }

  function change(patch: Partial<HomeDraft>) {
    if (!review || saving) return;
    setReview({
      ...review,
      items: review.items.map((item, i) =>
        i === review.active ? { ...item, draft: { ...item.draft, ...patch } } : item,
      ),
    });
    setError(null);
  }

  function setMode(next: PortionMode) {
    if (next === "ladle") {
      const ladleNoun = draft?.ladleNoun && p.ladles.some((l) => l.noun === draft.ladleNoun)
        ? draft.ladleNoun
        : (p.ladles[0]?.noun ?? "");
      change({ mode: "ladle", withBowl: false, ladleNoun });
    } else {
      change({ mode: next, withBowl: next === "bowl" });
    }
  }

  async function save() {
    if (!ready || saving || !review) return;
    setSaving(true);
    setError(null);
    try {
      const id = await logHomeDish(ready);
      const nextItems = review.items.map((it, i) => i === review.active ? { ...it, logged: true } : it);
      const nextUnlogged = nextItems.findIndex((it) => !it.logged);
      if (nextUnlogged >= 0) {
        setReview({ ...review, items: nextItems, active: nextUnlogged });
        p.onLogged(id, ready.name, ready.grams, false);
      } else {
        setReview(null);
        setPaste(readPaste(""));
        setDescription(null);
        setCopied(null);
        setManualCopy(false);
        p.onLogged(id, ready.name, ready.grams, true);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  const nutrientRow = ({ id, name, unit }: typeof fields[number]) => {
    if (!draft || !result) return null;
    const p100 = result.per100[id];
    const value = result.scaled[id];
    return (
      <div className="ck-nut" key={id}>
        <label htmlFor={`home-${id}`}>{shortNames[id] ?? name} <span>{unit}</span></label>
        <input id={`home-${id}`} className="field tnum" inputMode="decimal" placeholder="—"
          value={draft.values[id] ?? ""} aria-invalid={result.invalid.includes(id)}
          onChange={e => change({ values: { ...draft.values, [id]: e.target.value } })} />
        <span className="ck-nut__fig is-saved fig">{p100 === undefined ? "—" : format(p100)}</span>
        <span className="ck-nut__fig fig">{value === undefined ? "—" : format(value)}</span>
      </div>
    );
  };

  const logged = review ? review.items.filter((i) => i.logged).length : 0;
  const wasCopied = copied !== null && copied === desc;
  const checked = !!draft && !!result && draft.name.trim() !== "" && !!result.basis
    && result.invalid.length === 0 && Object.keys(result.per100).length > 0;
  /** A bowl picked here has been deleted since. */
  const missing = !!draft && draft.selected.some(id => !p.vessels.some(v => v.id === id));
  const manage = (label = "Bowls and ladles") => (
    <button type="button" className="key key--text" onClick={p.onManageVessels}>{label}</button>
  );

  return (
    <Sheet open={p.open} onClose={p.onClose} size="full" title="Paste a dish">
      <div className="ck-steps" ref={start}>
        {!review || !current || !draft || !result ? (
          <>
            <Step title="Copy the prompt" state={wasCopied ? "done" : "now"}>
              <p className="note">
                Paste it into ChatGPT or any LLM. A dish name, Instagram reel, YouTube link or description is enough to
                ask about.
              </p>
              <input className="field" value={desc} placeholder="Paneer butter masala, or a link" aria-label="Dish, link, or notes"
                onChange={e => { setDescription(e.target.value); setManualCopy(false); }} />
              <button type="button" className={wasCopied ? "key" : "key key--main"} onClick={async () => {
                const ok = await copyText(homeDishPrompt(desc));
                setCopied(ok ? desc : null);
                setManualCopy(!ok);
              }}>
                {wasCopied ? "Copy it again" : "Copy the prompt"}
              </button>
              {wasCopied && <p className="note" role="status">Prompt copied. Bring the JSON it answers with back here.</p>}
              {manualCopy && (
                <>
                  <p className="alert" role="alert">The prompt could not be copied. Select it here and copy it by hand.</p>
                  <textarea readOnly className="field" rows={5} aria-label="The prompt" onFocus={e => e.target.select()}
                    value={homeDishPrompt(desc)} />
                </>
              )}
            </Step>

            <Step title={<label htmlFor="home-json">Paste the answer</label>} state={wasCopied || raw.trim() !== "" ? "now" : "next"}>
              <p className="note">One dish, or a JSON array of several.</p>
              <textarea className="field ck-json" id="home-json" value={raw} spellCheck={false}
                autoCapitalize="off" autoCorrect="off" rows={6} aria-invalid={!parsed.ok && raw.trim() !== ""}
                placeholder={'{\n  "name": "Dal",\n  "grams": 100,\n  "calories": 120,\n  "protein_g": 6\n}'}
                onChange={e => {
                  const next = readPaste(e.target.value);
                  setPaste(next);
                  if (!editing) apply(next);
                }} />
              {!parsed.ok && raw.trim() !== "" && <p className="alert" role="alert">{parsed.error}</p>}
              {review && (
                <div className="key-row">
                  <button type="button" className="key key--main" disabled={!parsed.ok || raw === review.raw} onClick={() => apply(paste)}>
                    Use this JSON instead
                  </button>
                  <button type="button" className="key" onClick={() => { setPaste(readPaste(review.raw)); setEditing(false); }}>
                    Keep what I had
                  </button>
                </div>
              )}
            </Step>
            <Step title="Check it" state="next" />
            <Step title="Weigh your helping" state="next" last />
          </>
        ) : (
          <>
            {wasCopied && <Step title="Copy the prompt" state="done" />}
            <Step title="Paste the answer" state="done" said={`${plural(review.items.length, "dish", "dishes")} read`}
              action={<button type="button" className="key key--sm" disabled={saving} onClick={() => setEditing(true)}>Edit JSON</button>} />

            <fieldset disabled={saving} className="ck-steps__form">
              {/* Only the person can check it: weighing a helping is them moving on. */}
              <Step title="Check it" state={checked && result.grams ? "done" : "now"}>
                {review.items.length > 1 && (
                  <>
                    <p className="note tnum">{logged} of {review.items.length} dishes logged</p>
                    <div className="keys keys--wrap" role="group" aria-label="Dishes in this answer">
                      {review.items.map((item, i) => (
                        <button key={i} type="button" className="keys__k ck-dish" aria-pressed={i === review.active}
                          onClick={() => { setReview({ ...review, active: i }); setError(null); }}>
                          {item.logged && <Glyph name="tick" size={16} />}
                          {item.draft.name.trim() || `Dish ${i + 1}`}
                          {item.logged && <span className="vh">, logged</span>}
                        </button>
                      ))}
                    </div>
                  </>
                )}
                <input className="field ck-dish__name" value={draft.name} aria-label="Dish name" placeholder="Dish name"
                  aria-invalid={draft.name.trim() === ""} onChange={e => change({ name: e.target.value })} />
                {current.assumptions && <p className="note"><strong>Assumed:</strong> {current.assumptions}</p>}
                {current.ignored.length > 0 && <p className="note" role="status">Left out of the JSON: {current.ignored.join(", ")}</p>}
                <div className="fields">
                  <Field label="These figures are for" unit="g">
                    <input className="field tnum" inputMode="decimal" value={draft.basis} placeholder="100"
                      aria-invalid={!result.basis} onChange={e => change({ basis: e.target.value })} />
                  </Field>
                  <div className="ck-basis">
                    <p className="panel__note">
                      100 for figures per 100 g. If the estimate was for your whole plate or bowl, use what you weighed.
                    </p>
                    {!!result.grams && result.grams !== result.basis && (
                      <button type="button" className="key key--sm" onClick={() => change({ basis: String(result.grams) })}>
                        Use the {format(result.grams)} g weighed
                      </button>
                    )}
                  </div>
                </div>

                <div>
                  <div className="ck-nut ck-nut--head">
                    <span>Blank stays unknown</span>
                    <span>Estimate{!!result.basis && <small>{format(result.basis)} g</small>}</span>
                    <span>Saved<small>100 g</small></span>
                    <span>Helping{!!result.grams && <small>{format(result.grams)} g</small>}</span>
                  </div>
                  {fields.slice(0, 4).map(nutrientRow)}
                  <details className="ck-more">
                    <summary className="key key--sm">Other nutrients</summary>
                    {fields.slice(4).map(nutrientRow)}
                  </details>
                </div>

                <div className="fields">
                  <Field label="Where from" tall group>
                    <div className="keys ck-fill">
                      {ORIGINS.map((o) => (
                        <button key={o.id} type="button" className="keys__k"
                          aria-pressed={(draft.origin ?? "home") === o.id}
                          onClick={() => change({ origin: o.id })}>
                          {o.label}
                        </button>
                      ))}
                    </div>
                  </Field>
                  {(draft.origin ?? "home") !== "home" && (
                    <Field label="Restaurant or place" hint="Optional">
                      <input className="field" value={draft.place ?? ""} placeholder="Paradise"
                        onChange={e => change({ place: e.target.value })} />
                    </Field>
                  )}
                  {p.meal !== "snack" && (
                    <Field label="Cuisine" hint="Optional">
                      <input className="field" value={draft.cuisine} onChange={e => change({ cuisine: e.target.value })} />
                    </Field>
                  )}
                </div>
              </Step>

              <Step title="Weigh your helping" state={result.grams ? "done" : checked ? "now" : "next"} last>
                <div className="keys" role="group" aria-label="How you measured your portion">
                  <button type="button" className="keys__k" aria-pressed={mode === "net"} onClick={() => setMode("net")}>Just the food</button>
                  <button type="button" className="keys__k" aria-pressed={mode === "bowl"} onClick={() => setMode("bowl")}>In a bowl</button>
                  <button type="button" className="keys__k" aria-pressed={mode === "ladle"} onClick={() => setMode("ladle")}>By ladle</button>
                </div>
                {mode === "bowl" ? (
                  p.vessels.length > 0 || missing ? (
                    <>
                      <Subtraction gross={draft.gross} onGross={t => change({ gross: t })} placeholder="740"
                        label="Scale reading with the bowl or plate" noun="bowl or plate"
                        vessels={p.vessels} picked={draft.selected} tareG={result.tare} net={result.grams}
                        onToggle={id => change({
                          selected: draft.selected.includes(id) ? draft.selected.filter(x => x !== id) : [...draft.selected, id],
                        })}
                        manage={manage()} />
                      {missing && (
                        <button type="button" className="key key--sm" onClick={() => change({ selected: [] })}>Clear missing bowls</button>
                      )}
                    </>
                  ) : (
                    <p className="note">
                      Weigh an empty bowl or plate once to save it. What you have here will still be here when you come
                      back. {manage("Add a bowl")}
                    </p>
                  )
                ) : mode === "ladle" ? (
                  p.ladles.length > 0 ? (
                    <div className="fields">
                      <Field label={<>Ladle {manage()}</>} tall group>
                        <div className="keys keys--wrap">
                          {p.ladles.map(l => (
                            <button type="button" key={l.noun} className="keys__k tnum" aria-pressed={draft.ladleNoun === l.noun}
                              onClick={() => change({ ladleNoun: l.noun })}>
                              {l.noun}, {format(l.grams)} g
                            </button>
                          ))}
                        </div>
                      </Field>
                      <Field label="How many">
                        <input className="field tnum" inputMode="decimal" placeholder="1" aria-label="How many ladles"
                          value={draft.ladleCount ?? ""} onChange={e => change({ ladleCount: e.target.value })} />
                      </Field>
                      <div className="keys ck-counts" role="group" aria-label="Common counts">
                        {LADLE_COUNTS.map((c) => (
                          <button type="button" key={c} className="keys__k tnum" aria-pressed={draft.ladleCount === c}
                            onClick={() => change({ ladleCount: c })}>
                            {c}
                          </button>
                        ))}
                      </div>
                      <Total name="Just the food" figure={result.grams ? format(result.grams) : null}
                        sub={result.ladle && result.grams ? `${draft.ladleCount} × ${format(result.ladle.grams)} g` : undefined} />
                    </div>
                  ) : (
                    <p className="note">
                      Weigh one ladleful once, and dishes can be measured in ladles. {manage("Add a ladle")}
                    </p>
                  )
                ) : (
                  <>
                    <div className="fields">
                      <Field label="Your helping" unit="g">
                        <input className="field tnum" value={draft.net} inputMode="decimal" placeholder="150"
                          onChange={e => change({ net: e.target.value })} />
                      </Field>
                    </div>
                    {!!result.basis && (
                      <button type="button" className="key key--sm" onClick={() => change({ net: draft.basis })}>
                        All {format(result.basis)} g of it
                      </button>
                    )}
                  </>
                )}
              </Step>
            </fieldset>

            <div className="ck-save">
              {error && <p role="alert" className="alert">{error}</p>}
              <p role="status" className="small tnum">
                {result.issue ?? [humanDate(p.date), result.scaled[1008] != null && `about ${format(result.scaled[1008])} kcal`,
                  result.scaled[1003] != null && `${format(result.scaled[1003])} g protein`,
                  result.per100[1008] != null && `saved at ${format(result.per100[1008])} kcal per 100 g`].filter(Boolean).join(", ")}
              </p>
              <button type="button" className="key key--main" disabled={!ready || saving} onClick={save}>
                {saving ? "Saving…" : `Add${ready ? ` ${format(ready.grams)} g` : ""} to ${p.meal}`}
              </button>
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
}

/** One step of the four: behind (ticked), the one to do now, or ahead. */
function Step(p: {
  title: ReactNode;
  state: "done" | "now" | "next";
  /** What a finished step holds. */
  said?: string;
  action?: ReactNode;
  last?: boolean;
  children?: ReactNode;
}) {
  const at = { done: "is-done", now: "is-now", next: "is-next" }[p.state];
  return (
    <section className={`ck-step ${at}${p.last ? " is-last" : ""}`} aria-current={p.state === "now" ? "step" : undefined}>
      <span className="ck-step__mark" aria-hidden>{p.state === "done" && <Glyph name="tick" size={18} />}</span>
      <div className="ck-step__head">
        <h3 className="ck-step__name">
          {p.title}{p.state === "done" && <span className="vh">, done</span>}
          {p.said && <small className="ck-step__said tnum">{p.said}</small>}
        </h3>
        {p.action}
      </div>
      {p.children && <div className="ck-step__body">{p.children}</div>}
    </section>
  );
}
