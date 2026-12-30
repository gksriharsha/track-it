import { useLayoutEffect, useRef, useState } from "react";
import { humanDate, logHomeDish } from "../api";
import { LABEL_NUTRIENTS, type Meal, type Measure, type Origin, type Vessel } from "../types";
import { copyText } from "../lib/copyText";
import { homeDishPrompt, parseUnifiedDishes } from "../lib/homeDish";
import { homeDraft, homePortion, type HomeDraft, type PortionMode } from "../lib/homePortion";
import { useKeepAwake } from "../lib/awake";
import Glyph from "./Glyph";
import Sheet from "./Sheet";
import "./HomeDish.css";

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
 * First-class unified AI JSON food entry sheet.
 *
 * Accepts single or multi-dish LLM JSON (from ChatGPT, Instagram reels, YouTube
 * links, or restaurant estimates), supports weighing with saved bowls, plates,
 * and ladles, prorates the nutrition to per-100 g, and saves the dish as a
 * reusable per-100 g food for future servings of any size.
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
    const label = shortNames[id] ?? name;
    const p100 = result.per100[id];
    const value = result.scaled[id];
    return (
      <div className="home-nutrient" key={id}>
        <label htmlFor={`home-${id}`}>{label} <span>{unit}</span></label>
        <input id={`home-${id}`} className="field tnum" inputMode="decimal" placeholder="—"
          value={draft.values[id] ?? ""} aria-invalid={result.invalid.includes(id)}
          onChange={e => change({ values: { ...draft.values, [id]: e.target.value } })} />
        <span className="tnum home-per100">{p100 === undefined ? "—" : format(p100)}</span>
        <span className="tnum">{value === undefined ? "—" : format(value)}</span>
      </div>
    );
  };

  const remaining = review ? review.items.filter((i) => !i.logged).length : 0;

  return (
    <Sheet open={p.open} onClose={p.onClose} size="full" className="home-sheet"
      title={<span className="home-title"><Glyph name="pot" size={24} /> AI JSON food</span>}>
      <div className="home-dish" ref={start}>
        {!review || !current || !draft || !result ? (
          <>
            <section className="home-card home-prompt">
              <h3>Ask ChatGPT or any LLM</h3>
              <p>Paste a dish name, Instagram reel, YouTube link, or description into your AI assistant, then bring its JSON reply back here. It saves per 100 g so you can re-weigh any amount later.</p>
              <label>
                Dish, link, or notes
                <input className="field" value={desc} placeholder="E.g. paneer butter masala from Instagram reel"
                  onChange={e => { setDescription(e.target.value); setManualCopy(false); }} />
              </label>
              <button className="btn btn--quiet" onClick={async () => {
                const ok = await copyText(homeDishPrompt(desc));
                setCopied(ok ? desc : null);
                setManualCopy(!ok);
              }}>
                <Glyph name={copied === desc ? "tick" : "copy"} />
                {copied === desc ? "Prompt copied" : "Copy AI prompt"}
              </button>
              {manualCopy && <label>Copy this prompt manually
                <textarea readOnly className="field" rows={5} onFocus={e => e.target.select()} value={homeDishPrompt(desc)} />
              </label>}
            </section>

            <section className="home-card">
              <h3><label htmlFor="home-json">Paste JSON</label></h3>
              <p>Paste one dish or a JSON array of dishes. You can weigh each with your bowls, plates, or ladles and edit every figure before logging.</p>
              <textarea className="field home-json" id="home-json" value={raw} spellCheck={false}
                autoCapitalize="off" autoCorrect="off" rows={6}
                placeholder={'{\n  "name": "Dal",\n  "grams": 100,\n  "calories": 120,\n  "protein_g": 6\n}'}
                onChange={e => {
                  const next = readPaste(e.target.value);
                  setPaste(next);
                  if (!editing) apply(next);
                }} />
              {!parsed.ok && raw.trim() !== "" && <p className="alert" role="alert">{parsed.error}</p>}
              {review && <>
                <button className="btn" disabled={!parsed.ok || raw === review.raw} onClick={() => apply(paste)}>
                  Replace form with this JSON
                </button>
                <button className="link" onClick={() => { setPaste(readPaste(review.raw)); setEditing(false); }}>Keep current form</button>
              </>}
            </section>
          </>
        ) : (
          <>
            <fieldset disabled={saving} className="home-form">
              {review.items.length > 1 && (
                <section className="home-card">
                  <div className="home-line">
                    <h3>Dishes in this paste ({review.items.length - remaining}/{review.items.length} logged)</h3>
                  </div>
                  <div className="chips">
                    {review.items.map((item, i) => (
                      <button
                        key={i}
                        type="button"
                        className="chip"
                        aria-pressed={i === review.active}
                        onClick={() => { setReview({ ...review, active: i }); setError(null); }}
                      >
                        {item.logged && <Glyph name="tick" size={16} />} {item.draft.name.trim() || `Dish ${i + 1}`}
                      </button>
                    ))}
                  </div>
                </section>
              )}

              <section className="home-card">
                <div className="home-line">
                  <h3>Dish estimate</h3>
                  <button className="link" onClick={() => setEditing(true)}>Edit JSON</button>
                </div>
                <label>Dish name
                  <input className="field" value={draft.name} onChange={e => change({ name: e.target.value })} />
                </label>
                <div className="home-direct">
                  <label>Weight these JSON values cover (g)
                    <input className="field tnum" inputMode="decimal" value={draft.basis} placeholder="100 for per-100 g, or total g"
                      aria-invalid={!result.basis} onChange={e => change({ basis: e.target.value })} />
                  </label>
                  {!!result.grams && result.grams !== result.basis && (
                    <button type="button" className="chip" onClick={() => change({ basis: String(result.grams) })}>
                      Use weighed {format(result.grams)} g
                    </button>
                  )}
                </div>
                <p>Use 100 for per-100 g figures, or tap “Use weighed” if the AI estimated your whole plate/bowl. Saved per 100 g for future reuse.</p>
                {current.assumptions && <p className="home-note"><strong>Assumptions</strong> {current.assumptions}</p>}
                {current.ignored.length > 0 && <p role="status">Fields left out · {current.ignored.join(", ")}</p>}
              </section>

              <section className="home-card">
                <h3>Your portion</h3>
                <div role="group" aria-label="How you measured your portion" className="home-modes">
                  <button type="button" aria-pressed={mode === "net"} onClick={() => setMode("net")}>Food only</button>
                  <button type="button" aria-pressed={mode === "bowl"} onClick={() => setMode("bowl")}>
                    <Glyph name="bowl" /> Bowl / plate
                  </button>
                  <button type="button" aria-pressed={mode === "ladle"} onClick={() => setMode("ladle")}>
                    By ladle
                  </button>
                </div>
                {mode === "bowl" ? (
                  <>
                    <label>Scale reading with bowl or plate (g)
                      <input className="field tnum" inputMode="decimal" placeholder="Bowl/plate + food"
                        value={draft.gross} onChange={e => change({ gross: e.target.value })} />
                    </label>
                    <div className="home-line">
                      <strong>Subtract empty bowls &amp; plates</strong>
                      <button type="button" className="link" onClick={p.onManageVessels}>{p.vessels.length ? "Manage bowls & ladles" : "Add a bowl"}</button>
                    </div>
                    {!p.vessels.length && <p>Weigh an empty bowl or plate once to save it. Your form will be here when you come back.</p>}
                    <div className="chips">
                      {p.vessels.map(v => {
                        const on = draft.selected.includes(v.id);
                        return <button type="button" key={v.id} aria-pressed={on} className="chip" onClick={() => change({
                          selected: on ? draft.selected.filter(id => id !== v.id) : [...draft.selected, v.id],
                        })}>
                          {on && <Glyph name="tick" size={16} />} {v.name} · {format(v.grams)} g
                        </button>;
                      })}
                    </div>
                    {draft.selected.some(id => !p.vessels.some(v => v.id === id)) &&
                      <button type="button" className="link" onClick={() => change({ selected: [] })}>Clear missing bowls</button>}
                    {result.tare > 0 && <p className="tnum">Subtracting {format(result.tare)} g{result.grams ? ` · ${format(result.grams)} g of food` : ""}</p>}
                  </>
                ) : mode === "ladle" ? (
                  <>
                    <div className="home-line">
                      <strong>Choose a saved ladle</strong>
                      <button type="button" className="link" onClick={p.onManageVessels}>{p.ladles.length ? "Manage bowls & ladles" : "Add a ladle"}</button>
                    </div>
                    {!p.ladles.length ? (
                      <p>Weigh one ladleful once under Bowls &amp; ladles to measure dishes in ladles.</p>
                    ) : (
                      <>
                        <div className="chips">
                          {p.ladles.map(l => {
                            const on = draft.ladleNoun === l.noun;
                            return (
                              <button type="button" key={l.noun} aria-pressed={on} className="chip"
                                onClick={() => change({ ladleNoun: l.noun })}>
                                {on && <Glyph name="tick" size={16} />} {l.noun} · {format(l.grams)} g
                              </button>
                            );
                          })}
                        </div>
                        <div className="home-direct">
                          <label>How many ladles
                            <input className="field tnum" inputMode="decimal" placeholder="1"
                              value={draft.ladleCount ?? ""} onChange={e => change({ ladleCount: e.target.value })} />
                          </label>
                          <div className="chips">
                            {LADLE_COUNTS.map((c) => (
                              <button type="button" key={c} className="chip"
                                aria-pressed={draft.ladleCount === c}
                                onClick={() => change({ ladleCount: c })}>
                                {c}×
                              </button>
                            ))}
                          </div>
                        </div>
                        {result.ladle && result.grams && (
                          <p className="tnum">{draft.ladleCount} × {result.ladle.noun} ({format(result.ladle.grams)} g) = {format(result.grams)} g of food</p>
                        )}
                      </>
                    )}
                  </>
                ) : (
                  <div className="home-direct">
                    <label>Portion weight (g)
                      <input className="field tnum" value={draft.net} inputMode="decimal" placeholder="Food weight"
                        onChange={e => change({ net: e.target.value })} />
                    </label>
                    {!!result.basis && <button type="button" className="chip" onClick={() => change({ net: draft.basis })}>Use {format(result.basis)} g</button>}
                  </div>
                )}
              </section>

              <section className="home-card">
                <h3>Estimated nutrition</h3>
                <p>Prorated automatically to per 100 g and saved so you can log different amounts next time. Blank values stay unknown.</p>
                <div className="home-nutrient home-nutrient--head">
                  <span>Nutrient</span>
                  <span>Estimate{!!result.basis && <small>{format(result.basis)} g</small>}</span>
                  <span>Per 100 g<small>saved</small></span>
                  <span>Portion{!!result.grams && <small>{format(result.grams)} g</small>}</span>
                </div>
                {fields.slice(0, 4).map(nutrientRow)}
                <details>
                  <summary>Other nutrients</summary>
                  {fields.slice(4).map(nutrientRow)}
                </details>
                <div className="home-line">
                  <strong>Where from</strong>
                </div>
                <div className="chips">
                  {ORIGINS.map((o) => (
                    <button key={o.id} type="button" className="chip"
                      aria-pressed={(draft.origin ?? "home") === o.id}
                      onClick={() => change({ origin: o.id })}>
                      {o.label}
                    </button>
                  ))}
                </div>
                {(draft.origin ?? "home") !== "home" && (
                  <label>Restaurant or place (optional)
                    <input className="field" value={draft.place ?? ""} placeholder="E.g. Paradise"
                      onChange={e => change({ place: e.target.value })} />
                  </label>
                )}
                {p.meal !== "snack" && <label>Cuisine (optional)
                  <input className="field" value={draft.cuisine} onChange={e => change({ cuisine: e.target.value })} />
                </label>}
              </section>
            </fieldset>

            <div className="home-action">
              {error && <p role="alert" className="alert">{error}</p>}
              <p role="status" className="tnum">
                {result.issue ?? [humanDate(p.date), result.scaled[1008] != null && `≈ ${format(result.scaled[1008])} kcal`,
                  result.scaled[1003] != null && `${format(result.scaled[1003])} g protein`,
                  result.per100[1008] != null && `(${format(result.per100[1008])} kcal / 100 g)`].filter(Boolean).join(" · ")}
              </p>
              <button className="btn" disabled={!ready || saving} onClick={save}>
                {saving ? "Saving…" : `Add${ready ? " " + format(ready.grams) + " g" : ""} to ${p.meal} & save per 100 g`}
              </button>
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
}
