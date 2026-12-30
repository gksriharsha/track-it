import { useRef } from "react";
import type { CSSProperties, ReactNode } from "react";
import Sheet from "./Sheet";

/*
  The parts every screen is set from. What is read is a panel of lines, like
  the one on a pack; what is pressed is a key (`.key`, `.keys` in styles.css).
*/

/** A heavy bar, a name, at most one figure and one action, then whatever it holds. */
export function Panel(p: {
  title: ReactNode;
  /** The panel's one figure, at the right of its name. */
  figure?: ReactNode;
  unit?: string;
  /** A key, or an (i), at the end of the heading. */
  action?: ReactNode;
  /** One quiet sentence under the name. */
  note?: ReactNode;
  /** A part of the panel above it: a thin rule and a smaller name. */
  sub?: boolean;
  id?: string;
  className?: string;
  children?: ReactNode;
}) {
  const Name = p.sub ? "h3" : "h2";
  return (
    <section className={`panel${p.sub ? " panel--sub" : ""}${p.className ? ` ${p.className}` : ""}`} id={p.id}>
      <div className="panel__head">
        <Name className="panel__title">{p.title}</Name>
        {p.figure != null && (
          <span className="panel__fig fig">{p.figure}{p.unit && <small> {p.unit}</small>}</span>
        )}
        {p.action && <span className="panel__act">{p.action}</span>}
      </div>
      {p.note && <p className="panel__note">{p.note}</p>}
      {p.children}
    </section>
  );
}

/**
 * One line of a panel: a name, a quiet line under it, and its figure in the
 * column all of them share. Pressable when `onClick` is given. With a `control`
 * as well, the name opens the line and the control stands beside it.
 */
export function Line(p: {
  name: ReactNode;
  sub?: ReactNode;
  figure?: ReactNode;
  unit?: string;
  /** A food's own colour (`foodColour`), as a tick at the start. */
  colour?: string;
  onClick?: () => void;
  /** A key at the end of the line, separate from the line itself. */
  control?: ReactNode;
  /** It was just added or changed, and lights up once (see `useFresh`). */
  fresh?: boolean;
  /** Greyed back. */
  old?: boolean;
  label?: string;
  pressed?: boolean;
  disabled?: boolean;
  /** The line opens a sheet rather than a screen. */
  popup?: boolean;
}) {
  const cls = `line${p.colour ? " line--lead" : ""}${p.fresh ? " is-fresh" : ""}${p.old ? " is-old" : ""}`;
  const style = p.colour ? ({ "--food": p.colour } as CSSProperties) : undefined;
  const words = (
    <>
      <span className="line__name">{p.name}</span>
      {p.sub && <span className="line__sub">{p.sub}</span>}
    </>
  );
  const figure = p.figure != null && (
    <span className="line__fig fig">{p.figure}{p.unit && <small> {p.unit}</small>}</span>
  );
  if (p.onClick && !p.control) {
    return (
      <button type="button" className={cls} style={style} onClick={p.onClick} disabled={p.disabled}
        aria-label={p.label} aria-pressed={p.pressed} aria-haspopup={p.popup ? "dialog" : undefined}>
        {p.colour && <span className="line__tick" aria-hidden />}
        <span>{words}</span>
        {figure}
      </button>
    );
  }
  return (
    <div className={cls} style={style}>
      {p.colour && <span className="line__tick" aria-hidden />}
      {p.onClick
        ? (
          <button type="button" className="line__open" onClick={p.onClick} disabled={p.disabled}
            aria-label={p.label} aria-haspopup={p.popup ? "dialog" : undefined}>{words}</button>
        ) : <span>{words}</span>}
      {(figure || p.control) && <span className="line__end">{figure}{p.control}</span>}
    </div>
  );
}

/**
 * One line of a form: what it asks on the left, the answer on the right. `tall`
 * puts the answer underneath, for a sentence or a row of keys.
 */
export function Field(p: {
  label: ReactNode;
  hint?: ReactNode;
  unit?: ReactNode;
  error?: string | null;
  tall?: boolean;
  /** The answer is keys or several fields, so the line is a group rather than a label. */
  group?: boolean;
  children: ReactNode;
}) {
  const Tag = p.group ? "div" : "label";
  return (
    <Tag className={`frow${p.tall ? " frow--tall" : ""}`} role={p.group ? "group" : undefined}
      aria-label={p.group && typeof p.label === "string" ? p.label : undefined}>
      <span className="frow__k">{p.label}{p.hint && <small>{p.hint}</small>}</span>
      <span className="frow__v">{p.children}{p.unit && <span className="frow__u">{p.unit}</span>}</span>
      {p.error && <span className="frow__err" role="alert">{p.error}</span>}
    </Tag>
  );
}

/** What a tapped line offers: its detail, then what can be done with it as keys. */
export function ActionSheet(p: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children?: ReactNode;
  /** The first is the main one. */
  actions: readonly { label: string; onClick: () => void; danger?: boolean }[];
}) {
  return (
    <Sheet open={p.open} onClose={p.onClose} title={p.title}>
      <div className="sheet__stack">
        {p.children}
        <div className="acts">
          {p.actions.map((a, i) => (
            <button key={a.label} type="button" onClick={a.onClick}
              className={i === 0 ? "key key--main acts__main" : a.danger ? "key key--danger" : "key"}>
              {a.label}
            </button>
          ))}
        </div>
      </div>
    </Sheet>
  );
}

/**
 * Which lines changed since the list was last drawn, so only those light up. A
 * signature is a line's id and whatever it shows ("id:86"). The first list to
 * arrive lights nothing, because nothing changed.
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
