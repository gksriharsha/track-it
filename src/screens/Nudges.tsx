import { useCallback, useEffect, useState } from "react";
import { getNudges, setNudges, type Nudges as State } from "../api";
import Info from "../components/Info";
import { Field, Panel } from "../components/Label";
import ScreenHead from "../components/ScreenHead";
import "./You.css";

/** "13:00" in the phone's own clock style: "1:00 pm" or "13:00". */
const clock = (t: string) =>
  new Date(2000, 0, 1, Number(t.slice(0, 2)), Number(t.slice(3))).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });

/** How far through the day a time is, as a percentage. */
const through = (t: string) => ((Number(t.slice(0, 2)) * 60 + Number(t.slice(3))) / 1440) * 100;

/** Times of day this phone sends a quiet reminder to log. Android only. */
export default function Nudges(p: { onBack: () => void }) {
  const [state, setState] = useState<State | null>(null);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    getNudges().then(setState).catch((e) => setError(String(e)));
  }, []);
  useEffect(load, [load]);

  async function save(times: string[]) {
    setError(null);
    try {
      setState(await setNudges(times));
    } catch (e) {
      setError(String(e));
    }
  }

  // No times to add to until they are read: adding one would save it alone over the rest.
  if (state === null) {
    return (
      <div className="screen">
        <ScreenHead title="Nudges" onBack={p.onBack} />
        {error ? (
          <>
            <p className="alert" role="alert">{error}</p>
            <button type="button" className="key" onClick={load}>Try again</button>
          </>
        ) : <div className="skel" aria-busy="true" aria-label="Loading your reminders" />}
      </div>
    );
  }

  const times = state.times;

  return (
    <div className="screen">
      <ScreenHead title="Nudges" onBack={p.onBack} />
      {error && <p className="alert" role="alert">{error}</p>}
      {!state.enabled && times.length > 0 && (
        <p className="alert" role="alert">Notifications are off for TrackIt. Turn them on in Android settings.</p>
      )}

      <Panel title="Reminders to log" className="you__first" note={times.length > 0 ? "Every day" : undefined} action={(
        <Info title="How nudges work">
          <p>
            Every day at each time, the phone shows one notification. Tapping it opens the food
            search. A nudge you did not open is replaced by the next one, never stacked.
          </p>
          <p>Android may send one up to ten minutes late to save battery.</p>
        </Info>
      )}>
        {times.length > 0 && (
          <div className="lines">
            {times.map((t) => (
              <div key={t} className="you__time">
                <span className="fig">{clock(t)}</span>
                <span className="you__clock" aria-hidden><i style={{ left: `${through(t)}%` }} /></span>
                <button type="button" className="key key--sm" onClick={() => save(times.filter((x) => x !== t))} aria-label={`Remove ${clock(t)}`}>
                  Remove
                </button>
              </div>
            ))}
            <div className="you__time you__time--scale" aria-hidden>
              <span />
              <span className="you__hours"><span>midnight</span><span>noon</span><span>midnight</span></span>
              <span className="key key--sm">Remove</span>
            </div>
          </div>
        )}
        {times.length === 0 && (
          <div className="empty"><p>No reminders set. Pick a time below and add it.</p></div>
        )}
        <form
          className="fields"
          onSubmit={(e) => {
            e.preventDefault();
            if (typed && !times.includes(typed)) void save([...times, typed]);
            setTyped("");
          }}
        >
          <Field label="Add a time" group>
            {/* The theme sets color-scheme on the document, so the native picker follows it. */}
            <input className="field tnum" type="time" aria-label="Add a time" value={typed} onChange={(e) => setTyped(e.target.value)} />
            <button className="key" type="submit" disabled={!typed}>Add</button>
          </Field>
        </form>
      </Panel>
    </div>
  );
}
