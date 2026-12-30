import { byLift, minutesText, sessionSub, sessionTitle, setText } from "../lib/activity";
import type { Load, Session, SessionSet } from "../lib/activity";
import { MINUTES_PER_SET, dayEnergy, energyUsed, kcalText } from "../lib/activityEnergy";
import type { DaySessions } from "../lib/useSessions";
import Info from "./Info";
import { Line, Panel } from "./Label";

/**
 * What was done on the day, beside what was eaten (D26): a line for each
 * session, and for a strength session every set as a bar, as tall as it was
 * heavy.
 *
 * Nothing here is set against anything. The rough energy figure is said as
 * "about", and is not taken off the day's food: how it is worked out, and why
 * not, is behind the (i).
 */
export default function DayActivity(p: { did: DaySessions; onOpen: (id: string) => void }) {
  const sessions = p.did.sessions ?? [];
  const kg = p.did.weightKg ?? null;
  const day = dayEnergy(sessions, kg);
  const minutes = sessions.reduce((n, s) => n + (s.minutes ?? 0), 0);

  return (
    <Panel title="Activity" figure={minutes > 0 ? minutesText(minutes) : undefined}
      note={day && sessions.length > 1 ? `${kcalText(day.kcal)} above resting, all told` : undefined}
      action={sessions.length > 0 ? (
        <Info title="How activity's energy is worked out">
          <p>
            A rough figure for the energy an activity used above what resting uses, worked out
            from your weight and published averages for activities like these. For any one
            person it is out by about a third either way, which is why it reads “about” and is
            rounded to the nearest 10 kcal.
          </p>
          <p>
            It is not taken off what you ate. The estimate of what you need already allows for
            your usual exercise, through the activity level in About you.
          </p>
          {day?.fromSets && (
            <p>A strength session with no time is counted at {MINUTES_PER_SET} minutes a set.</p>
          )}
        </Info>
      ) : undefined}>
      {p.did.sessions !== null && sessions.length === 0 && <p className="panel__note">Nothing logged.</p>}
      {sessions.length > 0 && (
        <div className="lines">
          {sessions.map((s) => {
            const used = energyUsed(s, kg);
            return (
              <Line key={s.id} onClick={() => p.onOpen(s.id)} name={sessionTitle(s)}
                sub={(
                  <>
                    {[sessionSub(s), used && kcalText(used.kcal), s.corrected_at !== null && "corrected"].filter(Boolean).join(", ")}
                    {s.kind === "strength" && <Lifts s={s} />}
                  </>
                )} />
            );
          })}
        </div>
      )}
      {sessions.length > 0 && p.did.weightKg === null && (
        <p className="panel__note">Add your weight in About you to see roughly what this used.</p>
      )}
    </Panel>
  );
}

function Lifts({ s }: { s: Session }) {
  return (
    <span className="lifts">
      {byLift(s.sets).map((l) => (
        <span key={l.id} className="lifts__row">
          <span className="lifts__name">{l.name}</span>
          <SetBars sets={l.sets} load={l.load} />
          <span className="lifts__did tnum">{did(l.sets, l.load)}</span>
        </span>
      ))}
    </span>
  );
}

/** One bar a set, as tall as its weight against the heaviest of them, or its reps or time where nothing was lifted. */
function SetBars({ sets, load }: { sets: SessionSet[]; load: Load }) {
  const size = sets.map((x) => (load === "time" ? x.seconds : x.load_kg || x.reps) ?? 0);
  const most = Math.max(1, ...size);
  return (
    <span className="setbars" aria-hidden>
      {size.map((n, i) => <i key={sets[i].id} style={{ height: `${Math.max(12, (n / most) * 100)}%` }} />)}
    </span>
  );
}

/** "60 kg × 5, 4 sets" when every set was the same, and each in turn when they were not. */
function did(sets: SessionSet[], load: Load): string {
  const each = sets.map((x) => setText(x, load));
  if (!each.every((t) => t === each[0])) return each.join(", ");
  const one = setText(sets[0], load, true);
  return sets.length === 1 ? one : `${one}, ${sets.length} sets`;
}
