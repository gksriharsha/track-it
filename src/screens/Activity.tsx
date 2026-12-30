import { useEffect, useState } from "react";
import { dayWord, humanDate, todayIso } from "../api";
import {
  ACTIVITY_CHANGED, KINDS, KIND_LABEL, deleteSession, getSession, minutesText, recentSessions, saveSession,
  sayActivityChanged, sessionTitle,
} from "../lib/activity";
import type { ActivityKind, ExerciseRef, RecentSession, Session } from "../lib/activity";
import { useHashSheetValue } from "../lib/hashSheet";
import { Plus } from "../components/Dock";
import { Panel } from "../components/Label";
import ScreenHead from "../components/ScreenHead";
import SessionForm from "../components/SessionForm";
import Sheet from "../components/Sheet";
import Strength from "../components/Strength";
import { useAnnounce } from "../components/UndoBar";
import "./Activity.css";

interface Props {
  /** The day being logged into: the one Today is showing. */
  date: string;
  /** A session to carry on with or correct, from Today. */
  sessionId: string | null;
  /** Start strength on the lifts of the last session, as "Done before" does. */
  likeLast?: boolean;
  /** There is no keyboard, so the keys are drawn. */
  keypad: boolean;
  onBack: () => void;
  onDone: () => void;
}

/**
 * Something done, logged the way a food is (D26): what was done before in one
 * press, or a kind of activity and then how long and how hard. Strength is a
 * session of its own, written a set at a time.
 *
 * Nothing here is scored, and nothing changes the day's energy.
 */
export default function ActivityPane(p: Props) {
  const announce = useAnnounce();
  const [recent, setRecent] = useState<RecentSession[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** The session opened from Today, once read. */
  const [opened, setOpened] = useState<Session | null>(null);
  /** The kind chosen, in the hash so that Back returns to the list of them. */
  const doing = useHashSheetValue("do");
  const kind = KINDS.find((k) => k.id === doing.value) ?? null;
  /** The lifts a strength session starts on. Kept while the list is looked at again, as the session is. */
  const [gym, setGym] = useState<ExerciseRef[] | null>(null);
  const lifting = kind?.id === "strength";

  // Reached by its address rather than by a key, as by Back from another place: it starts with no lifts.
  useEffect(() => {
    if (lifting && p.sessionId === null) setGym((g) => g ?? []);
  }, [lifting, p.sessionId]);

  useEffect(() => {
    const read = () => { recentSessions(6).then(setRecent).catch(() => setRecent([])); };
    read();
    window.addEventListener(ACTIVITY_CHANGED, read);
    return () => window.removeEventListener(ACTIVITY_CHANGED, read);
  }, []);

  useEffect(() => {
    if (p.sessionId === null) return;
    let live = true;
    getSession(p.sessionId).then((s) => { if (live) setOpened(s); }).catch((e) => { if (live) setError(String(e)); });
    return () => { live = false; };
  }, [p.sessionId]);

  useEffect(() => {
    if (!p.likeLast || p.sessionId !== null) return;
    let live = true;
    recentSessions(6)
      .then((rs) => {
        const last = rs.find((x) => x.kind === "strength");
        if (live && last) startGym(last.exercises);
      })
      .catch(() => {});
    return () => { live = false; };
    // `startGym` is redefined each render and reads nothing this needs to follow.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.likeLast, p.sessionId]);

  function startGym(lifts: ExerciseRef[]) {
    setGym((g) => (g === null || g.length === 0 ? lifts : g));
    doing.show("strength");
  }

  function choose(k: ActivityKind) {
    setError(null);
    if (k === "strength") startGym([]);
    else doing.show(k);
  }

  /** Said in the app's one bar, with the way back. */
  function added(id: string, name: string, minutes: number, day: string) {
    sayActivityChanged();
    announce({
      message: `${name}, ${minutesText(minutes)} added to ${dayWord(day)}`,
      // Nothing has been added to a session written seconds ago, so removing it is the whole way back.
      undo: async () => { await deleteSession(id); sayActivityChanged(); },
    });
  }

  /** One press on something done before. */
  async function again(r: RecentSession) {
    if (busy) return;
    setError(null);
    if (r.kind === "strength") return startGym(r.exercises);
    setBusy(true);
    try {
      const id = await saveSession({
        id: null, logged_on: p.date, kind: r.kind, label: r.label, minutes: r.minutes, effort: r.effort, note: null,
      });
      added(id, sessionTitle(r), r.minutes ?? 0, p.date);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const day = opened?.logged_on ?? p.date;
  const when = day === todayIso() ? undefined : <span className="add__day">{humanDate(day)}</span>;

  if (p.sessionId !== null) {
    if (opened === null) {
      return (
        <div className="screen">
          <ScreenHead title="Activity" onBack={p.onBack} />
          {error ? <p className="alert" role="alert">{error}</p> : <div className="skel" />}
        </div>
      );
    }
    if (opened.kind === "strength") {
      return <Strength session={opened} start={[]} day={day} onBack={p.onBack} onDone={p.onDone} />;
    }
    return (
      <div className="screen">
        <ScreenHead title={sessionTitle(opened)} onBack={p.onBack} action={when} />
        <SessionForm kind={opened.kind} session={opened} day={day} last={null} keypad={p.keypad}
          onSaved={p.onDone} onRemoved={p.onDone} />
      </div>
    );
  }

  const longest = Math.max(1, ...recent.map((r) => r.minutes ?? 0));
  return (
    <>
      {/* Kept, hidden, while the list is looked at again: the session carries on where it was. */}
      {gym !== null && (
        <div hidden={!lifting}>
          <Strength session={null} start={gym} day={p.date} onBack={doing.hide} onDone={p.onDone} />
        </div>
      )}
      {!lifting && (
        <div className="screen">
          <ScreenHead title="Activity" onBack={p.onBack} action={when} />
          {error && <p className="alert" role="alert">{error}</p>}
          {recent.length > 0 && (
            <Panel sub title="Done before">
              <div className="fkeys">
                {recent.map((r) => {
                  const lifts = r.exercises.length;
                  const strength = r.kind === "strength";
                  return (
                    <button key={`${r.kind}:${r.label ?? ""}:${r.minutes}:${r.effort}`} type="button" className="akey" disabled={busy}
                      onClick={() => void again(r)}
                      aria-label={strength
                        ? `Start a strength session with ${r.exercises.map((x) => x.name).join(", ")}`
                        : `Add ${sessionTitle(r)}, ${minutesText(r.minutes ?? 0)}, to ${dayWord(p.date)}`}>
                      <span>
                        <span className="fkey__name">{sessionTitle(r)}</span>
                        <span className="fkey__amt tnum">
                          {strength ? `${lifts === 1 ? "1 lift" : `${lifts} lifts`}, a set at a time` : minutesText(r.minutes ?? 0)}
                        </span>
                      </span>
                      <Plus />
                      {/* A session with no length has no bar, and no empty track, which would read as none. */}
                      {r.minutes !== null && <span className="akey__long" aria-hidden><i style={{ width: `${(r.minutes / longest) * 100}%` }} /></span>}
                    </button>
                  );
                })}
              </div>
            </Panel>
          )}
          <Panel sub title={recent.length > 0 ? "Something else" : "What did you do?"}>
            <div className="kinds">
              {KINDS.map((k) => (
                <button key={k.id} type="button" className="keys__k" onClick={() => choose(k.id)} aria-haspopup="dialog">
                  {k.label}
                </button>
              ))}
            </div>
          </Panel>
          <Sheet open={kind !== null} onClose={doing.hide} title={kind ? KIND_LABEL[kind.id] : ""} className="amount-sheet"
            initialFocus={p.keypad ? undefined : () => document.querySelector<HTMLElement>(".amount-sheet .reading__in")}>
            {kind && (
              <SessionForm key={kind.id} kind={kind.id} session={null} day={p.date}
                last={recent.find((r) => r.kind === kind.id) ?? null} keypad={p.keypad}
                onSaved={(id, name, minutes) => { doing.hide(); added(id, name, minutes, p.date); }} />
            )}
          </Sheet>
        </div>
      )}
    </>
  );
}
