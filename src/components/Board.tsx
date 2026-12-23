import { useRef } from "react";
import type { ReactNode } from "react";
import Glyph, { type GlyphName } from "./Glyph";
import Sheet from "./Sheet";

/**
 * The one way a list is drawn (chosen from rendered options, December 2026):
 * Today's row everywhere. A lead tile, a name and a quiet line, one figure on
 * the right. No buttons inside a row: a tap opens its sheet, and adding is the
 * list's last row.
 */
export function BoardRow(p: {
  glyph: GlyphName;
  tone?: "own" | "cook" | "ref" | "water" | "bought";
  title: ReactNode;
  sub?: ReactNode;
  /** The row's one figure. Without it the row ends in a chevron: it leads somewhere. */
  figure?: ReactNode;
  unit?: string;
  /** Turns the row over once: it was just added or changed (see `useFresh`). */
  fresh?: boolean;
  onClick: () => void;
}) {
  return (
    <button className={`tile brow${p.fresh ? " is-fresh" : ""}`} onClick={p.onClick}>
      <span className={`lead lead--${p.tone ?? "own"}`} aria-hidden><Glyph name={p.glyph} /></span>
      <span className="row__main">
        <span className="row__title">{p.title}</span>
        {p.sub && <span className="row__sub">{p.sub}</span>}
      </span>
      {p.figure != null ? (
        <span className="brow__fig tnum">{p.figure}{p.unit && <span className="brow__u"> {p.unit}</span>}</span>
      ) : (
        <span className="row__chev" aria-hidden>›</span>
      )}
    </button>
  );
}

/** Adding, as the list's last row. */
export function AddRow(p: { label: string; onClick: () => void }) {
  return (
    <button className="tile brow brow--add" onClick={p.onClick}>
      <span className="lead lead--bought" aria-hidden>+</span>
      <span className="row__main"><span className="row__title">{p.label}</span></span>
    </button>
  );
}

/** What a tapped row offers: its detail, then its actions in one strip. */
export function RowSheet(p: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children?: ReactNode;
  actions: readonly { label: string; glyph: GlyphName; onClick: () => void; danger?: boolean }[];
}) {
  return (
    <Sheet open={p.open} onClose={p.onClose} title={p.title}>
      {p.children}
      <div className="esheet__acts">
        {p.actions.map((a) => (
          <button key={a.label} className={`esheet__act${a.danger ? " esheet__act--del" : ""}`} onClick={a.onClick}>
            <Glyph name={a.glyph} />{a.label}
          </button>
        ))}
      </div>
    </Sheet>
  );
}

/**
 * Which rows changed since the list was last drawn, so only those turn over.
 * A signature is the row's id and whatever it shows ("id:86"); the first list
 * to arrive turns nothing, because nothing changed.
 */
export function useFresh(signatures: readonly string[]): ReadonlySet<string> {
  const seen = useRef<Set<string> | null>(null);
  const fresh = useRef<ReadonlySet<string>>(new Set());
  const key = signatures.join("|");
  const last = useRef(key);
  if (seen.current === null) {
    if (signatures.length > 0) seen.current = new Set(signatures);
  } else if (last.current !== key) {
    const before = seen.current;
    fresh.current = new Set(signatures.filter((x) => !before.has(x)));
    seen.current = new Set(signatures);
  }
  last.current = key;
  return fresh.current;
}
