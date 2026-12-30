import type { EnergyTarget, MacroRange, NutrientTotal, TargetBasis } from "../types";
import { read } from "../lib/nutrient";
import { against, sharedCoverage } from "../lib/reference";
import Info from "./Info";
import { Panel } from "./Label";
import NutrientRow, { NutrientScale } from "./NutrientRow";

/**
 * Every nutrient, group by group, each standing somewhere either side of the
 * one upright they share. A day's sheet, the Nutrients screen and Trends are
 * all this list, so one figure cannot be read three ways.
 */
export default function NutrientList({ totals, energy, ranges, verdict = false, onOpen }: {
  totals: NutrientTotal[];
  energy: EnergyTarget | null;
  ranges: MacroRange[];
  /** Only a period may say a limit was passed (see NutrientRow). */
  verdict?: boolean;
  onOpen: (t: NutrientTotal) => () => void;
}) {
  const shared = sharedCoverage(totals, (t) => read(t).state === "measured");
  const saidAbove = shared === null ? null : `${shared}% measured`;
  const row = (t: NutrientTotal) => (
    <NutrientRow key={t.id} t={t} against={against(t, energy)} range={ranges.find((r) => r.nutrient_id === t.id)}
      verdict={verdict} saidAbove={saidAbove} onOpen={onOpen(t)} />
  );
  const core = groupBy(totals.filter((t) => t.tier === "core"));
  const extended = totals.filter((t) => t.tier === "extended");

  return (
    <div className="nuts">
      {core.length > 0 && <NutrientScale />}
      {core.map(([group, rows]) => (
        <section key={group} className="nuts__group">
          {/* "Energy" over a single line called Energy says its one line twice. */}
          {!(rows.length === 1 && rows[0].name === group) && <h3 className="nuts__name">{group}</h3>}
          {rows.map(row)}
        </section>
      ))}
      {extended.length > 0 && (
        <Panel sub title="Limited data" className="nuts__limited" action={(
          <Info title="Why these are mostly blank"><p>{LIMITED_DATA}</p></Info>
        )}>
          {extended.map(row)}
        </Panel>
      )}
    </div>
  );
}

/** Why the last group is mostly blanks: the source data, not what was eaten. */
const LIMITED_DATA =
  "Poorly covered by the bundled USDA datasets — iodine, chromium, biotin and " +
  "molybdenum are largely or entirely absent from SR Legacy, and added sugars and " +
  "trans fat are absent from FNDDS. A blank here reflects the source data, not " +
  "your intake.";

/**
 * What the figures the lines are read against are, said once. A day can mix
 * systems — an RDA for most, the Daily Value for the limits, the user's own
 * wherever they set one — so this describes the mixture.
 */
export function basisNote(totals: NutrientTotal[]): string {
  const bases = new Set(
    totals.map((t) => t.target_basis).filter((b): b is TargetBasis => b !== null),
  );
  if (bases.size === 0) return "Nothing here has a reference figure to compare against.";
  const personal = bases.has("rda") || bases.has("ai");
  // The DRIs never set a limit here: those come from the Daily Values, so a
  // profile's list is nearly always a mixture.
  const dv = bases.has("daily_value")
    ? ", with the FDA Daily Value for the limits and for anything the DRIs do not cover"
    : "";
  if (personal && bases.has("user_set")) {
    return `The figures beside each amount are your own where you set one, and the DRIs for your profile otherwise${dv}.`;
  }
  if (personal) return `The figures beside each amount are the DRIs for your profile${dv}.`;
  if (bases.has("user_set")) {
    return "The figures beside each amount are your own where you set one, and the FDA Daily Value otherwise.";
  }
  return "The figures beside each amount are the FDA Daily Value — one adult column, not a figure for you.";
}

/** Runs of one group, in the order the backend lists them, so a group never appears twice. */
function groupBy(totals: NutrientTotal[]): [string, NutrientTotal[]][] {
  const out: [string, NutrientTotal[]][] = [];
  for (const t of totals) {
    const last = out[out.length - 1];
    if (last && last[0] === t.group) last[1].push(t);
    else out.push([t.group, [t]]);
  }
  return out;
}
