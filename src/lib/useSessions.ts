import { useEffect, useRef, useState } from "react";
import { getGoals } from "../api";
import { ACTIVITY_CHANGED, listSessions } from "./activity";
import type { Session } from "./activity";

export interface DaySessions {
  /** Null until read. */
  sessions: Session[] | null;
  /** The weight on file, for the rough energy figure. Undefined until read, null with none. */
  weightKg: number | null | undefined;
}

/**
 * What was done on a day, for the dock and for Today, which print the same
 * figure. Read again when a session changes on some other screen: an Undo in
 * the app's bar outlives the screen it was raised on.
 */
export function useSessions(date: string, ready: boolean): DaySessions {
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [weightKg, setWeight] = useState<number | null | undefined>(undefined);
  const [again, setAgain] = useState(0);
  const shown = useRef<string | null>(null);

  useEffect(() => {
    const bump = () => setAgain((n) => n + 1);
    window.addEventListener(ACTIVITY_CHANGED, bump);
    return () => window.removeEventListener(ACTIVITY_CHANGED, bump);
  }, []);

  useEffect(() => {
    if (!ready) return;
    let live = true;
    // Blanked only for a new day, so a re-read keeps what is there until it lands.
    if (shown.current !== date) setSessions(null);
    shown.current = date;
    listSessions(date)
      .then((s) => { if (live) setSessions(s); })
      .catch(() => { if (live) setSessions([]); });
    getGoals()
      .then((g) => { if (live) setWeight(g.profile.weight_kg); })
      .catch(() => { if (live) setWeight(null); });
    return () => { live = false; };
  }, [date, ready, again]);

  return { sessions, weightKg };
}
