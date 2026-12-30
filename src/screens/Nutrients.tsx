import { useState } from "react";
import type { DayView } from "../types";
import { read } from "../lib/nutrient";
import { Measured } from "../components/DaySheet";
import NutrientList from "../components/NutrientList";
import { useDaySources } from "../components/NutrientFoods";
import ScreenHead from "../components/ScreenHead";

const FILTERS = [
  { id: "all", label: "All" },
  { id: "measured", label: "Measured" },
  { id: "unknown", label: "Not measured" },
] as const;

/** The day's nutrients on a screen of their own: ⌘2, for a window with room to leave them up. */
export default function Nutrients({ day, loading, label, onBack }: {
  day: DayView | null;
  loading: boolean;
  label: string;
  onBack: () => void;
}) {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["id"]>("all");
  const sources = useDaySources(day);
  const totals = (day?.totals ?? []).filter((t) => {
    if (filter === "all") return true;
    return (read(t).state === "measured") === (filter === "measured");
  });
  const logged = (day?.totals ?? []).some((t) => t.total.items_total > 0);

  return (
    <div className="screen">
      <ScreenHead title={`Nutrients, ${label === "Today" || label === "Yesterday" ? label.toLowerCase() : label}`} onBack={onBack} />
      {loading ? (
        <div aria-busy="true">{Array.from({ length: 8 }, (_, i) => <div className="skel" key={i} />)}</div>
      ) : (
        <>
          {logged ? <Measured day={day} /> : (
            <div className="empty">
              <h3>Nothing logged for {label.toLowerCase()}</h3>
              <p>Every nutrient is listed below so you can see what is tracked. There is nothing to total yet.</p>
            </div>
          )}
          <div className="keys" role="group" aria-label="Which nutrients">
            {FILTERS.map((f) => (
              <button key={f.id} type="button" className="keys__k" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
                {f.label}
              </button>
            ))}
          </div>
          {totals.length === 0 && <p className="note">None of them.</p>}
          <NutrientList totals={totals} energy={day?.energy_target ?? null} ranges={day?.macro_ranges ?? []} onOpen={sources.open} />
        </>
      )}
      {sources.sheet}
    </div>
  );
}
