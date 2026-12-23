import { useCallback, useEffect, useState } from "react";
import { ANY_FOOD, deleteMeasure, listMeasures, saveMeasure } from "../api";
import type { Measure } from "../types";
import { AddRow, BoardRow, useFresh } from "./Board";
import Info from "./Info";
import Sheet from "./Sheet";
import { useHashSheetValue } from "../lib/hashSheet";

/**
 * Ladles: what one ladleful weighs, weighed once. Where a bowl is taken off a
 * reading, a ladle is the amount itself, and a piece of a dish can be counted
 * in it — one dosa is one ladle of batter, one idli half.
 */
export default function Ladles() {
  const [ladles, setLadles] = useState<Measure[]>([]);
  const [name, setName] = useState("");
  const [grams, setGrams] = useState("");
  const [error, setError] = useState<string | null>(null);
  /** "new", or the name of the ladle being weighed again. In the hash, so Back closes it. */
  const form = useHashSheetValue("ladle");
  const fresh = useFresh(ladles.map((l) => `${l.noun}:${l.grams}`));
  const editing = ladles.find((l) => l.noun === form.value) ?? null;

  const load = useCallback(async () => {
    try { setLadles((await listMeasures()).filter((m) => m.food === ANY_FOOD)); }
    catch (e) { setError(String(e)); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  function open(l: Measure | null) {
    setName(l?.noun ?? (ladles.length === 0 ? "ladle" : ""));
    setGrams(l ? String(l.grams) : "");
    setError(null);
    form.show(l?.noun ?? "new");
  }

  async function save() {
    const g = Number(grams);
    const noun = name.trim().toLowerCase();
    if (!noun) return setError("Give the ladle a name.");
    if (!(g > 0)) return setError("Enter what one ladleful weighs, in grams.");
    try {
      // Renamed: the old name goes, and a piece counted in it keeps the weight it had.
      if (editing && editing.noun !== noun) await deleteMeasure(ANY_FOOD, editing.noun);
      await saveMeasure(ANY_FOOD, noun, g);
      form.hide();
      await load();
    } catch (e) { setError(String(e)); }
  }

  async function remove(l: Measure) {
    try {
      await deleteMeasure(ANY_FOOD, l.noun);
      form.hide();
      await load();
    } catch (e) { setError(String(e)); }
  }

  return (
    <section>
      <h2 className="kit__h">Ladles</h2>
      <div className="tiles">
        {ladles.map((l) => (
          <BoardRow key={l.noun} glyph="ladle" fresh={fresh.has(`${l.noun}:${l.grams}`)}
            title={l.noun[0].toUpperCase() + l.noun.slice(1)} sub="One ladleful" figure={fmt(l.grams)} unit="g" onClick={() => open(l)} />
        ))}
        <AddRow label="Weigh a ladleful" onClick={() => open(null)} />
      </div>

      <Sheet open={form.value !== null} onClose={form.hide}
        title={editing ? `Weigh the ${editing.noun} again` : "Weigh a ladleful"}>
        {error && <p className="alert" role="alert">{error}</p>}
        <div className="bform">
          <label className="vform__cell">
            <span className="group__name">Name</span>
            <input className="field" value={name} onChange={(e) => setName(e.target.value)}
              placeholder="ladle" maxLength={30} aria-label="Ladle name" />
          </label>
          <label className="vform__cell vform__cell--g">
            <span className="group__name">One ladleful</span>
            <input className="field tnum" type="number" min="1" inputMode="decimal" value={grams}
              onChange={(e) => setGrams(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void save()}
              placeholder="90" aria-label="What one ladleful weighs, in grams" />
          </label>
        </div>
        <div className="commit">
          {editing && <button className="btn btn--danger" onClick={() => void remove(editing)}>Delete</button>}
          <Info title="Weighing a ladleful">
            <p>
              Zero a bowl on the scale, pour in one ladleful of batter as you would for a dosa, and
              read the weight. Any pot can then be counted in ladles.
            </p>
            <p>
              To count dosas or idlis, log from the batter by ladles once and name that amount: one
              dosa is one ladle, one idli half of one. Weigh the ladle again and they follow.
            </p>
          </Info>
          <button className="btn" style={{ marginLeft: "auto" }} onClick={() => void save()}>
            {editing ? "Update" : "Save"}
          </button>
        </div>
      </Sheet>
    </section>
  );
}

/** One decimal at most, as a bowl's weight is shown. */
const fmt = (n: number) => (Math.round(n * 10) / 10).toLocaleString();
