import { useCallback, useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { dayWord, humanDate, ingredientDays, listAllergens, setAllergens, shiftIso, todayIso } from "../api";
import Glyph from "../components/Glyph";
import Info from "../components/Info";
import { Field, Line, Panel } from "../components/Label";
import ScreenHead from "../components/ScreenHead";
import { COMMON, readReactions, resolve, type Aware, type ReactionView } from "../lib/allergens";
import { foodColour } from "../lib/foodColour";
import "./You.css";

const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;
/** How many foods the comparison shows before it is asked for the rest. */
const FIRST = 10;

/**
 * What the person is allergic to, how often it was eaten, and, on days they
 * marked a reaction that none of it explains, what else they ate more often
 * than usual. Six months of the log, read on the device.
 */
export default function Allergies(p: { onBack: () => void }) {
  const [names, setNames] = useState<string[] | null>(null);
  const [view, setView] = useState<ReactionView | null>(null);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);

  const read = useCallback(async (list: string[]) => {
    const to = todayIso();
    setView(readReactions(await ingredientDays(shiftIso(to, -182), to), list));
  }, []);

  const load = useCallback(() => {
    setError(null);
    listAllergens()
      .then((list) => { setNames(list); return read(list); })
      .catch((e) => setError(String(e)));
  }, [read]);
  useEffect(load, [load]);

  async function save(next: string[]) {
    setError(null);
    try {
      await setAllergens(next);
      setNames(next);
      await read(next);
    } catch (e) {
      setError(String(e));
    }
  }

  // No keys until the list is read: the first one pressed would save a list of one over it.
  if (names === null) {
    return (
      <div className="screen">
        <ScreenHead title="Allergies" onBack={p.onBack} />
        {error ? (
          <>
            <p className="alert" role="alert">{error}</p>
            <button type="button" className="key" onClick={load}>Try again</button>
          </>
        ) : <div className="skel" aria-busy="true" aria-label="Loading your allergens" />}
      </div>
    );
  }

  const ids = names.map((n) => resolve(n).id);
  const own = names.filter((n) => !COMMON.some((c) => c.id === resolve(n).id));
  const toggle = (id: string) =>
    save(ids.includes(id) ? names.filter((n) => resolve(n).id !== id) : [...names, id]);
  const add = () => {
    const t = typed.trim();
    const a = resolve(t);
    setTyped("");
    // "Peanuts" typed is the Peanut key, kept by its id; anything else as typed.
    if (t && !ids.includes(a.id)) void save([...names, COMMON.some((c) => c.id === a.id) ? a.id : t]);
  };

  const unexplained = view?.reactions.filter((r) => r.allergens.length === 0).length ?? 0;
  const mostDays = Math.max(1, ...(view?.eaten ?? []).map((e) => e.days));

  return (
    <div className="screen">
      <ScreenHead title="Allergies" onBack={p.onBack} />
      {error && <p className="alert" role="alert">{error}</p>}

      <Panel title="Your allergens" className="you__first" note="Flagged on packs" action={(
        <Info title="How they are found">
          <p>
            Each is looked for in the ingredient list of a packaged food or supplement, by its
            other names too: groundnut for peanut, atta and maida for wheat, whey and ghee for
            milk, til for sesame. A "may contain" line is shown as may contain.
          </p>
          <p>
            The check reads the words printed on the pack. A list with nothing flagged is not a
            guarantee, and foods without a printed list are not checked.
          </p>
        </Info>
      )}>
        <div className="keys keys--wrap you__picks" role="group" aria-label="Your allergens">
          {COMMON.map((c) => (
            <button key={c.id} type="button" className="keys__k" aria-pressed={ids.includes(c.id)} onClick={() => toggle(c.id)}>
              {c.label}
            </button>
          ))}
          {own.map((n) => (
            <button key={n} type="button" className="keys__k" aria-pressed onClick={() => toggle(resolve(n).id)} aria-label={`Remove ${n}`}>
              {n}<Glyph name="close" size={14} />
            </button>
          ))}
        </div>
        <form className="fields you__add" onSubmit={(e) => { e.preventDefault(); add(); }}>
          <Field label="Something else" group>
            <input className="field" aria-label="Something else" value={typed} maxLength={60} placeholder="Mango" onChange={(e) => setTyped(e.target.value)} />
            <button className="key" type="submit" disabled={!typed.trim()}>Add</button>
          </Field>
        </form>
      </Panel>

      {view && view.eaten.length > 0 && (
        <Panel title="Eaten in the last six months">
          <div className="lines">
            {view.eaten.map((e) => (
              <Line key={e.allergen} name={e.allergen} figure={e.days} unit={e.days === 1 ? "day" : "days"} sub={(
                <>
                  Last: {dayWord(e.last)}
                  {view.eaten.length > 1 && (
                    <span className="you__days" style={{ "--food": foodColour(e.allergen) } as CSSProperties} aria-hidden>
                      <i style={{ width: `${(e.days / mostDays) * 100}%` }} />
                    </span>
                  )}
                </>
              )} />
            ))}
          </div>
        </Panel>
      )}

      {view && <Compared view={view} unexplained={unexplained} />}

      {view && (
        <Panel title="Reaction days" figure={view.reactions.length || undefined}>
          {view.reactions.length === 0 ? (
            <div className="empty">
              <p>None yet. Mark one with "Had a reaction", beside the day's note on Today.</p>
            </div>
          ) : (
            <div className="lines">
              {view.reactions.map((r) => (
                <Line key={r.date} name={humanDate(r.date)}
                  sub={r.allergens.length > 0
                    ? `Of your allergens: ${r.allergens.join(", ")}`
                    : `None of your allergens${r.aware.length > 0 ? `. Eaten more often on days like it: ${r.aware.map((a) => a.item).join(", ")}` : ""}`} />
              ))}
            </div>
          )}
        </Panel>
      )}
    </div>
  );
}

/**
 * Each food eaten more often on reaction days none of the allergens explains:
 * its share of those days, over its share of the days without a reaction.
 */
function Compared({ view, unexplained }: { view: ReactionView; unexplained: number }) {
  const [all, setAll] = useState(false);
  // A food's two counts are the same on every day that lists it.
  const foods = [...new Map(view.reactions.flatMap((r) => r.aware).map((a) => [a.item, a])).values()]
    .sort((a, b) => b.onReaction - a.onReaction || a.onOther - b.onOther || a.item.localeCompare(b.item));
  if (foods.length === 0) return null;
  const shown = all ? foods : foods.slice(0, FIRST);
  return (
    <Panel title="Eaten more often on reaction days" action={(
      <Info title="How the days are compared">
        <p>
          Only reaction days none of your allergens explains are counted. Each food here was eaten
          on one of them, and more often on the {days(unexplained)} like it than on
          the {days(view.otherDays)} without a reaction. Rice and salt eaten every day drop out.
        </p>
        <p>
          Eaten on the same day is not a cause. It is a list to be aware of, and an
          allergist can test what it cannot.
        </p>
      </Info>
    )} note="Eaten on the same day is not a cause">
      <div className="you__key">
        <span><i aria-hidden />{days(unexplained)} with a reaction your allergens do not explain</span>
        <span><i aria-hidden />{days(view.otherDays)} without a reaction</span>
      </div>
      <div className="lines">
        {shown.map((a) => <Versus key={a.item} a={a} reaction={unexplained} other={view.otherDays} />)}
      </div>
      {shown.length < foods.length && (
        <button type="button" className="key key--wide you__more" onClick={() => setAll(true)}>Show all {foods.length} foods</button>
      )}
    </Panel>
  );
}

function Versus({ a, reaction, other }: { a: Aware; reaction: number; other: number }) {
  const share = (n: number, of: number) => ({ "--share": `${of === 0 ? 0 : (n / of) * 100}%` }) as CSSProperties;
  return (
    <div className="you__versus">
      <span className="line__name">{a.item[0].toUpperCase() + a.item.slice(1)}</span>
      <span className="you__pair">
        <i style={share(a.onReaction, reaction)} aria-hidden />
        <span className="fig">{a.onReaction} of {reaction}<span className="vh"> reaction days</span></span>
        <i className="is-other" style={share(a.onOther, other)} aria-hidden />
        <span className="fig">{other === 0 ? "—" : `${a.onOther} of ${other}`}<span className="vh"> other days</span></span>
      </span>
    </div>
  );
}
