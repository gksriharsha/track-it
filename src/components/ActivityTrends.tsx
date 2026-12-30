import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { dayWord, humanDate, shiftIso } from "../api";
import { ACTIVITIES } from "../types";
import { ACTIVITY_CHANGED, KIND_LABEL, getActivityRange, minutesText, setText } from "../lib/activity";
import type { ActivityRange, ExerciseRange, SetFigures, Week } from "../lib/activity";
import { plural } from "../lib/nutrient";
import Info from "./Info";
import { Line, Panel } from "./Label";
import { Tallied } from "./Period";

/** Below this many whole weeks, the profile's level and the log are not compared. */
const ENOUGH_TO_COMPARE = 4;
/** The WHO's 2020 range for adults: minutes a week of moderate activity. */
const WHO = [150, 300] as const;

/**
 * Activity over the period, by the week (D26), because that is the unit it
 * happens in and the one the WHO's guideline is written in. The guideline is a
 * band behind the weeks, named, and never a bar to fill.
 */
export default function ActivityTrends(p: { from: string; to: string; onOpenProfile: () => void }) {
  const [data, setData] = useState<ActivityRange | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    const read = () => {
      getActivityRange(p.from, p.to)
        .then((d) => { if (live) { setData(d); setError(null); } })
        .catch((e) => { if (live) setError(String(e)); });
    };
    read();
    window.addEventListener(ACTIVITY_CHANGED, read);
    return () => { live = false; window.removeEventListener(ACTIVITY_CHANGED, read); };
  }, [p.from, p.to]);

  if (error) return <p className="alert" role="alert">{error}</p>;
  if (data === null) return null;
  if (data.tracked_since === null) {
    return (
      <Panel title="Activity">
        <p className="note">Nothing logged yet. Press Activity to log a walk or a workout, and it is counted here by the week.</p>
      </Panel>
    );
  }

  const age = data.birth_year === null ? null : new Date().getFullYear() - data.birth_year;
  // The guideline is the adult one. Under 18 it is a different guideline.
  const adult = age === null || age >= 18;
  const t = data.typical;
  const level = ACTIVITIES.find((a) => a.id === data.profile_activity) ?? null;
  const sessions = data.by_kind.reduce((n, k) => n + k.sessions, 0);
  const whole = data.weeks.filter((w) => w.tracked_days === 7).length;

  return (
    <Panel title="Activity" className="did" action={(
      <Info title="How a week is counted">
        <p>
          Moderate minutes, with a hard minute counting as two, the way the WHO’s guideline counts them. Easy
          minutes are in the time active and not in the columns.
        </p>
        <p>Strength training is counted in days, as the guideline counts it. For adults it gives 150 to 300 minutes a week, and strength on 2 or more days.</p>
        <p>A typical week is the middle week for each figure separately.</p>
      </Info>
    )} note={data.tracked_since >= data.from ? `Logged since ${dayWord(data.tracked_since)}.` : undefined}>
      <Weeks weeks={data.weeks} to={data.to} adult={adult} />

      {t !== null && (
        <Panel sub title={t.weeks === 1 ? "The whole week" : `A typical week, of ${whole}`}>
          <div className="lines">
            <Line name="Moderate or hard" sub={adult ? "The WHO suggests 150 to 300 min" : undefined}
              figure={Math.round(t.aerobic_minutes).toLocaleString()} unit="min" />
            <Line name="Strength training" sub={adult ? "The WHO suggests 2 or more days" : undefined}
              figure={half(t.strength_days)} unit={half(t.strength_days) === "1" ? "day" : "days"} />
            <Line name="Any activity" figure={half(t.active_days)} unit={half(t.active_days) === "1" ? "day" : "days"} />
          </div>
          {t.weeks >= ENOUGH_TO_COMPARE && (
            <p className="note daypart__note">
              {level === null ? "About you has no activity level set, so the energy estimate has none to use. "
                : `About you gives your activity as ${level.label.toLowerCase()}, ${level.note}. `}
              <button type="button" className="key key--text" onClick={p.onOpenProfile}>
                {level === null ? "Set it in About you" : "Change it in About you"}
              </button>
            </p>
          )}
        </Panel>
      )}

      {sessions > 0 && (
        <Panel sub title="What you did">
          <div className="lines">
            {data.by_kind.map((k) => (
              <Tallied key={k.kind} name={KIND_LABEL[k.kind]} sub={plural(k.sessions, "session")} n={k.sessions} colour="var(--act)"
                figure={`${Math.round((k.sessions / sessions) * 100)}%`} />
            ))}
          </div>
        </Panel>
      )}

      {data.exercises.length > 0 && <Lifts lifts={data.exercises} />}
    </Panel>
  );
}

/** A column a week against the WHO's band, with a mark under it for each day of strength. */
function Weeks({ weeks, to, adult }: { weeks: Week[]; to: string; adult: boolean }) {
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => { setAt(null); }, [weeks]);
  if (weeks.length === 0) return null;
  const max = Math.max(...weeks.map((w) => w.aerobic_minutes), adult ? WHO[1] : 0, 60) * 1.06;
  const up = (n: number) => `${(n / max) * 100}%`;
  const name = (w: Week) => (w.index === 0 ? "Last 7 days" : `Week to ${humanDate(shiftIso(to, -w.index * 7))}`);
  const said = (w: Week) => [
    w.minutes > 0 ? minutesText(w.minutes) : "no time logged",
    w.active_days === 0 ? null : `on ${plural(w.active_days, "day")}`,
    w.strength_days > 0 ? `${w.strength_days} of strength` : null,
  ].filter(Boolean).join(", ").replace(", on ", " on ") + (w.tracked_days < 7 ? `. Logged for ${plural(w.tracked_days, "day")} of it` : "");
  const shown = weeks.find((w) => w.index === at) ?? null;

  return (
    <div className="weekly">
      <div className="period__read" aria-live="polite">
        {shown ? <p><b>{name(shown)}</b> {said(shown)}</p> : (
          <p className="muted">
            Moderate minutes in each week, hard ones counted twice.
            {adult && " The band is the WHO’s 150 to 300 for adults."} Squares are days of strength.
          </p>
        )}
      </div>
      <div className="weekly__plot">
        {adult && (
          <>
            <span className="period__band" style={{ bottom: up(WHO[0]), height: up(WHO[1] - WHO[0]) }} />
            {WHO.map((n) => <span key={n} className="period__tick is-ref tnum" style={{ bottom: up(n) }}>{n}</span>)}
          </>
        )}
        {[...weeks].reverse().map((w) => (
          <button key={w.index} type="button" className="weekly__k" aria-pressed={w.index === at} aria-label={`${name(w)}: ${said(w)}`}
            onClick={() => setAt(w.index === at ? null : w.index)}>
            <i className={w.tracked_days < 7 ? "is-part" : undefined} style={{ "--h": up(w.aerobic_minutes) } as CSSProperties} />
          </button>
        ))}
      </div>
      <div className="weekly__foot" aria-hidden>
        {[...weeks].reverse().map((w) => (
          <span key={w.index}>{Array.from({ length: w.strength_days }, (_, i) => <i key={i} />)}</span>
        ))}
      </div>
    </div>
  );
}

/** Each lift from its usual heaviest set to the heaviest of all, on one scale of weight. */
function Lifts({ lifts }: { lifts: ExerciseRange[] }) {
  const kg = (s: SetFigures | null) => s?.load_kg ?? 0;
  const most = Math.max(...lifts.map((x) => kg(x.summary.heaviest)));
  return (
    <Panel sub title="Lifts" action={(
      <Info title="How a lift is read">
        <p>
          Each session’s heaviest set, and the middle one of those once a lift has three sessions behind it. The
          middle is a set that was actually lifted, not an average of two.
        </p>
      </Info>
    )}>
      <div className="lines">
        {lifts.map((x) => {
          const { usual, heaviest, sessions } = x.summary;
          const top = kg(heaviest);
          return (
            <div key={x.exercise_id} className="liftline">
              <span className="line__name">{x.name}</span>
              <span className="line__fig fig">{usual ? setText(usual, x.load, true) : heaviest ? setText(heaviest, x.load, true) : "—"}</span>
              <span className="line__sub tnum">
                {plural(sessions, "session")}{usual && heaviest && `, usually this, heaviest ${setText(heaviest, x.load, true)}`}
              </span>
              {most > 0 && top > 0 && (
                <span className="liftline__plot" aria-hidden>
                  {usual && <i style={{ width: `${(kg(usual) / most) * 100}%` }} />}
                  <b style={{ left: `${(top / most) * 100}%` }} />
                </span>
              )}
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

/** To the nearest half, which is all a middle week can be. */
const half = (n: number) => (Math.round(n * 2) / 2).toLocaleString();
