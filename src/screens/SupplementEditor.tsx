import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { InputHTMLAttributes, ReactNode } from "react";
import {
  convertLabelFigure,
  discardFoodPhoto,
  getSupplement,
  labelPercentTable,
  listNutrients,
  saveSupplement,
  scanBarcode,
  scanIngredientsPhoto,
  scanSupplementPhoto,
} from "../api";
import CameraCapture from "../components/CameraCapture";
import { Plus } from "../components/Dock";
import Glyph from "../components/Glyph";
import { ActionSheet, Field, Panel } from "../components/Label";
import PhotoSlot from "../components/PhotoSlot";
import { useHashSheet } from "../lib/hashSheet";
import { bare, readBarcodeFromFile, useCameraRoute } from "../lib/camera";
import { isAndroid } from "../lib/desktop";
import { userFacingError } from "../lib/userFacingError";
import {
  firstSupplementIssue, loadSupplementDraft, storeSupplementDraft, supplementDraft,
  type ActiveLine, type DraftLine, type ServingHint, type SupplementDraft, type SupplementField,
  type SupplementIssue,
} from "../lib/supplementDraft";
import { closedUp } from "../lib/foodForms";
import { inPrintedOrder } from "../lib/printedOrder";
import { figure, magnitude, percentText } from "../lib/supplementFacts";
import type {
  BarcodeScan,
  IngredientsScan,
  LabelForm,
  LabelUnit,
  NutrientMeta,
  Supplement,
  SupplementActive,
  SupplementNutrient,
  SupplementScan,
} from "../types";
import { formsFor } from "../types";
import Info from "../components/Info";
import IngredientFlags from "../components/IngredientFlags";
import ScreenHead from "../components/ScreenHead";
import "./Supplement.css";

interface Props {
  /** The supplement being edited, or null to create one. */
  id: string | null;
  onDone: () => void;
  onCancel: (steps?: number) => void;
}

const UNITS: LabelUnit[] = ["mg", "ug", "IU", "g", "kcal"];

const UNIT_LABEL: Record<LabelUnit, string> = {
  g: "g",
  mg: "mg",
  ug: "mcg",
  IU: "IU",
  kcal: "kcal",
};

/**
 * Whether this device can hand a live stream to the page. Same test the photo
 * slot makes: a Scan button that can only apologise is worse than no button,
 * and the digits printed under the bars can always be typed instead.
 */
const CAN_STREAM =
  typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

/** One line being transcribed, before it is put on the app's basis. */
interface Line extends DraftLine {
  /** What the backend made of it: the converted row, or a refusal. */
  resolved: SupplementNutrient | null;
  error: string | null;
}

type ActiveUnit = NonNullable<SupplementActive["label_unit"]>;
const ACTIVE_UNITS: ActiveUnit[] = ["mg", "ug", "g"];

/**
 * One row a photograph of the panel yielded, in the panel's own words.
 *
 * Taken off the scan's own type rather than named again here, so this screen
 * cannot drift from what the command actually returns.
 */
type PanelReading = SupplementScan["readings"][number];

/**
 * Transcribe a Supplement Facts panel.
 *
 * Three things make this different from transcribing a nutrition panel, and the
 * screen exists to hold all three:
 *
 * 1. **A panel is not a fixed form.** A Nutrition Facts panel always prints the
 *    same fifteen lines; a supplement declares whatever is in it. So lines are
 *    added rather than filled in, in the order the pack prints them.
 * 2. **International Units convert only when the compound is named.** 400 IU of
 *    vitamin E is 268 mg if it is natural and 180 mg if it is synthetic — the
 *    single letter between "d-" and "dl-" is a 1.49x difference. Rather than
 *    pick one, a line whose form is unsaid is stored exactly as printed and
 *    counted as unknown, with the reason on the row.
 * 3. **What the panel does NOT say means different things in different
 *    markets**, which is why the regime is asked once at the top.
 *
 * The camera shortens the typing and nothing else. Everything it reads — a
 * figure, a form, a serving, a barcode, the other-ingredients line — is held
 * apart from the form and enters it only when the user takes that row. Two
 * things it never offers at all: **the regime and "this panel lists
 * everything"**. Nothing on a bottle says which market printed it, and no
 * photograph can assert that a panel lists everything in the product. Both are
 * the user's own claim, both decide what the panel's silence is worth, and a
 * scan that quietly set either would turn that claim into a machine's guess on
 * every day this supplement is taken.
 */
export default function SupplementEditor(p: Props) {
  // App keys the editor by bottle. Establish the baseline before mounting the
  // form so that a slow read can never replace a draft or write an empty one.
  const [restored] = useState(() => isAndroid() ? loadSupplementDraft(p.id) : null);
  const [stored, setStored] = useState<Supplement | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  useEffect(() => {
    if (p.id === null) return;
    let live = true;
    getSupplement(p.id).then(
      s => { if (live) setStored(s); },
      e => { if (live) setLoadError(userFacingError(e)); },
    );
    return () => { live = false; };
  }, [p.id]);

  if (p.id !== null && !stored) {
    return (
      <div className="screen">
        <ScreenHead title="Edit supplement" onBack={() => p.onCancel()} />
        {loadError ? (
          <div className="empty">
            <p className="alert" role="alert">{loadError}</p>
            <button type="button" className="key" onClick={() => p.onCancel()}>Back</button>
          </div>
        ) : (
          <div aria-hidden>
            {[90, 80, 70, 60].map((w) => <div className="skel" key={w} style={{ width: `${w}%` }} />)}
          </div>
        )}
      </div>
    );
  }
  return <BottleForm {...p} seed={restored ?? supplementDraft(stored)} restored={!!restored} stored={stored} />;
}

function BottleForm(p: Props & { seed: SupplementDraft; restored: boolean; stored: Supplement | null }) {
  const { seed } = p;
  const [name, setName] = useState(seed.name);
  const [brand, setBrand] = useState(seed.brand);
  const [unitNoun, setUnitNoun] = useState(seed.unitNoun);
  // Once edited, a photo's serving is offered separately from the typed value.
  const [servingEdited, setServingEdited] = useState(seed.servingEdited);
  const [servingUnits, setServingUnits] = useState(seed.servingUnits);
  const [servingLabel, setServingLabel] = useState(seed.servingLabel);
  const [defaultUnits, setDefaultUnits] = useState(seed.defaultUnits);
  const [regime, setRegime] = useState(seed.regime);
  const [panelComplete, setPanelComplete] = useState(seed.panelComplete);
  const [otherIngredients, setOtherIngredients] = useState(seed.otherIngredients);
  const [barcode, setBarcode] = useState(seed.barcode);
  const [photoPanel, setPhotoPanel] = useState(seed.photoPanel);
  const [photoIngredients, setPhotoIngredients] = useState(seed.photoIngredients);
  const [lines, setLines] = useState<Line[]>(() => seed.lines.map((l, i) => ({
    ...l, resolved: p.restored ? null : p.stored?.nutrients[i] ?? null, error: null,
  })));
  const [actives, setActives] = useState<ActiveLine[]>(seed.actives);

  const [nutrients, setNutrients] = useState<NutrientMeta[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState("");
  /** The line just added by hand, whose amount is what gets typed next. */
  const [justAdded, setJustAdded] = useState<number | string | null>(null);

  /* ── what the camera thinks, held apart from the form ───────────────────
     None of this is a value. A figure off a photo is not something the user
     has asserted, and a supplement is taken every day — one misread digit is
     wrong again on each of them. So every reading below has exactly one way
     into the form: the user pressing the button on its own row. */
  const [scanning, setScanning] = useState(false);
  const [readings, setReadings] = useState<PanelReading[] | null>(null);
  const [panelNote, setPanelNote] = useState<PanelNote | null>(null);
  const [servingHint, setServingHint] = useState<ServingHint | null>(seed.servingHint);

  const [ingScanning, setIngScanning] = useState(false);
  const [ingHint, setIngHint] = useState<IngredientsScan | null>(seed.ingHint);
  const [ingNote, setIngNote] = useState<string | null>(null);

  /*
    The barcode lens, held in the hash rather than in state. Held in state it
    was invisible to the Android back gesture, which went straight past it and
    closed the editor with a half-typed bottle on it. As a history entry, Back
    shuts the lens and leaves the form where it was. The key is its own rather
    than Add food's "barcode": `Foods` stays mounted behind this aside, and a
    shared key would open its hidden camera alongside this one.
  */
  const barCam = useCameraRoute("supplement-barcode");
  const [barcodeBusy, setBarcodeBusy] = useState(false);
  const [barcodeHint, setBarcodeHint] = useState<BarcodeScan | null>(null);
  const [barcodeFail, setBarcodeFail] = useState<string | null>(null);
  const barFile = useRef<HTMLInputElement>(null);

  /** Which scan is the current one, so a second photo's result cannot land after it. */
  const panelSeq = useRef(0);
  const ingSeq = useRef(0);

  const [listError, setListError] = useState<string | null>(null);
  useEffect(() => {
    listNutrients().then(setNutrients).catch((e) => setListError(userFacingError(e)));
  }, []);

  /** 1% of each Daily Value on a current panel. Null until read, and the column waits for it. */
  const [percents, setPercents] = useState<ReadonlyMap<number, number | null> | null>(null);
  useEffect(() => {
    labelPercentTable()
      .then((t) => setPercents(new Map(t.map((l) => [l.nutrient_id, l.current?.per_percent ?? null]))))
      .catch(() => {});
  }, []);

  // Keep the raw fields only. Conversions belong to the backend, and a photo
  // contributes its filename and review state, never its bytes.
  const draft: SupplementDraft = {
    id: p.id, name, brand, unitNoun, servingUnits, servingLabel, defaultUnits, regime, panelComplete,
    otherIngredients, barcode, photoPanel, photoIngredients,
    lines: lines.map(({ nutrientId, amount, unit, form, read }) => ({ nutrientId, amount, unit, form, read })),
    actives, servingEdited, servingHint, ingHint,
  };
  const snapshot = JSON.stringify(draft);
  const [baseline] = useState(() => JSON.stringify(supplementDraft(p.stored)));
  const dirty = snapshot !== baseline;
  const finished = useRef(false);
  useEffect(() => {
    if (!isAndroid() || finished.current) return;
    storeSupplementDraft(p.id, dirty ? snapshot : null);
  }, [p.id, dirty, snapshot]);

  function clearDraft() {
    finished.current = true;
    if (isAndroid()) storeSupplementDraft(p.id, null);
  }

  const metaOf = useCallback(
    (id: number) => nutrients.find((n) => n.id === id),
    [nutrients],
  );

  const nameOf = useCallback(
    (id: number) => metaOf(id)?.short_name ?? `Nutrient ${id}`,
    [metaOf],
  );

  /**
   * Ask the backend what a line counts as. The conversion lives there, beside
   * the regulation it comes from, so this screen and the day's totals can never
   * disagree about the same pack.
   */
  const resolve = useCallback(async (line: Line): Promise<Line> => {
    const amount = Number(line.amount);
    if (line.amount.trim() === "" || !Number.isFinite(amount) || amount < 0) {
      return { ...line, resolved: null, error: null };
    }
    try {
      const row = await convertLabelFigure(line.nutrientId, amount, line.unit, line.form);
      return { ...line, resolved: row, error: null };
    } catch (e) {
      return { ...line, resolved: null, error: userFacingError(e) };
    }
  }, []);

  /**
   * The lines as they stand right now, for `update` to read.
   *
   * `update` cannot read `lines` from its closure: two keystrokes in quick
   * succession would both start from the value before the first, and the second
   * would drop the first. The ref is written synchronously alongside the state
   * so each edit builds on the previous one.
   */
  const linesRef = useRef(lines);
  useEffect(() => {
    linesRef.current = lines;
  }, [lines]);

  /** Newest in-flight conversion per line, so a slow one cannot win a race. */
  const pending = useRef<Record<number, number>>({});

  /** Put a line on the app's basis, and land the answer only if it is still the newest. */
  const settle = useCallback(
    async (line: Line) => {
      const id = line.nutrientId;
      const token = (pending.current[id] ?? 0) + 1;
      pending.current[id] = token;
      const resolved = await resolve(line);
      // A newer keystroke has superseded this one. Writing now would show a
      // conversion of a figure that is no longer in the box.
      if (pending.current[id] !== token) return;
      setLines((ls) =>
        ls.map(l =>
          l.nutrientId === id && l.amount === line.amount && l.unit === line.unit && l.form === line.form
            ? { ...l, resolved: resolved.resolved, error: resolved.error } : l,
        ),
      );
    },
    [resolve],
  );

  // Recompute even if Back interrupted the last conversion. Never reuse a
  // conversion for the previous text or for the line above a removed one.
  useEffect(() => {
    if (p.restored) linesRef.current.forEach(line => void settle(line));
  }, [p.restored, settle]);

  const update = useCallback(
    async (i: number, patch: Partial<Line>) => {
      const base = linesRef.current[i];
      if (!base) return;
      // Changing a read line makes it the user's.
      const merged = { ...base, ...patch, read: false, resolved: null, error: null };
      // Write what was typed immediately — the field must not lag the keyboard
      // while a conversion is in flight.
      linesRef.current = linesRef.current.map((l, j) => (j === i ? merged : l));
      setLines(linesRef.current);
      await settle(merged);
    },
    [settle],
  );

  const addLine = (nutrientId: number) => {
    setLines((ls) => [
      ...ls,
      {
        nutrientId,
        amount: "",
        // A nutrient whose IU factor depends on the compound starts unspecified
        // rather than on a guess, so the refusal is what the user sees first.
        unit: (metaOf(nutrientId)?.magnitude as LabelUnit) ?? "mg",
        form: "unspecified",
        resolved: null,
        error: null,
      },
    ]);
    setJustAdded(nutrientId);
    setAdding(false);
    setSearch("");
  };

  const addActive = (activeName: string) => {
    setActives((as) => [...as, { name: activeName, amount: "", unit: "mg" }]);
    setJustAdded(activeName);
    setAdding(false);
    setSearch("");
  };

  const updateActive = (i: number, patch: Partial<ActiveLine>) =>
    setActives((as) => as.map((a, j) => (j === i ? { ...a, ...patch, read: false } : a)));

  const unconverted = lines.filter((l) => l.resolved?.kind === "not_converted").length;
  const converted = lines.filter((l) => l.resolved?.kind === "measured").length;

  const available = useMemo(() => {
    const taken = new Set(lines.map((l) => l.nutrientId));
    const q = closedUp(search);
    return nutrients
      .filter((n) => !taken.has(n.id))
      .filter((n) => closedUp(n.short_name).includes(q));
  }, [nutrients, lines, search]);

  /** What was typed, offered as a line of its own when it names no nutrient — ashwagandha, ginseng. */
  const ownLine = useMemo(() => {
    const t = search.trim();
    const q = closedUp(t);
    if (q === "") return null;
    if (nutrients.some((n) => closedUp(n.short_name) === q)) return null;
    if (actives.some((a) => closedUp(a.name) === q)) return null;
    return t;
  }, [nutrients, actives, search]);

  /* ── reading the bottle ─────────────────────────────────────────────── */

  function forgetPanelScan() {
    panelSeq.current++;
    setReadings(null);
    setPanelNote(null);
    setServingHint(null);
    setScanning(false);
  }

  function forgetIngScan() {
    ingSeq.current++;
    setIngHint(null);
    setIngNote(null);
    setIngScanning(false);
  }

  /**
   * Read the panel in the photo just stored. Runs after the photo is on disk
   * and beside the form rather than in front of it: every branch below leaves
   * the fields exactly as usable as they were, because typing the bottle in by
   * hand is the path that always works and this only ever saves keystrokes.
   */
  async function runPanelScan(photoName: string) {
    // The other-ingredients line usually sits right under the panel, in the
    // same shot. Without a photo of it, read this one for it too.
    if (photoIngredients === null) void runIngScan(photoName, true);
    const mine = ++panelSeq.current;
    setReadings(null);
    setPanelNote(null);
    setServingHint(null);
    setScanning(true);
    try {
      const s = await scanSupplementPhoto(photoName);
      if (mine !== panelSeq.current) return;
      placeReadings(s.readings);
      placeActives(s.actives);
      // What was read waits in its lines; only a photo that gave nothing says so.
      const note = noteOf(s);
      setPanelNote(note.kind === "read" ? null : note);
      setServingHint(
        s.serving_units !== null || s.unit_noun !== null || s.serving_label !== null
          ? { units: s.serving_units, noun: s.unit_noun, label: s.serving_label }
          : null,
      );
    } catch (e) {
      if (mine !== panelSeq.current) return;
      setPanelNote({ kind: "failed", text: sentence(String(e)) });
    } finally {
      if (mine === panelSeq.current) setScanning(false);
    }
  }

  /**
   * Read the other-ingredients line off its own photo — or, `quiet`, off the
   * panel photo, where a line found is offered and anything else says nothing.
   */
  async function runIngScan(photoName: string, quiet = false) {
    const mine = ++ingSeq.current;
    setIngHint(null);
    setIngNote(null);
    if (!quiet) setIngScanning(true);
    try {
      const s = await scanIngredientsPhoto(photoName);
      if (mine !== ingSeq.current) return;
      if (quiet) {
        if (s.text.trim() !== "") setIngHint(s);
        return;
      }
      if (s.text.trim() !== "" || s.contains) {
        setIngHint(s);
        // A CONTAINS statement without the list above it is half an answer.
        // Offering it alone under "Read off the photo" reads as a finished
        // capture, so the sentence saying the list itself was not in the frame
        // is shown beside it rather than instead of it.
        if (s.text.trim() === "" && s.trouble) setIngNote(s.trouble);
      } else if (s.trouble) {
        setIngNote(s.trouble);
      } else {
        setIngNote(
          s.lines > 0
            ? `Found ${s.lines} lines of text on this photo but no ingredient list among them. Type it in below.`
            : "Nothing legible came off this photo. Type the list in below.",
        );
      }
    } catch (e) {
      if (mine !== ingSeq.current || quiet) return;
      setIngNote(`Reading the photo failed — ${sentence(String(e))} Type the list in below.`);
    } finally {
      if (mine === ingSeq.current) setIngScanning(false);
    }
  }

  /**
   * Read a barcode off a live frame or a chosen photo. Nothing is stored: once
   * the digits are read a photograph of a barcode is worth nothing, and keeping
   * it would clutter the photo store for no benefit.
   */
  async function readBarcode(read: () => Promise<BarcodeScan>) {
    setBarcodeBusy(true);
    setBarcodeHint(null);
    setBarcodeFail(null);
    try {
      setBarcodeHint(await read());
    } catch (e) {
      setBarcodeFail(sentence(String(e)));
    } finally {
      setBarcodeBusy(false);
    }
  }

  /** A reading whose figure this app has somewhere to put. */
  const takeableUnit = (r: PanelReading) => unitOf(r.label_unit);

  /**
   * One reading confirmed. This is the ONLY way a reading becomes a line.
   *
   * The verbatim unit text is not stored — "400 mcg DFE" is kept as mcg on the
   * line, because that is the shape a stored row has — so the suggestion shows
   * the pack's full wording while it is still on screen to be checked against
   * the photo.
   */
  const takeReading = useCallback(
    async (r: PanelReading) => {
      const unit = unitOf(r.label_unit);
      if (unit === null) return;
      const line: Line = {
        nutrientId: r.nutrient_id,
        amount: printed(r.label_amount),
        unit,
        form: formFor(r.nutrient_id, unit, r.label_form),
        resolved: null,
        error: null,
      };
      const cur = linesRef.current;
      const at = cur.findIndex((l) => l.nutrientId === r.nutrient_id);
      const next = at >= 0 ? cur.map((l, j) => (j === at ? line : l)) : [...cur, line];
      // Written synchronously, exactly as `update` does, so taking several
      // readings in one press each builds on the one before it.
      linesRef.current = next;
      setLines(next);
      setReadings((rs) => {
        const left = (rs ?? []).filter((x) => x.nutrient_id !== r.nutrient_id);
        return left.length > 0 ? left : null;
      });
      await settle(line);
    },
    [settle],
  );

  /**
   * Put what the photo read into the lines, tinted, in the order the panel
   * prints them, so the form reads down like the bottle. A line already typed
   * keeps its figure: the photo's sits under it, to take or to leave. A unit
   * this app has nowhere to put is said under the lines and goes nowhere.
   */
  function placeReadings(rs: PanelReading[]) {
    const next = [...linesRef.current];
    const left: PanelReading[] = [];
    for (const r of rs) {
      const unit = unitOf(r.label_unit);
      if (unit === null) {
        left.push(r);
        continue;
      }
      const amount = printed(r.label_amount);
      const at = next.findIndex((l) => l.nutrientId === r.nutrient_id);
      if (at >= 0 && next[at].amount.trim() !== "") {
        // The same figure is no question; a different one is offered under it.
        if (next[at].amount.trim() !== amount || next[at].unit !== unit) left.push(r);
        continue;
      }
      const line: Line = {
        nutrientId: r.nutrient_id,
        amount,
        unit,
        form: formFor(r.nutrient_id, unit, r.label_form),
        resolved: null,
        error: null,
        read: true,
      };
      if (at >= 0) next[at] = line;
      else next.push(line);
    }
    const ordered = inPrintedOrder(next, (l) => l.nutrientId, rs.map((r) => r.nutrient_id));
    linesRef.current = ordered;
    setLines(ordered);
    setReadings(left.length > 0 ? left : null);
    ordered.forEach(l => void settle(l));
  }

  /**
   * The herb lines the photo read, tinted, in the order the panel prints them.
   * A line the user already gave an amount keeps it.
   */
  function placeActives(read: SupplementActive[]) {
    const key = (n: string) => n.trim().toLowerCase();
    setActives((cur) => {
      const next = [...cur];
      for (const a of read) {
        const at = next.findIndex((x) => key(x.name) === key(a.name));
        if (at >= 0 && (next[at].amount.trim() !== "" || a.label_amount === null)) continue;
        const line: ActiveLine = {
          name: a.name,
          amount: a.label_amount === null ? "" : printed(a.label_amount),
          unit: a.label_unit ?? "mg",
          read: true,
        };
        if (at >= 0) next[at] = line;
        else next.push(line);
      }
      return inPrintedOrder(next, (x) => read.findIndex((a) => key(a.name) === key(x.name)), read.map((_, i) => i));
    });
  }

  function takeServing() {
    if (!servingHint) return;
    setServingEdited(true);
    if (servingHint.units !== null) setServingUnits(String(servingHint.units));
    if (servingHint.noun) setUnitNoun(servingHint.noun);
    if (servingHint.label) setServingLabel(servingHint.label);
    setServingHint(null);
  }

  function takeBarcode() {
    if (!barcodeHint?.payload || !barcodeHint.trusted) return;
    setBarcode(barcodeHint.payload);
    setBarcodeHint(null);
  }

  /** The list as read, with a CONTAINS statement kept on its own line. */
  const ingText = (s: IngredientsScan) =>
    [s.text.trim(), s.contains ? `Contains: ${s.contains}` : ""].filter(Boolean).join("\n");

  function takeIngredients() {
    if (!ingHint) return;
    setOtherIngredients(ingText(ingHint));
    forgetIngScan();
  }

  function appendIngredients() {
    if (!ingHint) return;
    setOtherIngredients((cur) => `${cur.trimEnd()}\n${ingText(ingHint)}`);
    forgetIngScan();
  }

  /* What was read off the photos and still waits for a yes. */
  const servingTint = servingHint !== null && !servingEdited;
  const servingOffer = servingHint !== null && servingEdited &&
    (servingHint.units !== null || !!servingHint.noun || !!servingHint.label);
  const ingTint = ingHint !== null && otherIngredients.trim() === "" && ingText(ingHint) !== "";
  const ingOffer = ingHint !== null && !ingTint && otherIngredients.trim() !== ingText(ingHint).trim();
  const lineOffers = (readings ?? []).filter((r) => takeableUnit(r) !== null);
  const tintedCount = lines.filter((l) => l.read).length + actives.filter((a) => a.read).length + (servingTint ? 1 : 0) + (ingTint ? 1 : 0);
  const waiting = tintedCount + lineOffers.length + (servingOffer ? 1 : 0) + (ingOffer ? 1 : 0);

  /**
   * "Looks right": everything tinted goes in as it reads. A figure typed before
   * the photo was read stays as typed.
   */
  function confirmReads() {
    linesRef.current = linesRef.current.map((l) => (l.read ? { ...l, read: false } : l));
    setLines(linesRef.current);
    setActives((as) => as.map((a) => (a.read ? { ...a, read: false } : a)));
    if (servingTint) takeServing();
    setServingHint(null);
    if (ingTint) takeIngredients();
    else forgetIngScan();
    setReadings(null);
  }

  const discard = useHashSheet("sheet", "discard-supplement");
  function cancel() {
    if (dirty) discard.show();
    else p.onCancel();
  }
  function discardChanges() {
    clearDraft();
    // Older saved supplements may still reference photos. Only the draft's
    // own temporary captures should be removed here.
    for (const filename of new Set([photoPanel, photoIngredients])) {
      if (filename && filename !== p.stored?.photo_panel && filename !== p.stored?.photo_ingredients) {
        void discardFoodPhoto(filename).catch(() => {});
      }
    }
    p.onCancel(2);
  }

  const [submitted, setSubmitted] = useState<SupplementIssue | null>(null);
  const problem = firstSupplementIssue(draft, tintedCount > 0, lines.findIndex(l => !l.resolved));
  const invalid = problem?.field === submitted?.field ? submitted : null;
  const field = (key: SupplementField) => ({
    id: `sup-${key}`,
    "aria-invalid": invalid?.field === key || undefined,
    "aria-describedby": invalid?.field === key ? "sup-feedback" : undefined,
  });
  const feedback = (key: SupplementField) => invalid?.field === key && (
    <span className="supf__err" role="alert" id="sup-feedback">{invalid.message}</span>
  );

  // Each press gets a new request, even if the same input is still empty.
  // Focus synchronously so Android can open the keyboard from the tap.
  useLayoutEffect(() => {
    if (!submitted) return;
    const el = document.getElementById(`sup-${submitted.field}`);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "center" });
  }, [submitted]);

  useEffect(() => {
    if (submitted && !invalid) setSubmitted(null);
  }, [submitted, invalid]);

  async function save() {
    setError(null);
    if (problem) {
      setSubmitted(problem);
      return;
    }
    const rows = lines.map((l, i) => ({ ...l.resolved!, position: i }));
    const sup: Supplement = {
      id: p.id ?? "",
      name: name.trim(),
      brand: brand.trim() || null,
      unit_noun: unitNoun.trim(),
      serving_units: Number(servingUnits),
      serving_label: servingLabel.trim() || null,
      default_units: defaultUnits.trim() === "" ? null : Number(defaultUnits),
      // Both of these are the user's own answers above and are never touched by
      // a scan. See the note on this component.
      regime,
      panel_complete: panelComplete,
      other_ingredients: otherIngredients.trim() || null,
      barcode: barcode.trim() || null,
      photo_panel: photoPanel,
      photo_ingredients: photoIngredients,
      nutrients: rows,
      actives: actives.map((a) => {
        const blank = a.amount.trim() === "";
        return {
          name: a.name.trim(),
          label_amount: blank ? null : Number(a.amount),
          label_unit: blank ? null : a.unit,
        };
      }),
    };
    setSaving(true);
    try {
      await saveSupplement(sup, p.id);
      clearDraft();
      // Still "Saving…" after it has saved: the screen closes by going back a
      // step, which lands a moment later, and a Save live again in that moment
      // could write the same thing twice.
      p.onDone();
    } catch (e) {
      setError(userFacingError(e));
      setSaving(false);
    }
  }

  /* A serving read off the photo stands in its boxes until it is confirmed. */
  const shownUnits = servingTint && servingHint?.units != null ? printed(servingHint.units) : servingUnits;
  const shownNoun = servingTint && servingHint?.noun ? servingHint.noun : unitNoun;
  const readField = (read: boolean) => (read ? " is-read" : "");

  /* Only a US panel prints percentages of the Daily Value. */
  const showPercent = regime === "us" && percents !== null;
  const percentOf = (l: Line): string | undefined => {
    if (!showPercent) return undefined;
    if (l.resolved?.kind === "not_converted") return "—";
    const per = percents.get(l.nutrientId);
    if (!per) return "†";
    return l.resolved?.kind === "measured" ? percentText(l.resolved.amount ?? 0, per) : "";
  };
  const noPercent = showPercent && (actives.length > 0 || lines.some((l) => !percents.get(l.nutrientId)));

  const openBarcode = () => { setBarcodeHint(null); setBarcodeFail(null); barCam.openCam(); };
  const scanAgain = CAN_STREAM && (
    <button type="button" className="key key--sm" onClick={openBarcode}>Try again</button>
  );

  return (
    <div className={`screen supf${waiting > 0 ? " is-reading" : ""}`}>
      <ScreenHead
        title={p.id ? "Edit supplement" : "Add a supplement"}
        action={<button type="button" className="key key--sm" disabled={saving} onClick={cancel}>Cancel</button>}
      />
      {p.restored && dirty && <p className="note" role="status">Restored your unsaved draft.</p>}
      {listError && <p className="alert" role="alert">{listError}</p>}

      <div className="fields supf__front">
        <Field label="Name" tall>
          <input {...field("name")} className="field" value={name} onChange={(e) => setName(e.target.value)}
            placeholder="Multivitamin" />
        </Field>
        {feedback("name")}
        <Field label="Brand">
          <input className="field" value={brand} onChange={(e) => setBrand(e.target.value)} />
        </Field>
        <Field label="Barcode" group tall>
          <input
            className="field tnum"
            inputMode="numeric"
            aria-label="Barcode"
            value={barcode}
            onChange={(e) => setBarcode(e.target.value)}
            placeholder="0 3 3 9 8 4 0 0 1 2 5 3"
          />
          {CAN_STREAM && (
            <button type="button" className="key supf__scan" onClick={openBarcode} disabled={barcodeBusy}>
              {barcodeBusy ? "Reading…" : "Scan"}
            </button>
          )}
        </Field>

        {barcodeFail && (
          <Say onDismiss={() => setBarcodeFail(null)}>
            Reading the barcode failed. {barcodeFail} Type the digits printed under the bars.
          </Say>
        )}

        {barcodeHint && (
          barcodeHint.payload && barcodeHint.trusted ? (
            <Say
              onDismiss={() => setBarcodeHint(null)}
              act={<button type="button" className="key key--sm" onClick={takeBarcode}>Use it</button>}
            >
              The bars read <strong className="tnum">{barcodeHint.payload}</strong>
              {barcodeHint.symbology && <> ({barcodeHint.symbology})</>}
              {/* `trusted` is not the same claim. A Code 128 or a QR is trusted
                  only because it carries no check digit for anything to test,
                  and saying one computed would be this screen inventing an
                  assurance the recogniser explicitly refused to give. */}
              {barcodeHint.check_digit_verified ? (
                <>, and its check digit computes.</>
              ) : (
                <>
                  , which carries no check digit. Nothing about these characters could be
                  verified, so read them against the bottle before you take them.
                </>
              )}
              {barcode.trim() !== "" && barcode.trim() !== barcodeHint.payload && (
                <> The box says <span className="tnum">{barcode.trim()}</span>; taking this replaces it.</>
              )}
            </Say>
          ) : barcodeHint.payload ? (
            /* A code whose check digit does not compute is a misread, not a
               code. It is shown so the user can see what came off the bars,
               and deliberately has no button that would enter it. */
            <Say onDismiss={() => setBarcodeHint(null)} act={scanAgain}>
              {barcodeHint.trouble ??
                `“${barcodeHint.payload}” came off the bars, but its check digit does not compute.`}{" "}
              That is a misread rather than a code, so it is not offered here. Take it again, or
              type the digits printed under the bars.
            </Say>
          ) : (
            <Say onDismiss={() => setBarcodeHint(null)} act={scanAgain}>
              {barcodeHint.trouble ?? "No barcode in that frame."} Fill the box with the bars, or
              type the digits printed under them.
            </Say>
          )
        )}
      </div>

      <Panel title="Supplement Facts" className="sfp"
        action={
          <Info title="What a photo reads">
            <p>
              Nothing a photo reads is stored on its own: every figure it finds is offered for you
              to check against the bottle first.
            </p>
            <p>
              Neither photo answers which panel is on it, or whether the panel lists everything.
              No picture can say that.
            </p>
            <p>
              Each figure is shown in the panel's own words, down to the suffix. A misread digit is
              wrong again on every day you take this, so check it against the photo. A form the
              bottle names only matters for a figure printed in IU.
            </p>
          </Info>
        }>
        <PhotoSlot
          scanKind="supplement"
          label="Photo of the panel"
          hint="Read for you, then deleted when you save."
          name={photoPanel}
          /* A reading belongs to one photo. Drop the panel photo and the
             figures taken off it go with it, rather than lingering over a
             form that no longer has anything to check them against. */
          onChange={(n) => {
            setPhotoPanel(n);
            if (n === null) {
              forgetPanelScan();
              // So does a line read off it, when no photo of the line stands in.
              if (photoIngredients === null) forgetIngScan();
            }
          }}
          onScan={runPanelScan}
        />
        {scanning && (
          <p className="note supf__gap" role="status">
            Reading the panel in the photo. You can start typing, nothing here will be overwritten.
          </p>
        )}
        {panelNote && <PanelSays note={panelNote} onDismiss={() => setPanelNote(null)} />}

        <div className="fields">
          {/* Asked, because it decides what the panel's silence is worth, and no
              photograph is allowed to answer it. */}
          <Field label="Which panel is on it" group tall>
            <span className="keys supf__regime">
              <button type="button" className="keys__k" aria-pressed={regime === "us"} onClick={() => setRegime("us")}>
                US Supplement Facts
              </button>
              <button type="button" className="keys__k" aria-pressed={regime === "other"} onClick={() => setRegime("other")}>
                Indian or other
              </button>
            </span>
          </Field>
          <Field label="Serving size" group>
            <input {...field("serving")} aria-label="Serving is how many"
              className={`field tnum supf__units${readField(servingTint && servingHint?.units != null)}`}
              type="number" min="0" step="0.5" value={shownUnits}
              onChange={(e) => { setServingEdited(true); setServingUnits(e.target.value); }} />
            <input {...field("noun")} aria-label="One of these is a…"
              className={`field supf__noun${readField(servingTint && !!servingHint?.noun)}`}
              value={shownNoun}
              onChange={(e) => { setServingEdited(true); setUnitNoun(e.target.value); }}
              placeholder="tablet" />
          </Field>
          {feedback("serving")}
          {feedback("noun")}
          <Field label="Serving, as printed">
            <input className={`field${readField(servingTint && !!servingHint?.label)}`}
              value={servingTint && servingHint?.label ? servingHint.label : servingLabel}
              onChange={(e) => { setServingEdited(true); setServingLabel(e.target.value); }}
              placeholder="2 tablets daily" />
          </Field>
          {/* The boxes say what the user put there; the panel's serving sits
              under them, to take or to leave. */}
          {servingOffer && servingHint && (
            <Say onDismiss={() => setServingHint(null)}
              act={<button type="button" className="key key--sm" onClick={takeServing}>Use it</button>}>
              The panel reads {servingWords(servingHint)}.
            </Say>
          )}
          <Field label="What you usually take" unit={`${shownNoun || "unit"}${Number(defaultUnits) === 1 ? "" : "s"}`}>
            <input {...field("usual")} className="field tnum supf__units" type="number" min="0" step="0.5" value={defaultUnits}
              onChange={(e) => setDefaultUnits(e.target.value)} />
          </Field>
          {feedback("usual")}
        </div>

        <div className={`sfp__lines${showPercent ? " has-dv" : ""}`}>
          <div className="sfp__head">
            <span>
              Amount per {shownUnits || "?"} {shownNoun || "unit"}{Number(shownUnits) === 1 ? "" : "s"}
            </span>
            {showPercent && (
              <span className="sfp__dvh">
                % Daily Value
                <Info title="The % Daily Value here">
                  <p>
                    Worked out from each line's amount, against the Daily Values on a current US
                    panel, so you can check a line against the percentage the bottle prints. It is
                    not saved.
                  </p>
                  <p>An older panel's percentages are of different Daily Values, so they can differ.</p>
                </Info>
              </span>
            )}
          </div>

          {lines.length === 0 && actives.length === 0 && (
            <p className="note sfp__none">
              Nothing yet. Add the lines the pack prints, in the order it prints them.
            </p>
          )}

          {lines.map((l, i) => {
            const meta = metaOf(l.nutrientId);
            const lineName = meta?.short_name ?? String(l.nutrientId);
            const forms = formsFor(l.nutrientId, l.unit);
            const refused = l.resolved?.kind === "not_converted" ? l.resolved.convert_note : l.error;
            const counts = l.resolved?.kind === "measured" && meta ? l.resolved.amount ?? 0 : null;
            /* Said only where it is not the figure already in the box. */
            const moved = counts !== null &&
              (l.unit !== (meta?.magnitude as LabelUnit) || Math.abs(counts - Number(l.amount)) > 1e-9);
            /* A figure typed before the photo was read, and a different one read off it. */
            const offer = lineOffers.find((r) => r.nutrient_id === l.nutrientId);
            return (
              <PanelLine key={`${l.nutrientId}-${i}`} name={lineName} read={!!l.read} percent={percentOf(l)}
                input={{
                  ...field(`line-${i}`), value: l.amount, placeholder: "0", autoFocus: justAdded === l.nutrientId && l.amount === "",
                  onChange: (e) => update(i, { amount: e.target.value }),
                }}
                unit={l.unit} units={UNITS} onUnit={(u) => update(i, { unit: u as LabelUnit })}
                onRemove={() => setLines((ls) => ls.filter((_, j) => j !== i))}
              >
                {feedback(`line-${i}`)}
                {refused && <p className="sfp__refused">{refused}</p>}
                {/*
                  Only where the answer changes the arithmetic. In IU it asks
                  which compound is in the product; in mg or mcg it asks what
                  the typed number measures, because a compliant panel already
                  prints RAE and DFE whatever the product contains.
                */}
                {forms && l.unit === "IU" && (
                  <div className="sfp__ask" role="group" aria-label={`Which compound the ${lineName} is`}>
                    <span className="sfp__q">Which compound does the bottle name?</span>
                    <div className="keys keys--wrap">
                      {forms.map((f) => (
                        <button type="button" key={f.id} className="keys__k" aria-pressed={l.form === f.id}
                          onClick={() => update(i, { form: f.id })}>
                          {f.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {forms && l.unit !== "IU" && (
                  <label className="sfp__measures">
                    <span className="sfp__q">The figure is</span>
                    <select className="field sfp__pick" value={l.form}
                      onChange={(e) => update(i, { form: e.target.value as LabelForm })}>
                      {forms.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
                    </select>
                  </label>
                )}
                {moved && counts !== null && (
                  <p className="sfp__counts">Counts as {figure(counts)} {magnitude(meta?.magnitude)}</p>
                )}
                {offer && (
                  <div className="sfp__offer">
                    <span>The photo reads <strong className="tnum">{printed(offer.label_amount)} {offer.label_unit}</strong></span>
                    <button type="button" className="key key--sm" onClick={() => void takeReading(offer)}>Use it</button>
                  </div>
                )}
              </PanelLine>
            );
          })}

          {actives.map((a, i) => (
            <PanelLine key={`active-${i}`} name={a.name} read={!!a.read} percent={showPercent ? "†" : undefined}
              input={{
                ...field(`active-${i}`), value: a.amount, placeholder: "—", autoFocus: justAdded === a.name && a.amount === "",
                onChange: (e) => updateActive(i, { amount: e.target.value }),
              }}
              unit={a.unit} units={ACTIVE_UNITS} onUnit={(u) => updateActive(i, { unit: u as ActiveUnit })}
              onRemove={() => setActives((as) => as.filter((_, j) => j !== i))}
            >
              {feedback(`active-${i}`) || <p className="sfp__counts">Kept as printed</p>}
            </PanelLine>
          ))}

          {(readings ?? []).filter((r) => takeableUnit(r) === null).map((r) => (
            <p className="sfp__unread" key={`unit-${r.nutrient_id}`}>
              The photo also read {nameOf(r.nutrient_id)} {printed(r.label_amount)} {r.label_unit}, in a
              unit this app cannot store.
            </p>
          ))}

          <div className="sfp__add">
            {feedback("panel")}
            {adding ? (
              <>
                <input
                  className="field"
                  autoFocus
                  {...field("panel")}
                  aria-label="Search label lines"
                  data-results-below
                  placeholder="Vitamin D, magnesium, ashwagandha…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <div className="key-row">
                  {ownLine && (
                    <button type="button" className="key key--sm" onClick={() => addActive(ownLine)}>
                      Add “{ownLine}” as printed
                    </button>
                  )}
                  {available.slice(0, 24).map((n) => (
                    <button type="button" key={n.id} className="key key--sm" onClick={() => addLine(n.id)}>
                      {n.short_name}
                    </button>
                  ))}
                  {available.length === 0 && !ownLine && <p className="note">Nothing left that matches.</p>}
                </div>
                <button type="button" className="key key--text sfp__stop" onClick={() => setAdding(false)}>Cancel</button>
              </>
            ) : (
              <div className="sfp__more">
                <button type="button" {...field("panel")} className="key" onClick={() => setAdding(true)}>
                  <Plus />Add a line
                </button>
                {lines.length > 0 && (
                  <span className="small muted">
                    {converted} converted{unconverted > 0 ? `, ${unconverted} not` : ""}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
        {noPercent && <p className="panel__note">† This line has no Daily Value.</p>}

        <Panel sub title="What it leaves out" className="supf__silence"
          note={panelComplete
            ? "Every nutrient this panel omits counts as a real zero."
            : regime === "us"
              ? "If one of the fifteen nutrients a US panel must declare is missing, it counts as less than the threshold for declaring it. Anything else missing stays unknown."
              : "Any nutrient missing from this panel stays unknown rather than being counted as zero."}
          action={
            <Info title="What a missing line means">
              <p>
                A US panel must declare fifteen nutrients whenever they are present above a
                threshold, and must <em>not</em> declare them below it. So leaving one of those
                fifteen out is the pack saying “less than that threshold”, and this app counts it
                as a bound. Everything else on the panel is voluntary: its absence says nothing.
              </p>
              <p>
                FSSAI has no mandatory list of vitamins and minerals and no declare-as-zero
                threshold, so a nutrient missing from an Indian panel tells us nothing about
                whether the product contains it. Those nutrients stay unknown rather than being
                counted as zero.
              </p>
              <p>
                Whether the panel lists everything is your own judgement. A nutrient can be present
                from an undeclared route, like a botanical extract or an algae base. Saying it lists
                everything counts every nutrient the panel omits as a real zero instead of an
                unknown, which is what stops one bottle making a well-measured day read as uncertain.
              </p>
            </Info>
          }>
          <label className="supf__all">
            <input type="checkbox" checked={panelComplete} onChange={(e) => setPanelComplete(e.target.checked)} />
            <span>
              <strong>This panel lists everything in the product</strong>
              <small>Your own judgement, not the regulation's.</small>
            </span>
          </label>
        </Panel>
      </Panel>

      <Panel title="Other ingredients" note="Kept as printed, for reference only. Add a line above for anything to count.">
        <PhotoSlot
          scanKind="ingredients"
          label="Photo of the list"
          hint="Optional if it is in the panel photo."
          name={photoIngredients}
          onChange={(n) => { setPhotoIngredients(n); if (n === null) forgetIngScan(); }}
          onScan={runIngScan}
        />
        <div className="supf__list">
          {ingScanning && <p className="note" role="status">Reading the photo…</p>}
          {ingNote && <Say onDismiss={() => setIngNote(null)}>{ingNote}</Say>}
          <IngredientFlags
            text={`${ingTint && ingHint ? ingText(ingHint) : otherIngredients}\n${ingOffer && ingHint ? ingText(ingHint) : ""}`}
          />
          {ingTint && <span className="supf__from"><Glyph name="camera" size={16} />From the photo</span>}
          <textarea
            className={`field${readField(ingTint)}`}
            rows={4}
            value={ingTint && ingHint ? ingText(ingHint) : otherIngredients}
            onChange={(e) => {
              setOtherIngredients(e.target.value);
              // Typed over: the line is the user's now.
              if (ingTint) forgetIngScan();
            }}
            aria-label={(ingTint ? "Read from the photo, not yet confirmed: " : "") + "Other ingredients as printed"}
            placeholder="Microcrystalline cellulose, magnesium stearate…"
          />
          {ingOffer && ingHint && (
            <div className="supf__say" role="group" aria-label="Read from the ingredients photo">
              <p className="note">The photo reads a different list:</p>
              <p className="supf__other">{ingText(ingHint)}</p>
              <div className="key-row">
                <button type="button" className="key key--sm" onClick={takeIngredients}>Use the photo's</button>
                <button type="button" className="key key--sm" onClick={appendIngredients}>Add it underneath</button>
              </div>
            </div>
          )}
        </div>
      </Panel>

      <div className="foot supf__foot">
        {error && <p className="alert" role="alert">{error}</p>}
        {invalid && invalid.field !== "review" && (
          <p className="supf__check">
            Check the highlighted field.{" "}
            <button type="button" className="key key--text" onClick={() => setSubmitted({ ...invalid })}>Go to it</button>
          </p>
        )}
        {/* One confirm for everything read off the photos. */}
        {waiting > 0 && (
          <div className="supf__review" role="region" aria-label="Read from the photo">
            <span>
              <strong>Read from the photo</strong>
              {feedback("review") || <small>{tintedCount > 0 ? "Check the marked lines against it" : "Keep what you typed, or use the photo's"}</small>}
            </span>
            <button type="button" {...field("review")} className="key" onClick={confirmReads}>
              {tintedCount > 0 ? "Looks right" : "Keep mine"}
            </button>
          </div>
        )}
        <button type="button" className="key key--main" onClick={save} disabled={saving}>
          {saving ? "Saving…" : p.id ? "Save changes" : "Save supplement"}
        </button>
      </div>

      <ActionSheet open={discard.open} onClose={discard.hide} title="Discard unsaved changes?"
        actions={[
          { label: "Keep editing", onClick: discard.hide },
          { label: "Discard draft", danger: true, onClick: discardChanges },
        ]}>
        <p className="note">Discarding removes this draft and its photos. Saved supplements stay unchanged.</p>
      </ActionSheet>

      <input ref={barFile} type="file" accept="image/jpeg,image/png,image/webp" hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          // Cleared so picking the same file twice still fires a change.
          e.target.value = "";
          if (f) void readBarcode(() => readBarcodeFromFile(f));
        }} />
      {barCam.open && (
        <CameraCapture
          scanKind="barcode"
          onCapture={(frame) => { barCam.closeCam(); void readBarcode(() => scanBarcode(bare(frame))); }}
          onCancel={barCam.closeCam}
          onPickInstead={() => { barCam.closeCam(); barFile.current?.click(); }}
        />
      )}
    </div>
  );
}

/** One ruled line of the panel: its name, the figure as printed, and the percentage beside it. */
function PanelLine(p: {
  name: string;
  /** Read off a photo and not yet confirmed. */
  read: boolean;
  /** Undefined where the panel has no such column. */
  percent: string | undefined;
  input: InputHTMLAttributes<HTMLInputElement>;
  unit: LabelUnit;
  units: readonly LabelUnit[];
  onUnit: (unit: string) => void;
  onRemove: () => void;
  children?: ReactNode;
}) {
  return (
    <div className={`sfp__line${p.read ? " is-read" : ""}`}>
      <span className="sfp__name">
        {p.read && <Glyph name="camera" size={16} />}
        {p.name}
      </span>
      <span className="sfp__amt">
        <input {...p.input} className={`field tnum${p.read ? " is-read" : ""}`} inputMode="decimal"
          aria-label={(p.read ? "Read from the photo, not yet confirmed: " : "") + `${p.name} amount`} />
        <select className="field sfp__pick" aria-label={`${p.name} unit`} value={p.unit}
          onChange={(e) => p.onUnit(e.target.value)}>
          {p.units.map((u) => <option key={u} value={u}>{UNIT_LABEL[u]}</option>)}
        </select>
      </span>
      {p.percent !== undefined && <span className="sfp__dv fig">{p.percent}</span>}
      <button type="button" className="sfp__x" aria-label={`Remove ${p.name}`} onClick={p.onRemove}>
        <Glyph name="close" size={18} />
      </button>
      {p.children && <div className="sfp__under">{p.children}</div>}
    </div>
  );
}

/**
 * A figure the pack printed, back as text.
 *
 * NOT rounded. `figure` is for a converted figure, where two decimals is
 * all the arithmetic is worth; a printed one has to survive intact — 0.055 mg
 * of selenium rounded to 0.06 is a ten-percent error introduced by this screen,
 * on a row whose whole purpose is to be checked against the photo word for
 * word. The toFixed only sheds a float's tail: 25.000000000000004 is the
 * recogniser's arithmetic, not something the bottle says.
 */
const printed = (n: number) => String(Number(n.toFixed(6)));

/* ── what a scan came to ───────────────────────────────────────────────── */

/**
 * What one scan of the panel came to, in the terms the user needs rather than
 * the parser's.
 *
 * The distinction that matters is between "this photo is not a panel" and "this
 * is a panel whose rows I could not lay out": the first is answered by moving
 * the camera, the second by typing, and "0 values" would send the user to the
 * wrong one.
 */
type PanelNote =
  | { kind: "read"; read: number; unmatched: number }
  | { kind: "no-rows"; lines: number; unmatched: number }
  | { kind: "trouble"; text: string }
  | { kind: "failed"; text: string };

function noteOf(s: SupplementScan): PanelNote {
  if (s.trouble) return { kind: "trouble", text: s.trouble };
  if (s.readings.length === 0 && s.actives.length === 0) {
    return { kind: "no-rows", lines: s.lines, unmatched: s.unmatched_rows };
  }
  return { kind: "read", read: s.readings.length, unmatched: s.unmatched_rows };
}

function PanelSays({ note, onDismiss }: { note: PanelNote; onDismiss: () => void }) {
  return (
    <Say onDismiss={onDismiss}>
      {note.kind === "read" && (
        <>
          Read <strong className="tnum">{note.read}</strong>{" "}
          {note.read === 1 ? "line" : "lines"} off the photo.
          {note.unmatched > 0 && (
            <>
              {" "}
              <span className="tnum">{note.unmatched}</span> more{" "}
              {note.unmatched === 1 ? "row was" : "rows were"} laid out but named nothing this app
              tracks — a herb or a blend, most likely. Add each with Add a line, by the name the
              pack prints.
            </>
          )}
        </>
      )}
      {note.kind === "no-rows" && (
        note.lines > 0 ? (
          <>
            Found <strong className="tnum">{note.lines}</strong> lines of text but could not read a
            nutrient off any of them. The bottle was legible; the panel's layout was not
            understood. Type it in below.
          </>
        ) : (
          <>Nothing legible came off this photo. Type the panel in below.</>
        )
      )}
      {note.kind === "trouble" && note.text}
      {note.kind === "failed" && (
        <>Reading the photo failed — {note.text} Type the panel in below.</>
      )}
    </Say>
  );
}

/**
 * A sentence about a scan, with its own way out. Never in `--over`: a scan that
 * read nothing is not an error the user made.
 */
function Say(
  { children, onDismiss, act }: { children: ReactNode; onDismiss: () => void; act?: ReactNode },
) {
  return (
    <div className="supf__say" role="status">
      <p className="note">{children}</p>
      <div className="key-row">
        {act}
        <button type="button" className="key key--sm" onClick={onDismiss}>Dismiss</button>
      </div>
    </div>
  );
}

/** The serving as the panel worded it, for the suggestion's own sentence. */
function servingWords(h: ServingHint): string {
  if (h.label) return `“${h.label}”`;
  if (h.units !== null) return `${printed(h.units)} ${h.noun ?? "unit"}${h.units === 1 ? "" : "s"}`;
  return h.noun ? `a serving counted in ${h.noun}s` : "a serving";
}

/* ── a printed unit and a printed form, onto what a line can hold ──────── */

/**
 * The printed unit text put on one of the five magnitudes a line can carry.
 *
 * Only the LEADING token decides: "400 mcg DFE" is mcg and "15 mg NE" is mg.
 * The suffix is not thrown away — the suggestion shows the pack's full wording
 * while it is on screen, which is what the figure has to be checked against.
 * Null where the pack printed something this app has no basis for; that
 * reading is then shown as read and offered as nothing.
 */
function unitOf(asRead: string): LabelUnit | null {
  const head = asRead.trim().split(/[\s(]/)[0].toLowerCase().replace(/[.,;:]+$/, "");
  switch (head) {
    case "g":
      return "g";
    case "mg":
      return "mg";
    // Both micro-sign codepoints, because packs and recognisers use both.
    case "mcg":
    case "ug":
    case "µg":
    case "μg":
      return "ug";
    case "iu":
      return "IU";
    case "kcal":
      return "kcal";
    default:
      return null;
  }
}

/**
 * Which form a suggested line takes — which is NOT always the form the bottle
 * names.
 *
 * A named form is only allowed to move the arithmetic where the arithmetic
 * depends on it: an IU figure, whose mass is a property of the compound. On a
 * mass figure it must not. 21 CFR 101.36 makes a compliant panel print vitamin
 * A as mcg RAE and folate as mcg DFE whatever the product contains, so applying
 * "(as folic acid)" to a printed 400 mcg would multiply by 1.7 a figure that
 * has already had it applied — a 70% overcount, every day, off a parenthetical.
 * "As printed" is the right answer for a panel line, and the form the bottle
 * named is still shown beside the suggestion as what the bottle says.
 */
// `asRead` is the scan's own word and may be `""` (the bottle named no form),
// which matches nothing in `offered` and so falls through to `unspecified`.
function formFor(nutrientId: number, unit: LabelUnit, asRead: LabelForm | ""): LabelForm {
  if (unit !== "IU") return "unspecified";
  const offered = formsFor(nutrientId, unit);
  const found = offered?.find((f) => f.id === asRead);
  return found ? found.id : "unspecified";
}

/** A backend error is a fragment; it is quoted mid-sentence, so it needs an end. */
function sentence(s: string): string {
  const t = s.trim();
  return t === "" || /[.!?]$/.test(t) ? t : `${t}.`;
}
