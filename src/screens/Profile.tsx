import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { getGoals, saveProfile } from "../api";
import type { Activity, GoalsView, LifeStage, Profile as ProfileT, Sex } from "../types";
import { ACTIVITIES, LIFE_STAGES } from "../types";
import Info from "../components/Info";
import { Field, Panel } from "../components/Label";
import ScreenHead from "../components/ScreenHead";
import { useAnnounce } from "../components/UndoBar";
import "./You.css";

interface Props {
  onBack: () => void;
  onOpenSettings: () => void;
  /** The day view is read against these figures, so it reloads when they move. */
  onChanged: () => void;
}

export type Asked = "birthYear" | "sex" | "lifeStage" | "height" | "weight" | "activity" | "energy" | "diet";

const idOf = (at: Asked) => `about-${at}`;

/** The question the next visit opens at. The route carries no room for it. */
let asked: Asked | null = null;
export function askFor(at: Asked) { asked = at; }

/** The same factors as `Activity::factor` in crates/core/src/dri.rs. */
const FACTOR: Record<Activity, number> = {
  sedentary: 1.2, light: 1.375, moderate: 1.55, very_active: 1.725, extra_active: 1.9,
};
const MOST = FACTOR.extra_active;

type Body = Pick<ProfileT, "sex" | "birth_year" | "height_cm" | "weight_kg">;

const known = (n: number | null): n is number => n !== null && Number.isFinite(n) && n > 0;
const ageOf = (year: number | null): number | null => {
  if (year === null || !Number.isInteger(year)) return null;
  const age = new Date().getUTCFullYear() - year;
  return age >= 0 && age <= 130 ? age : null;
};

/**
 * Resting energy by Mifflin–St Jeor, so the estimate moves as the answers do.
 * It must match `energy_estimate` in crates/core/src/dri.rs, which gives the
 * figure in force once they are saved. Null unless everything is known.
 */
function restingOf(b: Body): number | null {
  const age = ageOf(b.birth_year);
  if (b.sex === null || age === null || !known(b.height_cm) || !known(b.weight_kg)) return null;
  const kcal = 10 * b.weight_kg + 6.25 * b.height_cm - 5 * age + (b.sex === "male" ? 5 : -161);
  return kcal > 0 ? kcal : null;
}

/** What an energy estimate cannot be made without, and does not have. */
export function stillNeeded(b: Body & Pick<ProfileT, "activity">): string[] {
  return [
    ageOf(b.birth_year) === null && "birth year",
    b.sex === null && "sex",
    !known(b.height_cm) && "height",
    !known(b.weight_kg) && "weight",
    b.activity === null && "activity level",
  ].filter((x) => x !== false);
}

export const listed = (xs: string[]) =>
  xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;

/** An estimate's working: resting energy, and what activity multiplies it to, as one length. */
export function Working({ resting, factor, activity }: { resting: number; factor: number; activity: Activity | null }) {
  const label = ACTIVITIES.find((a) => a.id === activity)?.label.toLowerCase();
  return (
    <div>
      <div className="you__sum" aria-hidden><i style={{ width: `${100 / factor}%` }} /><i /></div>
      <div className="you__terms">
        <span><b className="fig">{Math.round(resting).toLocaleString()}</b>at rest</span>
        <span><b className="fig">× {Math.round(factor * 1000) / 1000}</b>{label ?? "for activity"}</span>
        <span><b className="fig">= {Math.round(resting * factor).toLocaleString()}</b>a day</span>
      </div>
    </div>
  );
}

export function EstimateInfo() {
  return (
    <Info title="How energy is estimated">
      <p>
        All of them, or none. An estimate built on a guessed weight is a fiction with a
        plausible number attached, so the app would rather show no energy target than one it
        made up.
      </p>
      <p>
        Resting energy comes from the Mifflin–St Jeor equation, which predicts it to roughly
        ±10% at best, times an activity factor: a round number standing in for something
        that varies day to day. Treat it as a starting point, not a measurement of you.
      </p>
    </Info>
  );
}

/** A blank box means "I would rather not say", which is a real answer. */
const num = (s: string): number | null => {
  const t = s.trim();
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : NaN;
};
const text = (n: number | null) => (n === null ? "" : String(n));

/**
 * Who the targets are for.
 *
 * Everything here is optional. Age and sex choose the DRI column that replaces
 * the Daily Values. Height, weight and activity are what an energy estimate
 * needs on top of them; with one missing there is no estimate, because a
 * guessed answer would make a fiction with a plausible number attached.
 */
export default function Profile(p: Props) {
  const announce = useAnnounce();
  const [view, setView] = useState<GoalsView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [wrong, setWrong] = useState<{ at: Asked; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const [sex, setSex] = useState<Sex | null>(null);
  const [birthYear, setBirthYear] = useState("");
  const [heightCm, setHeightCm] = useState("");
  const [weightKg, setWeightKg] = useState("");
  const [activity, setActivity] = useState<Activity | null>(null);
  const [lifeStage, setLifeStage] = useState<LifeStage>("standard");
  const [energyKcal, setEnergyKcal] = useState("");
  const [vegOnly, setVegOnly] = useState(false);

  const load = useCallback(async () => {
    try {
      const v = await getGoals();
      setView(v);
      const f = v.profile;
      setSex(f.sex);
      setBirthYear(text(f.birth_year));
      setHeightCm(text(f.height_cm));
      setWeightKg(text(f.weight_kg));
      setActivity(f.activity);
      setLifeStage(f.life_stage);
      setEnergyKcal(text(f.energy_kcal));
      setVegOnly(f.vegetarian_only);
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

  const goTo = (at: Asked) => {
    const el = document.getElementById(idOf(at));
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "center" });
  };
  useEffect(() => {
    if (loading || asked === null) return;
    const at = asked;
    asked = null;
    goTo(at);
  }, [loading]);

  const next: ProfileT = {
    sex,
    birth_year: num(birthYear),
    height_cm: num(heightCm),
    weight_kg: num(weightKg),
    activity,
    life_stage: lifeStage,
    energy_kcal: num(energyKcal),
    vegetarian_only: vegOnly,
  };

  async function save() {
    setError(null);
    setWrong(null);
    for (const [at, label, v] of [
      ["birthYear", "birth year", next.birth_year],
      ["height", "height", next.height_cm],
      ["weight", "weight", next.weight_kg],
      ["energy", "energy figure", next.energy_kcal],
    ] as const) {
      if (v !== null && Number.isNaN(v)) {
        setWrong({ at, text: `That ${label} is not a number. Leave it blank if you would rather not say.` });
        goTo(at);
        return;
      }
    }
    setSaving(true);
    try {
      await saveProfile(next);
      await load();
      p.onChanged();
      announce({ message: "Saved" });
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="screen">
        <ScreenHead title="About you" onBack={p.onBack} />
        <div aria-busy="true" aria-label="Loading your answers">
          {[88, 74, 60, 80].map((w) => <div className="skel" key={w} style={{ width: `${w}%` }} />)}
        </div>
      </div>
    );
  }

  // Nothing to fill the form with, and saving it blank would write over the answers that could not be read.
  if (view === null) {
    return (
      <div className="screen">
        <ScreenHead title="About you" onBack={p.onBack} />
        <p className="alert" role="alert">{error}</p>
        <button type="button" className="key" onClick={() => { setLoading(true); void load(); }}>Try again</button>
      </div>
    );
  }

  const saved = view.profile;
  const changed = (keys: (keyof ProfileT)[]) => keys.some((k) => !Object.is(saved[k], next[k]));
  const dirty = changed(Object.keys(next) as (keyof ProfileT)[]);

  const resting = restingOf(next);
  const factor = activity === null ? null : FACTOR[activity];
  const estimate = resting !== null && factor !== null ? resting * factor : null;
  const own = known(next.energy_kcal) ? next.energy_kcal : null;
  const needed = stillNeeded(next);
  const kcal = (n: number) => Math.round(n).toLocaleString();

  const placed = view.group_label;
  const tables = changed(["sex", "birth_year", "life_stage"])
    ? "Save to see which tables your answers use."
    : placed
      ? `Nutrients are read against the DRIs for ${placed.toLowerCase()}.`
      : sex === null || birthYear.trim() === ""
        ? "Nutrients are read against the FDA Daily Values, until you add your age and sex."
        : "Nutrients are read against the FDA Daily Values. The DRI tables have no column for these answers.";

  const input = (at: Asked, value: string, set: (s: string) => void, placeholder: string, mode: "numeric" | "decimal") => (
    <input id={idOf(at)} className="field tnum" inputMode={mode} placeholder={placeholder} value={value}
      aria-invalid={wrong?.at === at || undefined}
      onChange={(e) => { set(e.target.value); if (wrong?.at === at) setWrong(null); }} />
  );
  const problem = (at: Asked) => (wrong?.at === at ? wrong.text : null);

  let source: ReactNode;
  if (own !== null) source = estimate === null ? "Set by you." : `Set by you, in place of the estimate, about ${kcal(estimate)}.`;
  else if (estimate !== null) source = "About this much, estimated from your answers.";
  else source = needed.length > 0 ? `No energy figure yet. An estimate still needs your ${listed(needed)}.` : "These answers do not come to an estimate. Check them.";

  return (
    <div className="screen">
      <ScreenHead
        title="About you"
        onBack={p.onBack}
        action={(
          <button type="button" className="key key--sm" onClick={save} disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </button>
        )}
      />

      <div className="you__live">
        {error && <p className="alert" role="alert">{error}</p>}
        <p className="you__now" aria-live="polite">
          {(own ?? estimate) !== null && <b className="fig">{kcal((own ?? estimate)!)} <small>kcal</small></b>}
          <span>{source}{dirty && " Not saved yet."}</span>
        </p>
        {resting !== null && factor !== null && <Working resting={resting} factor={factor} activity={activity} />}
      </div>

      <Panel title="Age and sex" note={tables} action={(
        <Info title="Why age and sex">
          <p>
            These two do the most work. Without them every target is the FDA Daily Value, one
            adult column: it puts iron at 18 mg for everyone, where the recommendation is 8 mg
            for an adult man, 18 mg for a woman under 50, and 8 mg again after that.
          </p>
          <p>
            The DRI tables have exactly two columns, so this is a lookup key rather than a
            description of you. Leaving it blank is fine: the app falls back to the Daily Values
            and says so.
          </p>
          <p>
            Pregnancy and breastfeeding are not a small adjustment: folate goes from 400 to
            600 µg, iron from 18 to 27 mg and iodine from 150 to 220 µg. The published tables stop
            at 50, so beyond that this app has no column to read.
          </p>
        </Info>
      )}>
        <div className="fields">
          <Field label="Birth year" error={problem("birthYear")}>
            {input("birthYear", birthYear, setBirthYear, "e.g. 1990", "numeric")}
          </Field>
          <Field label="Reference column" group>
            <div className="keys" id={idOf("sex")} tabIndex={-1}>
              {(["female", "male"] as Sex[]).map((s) => (
                // Pressing the lit one clears it: "would rather not say" has to stay reachable.
                <button key={s} type="button" className="keys__k" aria-pressed={sex === s} onClick={() => setSex(sex === s ? null : s)}>
                  {s === "female" ? "Female" : "Male"}
                </button>
              ))}
            </div>
          </Field>
          <Field label="Pregnant or breastfeeding" group tall>
            <div className="keys keys--wrap you__stage" id={idOf("lifeStage")} tabIndex={-1}>
              {LIFE_STAGES.map((l) => (
                <button key={l.id} type="button" className="keys__k" aria-pressed={lifeStage === l.id} onClick={() => setLifeStage(l.id)}>
                  {l.label}
                </button>
              ))}
            </div>
          </Field>
        </div>
      </Panel>

      <Panel title="Body and activity" note="For an energy estimate, along with your age and sex" action={<EstimateInfo />}>
        <div className="fields you__measures">
          <Field label="Height" unit="cm" error={problem("height")}>
            {input("height", heightCm, setHeightCm, "e.g. 170", "decimal")}
          </Field>
          <Field label="Weight" unit="kg" error={problem("weight")}>
            {input("weight", weightKg, setWeightKg, "e.g. 65", "decimal")}
          </Field>
          <Field label="How active a day is" hint={resting === null ? "What each multiplies resting energy by" : "What each would come to, in kcal"} group tall>
            <div className="you__levels" id={idOf("activity")} tabIndex={-1}>
              {ACTIVITIES.map((a) => (
                <button key={a.id} type="button" className="you__level" aria-pressed={activity === a.id}
                  onClick={() => setActivity(activity === a.id ? null : a.id)}>
                  <span><b>{a.label}</b><small>{a.note}</small></span>
                  <span className="fig">{resting === null ? `× ${FACTOR[a.id]}` : kcal(resting * FACTOR[a.id])}</span>
                  <span className="you__sum" style={{ width: `${(FACTOR[a.id] / MOST) * 100}%` }} aria-hidden>
                    <i style={{ width: `${100 / FACTOR[a.id]}%` }} /><i />
                  </span>
                </button>
              ))}
            </div>
          </Field>
        </div>
      </Panel>

      <Panel title="Your own energy figure" note="Replaces the estimate. Clear it to go back.">
        <div className="fields">
          <Field label="Energy a day" unit="kcal" error={problem("energy")}>
            {input("energy", energyKcal, setEnergyKcal, estimate !== null ? `e.g. ${Math.round(estimate)}` : "e.g. 2000", "numeric")}
          </Field>
        </div>
      </Panel>

      <Panel title="Diet" action={(
        <Info title="What counts as vegetarian">
          <p>
            Meat, fish, seafood, gelatin and other parts of an animal, bird or insect are
            flagged. Milk, honey, eggs, beeswax and shellac are not: India's FSSAI definition,
            with eggs allowed.
          </p>
          <p>
            The check reads the words on the pack. Rennet, enzymes and emulsifiers such as INS
            471 can come from an animal or not, so they show as "may not be vegetarian". A
            list with nothing flagged is not a guarantee.
          </p>
          <p>Checked on the ingredient list of a packaged food or a supplement.</p>
        </Info>
      )}>
        <div className="fields">
          <Field label="Only vegetarian" hint="Flags meat, fish and gelatin in ingredient lists. Eggs are fine." group>
            <div className="keys" id={idOf("diet")} tabIndex={-1}>
              <button type="button" className="keys__k" aria-pressed={!vegOnly} onClick={() => setVegOnly(false)}>No</button>
              <button type="button" className="keys__k" aria-pressed={vegOnly} onClick={() => setVegOnly(true)}>Yes</button>
            </div>
          </Field>
        </div>
      </Panel>

      <div className="key-row">
        <button type="button" className="key key--main" onClick={save} disabled={saving}>{saving ? "Saving…" : "Save"}</button>
        <button type="button" className="key" onClick={p.onOpenSettings}>See nutrient targets</button>
      </div>

      <p className="small muted">Everything here stays on this device, in the same file as your food log.</p>
    </div>
  );
}
