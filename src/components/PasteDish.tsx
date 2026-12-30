import { useMemo, useState } from "react";
import { importLogRows } from "../api";
import type { Meal, Origin } from "../types";
import { LABEL_NUTRIENTS } from "../types";
import type { PastedNutrient } from "../lib/pastedDish";
import { DISH_PROMPT, parsePastedDishes } from "../lib/pastedDish";
import { copyText } from "../lib/copyText";
import Info from "./Info";
import { Field } from "./Label";
import TagPicker from "./TagPicker";
import "./Entry.css";

/**
 * A dish someone else cooked, logged from an assistant's estimate.
 *
 * Ordered-in food has no pack and is not worth a recipe, so the user asks an
 * assistant for the figures and pastes the JSON reply here. It is written the
 * way a spreadsheet row is (`import_log_rows`): a food of its own that never
 * joins Your foods, and an entry frozen at once like any other — counted as
 * one portion, so the day never shows a weight nobody measured. Unlike a
 * spreadsheet row it is offered again: under "From restaurants" on the Food
 * screen, in "Usually at" once it is a habit, and in search.
 *
 * Where it came from and its cuisine are the user's own answers (D15), so
 * both start unset and nothing from the reply fills them in. Having chosen
 * Restaurant food, the only question left is which kind: ordered in, or
 * eaten out.
 */
export default function PasteDish(p: {
  date: string;
  meal: Meal;
  onLogged: () => void;
  onChanged?: () => void;
}) {
  const [raw, setRaw] = useState("");
  const parsed = useMemo(() => parsePastedDishes(raw), [raw]);
  const dishes = parsed.ok ? parsed.dishes : [];
  /** Names as edited, by position; the reply's own name until touched. */
  const [names, setNames] = useState<Record<number, string>>({});
  /**
   * Where from, as typed here; null until touched, when it is the place the
   * user named to the assistant (the reply's "restaurant"), if any.
   */
  const [placeTyped, setPlaceTyped] = useState<string | null>(null);
  /*
    One restaurant for the whole paste, which is the usual case — a few dishes
    from one order. Only when the reply names more than one does each dish get
    its own field, so a biryani from one place is not stamped with another's.
  */
  const [placesTyped, setPlacesTyped] = useState<Record<number, string>>({});
  const replyPlaces = new Set(dishes.map((d) => d.place?.trim()).filter(Boolean));
  const shared = replyPlaces.size <= 1;
  const replyPlace = dishes.find((d) => d.place)?.place ?? "";
  const place = placeTyped ?? replyPlace;
  const placeFor = (i: number) => shared ? place : placesTyped[i] ?? dishes[i]?.place ?? "";
  /** The user's own answers, unset until given. */
  const [origin, setOrigin] = useState<Origin | null>(null);
  const [cuisine, setCuisine] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [partial, setPartial] = useState(0);

  async function copyPrompt() {
    setError(null);
    if (await copyText(DISH_PROMPT)) setCopied(true);
    else setError("Couldn’t reach the clipboard.");
  }

  async function add() {
    setSaving(true);
    setError(null);
    setPartial(0);
    try {
      const summary = await importLogRows(
        dishes.map((d, i) => ({
          logged_on: p.date,
          meal: p.meal,
          description: (names[i] ?? d.name).trim() || d.name,
          nutrients: d.nutrients.map((n) => ({ nutrient_id: n.nutrient_id, amount: n.amount })),
          source_row: i + 1,
          origin,
          cuisine,
          grams: d.grams,
          piece_noun: "portion",
          place: placeFor(i).trim() || null,
        })),
      );
      if (summary.failed.length > 0) {
        const details = summary.failed.map((f) => f.reason).join(" ");
        if (summary.imported > 0) {
          setPartial(summary.imported);
          setError(
            `${summary.imported} ${summary.imported === 1 ? "dish" : "dishes"} added, ` +
              `but ${summary.failed.length} could not be added: ${details}`,
          );
          p.onChanged?.();
        } else {
          setError(details);
        }
        return;
      }
      setRaw("");
      setNames({});
      setPlaceTyped(null);
      setPlacesTyped({});
      setOrigin(null);
      setCuisine(null);
      p.onLogged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="entry-paste">
        <div className="entry-paste__head">
          <button type="button" className="key" onClick={copyPrompt}>{copied ? "Prompt copied" : "Copy the prompt"}</button>
          <Info title="Logging a dish from an estimate">
            <p>
              Copy the prompt, add the dish to it in any AI assistant, and paste the JSON it gives
              back here. The figures are its estimate for the whole portion; a nutrient it leaves out
              stays unknown rather than counting as zero.
            </p>
            <p>
              The dish is logged as one portion. Next time it is one tap under From restaurants, and
              search finds it, but it never joins the foods you added from packs.
            </p>
          </Info>
        </div>
        <textarea
          className={`field entry-paste__text${dishes.length > 0 ? " entry-paste__text--short" : ""}`}
          value={raw}
          onChange={(e) => { setRaw(e.target.value); setNames({}); setPlaceTyped(null); setPlacesTyped({}); setError(null); setPartial(0); }}
          placeholder={'{"name": "Paneer tikka", "calories": 540, …}'}
          aria-label="The dish's nutrition, as JSON"
          aria-invalid={!parsed.ok && parsed.error !== ""}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          rows={5}
        />
        {!parsed.ok && parsed.error !== "" && <p className="note" role="status">{parsed.error}</p>}
        {parsed.ok && parsed.skipped.length > 0 && (
          <p className="panel__note">Left out: {parsed.skipped.join(", ")}, the sum of the others</p>
        )}
      </div>

      {dishes.map((d, i) => {
        const kcal = d.nutrients.find((n) => n.nutrient_id === ENERGY);
        return (
          <section className="panel" key={i}>
            <input className="field entry-dish__name" value={names[i] ?? d.name}
              aria-label={dishes.length > 1 ? `Dish ${i + 1} name` : "Dish name"}
              onChange={(e) => setNames({ ...names, [i]: e.target.value })} />
            <p className="entry-dish__lead">
              <span className="entry-order__kcal fig">{kcal ? <>{shownAmount(kcal)}<small>kcal</small></> : "—"}</span>
              {!kcal && <span className="small">no energy figure in it</span>}
              {d.grams !== null && <span className="small tnum">about {Math.round(d.grams).toLocaleString()} g</span>}
            </p>
            <dl className="entry-dish__facts">
              {d.nutrients.filter((n) => n !== kcal).map((n) => (
                <div key={n.nutrient_id}>
                  <dt>{SHORT[n.nutrient_id] ?? n.label}</dt>
                  <dd className="fig">{shownAmount(n)} <small>{LABEL_NUTRIENTS.find((l) => l.id === n.nutrient_id)?.unit ?? ""}</small></dd>
                </div>
              ))}
            </dl>
            {d.ignored.length > 0 && <p className="panel__note">Left out: {d.ignored.join(", ")}</p>}
            {!shared && (
              <div className="fields">
                <Field label="Restaurant">
                  <input className="field" value={placeFor(i)} placeholder="If you know it"
                    aria-label={`Restaurant for ${names[i] ?? d.name}`} autoCapitalize="words"
                    onChange={(e) => setPlacesTyped({ ...placesTyped, [i]: e.target.value })} />
                </Field>
              </div>
            )}
          </section>
        );
      })}

      {dishes.length > 0 && (
        <div className="entry-paste__about">
          {/* The same dish differs from one place to the next, so the place is
              part of which dish this is: a biryani from here and one from there
              come back as two, each with its own estimate. */}
          {shared && (
            <div className="fields">
              <Field label="Restaurant">
                <input className="field" value={place} placeholder="If you know it"
                  onChange={(e) => setPlaceTyped(e.target.value)} autoCapitalize="words" />
              </Field>
            </div>
          )}
          <TagPicker origin={origin} cuisine={cuisine} origins={RESTAURANT}
            onChange={(o, c) => { setOrigin(o); setCuisine(c); }} />
        </div>
      )}

      <div className="entry-foot">
        {error && <p className="alert" role="alert">{error}</p>}
        <button type="button" className="key key--main key--wide" onClick={add} disabled={saving || dishes.length === 0}>
          {saving ? "Adding…" : `Add ${dishes.length > 1 ? `${dishes.length} dishes ` : ""}to ${p.meal}`}
        </button>
        {partial > 0 && <button type="button" className="key key--wide" onClick={p.onLogged}>Done</button>}
      </div>
    </>
  );
}

const ENERGY = 1008;

/** A restaurant's dish was either brought to the door or eaten there. */
const RESTAURANT: Origin[] = ["ordered_in", "eaten_out"];

/** The label's long names, cut to what fits half a line: "Total carbohydrate" is carbs. */
const SHORT: Record<number, string> = {
  1004: "Fat", 1258: "Sat fat", 1257: "Trans fat", 1005: "Carbs", 1079: "Fiber", 2000: "Sugars",
};

const shownAmount = (n: PastedNutrient) =>
  (n.amount >= 10 ? Math.round(n.amount) : Math.round(n.amount * 10) / 10).toLocaleString();
