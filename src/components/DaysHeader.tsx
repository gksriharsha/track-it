import ScreenHead from "./ScreenHead";

/** Calendar and Trends share a destination on Android. Both switches use
 * the existing tab navigation so repeated changes never stack in history. */
export default function DaysHeader({ view, onSwitch, onImport }: {
  view: "calendar" | "trends";
  onSwitch: () => void;
  onImport: () => void;
}) {
  return (
    <div className="days-head">
      <ScreenHead title="Days" action={<button className="btn btn--quiet" onClick={onImport}>Import data</button>} />
      <div className="days-switch" role="group" aria-label="Days view">
        <button aria-pressed={view === "calendar"} onClick={view === "trends" ? onSwitch : undefined}>Calendar</button>
        <button aria-pressed={view === "trends"} onClick={view === "calendar" ? onSwitch : undefined}>Trends</button>
      </div>
    </div>
  );
}
