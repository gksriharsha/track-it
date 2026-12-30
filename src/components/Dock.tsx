import { dayWord, humanDate, todayIso } from "../api";
import type { DayView } from "../types";
import { minutesText } from "../lib/activity";
import type { Session } from "../lib/activity";
import { dayLitres } from "../lib/bottleShare";
import { dayFigure } from "../lib/energy";
import { foodColours } from "../lib/foodColour";
import { displayName } from "../lib/foodForms";
import { plural } from "../lib/nutrient";
import { MEALS } from "../types";

/** Nutrient 1008, energy. */
const ENERGY = 1008;

/**
 * The three things a day is made of, each one press from being added to:
 * food, activity and water, the same size, because the user asked for a walk
 * to be as easy to record as a meal.
 *
 * Each key carries what the day holds of it so far, so it is read as often as
 * it is pressed. The strip along the top of Food is the day's foods in their
 * own colours and their own shares.
 *
 * What is added goes into the day Today is showing. When that is not today,
 * the dock says so and offers the way back, from whichever place it is seen.
 */
export default function Dock(p: {
  date: string;
  day: DayView | null;
  sessions: Session[] | null;
  onFood: () => void;
  onActivity: () => void;
  onWater: () => void;
  onToday: () => void;
}) {
  // A day still being read has nothing to say about the one before it.
  const day = p.day?.logged_on === p.date ? p.day : null;
  const eaten = MEALS.flatMap((m) => (day?.entries ?? []).filter((e) => e.meal === m));
  const parts = eaten
    .map((e) => ({ id: e.id, name: displayName(e), kcal: day?.breakdowns.find((b) => b.entry_id === e.id)?.energy?.lower ?? 0 }))
    .filter((x) => x.kcal > 0);
  const colours = foodColours(parts.map((x) => x.name));
  const kcal = dayFigure(day?.totals.find((t) => t.id === ENERGY)?.total);
  const ml = (day?.entries ?? []).reduce((n, e) => n + (e.water?.ml ?? 0), 0);
  const minutes = (p.sessions ?? []).reduce((n, s) => n + (s.minutes ?? 0), 0);
  const done = p.sessions?.length ?? 0;
  const none = "Nothing yet";

  const food = day === null ? "" : eaten.length === 0 ? none : kcal === "—" ? "No figure" : `${kcal} kcal`;
  const activity = p.sessions === null ? "" : minutes > 0 ? minutesText(minutes) : done > 0 ? plural(done, "session") : none;
  const water = day === null ? "" : ml > 0 ? `${dayLitres(ml)} L` : none;
  const other = p.date === todayIso() ? null : humanDate(p.date);

  return (
    <div className="dock" role="group" aria-label={other ? `Add to ${other}` : "Add to today"}>
      {other && (
        <p className="dock__day">
          Adding to {dayWord(p.date)}
          <button type="button" className="key key--text" onClick={p.onToday}>Back to today</button>
        </p>
      )}
      <div className="dock__row">
        <button type="button" className="dock__key" onClick={p.onFood} aria-label={`Add food. ${food}`}>
          <span className="dock__strip" aria-hidden>
            {parts.map((x, i) => <i key={x.id} style={{ flexGrow: x.kcal, background: colours[i] }} />)}
          </span>
          <span className="dock__name">Food</span>
          <span className="dock__sum tnum">{food}</span>
          <Plus />
        </button>
        <button type="button" className="dock__key" onClick={p.onActivity} aria-label={`Add activity. ${activity}`}>
          <span className="dock__strip" aria-hidden>{done > 0 && <i style={{ flexGrow: 1, background: "var(--act)" }} />}</span>
          <span className="dock__name">Activity</span>
          <span className="dock__sum tnum">{activity}</span>
          <Plus />
        </button>
        <button type="button" className="dock__key" onClick={p.onWater} aria-label={`Add water. ${water}`}>
          <span className="dock__strip" aria-hidden>{ml > 0 && <i style={{ flexGrow: 1, background: "var(--water)" }} />}</span>
          <span className="dock__name">Water</span>
          <span className="dock__sum tnum">{water}</span>
          <Plus />
        </button>
      </div>
    </div>
  );
}

/** The one mark for adding, wherever a key adds something. */
export function Plus({ size = 17 }: { size?: number }) {
  return (
    <svg className="dock__plus" width={size} height={size} viewBox="0 0 18 18" aria-hidden>
      <path d="M7.6 2h2.8v5.6H16v2.8h-5.6V16H7.6v-5.6H2V7.6h5.6z" fill="currentColor" />
    </svg>
  );
}
