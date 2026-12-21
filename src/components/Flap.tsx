import { useEffect, useState } from "react";

/** What each named figure last showed, so one that comes back on screen rolls from there. */
const LAST = new Map<string, string>();

/**
 * A figure that rolls to its new value, digit by digit, the way a departure
 * board turns over. The app's one moving thing (chosen from three rendered
 * themes, December 2026): motion goes where the information changed, and
 * everything else changes plainly.
 *
 * Takes the figure as it is printed ("1,010", "≥ 860", "—"): digits roll, any
 * other mark stands still. `id` names the figure across screens, so the day's
 * energy rolls from what it was before a food was added on another screen.
 * Reduced motion stops the roll through the app's global rule.
 */
export default function Flap({ value, id }: { value: string; id?: string }) {
  const [shown, setShown] = useState(() => (id ? LAST.get(id) : undefined) ?? value);
  useEffect(() => {
    setShown(value);
    if (id) LAST.set(id, value);
  }, [value, id]);

  const chars = [...shown];
  return (
    <span className="flap">
      <span className="vh">{value}</span>
      <span className="flap__row" aria-hidden>
        {chars.map((ch, i) => {
          // Keyed from the right, so the units digit stays the units digit when a figure grows.
          const place = chars.length - 1 - i;
          return ch >= "0" && ch <= "9" ? (
            <span key={place} className="flap__d">
              <i style={{ transform: `translateY(-${ch}em)`, transitionDelay: `${Math.min(place, 5) * 50}ms` }}>
                {"0\n1\n2\n3\n4\n5\n6\n7\n8\n9"}
              </i>
            </span>
          ) : <span key={place}>{ch}</span>;
        })}
      </span>
    </span>
  );
}
