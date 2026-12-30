import type { CSSProperties } from "react";
import type { MacroRange, NutrientTotal } from "../types";
import { read } from "../lib/nutrient";
import type { Against } from "../lib/reference";

/** Nutrient 1051 is all the water in the day, food's included; Water on Today is what was drunk. */
const WATER = 1051;

/**
 * One nutrient: how much, and where that stands from the figure it is read
 * against.
 *
 * Every line shares one upright, which is that figure, whatever it is for each:
 * an RDA, an adequate intake, a Daily Value, one the user set. The mark sits
 * at a half of it, level with it, at twice it. Drawn as a distance and not as
 * a bar that fills, because a bar that fills is a score to push up.
 *
 * What is only partly measured is an open mark with an arrow, since the true
 * figure is that or more. What nothing measured has no mark at all. For a
 * limit, the side to stay out of is shaded.
 */
export default function NutrientRow({ t, against, range = null, verdict = true, saidAbove = null, onOpen }: {
  t: NutrientTotal;
  /** The figure it is read against, named. See `against` in lib/reference.ts. */
  against: Against | null;
  /** A macronutrient's acceptable range, drawn as a band. */
  range?: MacroRange | null;
  /**
   * Whether a limit that was passed is said to be passed. False for a single
   * day: one day over is not a finding, and only a period can say so.
   */
  verdict?: boolean;
  /** A note the list has already said once at its head, left off this line. */
  saidAbove?: string | null;
  /** Open what the figure is made of. */
  onOpen?: () => void;
}) {
  const r = read(t);
  const over = verdict && r.over;
  const known = r.state !== "unknown" && r.amount !== "—";
  const part = r.state === "partial";
  /** 0 at nothing, 50 at the reference, 100 at twice it and beyond. */
  const at = (n: number) => Math.min(100, Math.max(0, (n / (against?.value ?? 1)) * 50));
  const ratio = against ? t.total.lower / against.value : 0;
  const x = at(t.total.lower);
  const sub = [
    against?.text,
    range && `acceptable ${Math.round(range.low_g)}–${Math.round(range.high_g)} g`,
    r.note === saidAbove ? "" : r.note,
    r.fromSupplement && `${r.fromSupplement} of it from a supplement`,
  ].filter(Boolean).join(", ");
  const Tag = onOpen ? "button" : "div";

  return (
    <Tag className={`nut${over ? " is-over" : ""}`} onClick={onOpen} aria-haspopup={onOpen ? "dialog" : undefined}>
      <span className="nut__words">
        <span className="nut__head">
          <span className="nut__name" title={t.full_name}>{t.id === WATER ? "Water, food's included" : t.name}</span>
          <span className="nut__amt fig">{r.amount}</span>
        </span>
        {sub && <span className="nut__sub">{sub}</span>}
      </span>
      <span className={`nut__plot${against ? "" : " is-bare"}${t.is_limit ? " is-limit" : ""}`} aria-hidden>
        {against && range && (
          <i className="nut__band" style={{ left: `${at(range.low_g)}%`, right: `${100 - at(range.high_g)}%` }} />
        )}
        {against && known && (
          <>
            <i className="nut__reach" style={{ left: `${Math.min(50, x)}%`, right: `${100 - Math.max(50, x)}%` }} />
            <i className={`nut__mark${part ? " is-part" : ""}`} style={{ "--x": `${x}%` } as CSSProperties} />
            {ratio > 2 && <span className="nut__far fig">{ratio >= 10 ? Math.round(ratio) : Math.round(ratio * 10) / 10}×</span>}
          </>
        )}
      </span>
    </Tag>
  );
}

/** What the plot's columns are, once, above the lines that share them. */
export function NutrientScale() {
  return (
    <div className="nut nut--scale" aria-hidden>
      <span />
      <span className="nut__axis"><span>none</span><span>reference</span><span>twice it</span></span>
    </div>
  );
}
