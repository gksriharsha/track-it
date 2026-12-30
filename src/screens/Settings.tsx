import { useCallback, useEffect, useState } from "react";
import { getGoals, setNutrientTarget } from "../api";
import type { EnergyTarget, GoalRow, GoalsView, MacroRange, TargetBasis } from "../types";
import { BASIS_NOTE } from "../types";
import { displayUnit, fmtAmount } from "../lib/nutrient";
import Info from "../components/Info";
import { Field, Panel } from "../components/Label";
import ScreenHead from "../components/ScreenHead";
import { useAnnounce } from "../components/UndoBar";
import "./You.css";

interface Props {
  onBack: () => void;
  onOpenProfile: () => void;
  /** Every screen reads days against these figures, so they reload when one moves. */
  onChanged: () => void;
}

const ENERGY = 1008;

type Filter = "all" | "mine" | "limits";

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "mine", label: "Set by you" },
  { id: "limits", label: "Limits" },
];

const NAME: Record<TargetBasis, string> = {
  rda: "RDA", ai: "Adequate intake", daily_value: "Daily Value", user_set: "Set by you",
};
const THE: Record<TargetBasis, string> = {
  rda: "the RDA", ai: "the adequate intake", daily_value: "the Daily Value", user_set: "set by you",
};

const round = (n: number) => Math.round(n * 100) / 100;

/** Whose figure a line shows, and what it stands in for when it is the user's own. */
function basisText(r: GoalRow, energy: EnergyTarget | null): string {
  if (r.id === ENERGY && energy !== null) {
    return energy.basis === "user_set" ? "Set by you in About you" : "Estimated from your body";
  }
  if (r.basis === null) return "No reference figure published";
  const instead = r.basis === "user_set" && r.published_amount !== null && r.published_basis !== null
    ? `, ${THE[r.published_basis]} is ${fmtAmount(r.published_amount, r.magnitude)}` : "";
  return `${NAME[r.basis]}${r.is_limit ? ", a limit" : ""}${instead}`;
}

/**
 * Every nutrient, the figure it is read against, and whose figure that is.
 *
 * A percentage with an unnamed denominator is not a fact about anything, and
 * there are four kinds here: a figure the user set, an RDA, an adequate intake
 * and the FDA Daily Value. Each line names its own, and says what the user's
 * figure stands in for, so overriding one is an informed act.
 */
export default function Settings(p: Props) {
  const announce = useAnnounce();
  const [view, setView] = useState<GoalsView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState("");

  const load = useCallback(async () => {
    try {
      setView(await getGoals());
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  function open(r: GoalRow) {
    setEditing(r.id);
    setDraft(r.user_amount === null ? "" : String(r.user_amount));
    setNote(r.user_note ?? "");
    setWrong(null);
  }

  async function commit(r: GoalRow, value: string) {
    setError(null);
    setWrong(null);
    const t = value.trim();
    // An empty box means "use the published figure", which is a clear
    // instruction and not a mistake.
    const amount = t === "" ? null : Number(t);
    if (amount !== null && (!Number.isFinite(amount) || amount <= 0)) {
      setWrong("A target has to be a positive number. Clear the box to go back to the published figure.");
      return;
    }
    try {
      await setNutrientTarget(r.id, amount, note.trim() === "" ? null : note.trim());
      setEditing(null);
      await load();
      p.onChanged();
      announce({ message: `${r.name} saved` });
    } catch (e) {
      setWrong(String(e));
    }
  }

  if (loading) {
    return (
      <div className="screen">
        <ScreenHead title="Targets" onBack={p.onBack} />
        <div aria-busy="true" aria-label="Loading targets">
          {[94, 82, 88, 70, 76, 64].map((w) => <div className="skel" key={w} style={{ width: `${w}%` }} />)}
        </div>
      </div>
    );
  }

  if (view === null) {
    return (
      <div className="screen">
        <ScreenHead title="Targets" onBack={p.onBack} />
        <p className="alert" role="alert">{error}</p>
        <button type="button" className="key" onClick={() => { setLoading(true); void load(); }}>Try again</button>
      </div>
    );
  }

  const rows = view.rows;
  const placed = view.group_label;
  const unanswered = !view || view.profile.birth_year === null || view.profile.sex === null;
  const energy = view.energy_target;
  const isMine = (r: GoalRow) => r.user_amount !== null || (r.id === ENERGY && energy?.basis === "user_set");
  const inFilter = (r: GoalRow, f: Filter) => f === "all" || (f === "mine" ? isMine(r) : r.is_limit);

  const asked = query.trim().toLowerCase();
  const shown = rows.filter((r) => inFilter(r, filter)
    && (asked === "" || `${r.name} ${r.group} ${basisText(r, energy)}`.toLowerCase().includes(asked)));
  const groups = [...new Set(shown.map((r) => r.group))];
  const ranges = view.macro_ranges.filter((m) => shown.some((r) => r.id === m.nutrient_id));
  const rangesAfter = shown.find((r) => ranges.some((m) => m.nutrient_id === r.id))?.group;

  const editor = (r: GoalRow) => {
    // Energy is read against the figure in About you whenever there is one.
    const elsewhere = r.id === ENERGY && energy !== null;
    return (
      <form className="you__edit" onSubmit={(e) => { e.preventDefault(); void commit(r, draft); }}>
        {elsewhere ? (
          <>
            <p className="note">
              A day's energy is read against {Math.round(energy.kcal).toLocaleString()} kcal, which comes from About you.
              {r.user_amount !== null && ` The ${fmtAmount(r.user_amount, r.magnitude)} set here is used only when About you has no figure.`}
            </p>
            <div className="key-row">
              <button type="button" className="key" onClick={p.onOpenProfile}>Change it in About you</button>
            </div>
          </>
        ) : r.basis !== "user_set" && (
          <p className="note">
            {r.basis ? BASIS_NOTE[r.basis] : "No reference system publishes a figure for this one, so it has no target and no percentage."}
          </p>
        )}
        {(!elsewhere || r.user_amount !== null) && (
          <>
            <div className="fields">
              <Field label={r.is_limit ? "Your limit" : "Your figure"} unit={displayUnit(r.magnitude)} error={wrong}>
                <input className="field tnum" inputMode="decimal" autoFocus={!elsewhere} value={draft} aria-invalid={wrong !== null || undefined}
                  placeholder={r.published_amount === null ? "" : String(round(r.published_amount))}
                  onChange={(e) => { setDraft(e.target.value); setWrong(null); }} />
              </Field>
              <Field label="Why" hint="Optional">
                <input className="field" value={note} placeholder="what my doctor said" onChange={(e) => setNote(e.target.value)} />
              </Field>
            </div>
            {r.user_amount !== null && r.published_amount === null && (
              <p className="panel__note">Clearing this leaves the nutrient with no target at all.</p>
            )}
            <div className="key-row">
              <button type="submit" className="key key--main">Save</button>
              <button type="button" className="key" onClick={() => setEditing(null)}>Cancel</button>
              {r.user_amount !== null && (
                <button type="button" className="key" onClick={() => void commit(r, "")}>
                  {r.published_amount === null || r.published_basis === null ? "Clear your figure"
                    : `Go back to ${THE[r.published_basis]}, ${fmtAmount(r.published_amount, r.magnitude)}`}
                </button>
              )}
            </div>
          </>
        )}
      </form>
    );
  };

  return (
    <div className="screen">
      <ScreenHead title="Targets" onBack={p.onBack} />

      <div className="you__find">
        <input type="search" className="field" aria-label="Find a nutrient" placeholder="Find a nutrient" value={query}
          onChange={(e) => setQuery(e.target.value)} />
      </div>

      <div>
        <div className="keys" role="group" aria-label="Show">
          {FILTERS.map((f) => (
            <button key={f.id} type="button" className="keys__k" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
              {f.label} <span className="fig">{rows.filter((r) => inFilter(r, f.id)).length}</span>
            </button>
          ))}
        </div>
        <p className="note you__filters">
          {placed ? `From the DRIs for ${placed.toLowerCase()}, unless a line says otherwise. ` : unanswered ? "From the FDA Daily Values, until you add your age and sex. "
              : "From the FDA Daily Values. The DRI tables have no column for your answers. "}
          <button type="button" className="key key--text" onClick={p.onOpenProfile}>{!placed && unanswered ? "Add your age and sex" : "Change About you"}</button>
          {" "}
          <Info title="Where targets come from">
            <p>
              With your age and sex, targets come from the DRI tables for your group. Without
              them, from the FDA Daily Values: one adult column off a food label. That column says
              18 mg of iron for everybody, where the recommendation is 8 mg for an adult man and
              18 mg for a woman under 50.
            </p>
            <p>
              Fat and carbohydrate get a range rather than one figure, because there is no single
              right amount of either.
            </p>
            <p>A figure you set beats both reference tables.</p>
            <p>
              Nothing here changes a day you already logged: a target is a lens on what you ate,
              never part of it.
            </p>
          </Info>
        </p>
      </div>

      {error && <p className="alert" role="alert">{error}</p>}

      {groups.map((g) => {
        const own = shown.filter((r) => r.group === g);
        const body = <>
          <div className="lines">
            {own.map((r) => {
              const isOpen = editing === r.id;
              const amount = r.id === ENERGY && energy !== null ? energy.kcal : r.amount;
              return (
                <div key={r.id}>
                  <button type="button" className="line you__goal" aria-expanded={isOpen}
                    onClick={() => (isOpen ? setEditing(null) : open(r))}>
                    <span>
                      <span className="line__name">{r.name}</span>
                      <span className="line__sub">{basisText(r, energy)}</span>
                      {r.user_note && !isOpen && <span className="line__sub">{r.user_note}</span>}
                    </span>
                    <span className="line__fig fig">{amount === null ? "—" : fmtAmount(amount, r.magnitude)}</span>
                  </button>
                  {isOpen && editor(r)}
                </div>
              );
            })}
          </div>
          {g === rangesAfter && <Ranges ranges={ranges} rows={rows} />}
        </>;
        // "Energy" over a single line called Energy says its one line twice.
        return own.length === 1 && own[0].name === g
          ? <section key={g} className="panel you__alone">{body}</section>
          : <Panel key={g} title={g}>{body}</Panel>;
      })}

      {shown.length === 0 && view && (
        <div className="empty">
          {asked !== "" ? (
            <>
              <h3>Nothing here matches “{query.trim()}”</h3>
              <button type="button" className="key" onClick={() => { setQuery(""); setFilter("all"); }}>Show every nutrient</button>
            </>
          ) : (
            <>
              <h3>{filter === "mine" ? "No figures of your own yet" : "No limits"}</h3>
              {filter === "mine" && <p>Open any nutrient to set one.</p>}
              <button type="button" className="key" onClick={() => setFilter("all")}>Show every nutrient</button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** The macronutrients' ranges on one scale, from none of the day's energy to all of it. */
function Ranges({ ranges, rows }: { ranges: MacroRange[]; rows: GoalRow[] }) {
  return (
    <Panel sub className="you__note" title="Ranges, as a share of energy" action={(
      <Info title="Why a range">
        <p>
          There is no single right amount of fat or carbohydrate. The day is shown as inside
          or outside the range, never scored against a midpoint nobody published.
        </p>
      </Info>
    )}>
      <div className="lines">
        {ranges.map((m) => (
          <div className="you__range" key={m.nutrient_id}>
            <span>
              <span className="line__name">{rows.find((r) => r.id === m.nutrient_id)?.name ?? m.nutrient_id}</span>
              <span className="line__sub">{m.low_pct}–{m.high_pct}%, {Math.round(m.low_g)}–{Math.round(m.high_g)} g</span>
            </span>
            <span className="you__plot" aria-hidden><i style={{ left: `${m.low_pct}%`, right: `${100 - m.high_pct}%` }} /></span>
          </div>
        ))}
      </div>
      <p className="you__axis" aria-hidden><span>none of it</span><span>all of it</span></p>
    </Panel>
  );
}
