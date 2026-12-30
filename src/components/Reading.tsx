import { useEffect, useRef } from "react";
import type { ClipboardEvent, KeyboardEvent } from "react";
import { KEYS } from "../lib/amount";
import type { Key } from "../lib/amount";

/**
 * A number as a scale shows it, typed straight over. The field lies across the
 * figures and holds only what `onKey` made of each key (`press` in
 * lib/amount.ts), so a keyboard and the keypad follow one set of rules.
 */
export default function Reading(p: {
  /** What is shown. Empty reads as a faint 0. */
  text: string;
  unit: string;
  /** A figure the app suggested, not one the person set. */
  faint?: boolean;
  /** What the number is, for a screen reader: "Grams of food". */
  label: string;
  /** A keypad is drawn, so the phone is asked for no keyboard of its own. */
  keypad: boolean;
  /** Take the keyboard on arrival, where there is one. */
  autoFocus?: boolean;
  onKey: (k: Key) => void;
  onPaste?: (text: string) => void;
  onEnter?: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (p.autoFocus) input.current?.focus({ preventScroll: true });
    // On arrival only: a later focus would pull the keyboard from wherever it is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function keys(e: KeyboardEvent<HTMLInputElement>) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key === "," ? "." : e.key === "Backspace" || e.key === "Delete" ? "del" : e.key;
    if ((KEYS as readonly string[]).includes(k)) {
      e.preventDefault();
      p.onKey(k as Key);
    } else if (e.key === "Enter") {
      e.preventDefault();
      p.onEnter?.();
    }
  }

  return (
    <div className="reading">
      <span className={p.faint || p.text === "" ? "reading__n is-faint" : "reading__n"} aria-hidden>{p.text || "0"}</span>
      <span className="reading__u" aria-hidden>{p.unit}</span>
      <input ref={input} className="reading__in" value={p.text} onChange={() => undefined} onKeyDown={keys}
        onPaste={(e: ClipboardEvent<HTMLInputElement>) => {
          e.preventDefault();
          p.onPaste?.(e.clipboardData.getData("text"));
        }}
        inputMode={p.keypad ? "none" : "decimal"} enterKeyHint="done" autoComplete="off" aria-label={p.label} />
    </div>
  );
}

/** The keys, where there is no keyboard. */
export function Keypad({ onKey }: { onKey: (k: Key) => void }) {
  return (
    <div className="keypad">
      {KEYS.map((k) => (
        <button key={k} type="button" className="keypad__key" onClick={() => onKey(k)}
          aria-label={k === "del" ? "Delete" : k === "." ? "Decimal point" : undefined}>
          {k === "del" ? (
            <svg width="26" height="20" viewBox="0 0 26 20" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <path d="M8.5 2H24v16H8.5L2 10zM12.5 6.5l7 7M19.5 6.5l-7 7" />
            </svg>
          ) : k}
        </button>
      ))}
    </div>
  );
}
