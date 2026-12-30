import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { readFoodPhoto } from "../api";
import type { BarcodeScan, Scan } from "../types";
import "../screens/Pack.css";

/*
  What reading a pack with the camera came to, said beside the field it is
  about. A reading is an offer and never an entry: every one of these leaves
  the fields as they were until a key is pressed.
*/

function Said({ children, keys }: { children: ReactNode; keys: ReactNode }) {
  return (
    <div className="said" role="status">
      <p className="note">{children}</p>
      <div className="key-row">{keys}</div>
    </div>
  );
}

/** A backend error is a fragment; it is quoted mid-sentence, so it needs an end. */
export function sentence(s: string): string {
  const t = s.trim();
  return t === "" || /[.!?]$/.test(t) ? t : `${t}.`;
}

/* ── the panel ─────────────────────────────────────────────────────────── */

/**
 * Why one scan gave nothing, in the terms the user needs rather than the parser's.
 *
 * The distinction that matters is between "the photo is not a panel" and "the
 * photo is a panel I could not lay out": the first is answered by moving the
 * camera, the second by typing, and telling the user "0 values" would send them
 * to the wrong one.
 */
export type ScanNote =
  | { kind: "no-rows"; lines: number }
  | { kind: "trouble"; text: string }
  | { kind: "failed"; text: string };

/** Null when something was read: that waits in its boxes and needs no sentence. */
export function noteOf(s: Scan): ScanNote | null {
  if (s.trouble) return { kind: "trouble", text: s.trouble };
  return s.readings.length === 0 ? { kind: "no-rows", lines: s.lines } : null;
}

export function ScanLine({ note, onDismiss }: { note: ScanNote; onDismiss: () => void }) {
  return (
    <Said keys={<button type="button" className="key key--sm" onClick={onDismiss}>Dismiss</button>}>
      {note.kind === "no-rows" && (
        note.lines > 0
          ? `Found ${note.lines} lines of text but could not lay any of them out as a panel row. The pack was `
            + "legible; the layout was not understood. Type it in below."
          : "Nothing legible came off this photo. Type the panel in below."
      )}
      {note.kind === "trouble" && note.text}
      {note.kind === "failed" && `Reading the photo failed. ${note.text} Type the panel in below.`}
    </Said>
  );
}

/* ── the ingredient list ───────────────────────────────────────────────── */

/**
 * What one ingredient scan came to when it came to nothing usable.
 *
 * A photo that held no text and a photo full of text with no ingredients row in
 * it are answered differently — move the camera, or turn the pack over — and
 * "nothing found" for both would send half of them the wrong way.
 */
export type IngNote =
  | { kind: "none"; lines: number }
  | { kind: "trouble"; text: string }
  | { kind: "failed"; text: string };

export function IngLine({ note, onDismiss }: { note: IngNote; onDismiss: () => void }) {
  return (
    <Said keys={<button type="button" className="key key--sm" onClick={onDismiss}>Dismiss</button>}>
      {note.kind === "none" && (
        note.lines > 0
          ? `Found ${note.lines} lines of text in that photo, but none of them begins an ingredient list. It may be `
            + "the wrong side of the pack. Type the list in above if it is easier."
          : "Nothing legible came off that photo. Type the list in above."
      )}
      {note.kind === "trouble" && note.text}
      {note.kind === "failed" && `Reading the photo failed. ${note.text} Type the list in above.`}
    </Said>
  );
}

/* ── the barcode ───────────────────────────────────────────────────────── */

export function BarcodeRead({ note, shot, typed, onAgain, onAccept, onDismiss }: {
  /** Why nothing was read. */
  note: string | null;
  shot: BarcodeScan | null;
  /** What the field holds already. */
  typed: string;
  /** Null where the device has no camera to open. */
  onAgain: (() => void) | null;
  onAccept: () => void;
  onDismiss: () => void;
}) {
  if (note !== null) {
    return (
      <Said keys={<>
        {onAgain && <button type="button" className="key key--sm" onClick={onAgain}>Try again</button>}
        <button type="button" className="key key--sm" onClick={onDismiss}>Dismiss</button>
      </>}>
        {note}
      </Said>
    );
  }
  if (!shot?.payload) return null;
  const mine = typed.trim();
  const other = mine !== "" && mine !== shot.payload;
  const code = <b className="tnum">{shot.payload}</b>;
  const kind = shot.symbology ? ` (${shot.symbology})` : "";
  /*
    What the code's own arithmetic settled, in a sentence.

    Only the GS1 numeric family carries a check digit. A Code 128 or a QR code
    carries none, so there is nothing to have added up, and saying otherwise
    would be this screen inventing an assurance nobody gave it. Which happened
    is `check_digit_verified`, computed where the checksum was: deriving it
    here from the symbology's name meant one spelling drifting from another and
    every verified code being reported as unverifiable. The recogniser's own
    note is preferred where it sent one.
  */
  const assurance = shot.trouble ?? (shot.check_digit_verified
    ? "The check digit adds up."
    : "It carries no check digit, so nothing about these characters could be verified. Read them against the pack.");
  return (
    <Said keys={<>
      {shot.trusted && mine !== shot.payload && (
        <button type="button" className="key key--sm" onClick={onAccept}>
          {mine === "" ? "Use it" : "Use the camera’s"}
        </button>
      )}
      {onAgain && !shot.trusted && (
        <button type="button" className="key key--sm" onClick={onAgain}>Take it again</button>
      )}
      <button type="button" className="key key--sm" onClick={onDismiss}>
        {shot.trusted && other ? "Keep mine" : "Dismiss"}
      </button>
    </>}>
      {!shot.trusted ? (
        <>
          The camera read {code}, and it did not verify. {shot.trouble ?? "Its check digit does not add up."} A code
          that fails its own arithmetic is a misread of something, so it is not offered here. Take it again straight
          on, or type the digits off the pack.
        </>
      ) : mine === "" ? (
        <>The camera reads {code}{kind}. {assurance} It is not in the field until you put it there.</>
      ) : !other ? (
        <>The camera reads {code} too, the same code you already have.</>
      ) : (
        <>You have {mine}. The camera reads {code}{kind}. {assurance} Yours stays until you choose.</>
      )}
    </Said>
  );
}

/* ── the photo itself ──────────────────────────────────────────────────── */

/**
 * A stored photo, as a data URL.
 *
 * The type comes from the extension because the backend derived that extension
 * from the file's own magic bytes — it is the one statement about this file that
 * never passed through the browser.
 */
export function usePhoto(name: string | null): { url: string | null; error: string | null } {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setUrl(null);
    setError(null);
    if (!name) return;
    let live = true;
    readFoodPhoto(name)
      .then((b64) => { if (live) setUrl(`data:${mimeOf(name)};base64,${b64}`); })
      .catch((e) => { if (live) setError(String(e)); });
    return () => { live = false; };
  }, [name]);

  return { url, error };
}

function mimeOf(name: string): string {
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  return "image/jpeg";
}

/**
 * The photo, full screen, while you type from it.
 *
 * Fit-to-screen is the default and actual size is one press away: a panel
 * photographed at arm's length is legible fitted, and one photographed of a
 * whole pack is not.
 *
 * No Escape listener of its own. It is held in the hash, so App's Escape takes
 * its entry away; a listener here as well would close it twice, and the second
 * close would go back past the editor.
 */
export function PhotoView({ url, title, onClose }: { url: string; title: string; onClose: () => void }) {
  const [actual, setActual] = useState(false);
  return (
    <div className="pshot" role="dialog" aria-modal="true" aria-label={`${title} photo`}>
      <div className="pshot__bar">
        <h2 className="pshot__name">{title}</h2>
        <button type="button" className="key key--sm" onClick={() => setActual((a) => !a)}>
          {actual ? "Fit to screen" : "Actual size"}
        </button>
        <button type="button" className="key key--sm" onClick={onClose}>Close</button>
      </div>
      <div className={actual ? "pshot__body is-actual" : "pshot__body"}>
        <img src={url} alt={`${title} on the pack`} />
      </div>
    </div>
  );
}
