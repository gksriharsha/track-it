import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { humanDate } from "../api";
import { LOADS, findExercises, setText } from "../lib/activity";
import type { ExerciseHit, ExerciseRef, Load } from "../lib/activity";
import { AREAS, areaFor, artFor, mostlyLine, musclesFor, nameKey } from "../lib/exerciseArt";
import type { Area } from "../lib/exerciseArt";
import { closedUp } from "../lib/foodForms";
import { Panel } from "./Label";
import LiftFigure from "./LiftFigure";
import Sheet from "./Sheet";

/**
 * Choosing the next lift (D27).
 *
 * On a phone it covers the screen, because that is the only way a search, the
 * parts of the body and more than two results fit above a keyboard. With a
 * pointer it is a dialog over the session.
 *
 * Your own lifts come first, most recently done first, each with what you
 * lifted last time. The common ones follow as their drawings, since a lift is
 * known by its shape before its name. The drawings hold still here: a wall of
 * them all moving at once is noise.
 */

/**
 * A keyboard and a pointer, not a phone with a mouse plugged in. The same test
 * as the CSS that draws the keyboard highlight, so "Enter picks the highlighted
 * row" only ever happens where the highlight can be seen.
 */
function hasKeys(): boolean {
  return window.matchMedia("(hover: hover) and (pointer: fine)").matches;
}

export default function ExerciseSheet(p: {
  open: boolean;
  onClose: () => void;
  /** The session being written, so "last time" is not this time. */
  session: string | null;
  /** Name keys of the lifts already in it. */
  added: ReadonlySet<string>;
  onPick: (ref: ExerciseRef, hit: ExerciseHit | null) => void;
}) {
  const [query, setQuery] = useState("");
  const [area, setArea] = useState<Area | null>(null);
  /** The results, and the query they answer — so a stale set is never acted on. */
  const [result, setResult] = useState<{ q: string; hits: ExerciseHit[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hi, setHi] = useState(0);
  const [naming, setNaming] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const firstKindRef = useRef<HTMLButtonElement>(null);

  // A fresh sheet each time: yesterday's half-typed search is not today's lift.
  useEffect(() => {
    if (!p.open) return;
    setQuery("");
    setArea(null);
    setNaming(false);
    setHi(0);
    setResult(null);
    setError(null);
  }, [p.open]);

  useEffect(() => {
    if (!p.open) return;
    let live = true;
    const q = query;
    const t = setTimeout(() => {
      findExercises(q, p.session)
        .then((h) => { if (live) { setError(null); setResult({ q, hits: h }); setHi(0); } })
        .catch((e) => { if (live) { setError(String(e)); setResult({ q, hits: [] }); } });
    }, q === "" ? 0 : 120);
    return () => { live = false; clearTimeout(t); };
  }, [query, p.session, p.open]);

  // A new filter is a new list; the highlight starts again at its top.
  useEffect(() => { setHi(0); }, [area]);

  // The kind-of-set question takes focus when it appears, so it is heard.
  useEffect(() => {
    if (naming) firstKindRef.current?.focus();
  }, [naming]);

  const hits = result?.hits ?? null;
  const fresh = result !== null && result.q === query;
  const shown = useMemo(
    () => (hits ?? []).filter((h) => area === null || areaFor(h.name) === area),
    [hits, area],
  );
  const own = shown.filter((h) => h.own);
  const common = shown.filter((h) => !h.own);
  const ordered = [...own, ...common];
  const trimmed = query.trim();
  const exact = (hits ?? []).some((h) => closedUp(h.name) === closedUp(trimmed));
  const canName = fresh && trimmed !== "" && !exact;
  const at = Math.min(hi, ordered.length - 1);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-row="${at}"]`)?.scrollIntoView({ block: "nearest" });
  }, [at]);

  function pick(h: ExerciseHit) {
    if (p.added.has(nameKey(h.name))) return;
    p.onPick({ id: h.id, name: h.name, load: h.load }, h);
  }

  /** The search field's own keys: move the highlight, and pick it. */
  function searchKeys(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHi((i) => Math.max(0, Math.min(ordered.length - 1, i + 1)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHi((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      // On a phone there is no visible highlight to pick, so the keyboard's
      // own key only puts the keyboard away and leaves the results to tap.
      if (!hasKeys()) { inputRef.current?.blur(); return; }
      // Only results for what is in the field now: Enter typed before the
      // search caught up must not add whatever was first a moment ago.
      if (fresh && ordered[at]) pick(ordered[at]);
    }
  }

  const props = (h: ExerciseHit, i: number) => ({
    key: `${h.own ? "own" : "common"}:${h.id ?? h.name}`,
    type: "button" as const,
    disabled: p.added.has(nameKey(h.name)),
    "data-row": i,
    "data-hi": i === at || undefined,
    onMouseEnter: () => setHi(i),
    onClick: () => pick(h),
  });
  const detail = (h: ExerciseHit) => {
    if (p.added.has(nameKey(h.name))) return "In this session";
    if (h.last_on) return `${humanDate(h.last_on)}: ${h.last_sets.map((s) => setText(s, h.load)).join(", ")}`;
    const m = musclesFor(h.name);
    return m ? mostlyLine(m) : LOADS.find((l) => l.id === h.load)?.label ?? "";
  };
  const own_ = (h: ExerciseHit, i: number) => {
    const { key, ...rest } = props(h, i);
    return (
      <button key={key} {...rest} className="line picker__own">
        <span aria-hidden>{artFor(h.name) ? <LiftFigure lift={h.name} still /> : <BarbellGlyph />}</span>
        <span>
          <span className="line__name">{h.name}</span>
          <span className="line__sub tnum">{detail(h)}</span>
        </span>
      </button>
    );
  };
  const common_ = (h: ExerciseHit, i: number) => {
    const { key, ...rest } = props(h, i);
    return (
      <button key={key} {...rest} className="picker__k">
        <span aria-hidden>{artFor(h.name) ? <LiftFigure lift={h.name} still /> : <BarbellGlyph />}</span>
        <span className="picker__name">{h.name}{p.added.has(nameKey(h.name)) && ", in this session"}</span>
      </button>
    );
  };

  const head = (
    <>
      <input
        ref={inputRef}
        className="field"
        type="search"
        enterKeyHint="search"
        value={query}
        placeholder="Search lifts"
        aria-label="Search lifts"
        onChange={(e) => { setQuery(e.target.value); setNaming(false); }}
        onKeyDown={searchKeys}
      />
      <div className="areas" role="group" aria-label="Part of the body" data-no-swipe>
        <button type="button" className="keys__k" aria-pressed={area === null} onClick={() => setArea(null)}>All</button>
        {AREAS.map((a) => (
          <button type="button" key={a.id} className="keys__k" aria-pressed={area === a.id}
            onClick={() => setArea(area === a.id ? null : a.id)}>{a.label}</button>
        ))}
      </div>
    </>
  );

  return (
    <Sheet
      open={p.open}
      onClose={p.onClose}
      title="Add exercise"
      size="full"
      head={head}
      // With keys the search is the way in. On a phone the keyboard would cover
      // the list a person may only want to browse, so the dialog itself takes
      // focus — which is what has it announced — and the search waits for a tap.
      initialFocus={() => (hasKeys() ? inputRef.current : null)}
    >
      <div ref={listRef} className="picker">
        {hits === null && <div className="skel" />}
        {error && <p className="alert" role="alert">{error}</p>}

        {own.length > 0 && (
          <Panel sub title="Yours"><div className="lines">{own.map(own_)}</div></Panel>
        )}
        {common.length > 0 && (
          <Panel sub title="Common lifts">
            <div className="picker__grid">{common.map((h, i) => common_(h, own.length + i))}</div>
          </Panel>
        )}

        {hits !== null && !error && ordered.length === 0 && !canName && (
          <p className="note">{area === null ? "No lifts yet." : "No lifts filed here match. Try All."}</p>
        )}

        {canName && (naming ? (
          <Panel sub title={`How is “${trimmed}” counted?`}
            note="Weights is kilograms and reps; bodyweight is reps; held is seconds.">
            <div className="key-row daypart__keys">
              {LOADS.map((l, i) => (
                <button type="button" key={l.id} className="key" ref={i === 0 ? firstKindRef : undefined}
                  onClick={() => p.onPick({ id: null, name: trimmed, load: l.id as Load }, null)}>
                  {l.label}
                </button>
              ))}
              <button type="button" className="key key--text" onClick={() => setNaming(false)}>Cancel</button>
            </div>
          </Panel>
        ) : (
          <button type="button" className="key key--wide" onClick={() => setNaming(true)}>
            Add “{trimmed}” as a new exercise
          </button>
        ))}
      </div>
    </Sheet>
  );
}

/** For a lift with no drawing: one the person named. */
function BarbellGlyph() {
  return (
    <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" aria-hidden>
      <path d="M3 12h18M6 8v8M18 8v8M4 10v4M20 10v4" />
    </svg>
  );
}
