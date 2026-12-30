import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { getGoals } from "../api";
import type { GoalsView, TargetBasis } from "../types";
import { ACTIVITIES, LIFE_STAGES } from "../types";
import { Line, Panel } from "../components/Label";
import { ownArtLine } from "../lib/exerciseArt";
import { isAndroid } from "../lib/desktop";
import { getThemeMode, setThemeMode, subscribeTheme, type ThemeMode } from "../lib/theme";
import { askFor, EstimateInfo, listed, stillNeeded, Working, type Asked } from "./Profile";
import "./You.css";

const ownArt = ownArtLine();
const ENERGY = 1008;

interface Props {
  onOpenProfile: () => void;
  onOpenSettings: () => void;
  onOpenImport: () => void;
  onOpenAllergies: () => void;
  onOpenExport: () => void;
  onOpenNudges: () => void;
  onOpenHousehold: () => void;
  onOpenBackup: () => void;
}

const THEMES: { mode: ThemeMode; label: string }[] = [
  { mode: "dark", label: "Dark" },
  { mode: "light", label: "Light" },
  { mode: "system", label: "System" },
];

const BASES: { basis: TargetBasis | null; label: string }[] = [
  { basis: "user_set", label: "Set by you" },
  { basis: "rda", label: "RDA" },
  { basis: "ai", label: "Adequate intake" },
  { basis: "daily_value", label: "Daily Value" },
  { basis: null, label: "No figure" },
];

/**
 * Who the figures are for, and what a day is read against: the energy figure
 * and its working first, then the answers it was worked out from, then the
 * tables the nutrients use. What is set up once comes after.
 */
export default function You(p: Props) {
  const [view, setView] = useState<GoalsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const themeMode = useSyncExternalStore(subscribeTheme, getThemeMode, getThemeMode);

  const load = useCallback(async () => {
    try {
      setView(await getGoals());
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  /** About you, opened at the question asked about. */
  const change = (at: Asked) => { askFor(at); p.onOpenProfile(); };

  return (
    <div className="screen screen--wide you">
      {error && <p className="alert" role="alert">{error}</p>}

      <div className="you__col">
        {view === null
          ? error === null && (
            <div aria-busy="true" aria-label="Loading your figures">
              {[60, 92, 78, 84].map((w) => <div className="skel" key={w} style={{ width: `${w}%` }} />)}
            </div>
          )
          : <><Energy view={view} change={change} /><Person view={view} change={change} /></>}
      </div>

      <div className="you__col">
        {view && <Tables view={view} onOpen={p.onOpenSettings} onAdd={() => change("birthYear")} />}

        <Panel title="Appearance" className="you__look" action={
          <div className="keys you__theme" role="group" aria-label="Appearance">
            {THEMES.map((t) => (
              <button key={t.mode} type="button" className="keys__k" aria-pressed={themeMode === t.mode}
                onClick={() => setThemeMode(t.mode)}>{t.label}</button>
            ))}
          </div>
        } />

        <Panel title="Around your log">
          <div className="lines">
            <Line name="Allergies" sub="Flagged on packs, and reaction days" onClick={p.onOpenAllergies} />
            <Line name="Your devices" sub="The others in this kitchen" onClick={p.onOpenHousehold} />
            {isAndroid() && <Line name="Nudges" sub="Reminders to log, at times you set" onClick={p.onOpenNudges} />}
            <Line name="Import a spreadsheet" sub="Bring in a log you kept elsewhere" onClick={p.onOpenImport} />
            <Line name="Export your log" sub="A spreadsheet of what you logged, to keep" onClick={p.onOpenExport} />
            {isAndroid() && <Line name="Backup" sub="One sealed file, carried by Google" onClick={p.onOpenBackup} />}
          </div>
        </Panel>

        <div className="you__small">
          <p>
            Everything stays on this device, in the same file as your food log, until you export it
            somewhere yourself.
          </p>
          {/* The drawings' licence requires this credit. */}
          <p>
            Exercise drawings by Greg Priday for Everkinetic (everkinetic.com), under CC BY-SA 3.0,
            creativecommons.org/licenses/by-sa/3.0, recoloured for this app. Their licence covers the
            drawings only.{ownArt && ` ${ownArt}`}
          </p>
        </div>
      </div>
    </div>
  );
}

function Energy({ view, change }: { view: GoalsView; change: (at: Asked) => void }) {
  const target = view.energy_target;
  const { estimated_kcal: total, estimated_resting: resting } = view;
  const working = total !== null && resting !== null && (
    <Working resting={resting} factor={target?.factor ?? total / resting} activity={view.profile.activity} />
  );

  if (target === null) {
    const needed = stillNeeded(view.profile);
    return (
      <Panel title="Energy a day" className="you__energy" action={<EstimateInfo />}>
        <div className="empty">
          <h3>Nothing to read a day against yet</h3>
          <p>{needed.length > 0
            ? `An estimate still needs your ${listed(needed)}. Or set a figure of your own.`
            : "Your answers do not come to an estimate. Check them, or set a figure of your own."}</p>
          <div className="key-row">
            <button type="button" className="key key--main" onClick={() => change("birthYear")}>Work one out</button>
            <button type="button" className="key" onClick={() => change("energy")}>Set your own</button>
          </div>
        </div>
      </Panel>
    );
  }

  const own = target.basis === "user_set";
  return (
    <Panel title="Energy a day" className="you__energy" action={own ? undefined : <EstimateInfo />}>
      <p className="you__kcal fig">{Math.round(target.kcal).toLocaleString()}<small>kcal</small></p>
      <p className="you__from">{own ? "Set by you" : "About this much, estimated from your body"}</p>
      {own ? working && (
        <Panel sub title="What your body estimates to" action={<EstimateInfo />}>
          <div className="you__note">{working}</div>
        </Panel>
      ) : working}
      <div className="key-row you__acts">
        <button type="button" className="key" onClick={() => change("energy")}>{own ? "Change your figure" : "Set your own instead"}</button>
      </div>
    </Panel>
  );
}

function Person({ view, change }: { view: GoalsView; change: (at: Asked) => void }) {
  const f = view.profile;
  const unset = <span className="you__unset">Not set</span>;
  const activity = ACTIVITIES.find((a) => a.id === f.activity)?.label;
  return (
    <Panel title="Who the figures are for">
      <div className="lines you__body">
        <Line name="Born" figure={f.birth_year ?? unset} onClick={() => change("birthYear")} />
        <Line name="Sex" figure={f.sex === null ? unset : f.sex === "female" ? "Female" : "Male"} onClick={() => change("sex")} />
        <Line name="Height" figure={f.height_cm ?? unset} unit={f.height_cm === null ? undefined : "cm"} onClick={() => change("height")} />
        <Line name="Weight" figure={f.weight_kg ?? unset} unit={f.weight_kg === null ? undefined : "kg"} onClick={() => change("weight")} />
      </div>
      <Line name="How active a day is" figure={activity ?? unset} onClick={() => change("activity")} />
      <Line name="Pregnant or breastfeeding" figure={LIFE_STAGES.find((l) => l.id === f.life_stage)?.label} onClick={() => change("lifeStage")} />
      <Line name="Only vegetarian" figure={f.vegetarian_only ? "Yes" : "No"} onClick={() => change("diet")} />
    </Panel>
  );
}

function Tables({ view, onOpen, onAdd }: { view: GoalsView; onOpen: () => void; onAdd: () => void }) {
  const placed = view.group_label;
  const rows = view.rows.filter((r) => r.id !== ENERGY);
  const counts = BASES.map((b) => ({ ...b, n: rows.filter((r) => r.basis === b.basis).length })).filter((b) => b.n > 0);
  const most = Math.max(1, ...counts.map((c) => c.n));
  const unanswered = view.profile.birth_year === null || view.profile.sex === null;
  return (
    <Panel title="What nutrients are read against"
      note={placed ? `The DRIs for ${placed.toLowerCase()}, and Daily Values where they are used instead` : "The FDA Daily Values, one adult column"}>
      <ul className="you__tally">
        {counts.map((c) => (
          <li key={c.label}>
            <span>{c.label}</span>
            {counts.length > 1 ? <i style={{ width: `${(c.n / most) * 100}%` }} aria-hidden /> : <span />}
            <span className="fig">{c.n}<span className="vh"> nutrients</span></span>
          </li>
        ))}
      </ul>
      <div className="key-row">
        <button type="button" className="key" onClick={onOpen}>See and change targets</button>
        {!placed && unanswered && <button type="button" className="key" onClick={onAdd}>Add your age and sex</button>}
      </div>
    </Panel>
  );
}
