import type { DayView, TargetBasis } from "../types";
import { BASIS_NOTE } from "../types";
import { read, unassessable } from "../lib/nutrient";
import { rangeShares, sharedCoverage } from "../lib/reference";
import Info from "./Info";
import NutrientList, { basisNote } from "./NutrientList";
import { useDaySources } from "./NutrientFoods";
import Sheet from "./Sheet";

/**
 * Every nutrient in one day, opened from the lens on Today.
 *
 * Nothing here is marked as over or outside a range, because this is one day:
 * a day's sodium past its Daily Value is a noisy sample and not a finding.
 * Trends is where a period can say something about a limit.
 */
export default function DaySheet(p: {
  day: DayView | null;
  label: string;
  open: boolean;
  onClose: () => void;
  onOpenProfile: () => void;
}) {
  const sources = useDaySources(p.day);
  const label = p.label === "Today" || p.label === "Yesterday" ? p.label.toLowerCase() : p.label;
  return (
    <Sheet open={p.open} onClose={p.onClose} title={`Nutrients for ${label}`}>
      <div className="sheet__stack">
        <Measured day={p.day} />
        {p.day && p.day.energy_target === null && (
          <p className="note">
            No energy figure to read the day against yet.{" "}
            <button type="button" className="key key--text" onClick={p.onOpenProfile}>Tell the app about you</button>{" "}
            and it can estimate one.
          </p>
        )}
        <NutrientList totals={p.day?.totals ?? []} energy={p.day?.energy_target ?? null}
          ranges={p.day?.macro_ranges ?? []} onOpen={sources.open} />
      </div>
      {sources.sheet}
    </Sheet>
  );
}

/** How much of the day could be measured at all, and behind the (i), how to read what could not. */
export function Measured({ day }: { day: DayView | null }) {
  const totals = day?.totals ?? [];
  const covered = totals.filter((t) => read(t).state === "measured").length;
  const unknown = unassessable(totals).length;
  const shared = sharedCoverage(totals, (t) => read(t).state === "measured");
  const shares = rangeShares(day?.macro_ranges ?? []);
  const bases = [...new Set(totals.map((t) => t.target_basis))].filter(
    (b): b is Exclude<TargetBasis, "user_set"> => b !== null && b !== "user_set",
  );
  return (
    <p className="note">
      {covered} of {totals.length} nutrients measured{shared !== null && <>, over {shared}% of the food by weight</>}.
      Press one to see where it came from.{" "}
      <Info title="How the day's nutrients are read">
        <p>
          {covered} of the {totals.length} nutrients this app tracks had data in this day's items.
          {unknown > 0 && (
            <> The other {unknown} are not zero — nothing logged that day carried a figure for them.</>
          )}
        </p>
        {shared !== null && (
          <p>
            Most of the figures are read over {shared}% of the day's food, by weight: the rest of it
            had no figure for them. That is said once, at the top, and a line read over a different
            share says its own.
          </p>
        )}
        <p>
          A figure reads “≥” — at least this much — when less than four-fifths of what was eaten, by
          weight, had a figure for that nutrient, or when a supplement does not list it. Its mark is
          then open, with an arrow. “—” means no data, not zero, and has no mark.
        </p>
        <p>
          The upright is the figure each one is read against. A mark halfway to it is half that
          figure, and the far edge is twice it or more. The shaded side of a limit is past it.
        </p>
        <p>{basisNote(totals)}</p>
        {bases.map((b) => <p key={b}>{BASIS_NOTE[b]}</p>)}
        {shares && (
          <p>
            The bands beside protein, carbohydrate and fat are the shares of energy the DRIs give —{" "}
            {shares} — worked out in grams at the energy figure the day is read against.
          </p>
        )}
        <p>
          A single day is never marked as over or under any of these. Whether a figure has run high
          or low is a question about weeks, and Trends is where it is asked.
        </p>
      </Info>
    </p>
  );
}
