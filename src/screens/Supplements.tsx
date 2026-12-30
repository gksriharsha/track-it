import { useCallback, useEffect, useMemo, useState } from "react";
import type { CSSProperties } from "react";
import { deleteSupplement, labelPercentTable, listNutrients, listSupplements } from "../api";
import type { NutrientMeta, PercentLine, Supplement, SupplementNutrient } from "../types";
import { Plus } from "../components/Dock";
import Info from "../components/Info";
import { ActionSheet, Line, Panel, useFresh } from "../components/Label";
import ScreenHead from "../components/ScreenHead";
import { foodColours } from "../lib/foodColour";
import { useHashSheetValue } from "../lib/hashSheet";
import { plural } from "../lib/nutrient";
import { figure, magnitude, percentText } from "../lib/supplementFacts";
import "./Supplement.css";

interface Props {
  onBack: () => void;
  onEdit: (id: string | null) => void;
}

const fullName = (s: Supplement) => (s.brand ? `${s.brand} ${s.name}` : s.name);
/** What logging one starts from: the usual dose, or a serving where none is set. */
const doseOf = (s: Supplement) => s.default_units ?? s.serving_units;
const dosesPerServing = (s: Supplement) => doseOf(s) / s.serving_units;

/**
 * The supplements you take, as their panels describe them.
 *
 * Kept apart from "your own foods" rather than folded in with them. A custom
 * food can borrow the thirty-odd nutrients its pack does not print from the
 * generic entry it replaces; a supplement has nothing to borrow from, because
 * there is no reference entry for "one multivitamin tablet" and crediting a
 * pill with values measured in a food would be inventing data. So it asserts
 * what its panel lists and nothing else.
 */
export default function Supplements(p: Props) {
  const [list, setList] = useState<Supplement[]>([]);
  const [nutrients, setNutrients] = useState<NutrientMeta[]>([]);
  const [percents, setPercents] = useState<PercentLine[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [supplements, names] = await Promise.all([listSupplements(), listNutrients()]);
      setList(supplements);
      setNutrients(names);
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    // A percentage is an extra on each line; without the table the amounts still stand.
    labelPercentTable().then(setPercents).catch(() => {});
  }, [load]);

  async function remove(s: Supplement) {
    if (
      !window.confirm(
        `Delete “${s.name}”? Days you already took it keep exactly what they were logged with.`,
      )
    ) {
      return;
    }
    try {
      await deleteSupplement(s.id);
      load();
    } catch (e) {
      setError(String(e));
    }
  }

  /** The supplement whose line was pressed, in the hash so Back closes its sheet. */
  const row = useHashSheetValue("row");
  const picked = list.find((s) => s.id === row.value) ?? null;
  const fresh = useFresh(list.map((s) => s.id));

  const metaOf = useMemo(() => new Map(nutrients.map((n) => [n.id, n])), [nutrients]);
  const nameOf = (id: number) => metaOf.get(id)?.short_name ?? `Nutrient ${id}`;
  const colours = foodColours(list.map((s) => s.name));

  const holds = (s: Supplement) => {
    const names = [...s.nutrients.map((n) => nameOf(n.nutrient_id)), ...s.actives.map((a) => a.name)];
    if (names.length === 0) return "No lines from its panel";
    return names.length <= 4 ? names.join(", ") : `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;
  };

  /** Nutrients that more than one of them lists, with what each gives in a usual dose. */
  const shared = useMemo(() => {
    const by = new Map<number, { at: number; amount: number | null }[]>();
    list.forEach((s, at) => {
      for (const n of s.nutrients) {
        const amount = n.kind === "measured" && n.amount !== null ? n.amount * dosesPerServing(s) : null;
        by.set(n.nutrient_id, [...(by.get(n.nutrient_id) ?? []), { at, amount }]);
      }
    });
    return [...by].filter(([, from]) => from.length > 1);
  }, [list]);

  return (
    <div className="screen">
      <ScreenHead title="Supplements" onBack={p.onBack}
        action={list.length > 0 && (
          <button type="button" className="key key--sm" aria-label="Add a supplement" onClick={() => p.onEdit(null)}>
            <Plus />Add
          </button>
        )} />

      {error && <p className="alert" role="alert">{error}</p>}

      {loading ? (
        <div aria-hidden>
          {[88, 76, 64].map((w) => <div className="skel" key={w} style={{ width: `${w}%` }} />)}
        </div>
      ) : list.length === 0 ? (
        !error && (
          <div className="empty">
            <h3>No supplements yet</h3>
            <p>Add one from a photo of its panel, or type the panel in.</p>
            <button type="button" className="key key--main" onClick={() => p.onEdit(null)}>Add a supplement</button>
          </div>
        )
      ) : (
        <>
          <Panel title="Usual doses" className="sups__first"
            action={
              <Info title="How supplements count">
                <p>
                  A supplement borrows nothing. What its panel does not list stays unknown unless you
                  said the panel lists everything. A herb or extract, like ashwagandha, is kept as
                  printed and never counted as a nutrient.
                </p>
              </Info>
            }>
            <div className="lines">
              {list.map((s, i) => (
                <Line key={s.id} popup fresh={fresh.has(s.id)} colour={colours[i]} name={fullName(s)}
                  sub={<>{holds(s)}{s.default_units === null && <><br />No usual dose set, so this is a serving</>}</>}
                  figure={figure(doseOf(s))} unit={`${s.unit_noun}${doseOf(s) === 1 ? "" : "s"}`}
                  onClick={() => row.show(s.id)} />
              ))}
            </div>
          </Panel>

          {shared.length > 0 && (
            <Panel title="In more than one" note={`A usual dose of each, added up.${list.some((s) => s.default_units === null) ? " Where none is set, a serving." : ""}`}>
              <div className="lines">
                {shared.map(([id, from]) => {
                  const known = from.filter((x): x is { at: number; amount: number } => x.amount !== null);
                  const sum = known.reduce((n, x) => n + x.amount, 0);
                  return (
                    <div className="sups__both" key={id}>
                      <span className="line__name">{nameOf(id)}</span>
                      <span className="line__fig fig">
                        {sum === 0
                          ? "—"
                          : <>{known.length < from.length && "≥"}{figure(sum)}<small> {magnitude(metaOf.get(id)?.magnitude)}</small></>}
                      </span>
                      {sum > 0 && (
                        <span className="sups__bar" aria-hidden>
                          {known.map((x) => (
                            <i key={x.at} style={{ flexGrow: x.amount / sum, "--food": colours[x.at] } as CSSProperties} />
                          ))}
                        </span>
                      )}
                      <span className="line__sub sups__from">
                        {from.map((x) => `${list[x.at].name} ${x.amount === null ? "not converted" : figure(x.amount)}`).join(", ")}
                      </span>
                    </div>
                  );
                })}
              </div>
            </Panel>
          )}
        </>
      )}

      <ActionSheet open={picked !== null} onClose={row.hide} title={picked ? fullName(picked) : ""}
        actions={picked ? [
          { label: "Edit", onClick: () => p.onEdit(picked.id) },
          { label: "Delete", danger: true, onClick: () => { row.hide(); remove(picked); } },
        ] : []}>
        {picked && <Dose s={picked} metaOf={metaOf} percents={percents} />}
      </ActionSheet>
    </div>
  );
}

/** Everything one dose holds, worked out from the panel's serving. */
function Dose({ s, metaOf, percents }: {
  s: Supplement;
  metaOf: ReadonlyMap<number, NutrientMeta>;
  percents: PercentLine[];
}) {
  const dose = doseOf(s);
  const times = dosesPerServing(s);
  const count = s.nutrients.length + s.actives.length;

  const line = (n: SupplementNutrient) => {
    const meta = metaOf.get(n.nutrient_id);
    const amount = n.amount === null ? null : n.amount * times;
    const pct = amount === null ? "" : percentText(amount, percents.find((x) => x.nutrient_id === n.nutrient_id)?.current?.per_percent);
    const printed = `${figure(n.label_amount)} ${magnitude(n.label_unit)} on the panel`;
    // The panel's own figure only where it is not the one at the end of the line.
    const same = times === 1 && n.label_unit === meta?.magnitude && n.amount === n.label_amount;
    return (
      <Line key={n.nutrient_id} name={meta?.short_name ?? `Nutrient ${n.nutrient_id}`}
        sub={n.kind === "not_converted"
          ? <>{printed}. {n.convert_note}</>
          : [pct && `${pct} of the Daily Value`, !same && printed].filter(Boolean).join(", ") || undefined}
        figure={amount !== null ? figure(amount) : n.upper !== null ? `<${figure(n.upper * times)}` : "—"}
        unit={amount === null && n.upper === null ? undefined : magnitude(meta?.magnitude)} />
    );
  };

  return (
    <Panel title={`In ${plural(dose, s.unit_noun)}`}
      note={<>
        {s.default_units === null ? "No usual dose set, so this is a serving." : "Your usual dose."}
        {s.panel_complete && " You said its panel lists everything."}
      </>}>
      {count === 0 ? (
        <p className="note sups__none">Nothing from its panel has been added. Edit it to add the lines.</p>
      ) : (
        <div className="lines">
          {s.nutrients.map(line)}
          {s.actives.map((a) => (
            <Line key={`active-${a.name}`} name={a.name} sub="Kept as printed, not counted as a nutrient"
              figure={a.label_amount === null ? "—" : figure(a.label_amount * times)}
              unit={a.label_unit === null ? undefined : magnitude(a.label_unit)} />
          ))}
        </div>
      )}
    </Panel>
  );
}
