import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  deleteCustomFood, getCustomFood, getDay, getFoodDetail, saveCustomFood, scanBarcode, scanIngredientsPhoto,
  scanLabelPhoto, searchFoods, todayIso,
} from "../api";
import type {
  BarcodeScan, CustomFood, CustomNutrient, DvBasis, FoodHit, IngredientsScan, NutrientRow, ServingUnit,
} from "../types";
import { bare, canStream, useCameraRoute } from "../lib/camera";
import { useMedia } from "../lib/desktop";
import { displayName } from "../lib/foodForms";
import { useHashSheet } from "../lib/hashSheet";
import { fig } from "../lib/labelLine";
import {
  blankDraft, deleteQuestion, draftKey, draftOf, loadDraft, nutrientProblem, nz, pieceLine, settled,
} from "../lib/packDraft";
import type { Persisted } from "../lib/packDraft";
import { inPrintedOrder } from "../lib/printedOrder";
import CameraCapture from "../components/CameraCapture";
import Glyph from "../components/Glyph";
import Info from "../components/Info";
import IngredientFlags from "../components/IngredientFlags";
import { Field, Line, Panel } from "../components/Label";
import LabelForm from "../components/LabelForm";
import { BarcodeRead, IngLine, PhotoView, ScanLine, noteOf, sentence, usePhoto } from "../components/PackReads";
import type { IngNote, ScanNote } from "../components/PackReads";
import PhotoSlot from "../components/PhotoSlot";
import ScreenHead from "../components/ScreenHead";
import "./Pack.css";

/** What a food cannot be saved without, or with only half of. Each is the end of its field's id. */
type Asked = "name" | "serving" | "pieces" | "noun";

interface Props {
  /**
   * The food being edited, or null to create one. The router reads it out of the
   * hash, so a reload and the Android back gesture both land on the same food.
   */
  id: string | null;
  /**
   * Digits already read off this pack, when the user got here by scanning one
   * that matched nothing. Only ever seeds a NEW food: an existing food has a
   * barcode of its own and a route param must not overwrite it.
   */
  barcode?: string | null;
  /** Saved — back to the list. */
  onDone: () => void;
  /** Left without saving. The draft is cleared first. */
  onCancel: () => void;
}

/**
 * Create or edit one of the user's own foods, from the pack in front of them.
 *
 * The screen exists because a nutrition panel prints about fifteen values and
 * this app displays forty-seven. The other thirty-odd are either borrowed from
 * the generic entry this food replaces or genuinely unknown, and the count
 * beside Save says which, while the choice of base can still be changed.
 *
 * The form is the pack: its front, then its panel in the order it is printed,
 * then its ingredients and barcode. What a pack does not say comes last.
 */
export default function CustomFoodEditor(p: Props) {
  const first = useState(() => loadDraft(p.id))[0];

  const [name, setName] = useState(first?.name ?? "");
  const [brand, setBrand] = useState(first?.brand ?? "");
  /* `p.barcode` only where there is no saved food to take one from. A scanned
     code is a starting point for a food being created, never a correction to
     one already stored. */
  const [barcode, setBarcode] = useState(first?.barcode ?? (p.id === null ? (p.barcode ?? "") : ""));
  const [overridesFdcId, setOverridesFdcId] = useState<number | null>(first?.overridesFdcId ?? null);
  /** The serving the panel's figures are per, as typed, in `servingUnit`. */
  const [serving, setServing] = useState(first?.serving ?? "");
  /**
   * What that serving is measured in: grams for nearly every pack, millilitres
   * for one that gives its figures per ml — a can, a carton. A food saved in
   * millilitres is logged in them as well.
   */
  const [servingUnit, setServingUnit] = useState<ServingUnit>(first?.servingUnit ?? "g");
  /**
   * The serving counted in pieces, where the pack counts it — "2 figs (57 g)"
   * — as typed: how many, and what one is called. Both blank for a pack that
   * does not; where both are given, the food can be logged by the piece.
   */
  const [pieces, setPieces] = useState(first?.pieces ?? "");
  const [pieceNoun, setPieceNoun] = useState(first?.pieceNoun ?? "");
  const [servingLabel, setServingLabel] = useState(first?.servingLabel ?? "");
  const [ingredients, setIngredients] = useState(first?.ingredients ?? "");
  const [photoLabel, setPhotoLabel] = useState<string | null>(first?.photoLabel ?? null);
  const [photoIngredients, setPhotoIngredients] = useState<string | null>(first?.photoIngredients ?? null);
  const [nutrients, setNutrients] = useState<CustomNutrient[]>(first?.nutrients ?? []);
  /** Which Daily Values the pack's percentages are of. See `DvBasis`. */
  const [dvBasis, setDvBasis] = useState<DvBasis>(first?.dvBasis ?? "current");

  const [wasRestored, setWasRestored] = useState(!!first);
  const [loading, setLoading] = useState(p.id !== null && !first);
  const [error, setError] = useState<string | null>(null);
  /** The field the error is about, so it is marked as well as named. */
  const [bad, setBad] = useState<Asked | null>(null);
  const [busy, setBusy] = useState<"save" | "delete" | null>(null);

  /**
   * The form exactly as it was loaded, as JSON. The draft is written only once
   * the form differs from this, so opening a food to look at it does not leave
   * behind something that later claims to be unsaved work. Null means "already
   * dirty" — which is what a restored draft is by definition.
   */
  const [baseline, setBaseline] = useState<string | null>(null);

  /** The overridden entry's name and its own 47 values, for the live summary. */
  const [baseName, setBaseName] = useState<string | null>(null);
  const [baseRows, setBaseRows] = useState<NutrientRow[] | null>(null);

  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<FoodHit[]>([]);
  const [hidCustom, setHidCustom] = useState(false);
  const seq = useRef(0);

  /*
    The photo full size, held in the hash rather than in state: Back closes it
    and leaves the form as it was, where in state Back left the editor and
    took the half-typed panel with it. Its own key on the `photo` param, which
    the two photo slots below use for their own full-size views.
  */
  const viewer = useHashSheet("photo", "aside");
  const wide = useMedia("(min-width: 1080px)");

  /**
   * What the camera thinks the panel says, held APART from `nutrients` and never
   * written to the draft.
   *
   * Text recognition misreads "1.5" as "15" often enough that a figure off a
   * camera is not something the user has asserted, and a wrong figure here is
   * wrong again on every day this food is logged. So a reading has exactly one
   * way into the form — the user accepting that row — and nothing restores it: a
   * draft picked up tomorrow contains the user's work, not a guess made about a
   * photo they may never have looked at.
   */
  const [suggestions, setSuggestions] = useState<CustomNutrient[] | null>(null);
  const [scanNote, setScanNote] = useState<ScanNote | null>(null);
  const [scanning, setScanning] = useState(false);
  /** The serving the panel printed. Offered, never typed in on the user's behalf. */
  const [servingHint, setServingHint] = useState<
    { g: number | null; ml: number | null; label: string | null } | null
  >(null);

  /** Which scan is the current one, so a second photo's result cannot land after it. */
  const scanSeq = useRef(0);
  /**
   * The order the pack prints its lines in: as read off the photo, or as the
   * food was saved. The label form lists its lines in it, so checking the form
   * against the pack is reading down both at once.
   */
  const [order, setOrder] = useState<number[] | null>(null);
  /** The readings the label form has on screen, tinted or under a typed figure. */
  const [shownReads, setShownReads] = useState<{ tinted: number[]; clashes: number[] }>({ tinted: [], clashes: [] });

  function forgetScan() {
    scanSeq.current++;
    setSuggestions(null);
    setScanNote(null);
    setServingHint(null);
    setScanning(false);
  }

  /**
   * Read the panel in the photo just stored. Runs after the photo is on disk and
   * beside the form rather than in front of it: every branch below ends with the
   * fields exactly as usable as they were, because typing the pack in by hand is
   * the path that always works and this only ever saves keystrokes.
   */
  async function runScan(photoName: string) {
    // A pack often prints its ingredients beside the panel, in the same shot.
    // Without a photo of the list itself, read this one for it too.
    if (photoIngredients === null) void runIngredientScan(photoName, true);
    const mine = ++scanSeq.current;
    setSuggestions(null);
    setScanNote(null);
    setServingHint(null);
    setScanning(true);
    try {
      const s = await scanLabelPhoto(photoName);
      if (mine !== scanSeq.current) return;
      setSuggestions(s.readings.length > 0 ? s.readings : null);
      if (s.readings.length > 0) setOrder(s.readings.map((x) => x.nutrient_id));
      // What was read waits in its boxes; only a photo that gave nothing says so.
      setScanNote(noteOf(s));
      // An empty serving box follows the unit the pack printed its serving in.
      if (!serving.trim() && (s.serving_g === null) !== (s.serving_ml === null)) {
        setServingUnit(s.serving_ml !== null ? "ml" : "g");
      }
      setServingHint(s.serving_g !== null || s.serving_ml !== null || s.serving_label !== null
        ? { g: s.serving_g, ml: s.serving_ml, label: s.serving_label }
        : null);
    } catch (e) {
      if (mine !== scanSeq.current) return;
      setScanNote({ kind: "failed", text: sentence(String(e)) });
    } finally {
      if (mine === scanSeq.current) setScanning(false);
    }
  }

  /**
   * One reading confirmed. This is the ONLY way a reading becomes a value.
   *
   * The label form holds suggestions in their own prop and never writes one into
   * its lines itself, so the merge belongs here, where `nutrients` lives. It
   * comes back down as an ordinary outside edit and the form reseeds from it.
   */
  function acceptSuggestion(n: CustomNutrient) {
    setNutrients((cur) => merge(cur, [n]));
    // Functional: the form confirms several readings in one go when only some of
    // them clashed, and each of those calls lands in the same batch.
    setSuggestions((cur) => {
      const left = (cur ?? []).filter((c) => c.nutrient_id !== n.nutrient_id);
      return left.length > 0 ? left : null;
    });
  }

  /** A reading the label form no longer has on offer. */
  function dropSuggestion(id: number) {
    setSuggestions((cur) => {
      const left = (cur ?? []).filter((c) => c.nutrient_id !== id);
      return left.length > 0 ? left : null;
    });
  }

  /**
   * What the camera made of the ingredient list, held APART from `ingredients`
   * and never written to the draft.
   *
   * Prose rather than figures, but the rule does not change with the shape of
   * what was read: a recogniser that turns "Rye" into "Rve" or drops the word
   * "not" out of a warning has proposed a reading of the pack, not written the
   * pack down. It goes in when the user has looked at it and said so.
   */
  const [ingRead, setIngRead] = useState<{ text: string; contains: string | null } | null>(null);
  const [ingNote, setIngNote] = useState<IngNote | null>(null);
  const [ingScanning, setIngScanning] = useState(false);

  /** Which ingredient scan is the current one, so a replaced photo wins. */
  const ingSeq = useRef(0);

  function forgetIngredientScan() {
    ingSeq.current++;
    setIngRead(null);
    setIngNote(null);
    setIngScanning(false);
  }

  /**
   * Read the ingredient list off the photo just stored. Same footing as the
   * panel scan: it runs after the photo is on disk, it says what it found beside
   * the box rather than in it, and every branch leaves typing the list out by
   * hand exactly as available as it was.
   *
   * `quiet` is the panel photo read for a list it may or may not hold: a list
   * found is offered as usual, and anything else says nothing, since that photo
   * was never meant to show one.
   */
  async function runIngredientScan(photoName: string, quiet = false) {
    const mine = ++ingSeq.current;
    setIngRead(null);
    setIngNote(null);
    if (!quiet) setIngScanning(true);
    try {
      const s: IngredientsScan = await scanIngredientsPhoto(photoName);
      if (mine !== ingSeq.current) return;
      const text = s.text.trim();
      const contains = s.contains?.trim() || null;
      if (quiet) {
        if (text) setIngRead({ text, contains });
        return;
      }
      if (text || contains) {
        setIngRead({ text, contains });
        // A frame cropped to the bottom of a pack catches the allergen line
        // without the list above it. The statement is worth offering, but on
        // its own it is not the list, and a box holding only "Contains: WHEAT"
        // under the heading "Read from the photo" reads as a finished capture.
        // The backend measures its trouble against the LIST for exactly this;
        // showing the two together is what keeps that sentence reachable.
        if (!text && s.trouble) setIngNote({ kind: "trouble", text: s.trouble });
      } else if (s.trouble) {
        setIngNote({ kind: "trouble", text: s.trouble });
      } else {
        setIngNote({ kind: "none", lines: s.lines });
      }
    } catch (e) {
      if (mine !== ingSeq.current || quiet) return;
      setIngNote({ kind: "failed", text: sentence(String(e)) });
    } finally {
      if (mine === ingSeq.current) setIngScanning(false);
    }
  }

  /**
   * The reading as one block of text: the list, then the allergen statement on a
   * line of its own.
   *
   * "CONTAINS: WHEAT" is an assertion ABOUT the list rather than a part of it,
   * and folding it into the commas would leave the box claiming wheat is an
   * ingredient of a food that merely shares a line with it.
   */
  const ingText = useMemo(() => {
    if (!ingRead) return "";
    const parts: string[] = [];
    if (ingRead.text) parts.push(ingRead.text);
    if (ingRead.contains) parts.push(`Contains: ${ingRead.contains}`);
    return parts.join("\n");
  }, [ingRead]);

  /** The reading and the box already say the same thing — nothing to put anywhere. */
  const ingSame = ingText !== "" && ingredients.trim() === ingText.trim();

  /** What was read off the photos and is still tinted, waiting for a yes. */
  const servingRead = !serving.trim() && servingHint
    ? (servingUnit === "ml" ? servingHint.ml : servingHint.g)
    : null;
  const labelRead = !servingLabel.trim() && servingHint?.label ? servingHint.label : null;
  const ingTinted = ingText !== "" && ingredients.trim() === "";
  const tintedCount = shownReads.tinted.length + (servingRead !== null ? 1 : 0)
    + (labelRead !== null ? 1 : 0) + (ingTinted ? 1 : 0);
  /** A list typed before the photo was read, and a different one read off it. */
  const ingClash = ingText !== "" && !ingTinted && !ingSame;
  const waiting = tintedCount + shownReads.clashes.length + (ingClash ? 1 : 0);

  /**
   * "Looks right": everything tinted goes in as it reads. A figure typed before
   * the photo was read stays as typed — the user had the photo's figure in front
   * of them under it and did not take it.
   */
  function confirmReads() {
    const take = new Set(shownReads.tinted);
    const taken = (suggestions ?? []).filter((x) => take.has(x.nutrient_id));
    if (taken.length > 0) setNutrients((cur) => merge(cur, taken));
    setSuggestions(null);
    // What was said about a field still wrong stays said.
    if (bad === null) setError(null);
    if (servingRead !== null) setServing(String(servingRead));
    if (labelRead !== null) setServingLabel(labelRead);
    setServingHint(null);
    if (ingTinted) setIngredients(ingText);
    if (ingText) forgetIngredientScan();
  }

  /**
   * The reading into the box. The only way it gets there, and never over typed
   * text without the user picking which of the two they meant — `append` keeps
   * both, `replace` is the choice they made with the old text in front of them.
   */
  function acceptIngredients(how: "replace" | "append") {
    if (!ingText) return;
    setIngredients((cur) =>
      how === "replace" || cur.trim() === "" ? ingText : `${cur.replace(/\s+$/, "")}\n${ingText}`,
    );
    forgetIngredientScan();
  }

  /**
   * The barcode read off a live frame. Nothing is stored: a photograph of a
   * barcode is worth nothing once the digits are read, so the frame goes to the
   * recogniser and no further.
   *
   * The lens is held in the hash, so Back closes it rather than the editor.
   * Not Add food's `barcode` key: Add food stays mounted behind this screen,
   * and a shared key would open its camera too — a second live stream, behind
   * a hidden div.
   */
  const barCam = useCameraRoute("barcode-edit");
  const [barcodeReading, setBarcodeReading] = useState(false);
  const [barcodeShot, setBarcodeShot] = useState<BarcodeScan | null>(null);
  const [barcodeNote, setBarcodeNote] = useState<string | null>(null);
  const barSeq = useRef(0);

  function forgetBarcodeScan() {
    barSeq.current++;
    setBarcodeShot(null);
    setBarcodeNote(null);
    setBarcodeReading(false);
  }

  async function readBarcodeFrame(dataBase64: string) {
    barCam.closeCam();
    const mine = ++barSeq.current;
    setBarcodeShot(null);
    setBarcodeNote(null);
    setBarcodeReading(true);
    try {
      const b = await scanBarcode(bare(dataBase64));
      if (mine !== barSeq.current) return;
      if (b.payload === null) {
        setBarcodeNote(
          b.trouble ??
            "No barcode was found in that frame. Fill the frame with the code, hold steady, and try again.",
        );
      } else {
        setBarcodeShot(b);
      }
    } catch (e) {
      if (mine !== barSeq.current) return;
      setBarcodeNote(`Reading that frame failed. ${sentence(String(e))} Type the digits in instead.`);
    } finally {
      if (mine === barSeq.current) setBarcodeReading(false);
    }
  }

  /**
   * The digits into the field. Guarded on `trusted` as well as on the payload:
   * a code whose check digit does not compute is a misread, and this is the one
   * place it could quietly become the number the food is found by.
   */
  function acceptBarcode() {
    if (!barcodeShot?.payload || !barcodeShot.trusted) return;
    setBarcode(barcodeShot.payload);
    forgetBarcodeScan();
  }

  const apply = useCallback((d: Persisted) => {
    setName(d.name);
    setBrand(d.brand);
    setBarcode(d.barcode);
    setOverridesFdcId(d.overridesFdcId);
    setServing(d.serving);
    // A draft from before volumes existed has no unit, and was in grams.
    setServingUnit(d.servingUnit ?? "g");
    setPieces(d.pieces ?? "");
    setPieceNoun(d.pieceNoun ?? "");
    setServingLabel(d.servingLabel);
    setIngredients(d.ingredients);
    setPhotoLabel(d.photoLabel);
    setPhotoIngredients(d.photoIngredients);
    setNutrients(d.nutrients);
    // A draft written before percentages existed has no basis, and every
    // figure in it was typed as an amount — which is what "current" assumes.
    setDvBasis(d.dvBasis ?? "current");
    setOrder(d.order ?? null);
  }, []);

  const initialBarcode = p.id === null ? (p.barcode ?? "") : "";

  // One place decides what the form starts as: an unsaved draft for this exact
  // food, the stored food, or a blank sheet. Keyed on the id so the screen
  // survives the router pointing it at a different food without a remount.
  useEffect(() => {
    const draft = loadDraft(p.id);
    if (draft) {
      apply(draft);
      setBaseline(null);
      setWasRestored(true);
      setLoading(false);
      return;
    }
    setWasRestored(false);
    if (p.id === null) {
      const blank = blankDraft(null, initialBarcode);
      apply(blank);
      setBaseline(JSON.stringify(blank));
      setLoading(false);
      return;
    }
    let live = true;
    setLoading(true);
    getCustomFood(p.id)
      .then((f) => {
        if (!live) return;
        const stored = draftOf(f);
        apply(stored);
        setBaseline(JSON.stringify(stored));
        setLoading(false);
      })
      .catch((e) => {
        if (!live) return;
        setError(String(e));
        setLoading(false);
      });
    return () => { live = false; };
  }, [p.id, initialBarcode, apply]);

  // A reading belongs to the food it was taken for. The router pointing this
  // screen at a different food does not remount it, so the set is dropped here —
  // otherwise the next food would open holding the last one's suggestions, and a
  // fig bar's sugars would be sitting on a jar of ghee.
  useEffect(() => {
    scanSeq.current++;
    setSuggestions(null);
    setScanNote(null);
    setServingHint(null);
    setScanning(false);
    // The ingredient list and the barcode belong to that same pack, and a
    // barcode left on offer would be the fastest thing on this screen to
    // accept without looking. The lens itself needs nothing here: it lives in
    // the hash, and pointing the router at another food writes one without it.
    ingSeq.current++;
    setIngRead(null);
    setIngNote(null);
    setIngScanning(false);
    barSeq.current++;
    setBarcodeShot(null);
    setBarcodeNote(null);
    setBarcodeReading(false);
  }, [p.id]);

  const snapshot = useMemo(
    () =>
      JSON.stringify({
        forId: p.id, name, brand, barcode, overridesFdcId, serving, servingUnit, pieces, pieceNoun,
        servingLabel, ingredients, photoLabel, photoIngredients, nutrients: settled(nutrients), dvBasis,
        order,
      } satisfies Persisted),
    [p.id, name, brand, barcode, overridesFdcId, serving, servingUnit, pieces, pieceNoun, servingLabel,
      ingredients,
      photoLabel, photoIngredients, nutrients, dvBasis, order],
  );

  const dirty = baseline === null || snapshot !== baseline;

  /**
   * A half-transcribed pack is a lot of typing, and Android's back gesture
   * unmounts the screen outright. The draft is mirrored to sessionStorage and
   * offered back on return.
   *
   * One key PER FOOD. With a single shared key this effect wrote or cleared
   * whatever draft happened to be stored whenever the form it is in matched its
   * own baseline — so opening any other food, or starting a new one, threw away
   * a half-transcribed pack without a word. The key names the food so that
   * cannot happen: this screen only ever touches its own.
   *
   * Nothing is written before this form knows what it started as. Until the
   * baseline arrives `dirty` is true only because there is nothing to compare
   * to yet, and a blank snapshot written on that basis would overwrite the very
   * draft the next render is about to restore.
   */
  useEffect(() => {
    if (loading) return;
    if (baseline === null && !wasRestored) return;
    try {
      if (dirty) sessionStorage.setItem(draftKey(p.id), snapshot);
      else sessionStorage.removeItem(draftKey(p.id));
    } catch {
      // Private mode or blocked storage: the draft simply is not kept.
    }
  }, [p.id, snapshot, dirty, loading, baseline, wasRestored]);

  function clearDraft() {
    try { sessionStorage.removeItem(draftKey(p.id)); } catch { /* nothing to clean up */ }
  }

  // The base food's own panel. Fetched rather than persisted with the draft:
  // it is derived from the fdc id, and a stale copy would make the summary
  // disagree with what is actually stored.
  useEffect(() => {
    if (overridesFdcId === null) { setBaseName(null); setBaseRows(null); return; }
    let live = true;
    getFoodDetail(overridesFdcId)
      .then((d) => { if (!live) return; setBaseName(d.description); setBaseRows(d.nutrients); })
      .catch((e) => { if (live) setError(String(e)); });
    return () => { live = false; };
  }, [overridesFdcId]);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setHits([]); setHidCustom(false); return; }
    const mine = ++seq.current;
    const t = setTimeout(() => {
      // Overridden entries included: this is the picker that hides them from
      // ordinary search, and an entry already replaced must still be choosable —
      // otherwise a food that removes its own base could never take it back.
      // Flat: a pack replaces one USDA row, so here each form is its own row,
      // named with what tells it apart — the form IS the choice.
      searchFoods(q, 8, true, true)
        .then((r) => {
          if (mine !== seq.current) return;
          // A base has to be a bundled entry: `overrides_fdc_id` is an fdc id, and
          // a food of your own has none. Saying so beats a list that quietly
          // omits the food the user just searched for.
          setHits(r.filter((h) => h.kind === "reference" && h.fdc_id !== null));
          setHidCustom(r.some((h) => h.kind === "custom"));
        })
        .catch((e) => setError(String(e)));
    }, 160);
    return () => clearTimeout(t);
  }, [query]);

  const panelSize = usePanelSize();

  /**
   * What the saved food will actually know, split three ways. The counts are
   * taken from the PANEL rather than from the typed rows, so they always add up
   * to its length: a value is off the label, or borrowed from the base, or
   * nothing measured it.
   *
   * A base value that is itself absent counts as unmeasured, not as inherited —
   * inheriting a gap inherits the gap, and calling that "borrowed from the
   * generic entry" would dress up an absence as knowledge.
   */
  const summary = useMemo(() => {
    const typed = new Set(nutrients.map((n) => n.nutrient_id));
    if (baseRows) {
      const inherited = baseRows.filter((r) => !typed.has(r.id) && r.value.kind !== "absent").length;
      const unknown = baseRows.filter((r) => !typed.has(r.id) && r.value.kind === "absent").length;
      // Every typed value counts, including one the generic entry has no row for.
      return { total: typed.size + inherited + unknown, fromLabel: typed.size, inherited, unknown };
    }
    if (panelSize === null) return null;
    const fromLabel = Math.min(typed.size, panelSize);
    return { total: panelSize, fromLabel, inherited: 0, unknown: panelSize - fromLabel };
  }, [nutrients, baseRows, panelSize]);

  /** Say what is wrong, mark the field it is about, and go to it. */
  function ask(field: Asked, text: string) {
    setError(text);
    setBad(field);
    const at = document.getElementById(`pack-${field}`);
    // Scrolled apart from the focus, which moves nothing when the field already has it.
    at?.focus({ preventScroll: true });
    at?.scrollIntoView({ block: "center" });
  }
  /** The field is being put right, so what was said about it goes. */
  function mend(field: Asked) {
    if (bad !== field) return;
    setBad(null);
    setError(null);
  }

  async function save() {
    setError(null);
    setBad(null);
    if (!name.trim()) return ask("name", "Give the food a name: what the pack calls it.");
    // Before the serving's own check: an unconfirmed serving is still marked in
    // its box, and "enter the serving" would be the wrong thing to say about it.
    if (tintedCount > 0) {
      return setError("Check the marked figures against the pack, then press Looks right.");
    }
    const amount = Number(serving);
    if (!serving.trim() || !Number.isFinite(amount) || amount <= 0) {
      return ask("serving", servingUnit === "ml"
        ? "Enter the serving size in millilitres, greater than zero. Every label figure is per this volume."
        : "Enter the serving size in grams, greater than zero. Every label figure is per this weight.");
    }
    // Counted in pieces: both boxes or neither. A count with no name could not
    // be said back, and a name with no count could not be valued.
    const count = Number(pieces);
    const noun = pieceNoun.trim();
    if (pieces.trim() || noun) {
      if (!pieces.trim() || !Number.isFinite(count) || count <= 0) {
        return ask("pieces", "Enter how many pieces a serving is, greater than zero, or clear both piece boxes.");
      }
      if (!noun) {
        return ask("noun", "Say what one piece is called, a fig or a biscuit, or clear both piece boxes.");
      }
    }
    const ids = nutrients.map((n) => n.nutrient_id);
    if (new Set(ids).size !== ids.length) {
      return setError("The same nutrient is filled in twice.");
    }
    for (const n of nutrients) {
      const problem = nutrientProblem(n);
      if (problem) return setError(problem);
    }

    const food: CustomFood = {
      id: p.id ?? "",
      name: name.trim(),
      brand: nz(brand),
      overrides_fdc_id: overridesFdcId,
      // For a volume the backend counts the mass from it, whatever this says.
      serving_g: amount,
      serving_ml: servingUnit === "ml" ? amount : null,
      serving_pieces: pieces.trim() ? count : null,
      piece_noun: noun || null,
      serving_label: nz(servingLabel),
      ingredients: nz(ingredients),
      barcode: nz(barcode),
      photo_label: photoLabel,
      photo_ingredients: photoIngredients,
      nutrients: inPrintedOrder(nutrients, (n) => n.nutrient_id, order),
      dv_basis: dvBasis,
    };

    setBusy("save");
    try {
      await saveCustomFood(food, p.id);
      clearDraft();
      // Still "Saving…" after it has saved: the screen closes by going back a
      // step, which lands a moment later, and a Save live again in that moment
      // could write the same thing twice.
      p.onDone();
    } catch (e) {
      setError(String(e));
      setBusy(null);
    }
  }

  async function remove() {
    if (p.id === null || !window.confirm(deleteQuestion(name.trim() || "this food"))) return;
    setError(null);
    setBad(null);
    setBusy("delete");
    try {
      await deleteCustomFood(p.id);
      clearDraft();
      p.onDone();
    } catch (e) {
      setError(String(e));
      setBusy(null);
    }
  }

  function cancel() {
    if (dirty && !window.confirm("Discard this food? What you have typed will be lost.")) return;
    clearDraft();
    p.onCancel();
  }

  /* The photo you transcribe from. The nutrition panel is what the label form
     asks for, so it wins; the ingredient list is worth keeping in view when it
     is the only photo taken. */
  const asideName = photoLabel ?? photoIngredients;
  const asideTitle = photoLabel ? "Nutrition panel" : "Ingredient list";
  const aside = usePhoto(asideName);
  const showAside = wide && aside.url !== null;

  const title = p.id ? "Edit food" : "New food";
  if (loading) {
    return (
      <div className="screen">
        <ScreenHead title={title} onBack={p.onCancel} />
        <div aria-busy="true" aria-label="Loading the food">
          {[90, 78, 66, 54].map((w) => <div className="skel" key={w} style={{ width: `${w}%` }} />)}
        </div>
      </div>
    );
  }

  const openLens = canStream() ? () => { forgetBarcodeScan(); barCam.openCam(); } : null;
  const base = baseName !== null && baseRows !== null ? { name: baseName, rows: baseRows } : null;
  const servingAmount = Number(serving);
  const inPieces = pieceLine(serving, servingUnit, pieces, pieceNoun);

  const form = (
    <div className="pack__form">
      <div className="fields pack__front">
        <Field label="Name" tall>
          {/* A text area only so that a long name wraps: it is still one line of text. */}
          <textarea
            id="pack-name"
            className="field pack__name"
            rows={1}
            value={name}
            onChange={(e) => { setName(e.target.value.replace(/\s*\n\s*/g, " ")); mend("name"); }}
            onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
            placeholder="Milk chocolate bar"
            autoFocus={p.id === null}
            aria-label="Food name"
            aria-invalid={bad === "name" || undefined}
          />
        </Field>
        <Field label="Brand">
          <input className="field" value={brand} onChange={(e) => setBrand(e.target.value)}
            placeholder="Hershey’s" aria-label="Brand" />
        </Field>
      </div>

      <div className="pack__photo">
        <PhotoSlot
          scanKind="nutrition"
          label="Nutrition panel"
          hint="Read for you, then deleted when you save."
          name={photoLabel}
          /* A reading belongs to one photo. Drop the panel photo and the
             suggestions taken off it go with it, rather than lingering over a
             form that no longer has anything to check them against. */
          onChange={(n) => {
            setPhotoLabel(n);
            if (n === null) {
              forgetScan();
              // So does a list read off it, when no photo of the list stands in.
              if (photoIngredients === null) forgetIngredientScan();
            }
          }}
          onScan={runScan}
        />
        {scanning && <p className="note" role="status">Reading the photo…</p>}
        {scanNote && <ScanLine note={scanNote} onDismiss={forgetScan} />}
        {aside.error && (
          <p className="alert" role="alert">Could not load {asideTitle.toLowerCase()} photo: {aside.error}</p>
        )}
      </div>

      <Panel title="What the pack prints" action={
        <Info title="Typing in a panel">
          <p>
            {servingAmount > 0
              ? `Every figure here is per serving, per ${fig(servingAmount)} ${servingUnit}. Each is converted to a figure per 100 ${servingUnit} when the food is saved.`
              : "These figures are per serving, so set the serving size first."}
          </p>
          <p>
            Leave a line blank when the pack does not print it. A blank line stays unknown
            {baseName ? <> and takes its value from <b>{baseName}</b></> : <>, never zero</>}.
          </p>
          <p>
            The percentage beside an amount is that amount against the Daily Value, to check against the
            one the pack prints. Where the pack prints only a percentage, press the line and choose As %.
          </p>
          <p>
            A figure read from a photo waits in its box, marked with a camera, until you confirm it: a camera
            can read a 5 as a 6. Typing over one makes it yours.
          </p>
          <p>
            An older label, from before 2020, prints vitamins as a percentage only and ends with
            a table for 2,000 and 2,500 calorie diets. Its percentages are of the older Daily
            Values: calcium 1,000 mg, vitamin D 400 IU.
          </p>
        </Info>
      }>
        <div className="fields">
          <Field group label={
            <span className="pack__serving">Serving size
              <Info title="Why the serving matters">
                <p>
                  Every figure in the label below is per this serving. A serving that is wrong makes
                  every figure wrong by the same factor, so take it from the pack rather than from the
                  scale.
                </p>
                <p>
                  A pack printed per ml, a can or a carton, is logged in millilitres: by the can, or
                  as much as was poured.
                </p>
              </Info>
            </span>
          }>
            {servingRead !== null && <span className="pline__cam"><Glyph name="camera" size={17} /></span>}
            <input
              id="pack-serving"
              type="number"
              min="0"
              step="any"
              inputMode="decimal"
              className={servingRead !== null ? "field tnum pack__amt is-read" : "field tnum pack__amt"}
              value={servingRead !== null ? String(servingRead) : serving}
              onChange={(e) => {
                setServing(e.target.value);
                mend("serving");
                // Typed over: the figure is the user's now. The pack's wording
                // of it is still on offer in its own box.
                setServingHint((h) => (h ? { ...h, g: null, ml: null } : h));
              }}
              placeholder={servingUnit === "ml" ? "330" : "43"}
              aria-invalid={bad === "serving" || undefined}
              aria-label={(servingRead !== null ? "Read from the photo, not yet confirmed: " : "") +
                (servingUnit === "ml" ? "Serving size in millilitres" : "Serving size in grams")}
            />
            {/* Whichever the pack's figures are per: a weight for nearly every
                pack, a volume for a can or a carton printed "per 100 ml". */}
            <div className="keys pack__units" role="group" aria-label="Measured in">
              <button type="button" className="keys__k" aria-pressed={servingUnit === "g"}
                aria-label="Grams" onClick={() => setServingUnit("g")}>g</button>
              <button type="button" className="keys__k" aria-pressed={servingUnit === "ml"}
                aria-label="Millilitres" onClick={() => setServingUnit("ml")}>ml</button>
            </div>
          </Field>
          <Field label="As the pack words it">
            {labelRead !== null && <span className="pline__cam"><Glyph name="camera" size={17} /></span>}
            <input
              className={labelRead !== null ? "field is-read" : "field"}
              value={labelRead ?? servingLabel}
              onChange={(e) => {
                setServingLabel(e.target.value);
                setServingHint((h) => (h ? { ...h, label: null } : h));
              }}
              placeholder={servingUnit === "ml" ? "1 can (330 ml)" : "1 bar (43 g)"}
              aria-label={(labelRead !== null ? "Read from the photo, not yet confirmed: " : "") +
                "Serving as worded on the pack"}
            />
          </Field>
          {/* Optional, as the pack's own wording is: a pack that counts its
              serving can then be logged by the piece. */}
          <Field label="Counted in pieces" hint="If the pack counts them" group>
            <input
              id="pack-pieces"
              className="field tnum pack__count"
              type="number"
              min="0"
              step="any"
              inputMode="decimal"
              value={pieces}
              onChange={(e) => { setPieces(e.target.value); mend("pieces"); }}
              placeholder="2"
              aria-invalid={bad === "pieces" || undefined}
              aria-label="How many pieces a serving is"
            />
            <input
              id="pack-noun"
              className="field"
              value={pieceNoun}
              onChange={(e) => { setPieceNoun(e.target.value); mend("noun"); }}
              placeholder="fig"
              autoCapitalize="none"
              aria-invalid={bad === "noun" || undefined}
              aria-label="What one piece is called"
            />
          </Field>
        </div>
        {inPieces && <p className="panel__note pack__pieces">{inPieces}</p>}

        <LabelForm
          serving={serving}
          unit={servingUnit}
          nutrients={nutrients}
          onChange={setNutrients}
          base={base}
          suggestions={suggestions}
          onAcceptSuggestion={acceptSuggestion}
          onDropSuggestion={dropSuggestion}
          onShown={setShownReads}
          order={order}
          dvBasis={dvBasis}
          onDvBasisChange={setDvBasis}
        />
      </Panel>

      <Panel title="Ingredients" note="Optional, and for reference only.">
        <div className="pack__part">
          <IngredientFlags text={`${ingTinted ? ingText : ingredients}\n${ingClash ? ingText : ""}`} />
          <div className="pack__list">
            <textarea
              className={`field${ingTinted ? " is-read" : ""}`}
              value={ingTinted ? ingText : ingredients}
              onChange={(e) => {
                setIngredients(e.target.value);
                // Typed over: the list is the user's now.
                if (ingTinted) forgetIngredientScan();
              }}
              rows={4}
              placeholder="Sugar, milk, chocolate, cocoa butter, milk fat, soy lecithin, vanillin"
              aria-label={(ingTinted ? "Read from the photo, not yet confirmed: " : "") + "Ingredient list as printed"}
            />
            {ingTinted && <span className="pack__from"><Glyph name="camera" size={17} /> From the photo</span>}
          </div>

          {/* A list typed before the photo was read stays; the photo's sits under
              it, to take instead, to add, or to leave. */}
          {ingClash && (
            <div className="said" role="group" aria-label="Read from the ingredient list photo">
              <p className="note"><b>The photo reads a different list</b></p>
              <p className="note pack__read">{ingText}</p>
              <div className="key-row">
                <button className="key key--sm" type="button" onClick={() => acceptIngredients("replace")}>
                  Use the photo’s
                </button>
                <button className="key key--sm" type="button" onClick={() => acceptIngredients("append")}>
                  Add it underneath
                </button>
              </div>
            </div>
          )}

          {ingScanning && <p className="note" role="status">Reading the photo…</p>}
          {/* Dismissed on its own: when it stands beside a suggestion, clearing
              the whole scan would take the statement away with the sentence. */}
          {ingNote && <IngLine note={ingNote} onDismiss={() => setIngNote(null)} />}

          <PhotoSlot
            scanKind="ingredients"
            label="Ingredient list"
            hint="Optional if it is in the panel photo."
            name={photoIngredients}
            /* As with the panel: the reading belongs to this photo, so dropping
               the photo drops what was read off it rather than leaving the text
               on offer with nothing left to check it against. */
            onChange={(n) => { setPhotoIngredients(n); if (n === null) forgetIngredientScan(); }}
            onScan={runIngredientScan}
          />
        </div>
      </Panel>

      <Panel title="Barcode" note="Optional. Only the digits are kept." action={
        <Info title="Brand and barcode">
          <p>
            Both are optional, and both are searchable. The barcode is the fastest way back to a
            food you have already transcribed.
          </p>
          <p>A food with a barcode is always logged as packaged.</p>
        </Info>
      }>
        <div className="pack__part">
          <div className="pack__code">
            <input
              className="field tnum"
              inputMode="numeric"
              value={barcode}
              onChange={(e) => setBarcode(e.target.value)}
              placeholder="034000002405"
              aria-label="Barcode"
            />
            {openLens && (
              <button className="key" type="button" onClick={openLens} disabled={barcodeReading}
                aria-label="Read the barcode with the camera">
                {barcodeReading ? "Reading…" : "Scan it"}
              </button>
            )}
          </div>
          <BarcodeRead note={barcodeNote} shot={barcodeShot} typed={barcode}
            onAgain={openLens} onAccept={acceptBarcode} onDismiss={forgetBarcodeScan} />
        </div>
      </Panel>

      <Panel title="Generic entry it replaces" note="Optional. Lends its values for everything the pack does not print."
        action={
          <Info title="Replacing a generic entry">
            <p>
              The food takes that entry’s place in search, and borrows its values for everything
              the pack does not print. Every borrowed value is marked as borrowed wherever it is
              shown.
            </p>
            <p>
              Leave it empty and anything the pack does not print stays unmeasured. It is never counted
              as zero, though it lowers the day’s coverage.
            </p>
            <p>Only a bundled entry can be replaced, not another food of your own.</p>
          </Info>
        }>
        {overridesFdcId !== null ? (
          <>
            <div className="lines">
              <Line name={baseName ?? "Loading the entry…"} sub={`fdc ${overridesFdcId}`}
                control={
                  <button type="button" className="key key--sm" onClick={() => { setOverridesFdcId(null); setQuery(""); }}>
                    Remove
                  </button>
                } />
            </div>
            {summary && baseRows !== null && summary.unknown > 0 && (
              <p className="panel__note pack__gap">
                {baseName ?? "The entry this replaces"} has no measurement for {summary.unknown} of
                these {summary.total} nutrients either, so those stay unmeasured rather than being borrowed.
                A gap inherited is still a gap.
              </p>
            )}
          </>
        ) : (
          <div className="pack__part">
            <input
              className="field"
              data-results-below
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search, like “chocolate, milk”"
              aria-label="Search a generic entry to replace"
            />
            {hits.length > 0 && (
              <ul className="lines pack__hits">
                {hits.map((h) => (
                  <li key={h.fdc_id ?? h.description}>
                    <Line name={displayName(h)} sub={[h.note, h.data_type].filter(Boolean).join(", ")}
                      onClick={() => { setOverridesFdcId(h.fdc_id); setQuery(""); setHits([]); }} />
                  </li>
                ))}
              </ul>
            )}
            {hidCustom && <p className="note">Your own foods are not listed here.</p>}
          </div>
        )}
      </Panel>

      {p.id !== null && (
        <button type="button" className="key key--danger key--wide" onClick={remove} disabled={busy !== null}>
          {busy === "delete" ? "Deleting…" : "Delete food"}
        </button>
      )}
    </div>
  );

  const share = (n: number) => ({ width: `${(n / (summary?.total ?? 1)) * 100}%` });

  return (
    <div className={showAside ? "screen screen--wide pack" : "screen pack"}>
      <ScreenHead title={title}
        action={<button type="button" className="key key--sm" onClick={cancel}>Cancel</button>} />

      {wasRestored && <p className="note">Picked up where you left off. This draft was still unsaved.</p>}

      <div className={showAside ? "pack__beside" : undefined}>
        {form}
        {/* With room beside it, the photo stays there: transcribing means
            reading and typing at the same time. */}
        {showAside && (
          <aside className="pack__aside">
            <button type="button" onClick={() => viewer.show()}
              aria-label={`Open the ${asideTitle.toLowerCase()} photo full size`}>
              <img src={aside.url ?? undefined} alt={`${asideTitle} on the pack`} />
            </button>
            <p className="panel__note">{asideTitle}. Click it to read it full size.</p>
          </aside>
        )}
      </div>

      {/* Everything read off the photos is confirmed here in one press, with the
          photo it came from beside the key that says it was checked. */}
      <div className="foot pack__foot" role={waiting > 0 ? "region" : undefined}
        aria-label={waiting > 0 ? "Read from the photo" : undefined}>
        {summary && (
          <div className="pack__meter" aria-hidden>
            <i style={share(summary.fromLabel)} /><i style={share(summary.inherited)} />
          </div>
        )}
        {error
          ? <p className="alert" role="alert">{error}</p>
          : waiting > 0
            ? (
              <p className="pack__say">
                <b>Read from the photo.</b>{" "}
                {tintedCount > 0 ? "Check the marked lines against it." : "Keep what you typed, or use the photo’s."}
              </p>
            )
            : summary && (
              <p className="pack__say">
                <b>{summary.fromLabel}</b> of {summary.total} from the pack
                {summary.inherited > 0 && <>, <b>{summary.inherited}</b> from the generic entry</>}
                , <b>{summary.unknown}</b> unmeasured
              </p>
            )}
        <div className="pack__keys">
          {aside.url && !wide && (
            <button className="pack__thumb" type="button" onClick={() => viewer.show()}
              aria-label={`Open the ${asideTitle.toLowerCase()} photo full screen`}>
              <img src={aside.url} alt="" />
            </button>
          )}
          {waiting > 0 && (
            <button className="key key--main" type="button" onClick={confirmReads}>
              {tintedCount > 0 ? "Looks right" : "Keep mine"}
            </button>
          )}
          <button className={waiting > 0 ? "key" : "key key--main"} type="button" onClick={save} disabled={busy !== null}>
            {busy === "save" ? "Saving…" : p.id ? "Save changes" : "Save food"}
          </button>
        </div>
      </div>

      {/* The barcode camera. The same sheet the photo slots use, but its live
          readiness comes from the barcode reader rather than the panel-type
          gauge. Capture stays enabled, and the check digit is still what decides
          whether the digits are worth offering. */}
      {barCam.open && (
        <CameraCapture
          scanKind="barcode"
          onCapture={(b64) => { void readBarcodeFrame(b64); }}
          onCancel={barCam.closeCam}
        />
      )}

      {viewer.open && aside.url && (
        <PhotoView url={aside.url} title={asideTitle} onClose={viewer.hide} />
      )}
    </div>
  );
}

/**
 * Confirmed readings into the food's lines. One entry per nutrient: a reading the
 * user has just accepted replaces whatever stood on that line, and everything the
 * readings are silent about is left exactly as it was — a nutrient absent here
 * stays absent, which is not the same as zero.
 */
function merge(cur: CustomNutrient[], taken: CustomNutrient[]): CustomNutrient[] {
  const by = new Map(cur.map((n) => [n.nutrient_id, n]));
  for (const t of taken) by.set(t.nutrient_id, t);
  return [...by.values()];
}

/**
 * How many nutrients a panel carries — read, never assumed.
 *
 * Every panel in the app is the same spine out of the nutrients table, and a
 * day's totals are built from that spine, so one day read answers the question
 * without a constant that could drift from the database. Cached for the session
 * because the spine cannot change while the app is open.
 */
let cachedPanelSize: number | null = null;

function usePanelSize(): number | null {
  const [size, setSize] = useState<number | null>(cachedPanelSize);
  useEffect(() => {
    if (size !== null) return;
    let live = true;
    getDay(todayIso())
      .then((d) => {
        cachedPanelSize = d.totals.length;
        if (live) setSize(d.totals.length);
      })
      .catch(() => {
        // Without it the summary simply does not claim a total; the counts it
        // does show still come from the base food's own panel.
      });
    return () => { live = false; };
  }, [size]);
  return size;
}

