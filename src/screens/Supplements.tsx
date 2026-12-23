import { useCallback, useEffect, useState } from "react";
import { deleteSupplement, listSupplements } from "../api";
import type { Supplement } from "../types";
import { plural } from "../lib/nutrient";
import Info from "../components/Info";
import { AddRow, BoardRow, RowSheet, useFresh } from "../components/Board";
import ScreenHead from "../components/ScreenHead";
import { useHashSheetValue } from "../lib/hashSheet";

interface Props {
  onBack: () => void;
  onEdit: (id: string | null) => void;
}

/**
 * The supplements you take, as their panels describe them.
 *
 * Kept apart from "your own foods" rather than folded in with them. A custom
 * food can borrow the thirty-odd nutrients its pack does not print from the
 * generic entry it replaces; a supplement has nothing to borrow from, because
 * there is no reference entry for "one multivitamin tablet" and crediting a
 * pill with values measured in a food would be inventing data. So it asserts
 * what its panel lists and nothing else — a different kind of record, on its
 * own shelf.
 */
export default function Supplements(p: Props) {
  const [list, setList] = useState<Supplement[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setList(await listSupplements());
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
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

  /** The supplement whose row was tapped, in the hash so Back closes its sheet. */
  const row = useHashSheetValue("row");
  const picked = list.find((s) => s.id === row.value) ?? null;
  const fresh = useFresh(list.map((s) => s.id));

  return (
    <div className="screen">
      <ScreenHead title="Supplements" onBack={p.onBack} />

      {error && <p className="alert" role="alert">{error}</p>}

      {loading ? (
        <div className="tiles">
          {[0, 1, 2].map((i) => <div className="tile" key={i}><div className="skel skel--row" style={{ width: `${88 - i * 12}%` }} /></div>)}
        </div>
      ) : list.length === 0 ? (
        <div className="empty">
          <h3>No supplements yet</h3>
          <p>Add one from a photo of its panel.</p>
          <button className="btn" onClick={() => p.onEdit(null)}>Add your first one</button>
        </div>
      ) : (
        <section>
          <h2 className="kit__h">
            {plural(list.length, "supplement")}
            <Info title="How supplements count">
              <p>
                A supplement borrows nothing. What its panel does not list stays unknown unless you
                said the panel lists everything. A herb or extract, like ashwagandha, is kept as
                printed and never counted as a nutrient.
              </p>
            </Info>
          </h2>
          <div className="tiles">
            {list.map((s) => (
              <BoardRow key={s.id} glyph="tablet" fresh={fresh.has(s.id)}
                title={s.brand ? `${s.brand} ${s.name}` : s.name}
                sub={`${s.serving_label ?? `${s.serving_units} ${s.unit_noun}${s.serving_units === 1 ? "" : "s"}`} a serving${s.panel_complete ? ", panel complete" : ""}`}
                figure={s.nutrients.length + s.actives.length}
                unit={s.nutrients.length + s.actives.length === 1 ? "line" : "lines"}
                onClick={() => row.show(s.id)} />
            ))}
            <AddRow label="Add a supplement" onClick={() => p.onEdit(null)} />
          </div>
        </section>
      )}

      <RowSheet open={picked !== null} onClose={row.hide} title={picked?.name ?? ""}
        actions={picked ? [
          { label: "Edit", glyph: "pencil", onClick: () => p.onEdit(picked.id) },
          { label: "Delete", glyph: "bin", danger: true, onClick: () => { row.hide(); remove(picked); } },
        ] : []} />
    </div>
  );
}
