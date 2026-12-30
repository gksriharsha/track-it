import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { probeFrame, scanBarcode, scanPairCode } from "../api";
import { isAndroid } from "../lib/desktop";
import type { Probe } from "../types";
import "./Camera.css";

export type ScanKind = "nutrition" | "supplement" | "ingredients" | "barcode" | "pair";

/**
 * The kinds that are an encoded symbol rather than print to be read.
 *
 * They take a different path through this sheet: there is no line pitch to
 * measure, so the local gauge only says whether the frame has structure and is
 * sharp, and the readiness verdict comes from the native detector instead.
 *
 * A type predicate rather than a plain boolean, so the other branch narrows to
 * the kinds `probeSays` actually accepts. Without it that call needs a cast,
 * and a cast is how a fifth kind gets added one day without anybody being told
 * that this function has no answer for it.
 */
function isCode(kind: ScanKind): kind is "barcode" | "pair" {
  return kind === "barcode" || kind === "pair";
}

interface Props {
  scanKind: ScanKind;
  onCapture: (dataBase64: string) => void;
  onCancel: () => void;
  /**
   * Offer a photo the user already has: beside the shutter, and as the way on
   * when the camera will not run. Passed only by a caller with a picker to open;
   * without one the key is not drawn.
   */
  onPickInstead?: () => void;
}

/* ── the two cadences ─────────────────────────────────────────────────────
   The gauge is arithmetic over a 320px canvas: cheap enough to run eight
   times a second, and it is what actually answers "at what distance". The
   probe asks the relevant on-device reader about an encoded frame, so it runs
   a tenth as often and ONLY once the local frame has enough sharp structure.
   Running it while the gauge says blurry would spend the battery confirming
   what a Laplacian already knew. */
const GAUGE_MS = 120;
const PROBE_MS = 1200;

/** Exposure, contrast and focus are properties of the whole frame, so they are
    measured on a 320px-wide copy of all of it. Line pitch is NOT: see CROP_W. */
const GAUGE_W = 320;

/**
 * Line pitch is measured on a centre crop at the sensor's own resolution.
 *
 * A downscaled copy is the wrong place to look for it. At 1080p a 320px copy is
 * six source pixels to the row, so a panel held at arm's length — 12 to 20
 * source pixels of pitch, which is exactly the too-far case the user reported —
 * lands under the copy's resolution and every row of the panel merges into one
 * band. The distance question then has no answer at the distances it is being
 * asked about. At full resolution the same panel has 12 to 20 rows of pitch and
 * is plainly measurable, and the answer needs no scaling back: it is already in
 * the pixels the recogniser sees.
 */
const CROP_W = 320;
const CROP_H = 384;

/**
 * Mean absolute horizontal gradient per pixel, divided by mean luminance, below
 * which the frame holds no structure worth measuring — a wall, a hand, a lens
 * cap. Dividing by the mean is what stops a dim room from reading as empty.
 */
const EDGE_MIN = 0.012;

/**
 * Laplacian variance divided by the square of mean luminance. Both scale with
 * exposure — the variance quadratically, the mean linearly — so the ratio is
 * the same number for a sharp panel in a bright kitchen and in a dim one.
 */
const SHARP_MIN = 0.006;

/**
 * Line pitch, in source pixels, below which the print is too small to read: a
 * panel's leading is roughly twice its cap height, so 30px of pitch is about
 * 14px of glyph, which is where accurate recognition starts guessing.
 */
const PITCH_MIN = 30;

/**
 * Too close is framing, not resolution, so its threshold is relative: a pitch
 * wider than a seventh of the frame means fewer than seven rows are in shot and
 * most of the panel is outside it.
 */
const PITCH_MAX_ROWS = 7;

/**
 * How many consecutive samples must agree before the wording changes. At 120ms
 * that is a quarter-second of steadiness — enough that a hand tremor does not
 * strobe the sentence, short enough that moving the phone still feels live.
 */
const HOLD = 2;

/**
 * The shortest line pitch, in profile rows, worth looking for in the
 * autocorrelation. Below two rows there is nothing left to correlate — the
 * canvas is sampling under the Nyquist limit of the print.
 */
const MIN_LAG = 2;

/**
 * How many rows of the whole-frame copy a line of type needs before that copy
 * can be said to have resolved it, and so the pitch at which the crop hands the
 * question back. Four is the three-row smooth plus a row of leading to fall
 * back down into.
 */
const RESOLVABLE_ROWS = 4;

/**
 * How strongly the profile has to repeat at a lag before that lag is called the
 * line pitch. Normalised against the profile's own variance, so it is a shape
 * test rather than a contrast one: rows of type give 0.5 and upwards, a
 * crumpled bag or a wood grain rarely clears this.
 */
const PERIOD_MIN = 0.3;

/** The longest edge a captured frame keeps, and at what quality. Matches what
    the photo slot stores, so nothing is encoded larger than it will be kept. */
const SHOT_EDGE = 1600;
const SHOT_QUALITY = 0.85;

/** What the probe is sent: small enough to encode inside the frame budget,
    large enough that panel type or a barcode filling it remains readable. */
const PROBE_EDGE = 900;
const PROBE_QUALITY = 0.6;

/**
 * A pairing code gets the sensor's own frame, at near-lossless quality.
 *
 * 900px and quality 0.6 were chosen for the bar widths of an EAN, and a QR is
 * a different problem: the pairing payload is a 45-module code, so at 900px
 * with the code filling part of the frame that is five or six pixels a module
 * with JPEG artefacts across every boundary. The scan then simply never
 * succeeds — the sheet sits on "point the camera at the code" and says nothing
 * — so this kind pays the bytes instead.
 */
const CODE_EDGE = 1600;
const CODE_QUALITY = 0.9;

type Gauge = "seeking" | "closer" | "back" | "blurry" | "ready";

/** The same camera sheet reads four different parts of a pack, and one thing
    that is not a pack at all. Keeping this copy beside the kind prevents a
    barcode scan from announcing a nutrition panel, and a pairing code from
    being described as anything to do with food. */
const SUBJECT: Record<
  ScanKind,
  { title: string; aria: string; seeking: string; ready: string; captured: string }
> = {
  nutrition: {
    title: "Nutrition panel",
    aria: "Read a nutrition panel",
    seeking: "Point the camera at the Nutrition Facts panel",
    ready: "Looks readable",
    captured: "The camera is off. The photo is being stored and read.",
  },
  supplement: {
    title: "Supplement Facts panel",
    aria: "Read a Supplement Facts panel",
    seeking: "Point the camera at the Supplement Facts panel",
    ready: "Looks readable",
    captured: "The camera is off. The photo is being stored and read.",
  },
  ingredients: {
    title: "Ingredient list",
    aria: "Read an ingredient list",
    seeking: "Point the camera at the ingredient list",
    ready: "Looks readable",
    captured: "The camera is off. The photo is being stored and read.",
  },
  barcode: {
    title: "Barcode",
    aria: "Scan a barcode",
    seeking: "Fill the guide with the barcode",
    ready: "Barcode found — looks readable",
    captured: "The camera is off. The barcode is being read.",
  },
  pair: {
    title: "Pairing code",
    aria: "Scan a pairing code",
    seeking: "Point the camera at the code on the other device",
    ready: "Code found",
    captured: "The camera is off. The code is being read.",
  },
};

/** One plainly-worded state per gauge verdict. Never a bare number: "0.004"
    tells the user nothing about which way to move the phone. */
function says(kind: ScanKind, gauge: Gauge): string {
  if (gauge === "seeking") return SUBJECT[kind].seeking;
  if (gauge === "closer") return "Move closer";
  if (gauge === "back") return "Move back a little";
  if (gauge === "blurry") return "Hold steady — too blurry to read";
  return SUBJECT[kind].ready;
}

/** Why the camera is not running, in the user's terms rather than the API's. */
interface Snag {
  title: string;
  body: string;
  /** Asking for the camera again could go differently. */
  again: boolean;
}

/**
 * The live camera, with a running answer to "is this close enough to read?".
 *
 * A full-screen sheet over the editor. The frame is measured locally and
 * continuously, and — only when that measurement is favourable — sent to the
 * recogniser so the line count shown is a real one rather than a guess. Every
 * track is stopped on capture, on cancel and on unmount: a camera left running
 * behind a closed sheet is a privacy failure, not an untidiness.
 */
export default function CameraCapture(p: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const work = useRef<HTMLCanvasElement | null>(null);
  const near = useRef<HTMLCanvasElement | null>(null);
  const scratch = useRef<Scratch | null>(null);
  const crop = useRef<Profile | null>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const leave = useRef<HTMLButtonElement>(null);

  const [gauge, setGauge] = useState<Gauge>("seeking");
  const [probe, setProbe] = useState<Probe | null>(null);
  const [codeReady, setCodeReady] = useState(false);
  const [codeMisses, setCodeMisses] = useState(0);
  const [snag, setSnag] = useState<Snag | null>(null);
  /** Counts the presses of "Try again", each of which asks for the camera anew. */
  const [attempt, setAttempt] = useState(0);
  const [live, setLive] = useState(false);
  const [done, setDone] = useState(false);

  /** Read by the interval callbacks, which are installed once and must not be
      re-installed every time the wording changes. */
  const gaugeNow = useRef<Gauge>("seeking");
  const pending = useRef<{ state: Gauge; runs: number }>({ state: "seeking", runs: 0 });
  const probing = useRef(false);
  const misses = useRef(0);
  /** A barcode has no horizontal line pitch. It is worth asking the native
      detector about once the frame has structure and is sharp enough. */
  const codeProbeable = useRef(false);
  /** Every change that makes an in-flight reading obsolete advances this. */
  const probeEpoch = useRef(0);
  const mounted = useRef(true);

  const invalidateProbe = useCallback(() => {
    probeEpoch.current++;
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      invalidateProbe();
    };
  }, [invalidateProbe]);

  useEffect(() => {
    invalidateProbe();
    gaugeNow.current = "seeking";
    pending.current = { state: "seeking", runs: 0 };
    codeProbeable.current = false;
    misses.current = 0;
    setGauge("seeking");
    setProbe(null);
    setCodeReady(false);
    setCodeMisses(0);
  }, [p.scanKind, invalidateProbe]);

  const stop = useCallback(() => {
    invalidateProbe();
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    const v = video.current;
    if (v) v.srcObject = null;
  }, [invalidateProbe]);

  const cancel = useCallback(() => {
    stop();
    p.onCancel();
  }, [stop, p.onCancel]);

  useEffect(() => {
    let dead = false;

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setSnag({
          title: "No camera here",
          body: "This device does not offer a camera to the app. Close this and choose a photo you already have.",
          again: false,
        });
        return;
      }
      try {
        const s = await navigator.mediaDevices.getUserMedia({
          // `ideal` rather than `exact`: a laptop has only a front camera and
          // should still open it, rather than failing where a phone succeeds.
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 } },
        });
        if (dead) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream.current = s;
        // A track ending on its own — the lens taken by another app, a webcam
        // unplugged — leaves a frozen last frame that would keep being measured.
        s.getTracks().forEach((t) => {
          t.addEventListener("ended", () => {
            if (dead) return;
            invalidateProbe();
            codeProbeable.current = false;
            setCodeReady(false);
            setCodeMisses(0);
            setLive(false);
            setSnag({
              title: "The camera stopped",
              body: "Something else on this device took the camera. Try again, or choose a photo you already have.",
              again: true,
            });
          });
        });
        const v = video.current;
        if (!v) return;
        v.srcObject = s;
        await v.play().catch(() => {
          // Autoplay refusal, not a permission problem. The stream is live and
          // the element will render on the next user gesture; nothing to say.
        });
        if (dead) return;
        setLive(true);
      } catch (e) {
        if (dead) return;
        setSnag(explain(e));
      }
    }

    void start();
    return () => {
      dead = true;
      stop();
    };
  }, [attempt, stop, invalidateProbe]);

  function tryAgain() {
    setSnag(null);
    setAttempt((n) => n + 1);
    // The key that was pressed goes with the message it stood under.
    leave.current?.focus();
  }

  /*
    Escape cancels, and the key is this sheet's alone. It is taken on the
    capture phase of the document, ahead of App's own Escape, and stopped there.
    Left to reach App, it closed things twice: a lens held in the hash had its
    entry popped by App and then this cancel went back a second time, taking
    the screen under it; a lens still held in a caller's state was closed here
    while App navigated the screen away. A key something earlier already took
    is left alone, and so is one pressed inside another modal layer — the ⌘K
    palette opened over this — which is that layer's to close, as in `Sheet`.
  */
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const modal = document.activeElement?.closest('[aria-modal="true"]');
      if (modal && modal !== sheet.current) return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    };
    document.addEventListener("keydown", esc, true);
    return () => document.removeEventListener("keydown", esc, true);
  }, [cancel]);

  /**
   * Keep Tab inside the sheet.
   *
   * The editor's own fields are still in the document behind an opaque overlay,
   * and they are still focusable. Without this, tabbing past Capture walks into
   * them and types into the food being created, out of sight.
   */
  function trap(e: ReactKeyboardEvent<HTMLDivElement>) {
    if (e.key !== "Tab") return;
    const box = sheet.current;
    if (!box) return;
    const stops = [...box.querySelectorAll<HTMLElement>("button, [href], input, select, textarea, [tabindex]")].filter(
      (el) => !el.hasAttribute("disabled") && el.tabIndex >= 0,
    );
    if (stops.length === 0) return;
    const first = stops[0];
    const last = stops[stops.length - 1];
    const on = document.activeElement;
    if (e.shiftKey && (on === first || !box.contains(on))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (on === last || !box.contains(on))) {
      e.preventDefault();
      first.focus();
    }
  }

  /* The local gauge. Runs whenever there is a live stream, regardless of what
     it last said — this is the loop that has to keep up with a moving hand. */
  useEffect(() => {
    if (!live || done) return;
    const id = window.setInterval(() => {
      const v = video.current;
      if (!v || v.readyState < 2 || !v.videoWidth) return;

      const h = Math.max(1, Math.round((GAUGE_W * v.videoHeight) / v.videoWidth));
      const canvas = (work.current ??= document.createElement("canvas"));
      if (canvas.width !== GAUGE_W || canvas.height !== h) {
        canvas.width = GAUGE_W;
        canvas.height = h;
      }
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(v, 0, 0, GAUGE_W, h);

      let s = scratch.current;
      if (!s || s.w !== GAUGE_W || s.h !== h) {
        s = {
          w: GAUGE_W,
          h,
          lum: new Float32Array(GAUGE_W * h),
          prof: new Float32Array(h),
          raw: new Float32Array(h),
        };
        scratch.current = s;
      }

      // The centre of the frame at the sensor's own scale. Same tick, second
      // canvas: what the whole-frame copy is good for (exposure, focus) and
      // what it is useless for (line pitch) need different pixels.
      const cw = Math.min(CROP_W, v.videoWidth);
      const ch = Math.min(CROP_H, v.videoHeight);
      const cut = (near.current ??= document.createElement("canvas"));
      if (cut.width !== cw || cut.height !== ch) {
        cut.width = cw;
        cut.height = ch;
      }
      const cctx = cut.getContext("2d", { willReadFrequently: true });
      if (!cctx) return;
      cctx.drawImage(
        v,
        Math.floor((v.videoWidth - cw) / 2),
        Math.floor((v.videoHeight - ch) / 2),
        cw,
        ch,
        0,
        0,
        cw,
        ch,
      );

      let c = crop.current;
      if (!c || c.w !== cw || c.h !== ch) {
        c = { w: cw, h: ch, prof: new Float32Array(ch), raw: new Float32Array(ch) };
        crop.current = c;
      }

      let raw: Gauge;
      try {
        const frame = measure(ctx.getImageData(0, 0, GAUGE_W, h).data, s);
        const fine = pitchOf(cctx.getImageData(0, 0, cw, ch).data, c);
        const scale = v.videoHeight / h;
        const coarse = frame.pitch === null ? null : frame.pitch * scale;
        // Each copy is asked only what it can answer. The crop exists to see
        // print too fine for the whole-frame copy to separate, so it is trusted
        // below that copy's own limit — roughly four of its rows to a line —
        // and no further: at a coarser pitch the crop is looking inside a
        // single line of type, where an x-height band repeats, while the whole
        // frame can see the lines themselves and how many of them are in shot.
        frame.pitch = fine !== null && fine < RESOLVABLE_ROWS * scale ? fine : (coarse ?? fine);
        if (isCode(p.scanKind)) {
          const canProbe = frame.edge >= EDGE_MIN && frame.sharp >= SHARP_MIN;
          if (canProbe !== codeProbeable.current) {
            codeProbeable.current = canProbe;
            // A result from before the lens lost the code is no longer a result
            // about the frame on screen now.
            if (!canProbe) {
              invalidateProbe();
              setCodeReady(false);
              setCodeMisses(0);
            }
          }
          // Barcodes are vertical edges rather than rows of type, so their real
          // readiness verdict comes from the native detector below. The local
          // pass still catches the two things it can say honestly.
          raw = frame.edge < EDGE_MIN ? "seeking" : frame.sharp < SHARP_MIN ? "blurry" : "seeking";
        } else {
          raw = verdict(frame, v.videoHeight);
        }
      } catch {
        // getImageData throws on a tainted canvas. Nothing to measure, and
        // claiming a verdict we did not compute would be the worse failure.
        return;
      }

      // Hysteresis: a new wording has to hold for HOLD samples before it lands.
      const pen = pending.current;
      pen.runs = raw === pen.state ? pen.runs + 1 : 1;
      pen.state = raw;
      if (pen.runs < HOLD || raw === gaugeNow.current) return;

      gaugeNow.current = raw;
      setGauge(raw);
      if (raw !== "ready") {
        // The count belonged to a frame that no longer exists. Keeping it on
        // screen would let a stale "seeing 14 lines" outlive the framing it
        // described.
        misses.current = 0;
        setProbe(null);
        if (!isCode(p.scanKind)) invalidateProbe();
      }
    }, GAUGE_MS);
    return () => window.clearInterval(id);
  }, [live, done, p.scanKind, invalidateProbe]);

  /* The remote probe. Same lifetime as the gauge, but every tick asks the gauge
     ref first — installing and tearing this down on each state change would
     reset its cadence every time the wording flickered. */
  useEffect(() => {
    if (!live || done) return;
    const id = window.setInterval(() => {
      const code = isCode(p.scanKind);
      if ((code ? !codeProbeable.current : gaugeNow.current !== "ready") || probing.current) return;
      const v = video.current;
      if (!v || v.readyState < 2 || !v.videoWidth) return;
      // A QR needs the pixels a barcode does not. See CODE_EDGE.
      const b64 = p.scanKind === "pair"
        ? encode(v, CODE_EDGE, CODE_QUALITY)
        : encode(v, PROBE_EDGE, PROBE_QUALITY);
      if (!b64) return;
      const epoch = ++probeEpoch.current;
      probing.current = true;

      if (p.scanKind === "pair") {
        scanPairCode(b64).then(
          (r) => {
            probing.current = false;
            if (!mounted.current || epoch !== probeEpoch.current || !codeProbeable.current) return;
            // A frame with no code in it is the ordinary case while the camera
            // is still being pointed, and `trouble` is a code that was read and
            // is not one of ours. Neither is an error.
            const found = r.payload !== null;
            setCodeReady(found);
            setCodeMisses((n) => (found ? 0 : Math.min(2, n + 1)));
          },
          () => {
            probing.current = false;
            if (!mounted.current || epoch !== probeEpoch.current) return;
            setCodeReady(false);
            setCodeMisses(0);
          },
        );
        return;
      }

      if (code) {
        scanBarcode(b64).then(
          (r) => {
            probing.current = false;
            if (!mounted.current || epoch !== probeEpoch.current || !codeProbeable.current) return;
            const found = r.payload !== null && r.trusted;
            setCodeReady(found);
            setCodeMisses((n) => (found ? 0 : Math.min(2, n + 1)));
          },
          () => {
            probing.current = false;
            if (!mounted.current || epoch !== probeEpoch.current) return;
            setCodeReady(false);
            setCodeMisses(0);
          },
        );
        return;
      }

      probeFrame(b64, p.scanKind).then(
        (r) => {
          probing.current = false;
          if (!mounted.current || epoch !== probeEpoch.current || gaugeNow.current !== "ready") return;
          const seen = p.scanKind === "ingredients" ? r.lines : r.panel_lines;
          misses.current = seen > 0 ? 0 : misses.current + 1;
          setProbe(r);
        },
        () => {
          // The recogniser is unavailable on this platform, or the frame was
          // rejected. The gauge is still the useful signal; say nothing extra.
          probing.current = false;
        },
      );
    }, PROBE_MS);
    return () => {
      window.clearInterval(id);
      invalidateProbe();
    };
  }, [live, done, p.scanKind, invalidateProbe]);

  function shoot() {
    const v = video.current;
    if (!v || !v.videoWidth) return;
    const b64 = encode(v, SHOT_EDGE, SHOT_QUALITY);
    if (!b64) {
      // Terminal, and the lens goes off with it: the message covers the live
      // view, so leaving the camera running would only be a blind retry.
      stop();
      setLive(false);
      setSnag({
        title: "That frame could not be saved",
        body: "This device could not turn the picture into a JPEG. Close this and take the photo with the camera app instead.",
        again: true,
      });
      return;
    }
    // Stopped before handing it over: the shot is taken, and there is no reason
    // for the lens to stay open while the parent stores and reads it.
    stop();
    setDone(true);
    p.onCapture(b64);
  }

  const shownGauge: Gauge = isCode(p.scanKind) && codeReady ? "ready" : gauge;
  const ready = shownGauge === "ready";
  const noun = p.scanKind === "pair" ? "code" : "barcode";
  const count = isCode(p.scanKind)
    ? codeReady
      ? `A ${noun} is in the frame`
      : codeMisses >= 2
        ? `Not finding a ${noun} yet`
        : null
    : probe && ready
      ? probeSays(probe, misses.current, p.scanKind)
      : null;
  /* The lines just read, drawn over the preview where they sit. Only while the
     gauge says ready, which is when the probe runs: older boxes would mark
     where the print WAS before the phone moved. */
  const boxes = !isCode(p.scanKind) && ready && probe ? probe.boxes : [];
  const subject = SUBJECT[p.scanKind];
  const running = live && !done && !snag;
  const lit = ready && running;

  return (
    <div
      className="cam"
      role="dialog"
      aria-modal="true"
      aria-label={subject.aria}
      ref={sheet}
      onKeyDown={trap}
    >
      <div className="cam__top">
        <span className="cam__title">{subject.title}</span>
        {/* Focused on open. `aria-modal` tells a screen reader that everything
            outside this sheet is not there; leaving focus on the button that
            opened it would park the user on content the reader has just hidden.
            Cancel rather than Capture: the way out is the safe thing to land on. */}
        <button ref={leave} className="key" type="button" onClick={cancel} autoFocus>
          Cancel
        </button>
      </div>

      <div className="cam__stage">
        {/* Always mounted, never `hidden`: the stream is attached before this
            knows it is live, and a display:none video is one some engines decline
            to decode frames for. Contained, not cropped: the gauge measures the
            whole sensor frame, so the user has to be shown the whole of it.
            Clear until live: Android draws a grey play icon in a video with no
            frames yet. */}
        <video ref={video} className="cam__view" style={live ? undefined : { opacity: 0 }} playsInline muted autoPlay />

        {!snag && !done && <Guide kind={p.scanKind} ready={ready} drawn={!live || shownGauge === "seeking"} />}

        {running && boxes.length > 0 && video.current && (
          <Lines key={probeEpoch.current} boxes={boxes} v={video.current} />
        )}

        {snag && (
          <div className="cam__snag" role="alert">
            <h2 className="cam__snagh">{snag.title}</h2>
            <p className="cam__snagp">{snag.body}</p>
            {(p.onPickInstead || snag.again) && (
              <div className="key-row">
                {p.onPickInstead && (
                  <button type="button" className="key key--main" onClick={p.onPickInstead}>Choose a photo</button>
                )}
                {snag.again && <button type="button" className="key cam__again" onClick={tryAgain}>Try again</button>}
              </div>
            )}
          </div>
        )}
      </div>

      {!snag && (
        <div className="cam__bar">
          {/* One live region, not two: the wording is what the user is waiting
              on, and a count re-read every 1.2s would talk over it. */}
          <p className="cam__state" aria-live="polite">
            {done ? "Captured" : live ? says(p.scanKind, shownGauge) : "Opening the camera…"}
          </p>
          {/* A non-breaking space rather than nothing, so the sentence above
              does not hop as a count arrives or goes. */}
          <p className="cam__count">{done ? subject.captured : count ?? "\u00a0"}</p>
          <div className="cam__keys">
            {p.onPickInstead && (
              <button type="button" className="key cam__pick" onClick={p.onPickInstead} disabled={done}>
                Choose a photo
              </button>
            )}
            {/* Enabled whatever the gauge says. The gauge is an opinion about the
                frame, and the user is allowed to overrule it: lit when it agrees. */}
            <button type="button" className={`key cam__shutter${lit ? " key--main" : ""}`}
              onClick={shoot} disabled={!running}>
              Capture
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

interface Shape {
  w: number;
  h: number;
  sketch: string;
}

const PANEL_SHAPE: Shape = {
  w: 300, h: 400,
  sketch: "M30 46H214M30 78H270M30 82H270M30 118H150M236 118H270M30 152H170M236 152H270M30 186H130M236 186H270" +
    "M30 220H180M236 220H270M30 254H144M236 254H270M30 288H164M236 288H270M30 322H124M236 322H270M30 352H270M30 356H270",
};

/** The size of each guide, in its own units, and a sketch of what belongs in it. */
const GUIDE: Record<ScanKind, Shape> = {
  nutrition: PANEL_SHAPE,
  supplement: PANEL_SHAPE,
  ingredients: {
    w: 340, h: 220,
    sketch: "M34 44H206M34 77H306M34 110H306M34 143H306M34 176H236",
  },
  barcode: {
    w: 340, h: 190,
    sketch: "M50 40V150M64 40V150M72 40V150M94 40V150M102 40V150M124 40V150M138 40V150M160 40V150M168 40V150" +
      "M182 40V150M204 40V150M212 40V150M234 40V150M248 40V150M256 40V150M278 40V150M290 40V150",
  },
  pair: {
    w: 280, h: 280,
    sketch: "M44 44H100V100H44zM180 44H236V100H180zM44 180H100V236H44zM66 72H78M202 72H214M66 208H78" +
      "M136 44V72M136 100V156M164 136H208M236 136V164M180 180V208M208 208H236M164 236H190",
  },
};

/**
 * Four corners to line the thing up in, shaped like it. The sketch inside goes
 * once there is something in the frame, so it is never drawn over print being
 * read. Nothing outside the corners is dimmed: the whole frame is what is read.
 */
function Guide({ kind, ready, drawn }: { kind: ScanKind; ready: boolean; drawn: boolean }) {
  const { w, h, sketch } = GUIDE[kind];
  const arm = 34;
  const corners = `M4 ${4 + arm}V4H${4 + arm}M${w - 4 - arm} 4H${w - 4}V${4 + arm}` +
    `M${w - 4} ${h - 4 - arm}V${h - 4}H${w - 4 - arm}M${4 + arm} ${h - 4}H4V${h - 4 - arm}`;
  return (
    <svg className={`cam__guide${ready ? " is-ready" : ""}`} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      {drawn && <path className="cam__sketch" d={sketch} />}
      <path className="cam__halo" d={corners} />
      <path className="cam__corners" d={corners} />
    </svg>
  );
}

/** Reusable buffers, so a loop running eight times a second is not also
    allocating a megabyte of arrays on every tick. */
interface Profile {
  w: number;
  h: number;
  prof: Float32Array;
  /** The profile before smoothing. Band finding needs the smoothed one; the
      period search needs the fine structure the smoothing removes. */
  raw: Float32Array;
}

/** The whole-frame buffers. Only the Laplacian needs a luminance plane, and
    only the whole frame is asked for a Laplacian. */
interface Scratch extends Profile {
  lum: Float32Array;
}

interface Frame {
  /** Mean |horizontal gradient| per pixel, over mean luminance. */
  edge: number;
  /** Laplacian variance over mean luminance squared. */
  sharp: number;
  /**
   * Line pitch in SOURCE pixels, or null when no line structure was found.
   * Source pixels because that is what the recogniser is handed, and because
   * the crop it is measured on is at that scale already.
   */
  pitch: number | null;
}

/**
 * Everything the gauge knows about one frame.
 *
 * Both figures are normalised by luminance rather than taken raw: a dark frame
 * has a small Laplacian variance for the same reason a blurred one does, and
 * without the normalisation the two are indistinguishable — which would tell a
 * user in a dim kitchen to hold steadier when the real answer is to move to the
 * window or, more often, nothing at all.
 */
function measure(px: Uint8ClampedArray, s: Scratch): Frame {
  const { w, h, lum, prof, raw } = s;

  let sum = 0;
  for (let p = 0, i = 0; p < lum.length; p++, i += 4) {
    // Rec.601 luma. Green carries most of the detail a sensor resolves, and a
    // flat average would let a red pack read as lower contrast than it is.
    const v = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    lum[p] = v;
    sum += v;
  }
  const mean = sum / lum.length || 1;

  // 3×3 Laplacian, interior only. Its variance is the standard focus measure:
  // an in-focus edge produces a large second derivative, a blurred one does not.
  let ls = 0;
  let lss = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const lap = lum[i - w] + lum[i + w] + lum[i - 1] + lum[i + 1] - 4 * lum[i];
      ls += lap;
      lss += lap * lap;
      n++;
    }
  }
  const varL = n > 0 ? lss / n - (ls / n) ** 2 : 0;

  // Horizontal edge-projection profile. A row of type is dense in horizontal
  // gradient; the leading between two rows is not. The profile therefore has a
  // band per line of text, and the gaps between bands are the line pitch.
  let edgeSum = 0;
  for (let y = 0; y < h; y++) {
    const base = y * w;
    let row = 0;
    for (let x = 1; x < w; x++) row += Math.abs(lum[base + x] - lum[base + x - 1]);
    prof[y] = w > 1 ? row / (w - 1) : 0;
    raw[y] = prof[y];
    edgeSum += prof[y];
  }

  return {
    edge: edgeSum / h / mean,
    sharp: varL / (mean * mean),
    // In this canvas's rows. The caller converts, or replaces it with the
    // crop's answer, which is in source pixels already.
    pitch: pitchFrom(prof, raw, h),
  };
}

/**
 * Line pitch in the crop's own pixels — which, the crop being at the sensor's
 * scale, are source pixels.
 *
 * Only the gradient profile is wanted here, so the luminance is never kept: a
 * row's worth is read, differenced and dropped.
 */
function pitchOf(px: Uint8ClampedArray, s: Profile): number | null {
  const { w, h, prof, raw } = s;
  for (let y = 0; y < h; y++) {
    let row = 0;
    let prev = 0;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const v = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
      if (x > 0) row += Math.abs(v - prev);
      prev = v;
    }
    prof[y] = w > 1 ? row / (w - 1) : 0;
    raw[y] = prof[y];
  }
  return pitchFrom(prof, raw, h);
}

/**
 * A gradient profile turned into a line pitch, in that profile's own rows.
 *
 * `prof` is smoothed in place; `raw` must hold the same values unsmoothed,
 * because the period search below needs the fine structure the smoothing is
 * there to remove.
 */
function pitchFrom(prof: Float32Array, raw: Float32Array, h: number): number | null {
  // Three-row box smooth, in place. p0/p1 hold the pre-smoothing values, and
  // prof[y] is only written after prof[y+1] has been read, so this is safe.
  let p0 = prof[0];
  let p1 = prof[0];
  for (let y = 0; y < h; y++) {
    const p2 = prof[Math.min(h - 1, y + 1)];
    const sm = (p0 + p1 + p2) / 3;
    p0 = p1;
    p1 = p2;
    prof[y] = sm;
  }

  let lo = Infinity;
  let hi = -Infinity;
  for (let y = 0; y < h; y++) {
    if (prof[y] < lo) lo = prof[y];
    if (prof[y] > hi) hi = prof[y];
  }

  // Relative to this frame's own range rather than absolute: a pale pack under
  // kitchen light and a glossy one under a lamp have very different gradient
  // magnitudes and the same line structure.
  const thr = lo + (hi - lo) * 0.4;
  const centres: number[] = [];
  const thick: number[] = [];
  let start = -1;
  for (let y = 0; y < h; y++) {
    const on = prof[y] >= thr && hi > lo;
    if (on && start < 0) start = y;
    if (start >= 0 && (!on || y === h - 1)) {
      const end = on ? y : y - 1;
      centres.push((start + end) / 2);
      thick.push(end - start + 1);
      start = -1;
    }
  }

  if (centres.length >= 4) {
    const gaps: number[] = [];
    for (let i = 1; i < centres.length; i++) gaps.push(centres[i] - centres[i - 1]);
    return median(gaps);
  }

  // Fewer than four bands has two opposite causes, and band thickness cannot
  // tell them apart: one line of type filling the view, and a panel whose rows
  // have merged into a single band because they are finer than this profile can
  // separate. The period search settles it — merged rows still repeat at their
  // pitch, a single line does not repeat at all — so it is asked first.
  // Guessing from thickness alone is what told a too-far frame to move back.
  const p = period(raw, h);
  if (p !== null) return p;

  // Nothing repeating, and the ink covers little enough of the view to be one
  // row of it. A band is the ink; the pitch is the ink plus its leading, about
  // as much again.
  if (centres.length >= 1 && median(thick) <= h * 0.5) return median(thick) * 2;
  return null;
}

/**
 * The dominant vertical period of the edge profile, in gauge rows, or null when
 * the profile does not repeat.
 *
 * Counting bands answers "how far apart are the rows of type" only for as long
 * as the canvas can still separate them, and it stops being able to well before
 * the print stops being readable — which is exactly the range the user is being
 * asked to move out of. Autocorrelation degrades the other way: the peak stays
 * where the period is and merely weakens as the contrast between a line and its
 * leading goes, so a panel held too far away reports a SMALL pitch and is told
 * to come closer.
 *
 * The search starts after the profile has first fallen out of correlation with
 * itself, so the shoulder of the zero-lag peak cannot be mistaken for a period.
 */
function period(prof: Float32Array, h: number): number | null {
  const last = Math.floor(h / 4);
  if (last < MIN_LAG) return null;

  let mean = 0;
  for (let y = 0; y < h; y++) mean += prof[y];
  mean /= h;

  let energy = 0;
  for (let y = 0; y < h; y++) {
    const d = prof[y] - mean;
    energy += d * d;
  }
  if (energy <= 0) return null;
  const variance = energy / h;

  let dipped = false;
  let best = 0;
  let at: number | null = null;
  for (let lag = MIN_LAG; lag <= last; lag++) {
    let acc = 0;
    for (let y = 0; y + lag < h; y++) acc += (prof[y] - mean) * (prof[y + lag] - mean);
    // Per overlapping sample, so a long lag is not penalised for having fewer.
    const r = acc / (h - lag) / variance;
    if (r <= 0) {
      dipped = true;
      continue;
    }
    if (dipped && r > best) {
      best = r;
      at = lag;
    }
  }
  return best >= PERIOD_MIN ? at : null;
}

/**
 * One frame's measurements turned into one sentence's worth of state.
 *
 * `frameH` is the source frame's height, which is what "too close" is relative
 * to: the pitch is already in source pixels, so both tests are in the units the
 * recogniser works in.
 */
function verdict(f: Frame, frameH: number): Gauge {
  if (f.edge < EDGE_MIN) return "seeking";
  if (f.pitch === null) {
    // Structure, but no line structure. If it is also soft, blur is the more
    // likely reason and the more actionable thing to say.
    return f.sharp < SHARP_MIN ? "blurry" : "seeking";
  }
  if (f.pitch < PITCH_MIN) return "closer";
  if (f.pitch * PITCH_MAX_ROWS > frameH) return "back";
  if (f.sharp < SHARP_MIN) return "blurry";
  return "ready";
}

/**
 * The lines the last probe read, over the preview where they sit.
 *
 * Drawn on the video's own picture rather than its element: the view is
 * contained, so the picture is letterboxed inside the element, and a box placed
 * against the element would sit beside its line. A line of the panel is drawn
 * solid, other text faintly, and a line read with little confidence dashed —
 * which is where glare, a shadow or the curve of a bottle shows itself.
 */
function Lines(p: { boxes: Probe["boxes"]; v: HTMLVideoElement }) {
  const { v } = p;
  if (!v.videoWidth || !v.videoHeight) return null;
  const s = Math.min(v.clientWidth / v.videoWidth, v.clientHeight / v.videoHeight);
  const w = v.videoWidth * s;
  const h = v.videoHeight * s;
  return (
    <svg
      className="cam__lines"
      aria-hidden="true"
      viewBox="0 0 1 1"
      preserveAspectRatio="none"
      style={{ left: v.offsetLeft + (v.clientWidth - w) / 2, top: v.offsetTop + (v.clientHeight - h) / 2, width: w, height: h }}
    >
      {p.boxes.map((b, i) => (
        <rect
          key={i}
          x={b.x}
          y={b.y}
          width={b.w}
          height={b.h}
          className={`cam__line${b.panel ? " is-panel" : ""}${b.faint ? " is-faint" : ""}`}
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  );
}

/** What the recogniser actually found, in words. Never silent about a miss:
    two empty passes in a row is information the user can act on. */
function probeSays(
  r: Probe,
  misses: number,
  kind: Exclude<ScanKind, "barcode" | "pair">,
): string | null {
  // Which way to turn a bottle comes first: it is the one thing in this line
  // the user can fix with a flick of the wrist.
  if (r.hidden === "right") return "Turn the bottle so its right side faces you";
  if (r.hidden === "left") return "Turn the bottle so its left side faces you";
  const panel = r.boxes.filter((b) => b.panel);
  if (panel.length >= 3 && panel.filter((b) => b.faint).length * 3 >= panel.length) {
    return "Faint lines — add light or avoid glare";
  }
  const seen = kind === "ingredients" ? r.lines : r.panel_lines;
  if (seen > 0) {
    return kind === "ingredients"
      ? `Seeing ${seen} ${seen === 1 ? "line" : "lines"} of text`
      : `Seeing ${seen} ${seen === 1 ? "line" : "lines"} of the panel`;
  }
  if (misses < 2) return null;
  if (kind !== "nutrition") return "Not finding readable text yet";
  return r.lines > 0
    ? "Reading text, but not a nutrition panel yet"
    : "Not finding a panel yet";
}

/**
 * The current video frame as bare base64 JPEG, downscaled to `edge` on its
 * longest side. Returns null rather than throwing: a frame that will not encode
 * is a reason to keep going, not to tear the sheet down.
 */
function encode(v: HTMLVideoElement, edge: number, quality: number): string | null {
  const scale = Math.min(1, edge / Math.max(v.videoWidth, v.videoHeight));
  const w = Math.max(1, Math.round(v.videoWidth * scale));
  const h = Math.max(1, Math.round(v.videoHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  try {
    ctx.drawImage(v, 0, 0, w, h);
    const url = canvas.toDataURL("image/jpeg", quality);
    const comma = url.indexOf(",");
    if (!url.startsWith("data:image/jpeg") || comma < 0) return null;
    return url.slice(comma + 1);
  } catch {
    return null;
  }
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Why getUserMedia refused, said as the thing the user can do about it. The
 * names are the spec's; the sentences are not, because "NotAllowedError" is
 * not an instruction.
 */
function explain(e: unknown): Snag {
  const name = e instanceof DOMException ? e.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    /*
      The platform you are ON comes first.

      This used to open with three sentences about macOS System Settings and a
      note on how development builds are signed — read, in practice, by someone
      standing in a shop holding a packet on an Android phone, who had to get
      past a paragraph about Xcode signing to reach the line that applied to
      them. Same two facts, sorted by who is reading.
    */
    return {
      title: "TrackIt was not allowed to use the camera",
      body: isAndroid()
        ? "Turn it on in the phone's Settings: Apps, TrackIt, Permissions, Camera."
        : "On a Mac, look in System Settings, Privacy & Security, Camera. If TrackIt is not " +
          "listed there at all, it has not been able to ask yet: a development build is signed " +
          "too loosely for macOS to offer the choice, and the packaged app asks properly.",
      again: true,
    };
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return {
      title: "No camera found",
      body: "This device has no camera the app can open.",
      again: false,
    };
  }
  if (name === "NotReadableError" || name === "AbortError") {
    return {
      title: "The camera is busy",
      body: "Another app is using it. Close that app and try again.",
      again: true,
    };
  }
  return {
    title: "The camera would not open",
    body: "Close this and choose a photo you already have. A picture taken with the camera app reads just as well.",
    again: true,
  };
}
