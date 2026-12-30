import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  addCountedLogEntry,
  addLogEntry,
  addMeasuredLogEntry,
  addSupplementLogEntry,
  addWeighedLogEntry,
  getCustomFoodDetail,
  getFoodDetail,
  getTypicalRecipe,
  ANY_FOOD,
  deleteMeasure,
  listMeasures,
  saveMeasure,
  getFoodForms,
  listBottles,
  listRecipes,
  listOpenCooks,
  finishCook,
  deleteLogEntry,
  frequentFoods,
  searchPortions,
  recentHomeDishes,
  recentRestaurantDishes,
  scanBarcode,
  humanDate,
  listSupplements,
  listVessels,
  logWater,
  recallTags,
  searchFoods,
  per100g,
} from "../api";
import type { WeighedSource } from "../api";
import type {
  Origin,
  Supplement,
  Bottle,
  CustomFood,
  CustomFoodDetail,
  CustomNutrientRow,
  FoodDetail,
  TypicalRecipe,
  Measure,
  FoodFamily,
  FoodHit,
  FrequentFood,
  Meal,
  NutrientValue,
  Per100g,
  Portion,
  Cook,
  Recipe,
  ServingUnit,
  Vessel,
} from "../types";
import { MEALS, TYPICAL_RECIPE, describeVolume, parsePick } from "../types";
import { fmtAmount } from "../lib/nutrient";
import { digitsOf, weighing } from "../lib/amount";
import { pieceText } from "../lib/pieces";
import { HANDFUL, handful, packCup } from "../lib/handful";
import type { Readout } from "../lib/amount";
import { bestReferenceMatch, dishLabel, displayName, familyOf, familyTitle, formsLine, nameHas, oneTapName, readoutOnSwitch } from "../lib/foodForms";
import type { NamedServing } from "../lib/foodForms";
import Amount, { AmountTitle, Dose } from "../components/Amount";
import ThinPot from "../components/ThinPot";
import type { Serving } from "../components/Amount";
import { useQuickLog } from "../components/QuickLog";
import { editedPortion, pickFood, trayUnit, type TrayItem } from "../lib/foodTray";
import { useAnnounce } from "../components/UndoBar";
import CameraCapture from "../components/CameraCapture";
import MenuPicker from "../components/MenuPicker";
import HomeDish from "../components/HomeDish";
import ActivityPane from "./Activity";
import ScreenHead from "../components/ScreenHead";
import Glyph from "../components/Glyph";
import Sheet from "../components/Sheet";
import Info from "../components/Info";
import { PlusGlyph } from "../components/DayWater";
import { initials } from "../lib/entryText";
import { isAndroid, useMedia } from "../lib/desktop";
import { useHashSheet } from "../lib/hashSheet";
import { bare, canStream, readBarcodeFromFile, useCameraRoute } from "../lib/camera";
import type { Weighed } from "../components/WeightField";
import "./Foods.android.css";

/*
  What the ways of adding do, said where the buttons' nouns alone could
  read as filters on the search beside them. A title, so the accessible name
  stays the visible words (voice control says "Packaged food") and the purpose
  is still read out and shown on hover.
*/
const ADD_PACKAGED = "Add a food from its pack";
const ADD_RESTAURANT = "Log a dish from a chain's menu or a pasted estimate";
const ADD_HOME = "Paste JSON for a home-cooked dish and weigh your serving";

/** Where a restaurant dish came from, when the user named the place. */
function placeOf(f: FrequentFood): string | null {
  return f.place ?? null;
}

/** The pack camera: a food added from the label in your hand. */
function CameraGlyph() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.9" strokeLinejoin="round" aria-hidden>
      <path d="M4 8.5h3l1.4-2h7.2L17 8.5h3a1 1 0 0 1 1 1v8.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9.5a1 1 0 0 1 1-1z" />
      <circle cx="12" cy="13.5" r="3.2" />
    </svg>
  );
}


interface Props {
  date: string;
  meal: Meal;
  /**
   * False while the vessel library or one of the custom-food screens is covering
   * this one. The screen stays mounted behind them so a search, a picked food
   * and its scale reading survive the detour.
   */
  active: boolean;
  /**
   * A search to open on, from the command palette (⌘K). Null when the screen
   * was reached the ordinary way, which must leave the field blank rather
   * than re-running whatever was searched for last.
   */
  seed?: string | null;
  /**
   * A food handed over by an Android home-screen widget, as the raw token from
   * the hash — `"food:167763"`, `"custom:<uuid>"`, or the literal `"water"`.
   *
   * A string rather than the parsed object on purpose. The effect below is
   * keyed on this prop, and a freshly-allocated object would be a new value on
   * every one of App's re-renders: the effect would re-run, `setNet` would fire
   * again, and a plate already weighed with two katoris tared would snap back
   * to the default portion. `seed` is a string for the same reason.
   *
   * The widget never logs anything and cannot: all it carries is which food.
   * The weight is still typed or weighed here, like any other.
   */
  preselect?: string | null;
  /** When `seed` or `preselect` was asked for, or 0: the same one is new only if asked for later. */
  asked: number;
  onMealChange: (m: Meal) => void;
  /**
   * Something was logged, and the day it went into is shown, with only
   * Trends behind it: this screen and its sheets leave history (lib/nav.ts).
   */
  onLogged: () => void;
  /**
   * The day changed while this screen stayed up — a one-tap log, or the Undo
   * of one. Re-reads it in place, without the trip to Today `onLogged` takes.
   */
  onChanged: () => void;
  /** Through to the vessel library, from the bowl line under the amount. */
  onManageVessels: () => void;
  /** Re-open the cook sheet on a pot, to correct what went into it. */
  onEditCook: (cookId: string) => void;
  /** The list of the user's own foods. */
  onManageCustomFoods: () => void;
  /**
   * The custom-food editor, on a food that does not exist yet.
   *
   * Takes the digits when the user got here by scanning a pack nothing matched,
   * so the one thing they have already done for this food is not thrown away
   * and asked for again.
   */
  onCreateCustomFood: (barcode?: string) => void;
  /** The supplement editor, on a supplement that does not exist yet. */
  onCreateSupplement: () => void;
  /** The supplement library. */
  onManageSupplements: () => void;
  /** The bottle library. */
  onManageBottles: () => void;
}

/**
 * Adding food is a task, so it gets its own screen with one focal point: the
 * search field, centred. Previously it was pinned to the side of the dashboard
 * permanently, competing with the day's data at equal weight.
 *
 * Results are grouped rather than interleaved: the user's own foods under their
 * own heading, the bundled reference data under its. Ranking them into one list
 * would let a weak match on a food you once transcribed outrank an exact match
 * in the reference data, and the two are different kinds of knowledge anyway —
 * one is what a pack says about a specific product, the other is a laboratory
 * mean for a category.
 */
export default function Foods(p: Props) {
  const android = isAndroid();
  const [query, setQuery] = useState("");
  // Never label the previous query's top hit as the new query's best match.
  const [results, setResults] = useState<{ query: string; hits: FoodHit[] } | null>(null);
  const awaiting = android && query.trim().length >= 2 && results?.query !== query.trim();
  const hits = awaiting ? NO_HITS : results?.hits ?? NO_HITS;
  /**
   * The quick-add rows, which stand in the place the search results will take.
   * Empty is an ordinary state and not a failure: a new log has nothing to
   * shortcut, and the screen then looks exactly as it did before this existed.
   */
  const [quick, setQuick] = useState<FrequentFood[]>([]);
  /** Restaurant dishes had lately, for "From restaurants" (see loadQuick). */
  const [dishes, setDishes] = useState<FrequentFood[]>([]);
  const [savedEstimates, setSavedEstimates] = useState<FrequentFood[]>([]);
  /* One tap writes the food at the weight printed on its button, and the way
     back out sits over the screen for eight seconds. `p.onLogged` is
     deliberately NOT called: that navigates to Today, and a person logging
     three staples in a row should stay in the list they are working down.
     The day behind this screen is re-read in place instead. It used to be
     left for "when they leave", which nothing did: Today then showed the day
     as it was before the tap, and an Undo pressed there took away a row that
     had never been drawn. */
  const qlog = useQuickLog(p.date, p.meal, p.onChanged);
  const announce = useAnnounce();
  /*
    Every food had before, by its key, with the amount it was last had at: what
    lets a search result be ticked instead of opened, and several ticked be
    added in one go, each at the amount printed on its tick.
  */
  const [hadBefore, setHadBefore] = useState<Map<string, FrequentFood>>(new Map());
  const [tray, setTray] = useState<TrayItem[]>([]);
  const tick = (f: FrequentFood) =>
    setTray((t) => (t.some((x) => x.food.key === f.key) ? t.filter((x) => x.food.key !== f.key) : [...t, pickFood(f)]));
  const portions = tray.map(editedPortion);
  const invalidAmount = portions.includes(null);
  async function addTray() {
    if (invalidAmount || qlog.pending !== null) return;
    const written = await qlog.logMany(portions.filter((item) => item !== null));
    if (written > 0) {
      setTray((items) => items.slice(written));
      if (written === tray.length) setQuery("");
      loadQuick();
    }
  }

  /* ── reading a pack ───────────────────────────────────────────────────────
     The lens is held open by the hash, not by state, so the Android back
     gesture closes it instead of navigating this screen out from under it —
     which matters more here than anywhere else, because `Foods` stays MOUNTED
     behind its asides (`hidden`, not unmounted), so a backed-out-of camera
     would keep a live stream and the indicator light running behind a hidden
     div. See `useCameraRoute`. */
  const barCam = useCameraRoute("barcode");
  /** The digits last read, so the no-match state knows a scan is why it is showing. */
  const [scanCode, setScanCode] = useState<string | null>(null);
  const [scanNote, setScanNote] = useState<string | null>(null);
  const [scanBusy, setScanBusy] = useState(false);
  const barFile = useRef<HTMLInputElement>(null);
  const barSeq = useRef(0);
  /** Refocused when the sheet closes, so the keyboard is not left at the page top. */
  const barBtn = useRef<HTMLButtonElement>(null);

  /**
   * What a frame or a photo came to.
   *
   * `trusted` is the whole gate. An untrusted read is a guess at digits, and a
   * guess searched silently would put the wrong food in front of someone about
   * to log it — so it is reported rather than used.
   */
  async function readBarcode(b64: string) {
    const mine = ++barSeq.current;
    setScanBusy(true);
    setScanNote(null);
    try {
      const r = await scanBarcode(bare(b64));
      if (mine !== barSeq.current) return;
      if (r.payload !== null && r.trusted) {
        setScanCode(r.payload);
        setScanNote(null);
        // Straight into the search this screen already has: in TrackIt a
        // barcode IS a search — over the foods you transcribed yourself — and
        // it deliberately does not pick anything. A silent auto-pick would be a
        // write the back gesture could not undo, and it would teach a
        // scan-and-it-is-logged gesture the app cannot honour.
        setQuery(r.payload);
      } else if (r.payload !== null) {
        setScanNote(
          r.trouble ??
            "Those digits did not check out, so they were not searched. Try again square on, or type them in.",
        );
      } else {
        setScanNote(
          r.trouble ??
            "No barcode was found. Fill the frame with the code, hold steady, and try again.",
        );
      }
    } catch (e) {
      if (mine === barSeq.current) setScanNote(sentence(String(e)));
    } finally {
      if (mine === barSeq.current) setScanBusy(false);
    }
  }

  /**
   * The way in when there is no lens — a permission denied, a desktop, a
   * WebView built without the capability.
   *
   * This works and always would have: `scan_barcode` takes the same gate a
   * stored photo does and never cared where the bytes came from. Only the
   * interface insisted on a camera.
   */
  async function readBarcodeFile(f: File) {
    setScanBusy(true);
    setScanNote(null);
    const mine = ++barSeq.current;
    try {
      const r = await readBarcodeFromFile(f);
      if (mine !== barSeq.current) return;
      if (r.payload !== null && r.trusted) {
        setScanCode(r.payload);
        setQuery(r.payload);
      } else {
        setScanNote(
          r.trouble ?? "No barcode could be read from that photo. A closer, square-on shot works best.",
        );
      }
    } catch (e) {
      if (mine === barSeq.current) setScanNote(sentence(String(e)));
    } finally {
      if (mine === barSeq.current) setScanBusy(false);
    }
  }

  /** Lens if there is one, photo picker if there is not. */
  function startBarcode() {
    setScanNote(null);
    if (canStream()) barCam.openCam();
    else barFile.current?.click();
  }
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<FoodDetail | null>(null);
  /** What the picked food assumes, when it is a typical recipe. */
  const [pickedRecipeOf, setPickedRecipeOf] = useState<TypicalRecipe | null>(null);
  const typical = picked !== null && pickedRecipeOf?.fdc_id === picked.fdc_id ? pickedRecipeOf : null;
  /**
   * The forms of the picked reference food, where it comes in several, under
   * the name they share: the chips under the panel's title. From the search
   * hit when it was picked from the list, and asked for (`getFoodForms`) when
   * it arrived any other way. Read only while it holds `picked`, so a family
   * left behind by a pick that went another way can never be drawn.
   */
  const [family, setFamily] = useState<FoodFamily | null>(null);
  /**
   * Moved on whenever what is picked is put down or replaced, so a late answer
   * about the food before — its forms, a form switched to — is dropped rather
   * than landing on the next one. Mirrored in state as the amount panel's
   * key: a new pick is a new panel, while its chips arriving or a change of
   * form is the same panel, with whatever the person had open left open.
   */
  const pickGen = useRef(0);
  const [pickSerial, setPickSerial] = useState(0);
  function nextPick() {
    pickGen.current += 1;
    setPickSerial(pickGen.current);
  }
  const switchSeq = useRef(0);
  /** The user's own food, picked. Never set at the same time as `picked`. */
  const [pickedCustom, setPickedCustom] = useState<CustomFoodDetail | null>(null);
  const [showPanel, setShowPanel] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /*
    Opened on what it was sent for. The preselect effect below would get there
    too, but only after the first paint, so an activity would flash the food
    search on its way in.
  */
  const [tab, setTab] = useState<"foods" | "water" | "activity">(
    () => {
      const t = parsePick(p.preselect ?? null);
      if (t?.kind === "activity" || t?.kind === "strength") return "activity";
      return t?.kind === "water" ? "water" : "foods";
    },
  );
  /** A session opened from Today, to carry on with or correct (D26). */
  const [activityId, setActivityId] = useState<string | null>(() => {
    const t = parsePick(p.preselect ?? null);
    return t?.kind === "activity" ? t.id : null;
  });
  /** Arrived from the + sheet to start strength like last time. */
  const [likeLast, setLikeLast] = useState(() => parsePick(p.preselect ?? null)?.kind === "strength");
  /* Which sitting the food goes into: the screen's title, and a sheet to change it. */
  const mealSheet = useHashSheet("sheet", "meal");
  /*
    Where the amount is set: beside the list where the window is wide enough
    for both (the workbench), and otherwise in a sheet over it, held open by
    the hash so Back closes it. The keypad is drawn where there is no keyboard.
  */
  const amountSheet = useHashSheet("sheet", "amount");
  /** A dish someone else made, from an assistant's estimate pasted in. */
  const pasteSheet = useHashSheet("sheet", "paste");
  const homeSheet = useHashSheet("sheet", "home-dish");
  const wide = useMedia("(min-width: 1080px)");
  const keys = !useMedia("(hover: hover) and (pointer: fine)");
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [pickedRecipe, setPickedRecipe] = useState<Recipe | null>(null);
  /** Pots with food still in them, and the one being logged from. */
  const [cooks, setCooks] = useState<Cook[]>([]);
  const [pickedCook, setPickedCook] = useState<Cook | null>(null);
  const [vessels, setVessels] = useState<Vessel[]>([]);
  /**
   * How much: the scale's window and the vessels ticked under the food (see
   * `components/Amount.tsx`). Held here rather than in the panel, because a
   * trip to the vessel library unmounts the sheet the panel is drawn in, and
   * a reading typed before it must still be there after.
   */
  const [readout, setReadout] = useState<Readout>({ digits: "100", from: "guess" });
  const [ticked, setTicked] = useState<string[]>([]);
  /*
    What is logged, from those two, every render: the food's own grams, and
    the scale reading behind them when vessels came off it. The backend takes
    the reading and the vessels' ids and subtracts from its own library, so the
    log cannot disagree with it.
  */
  /*
    One of the user's own foods whose pack is per ml is measured, not weighed:
    the window reads millilitres and nothing is ever under it. Vessels ticked
    for something else — or left ticked by a deep link that opened this food
    without clearing them — must not come off a volume.
  */
  const measured = pickedCustom?.food.serving_ml != null;
  /*
    Counting pieces of a pack that counts its serving — "2 figs (57 g)" — rather
    than weighing it. The window reads a count, and nothing is under that either.
  */
  const [counting, setCounting] = useState(false);
  const packCounts = pickedCustom?.food.serving_pieces != null && !!pickedCustom.food.piece_noun;
  /*
    A measure of the user's own — a bowl of this dish, one of their rotis,
    weighed once — or, without one, the piece a typical recipe is counted by.
    Not for a pack that counts its own serving, a can, or a restaurant dish,
    which are never weighed.
  */
  const [measures, setMeasures] = useState<Measure[]>([]);
  useEffect(() => { listMeasures().then(setMeasures).catch(() => undefined); }, []);
  /** Which of the food's measures the window counts by; its first where none is picked. */
  const [by, setBy] = useState<string | null>(null);
  const measureKey = pickedCook ? cookMeasureKey(pickedCook)
    : pickedRecipe ? `recipe:${pickedRecipe.id}`
    : pickedCustom ? (packCounts || pickedCustom.food.serving_ml != null || isRestaurantDish(pickedCustom.food)
      ? null : `custom:${pickedCustom.food.id}`)
    : picked ? `food:${picked.fdc_id}` : null;
  /*
    A handful, for what was eaten out of the bag and never weighed: whatever a
    hand picks up — a reference food, or a pack sold by weight. Taken from
    what the food is (lib/handful.ts) — a pack by its own name, what its
    serving says and the food it stands in for — until one handful of it is
    weighed, which is then kept as any measure of the user's own is.
  */
  const homeEstimate = pickedCustom && isHomeEstimate(pickedCustom.food);
  const handKey = pickedCustom
    ? (pickedCustom.food.serving_ml != null || isRestaurantDish(pickedCustom.food) || homeEstimate
      || pickedCustom.food.piece_noun?.trim().toLowerCase() === HANDFUL ? null : `custom:${pickedCustom.food.id}`)
    : picked && !typical ? `food:${picked.fdc_id}` : null;
  const ownKey = measureKey ?? handKey;
  const own = measures.filter((m) => m.food === ownKey);
  const ownFood = pickedCustom?.food;
  const guessed = handKey === null || own.some((m) => m.noun === HANDFUL) ? null
    : ownFood ? handful([
      foodLabel(ownFood), ownFood.serving_label ?? "",
      pieceText(ownFood.serving_pieces ?? 1, ownFood.piece_noun ?? ""), pickedCustom?.base_description ?? "",
    ], packCup(ownFood.serving_label, ownFood.serving_g))
      : handful([picked?.description ?? ""], picked?.portions ?? []);
  const guess: Measure | null = handKey !== null && guessed !== null
    ? { food: handKey, noun: HANDFUL, grams: guessed.grams, ladle: null, ladles: null } : null;
  /* A ladle measures any dish out of a pot, a recipe, or a saved AI/home estimate. */
  const ladles = pickedCook || pickedRecipe || homeEstimate
    ? measures.filter((m) => m.food === ANY_FOOD && !own.some((o) => o.noun === m.noun)) : [];
  const countable = ownKey ? [...own, ...ladles, ...(guess ? [guess] : [])] : [];
  const measure = countable.find((m) => m.noun === by) ?? countable[0] ?? null;
  const each = measure
    ? { noun: measure.noun, each: measure.grams, about: measure === guess ? guessed?.from : undefined,
        of: measure.ladle === null || measure.ladles === null ? undefined
          : measure.ladles === 0.5 ? `half a ${measure.ladle}` : pieceText(measure.ladles, measure.ladle) }
    : picked !== null && typical?.piece_g != null && typical.piece_noun
      ? { noun: typical.piece_noun, each: typical.piece_g } : null;
  /** Grams in one of what the window counts, when that is not a pack's own piece. */
  /** A pack that counts its serving is counted by its own piece, unless by a handful that is not that piece. */
  const byPack = packCounts && (by !== HANDFUL || each === null);
  const eachG = counting && !byPack && each ? each.each : null;
  const counted = counting && (packCounts || each !== null);
  /** How much oil a typical recipe is logged with, against what it is written with. */
  const [oil, setOil] = useState(1);
  // Preview and save the same helping, including the choice to use no oil at all.
  const referenceServing = picked && { fdcId: picked.fdc_id, oilFactor: typical && oil !== 1 ? oil : undefined };
  const now = weighing(readout, measured || counted ? NO_VESSELS : ticked, vessels);
  const grams = now.net === null ? "" : String(now.net);
  const weighed: Weighed | null =
    now.vesselIds.length > 0 && now.reading !== null && now.net !== null
      ? { grossG: now.reading, vesselIds: now.vesselIds }
      : null;
  const seq = useRef(0);

  /**
   * Which result the arrow keys are on, and the field they are pressed in.
   *
   * The highlight lives here rather than on the focused element because focus
   * stays in the search box the whole time: a desktop search where ArrowDown
   * moves focus out of the field is a search you cannot keep typing into to
   * narrow. Enter picks whatever is highlighted, which is row 0 until moved.
   */
  const searchRef = useRef<HTMLInputElement>(null);
  /** The last search and widget pick acted on, so a return to them is not a new one. */
  const seedTaken = useRef<string | null>(null);
  const pickTaken = useRef<string | null>(null);
  /** When that was asked for. */
  const takenAt = useRef(0);
  const [activeHit, setActiveHit] = useState(0);
  const [keyboardNav, setKeyboardNav] = useState(false);

  /** The user's own answers for the thing being logged. */
  const [origin, setOrigin] = useState<Origin | null>(null);
  const [cuisine, setCuisine] = useState<string | null>(null);
  /** Set when the two above were recalled rather than typed, so the UI says so. */
  const [recalled, setRecalled] = useState(false);

  const [supplements, setSupplements] = useState<Supplement[]>([]);
  const [pickedSupplement, setPickedSupplement] = useState<Supplement | null>(null);
  const [doseUnits, setDoseUnits] = useState("1");

  const [bottles, setBottles] = useState<Bottle[]>([]);
  const [pickedBottle, setPickedBottle] = useState<Bottle | null>(null);
  /** What the bottle reads right now — the number the backend subtracts from
   * its registered full weight. Defaults to empty, the common case. */
  const [currentG, setCurrentG] = useState("");

  /**
   * Pre-fill the tags from the user's OWN last answer for this exact food.
   *
   * Never from the food's name: an alias says "this USDA row is what 'urad dal'
   * means", not "anything containing urad dal is Indian cuisine". A food they
   * have not tagged before gets blank controls, which is the honest outcome.
   */
  const recallSeq = useRef(0);
  const recall = useCallback(
    async (source: Parameters<typeof recallTags>[0]) => {
      // Clear first. The previous food's answers must not sit in the picker
      // while this lookup is in flight — they would be logged against the wrong
      // dish if the user were quick.
      const mine = ++recallSeq.current;
      setOrigin(null);
      setCuisine(null);
      setRecalled(false);
      try {
        const t = await recallTags(source);
        // A newer pick has superseded this lookup.
        if (mine !== recallSeq.current) return;
        setOrigin(t.origin);
        setCuisine(t.cuisine);
        setRecalled(t.origin !== null || t.cuisine !== null);
      } catch {
        /* leave the controls blank, which is the honest outcome */
      }
    },
    [],
  );

  /**
   * Open pots, re-read on every visit rather than cached.
   *
   * What is left in each is derived from the log, so it changes every time
   * anything is logged or deleted — including from another screen. A cached
   * figure here would tell the user there is food in a pot they emptied.
   */
  const loadCooks = useCallback(() => {
    listOpenCooks()
      .then(setCooks)
      .catch((e) => setError(String(e)));
  }, []);

  useEffect(() => { loadCooks(); }, [loadCooks]);

  /**
   * What this person has been logging most days lately, re-read rather than
   * cached for the reason the pots are: it is derived from the log, so it
   * changes the moment anything is logged or deleted — including from another
   * screen, or from another device in the household.
   *
   * A failure is swallowed and the list emptied, the way `recall`'s is. There
   * is nothing here the user can act on and nothing they asked for: an alert
   * bar over a search field, because a shortcut could not be assembled, would
   * be the app complaining about its own convenience.
   */
  /*
    What is usually had at THIS sitting, for the chips under "Usually at
    dinner" — read again when the meal changes, since breakfast's usual foods
    are not dinner's.
  */
  // The list runs off the main thread, so a meal changed while it is read
  // could otherwise be answered by the meal before it.
  const quickSeq = useRef(0);
  const activeMeal = useRef(p.meal);
  activeMeal.current = p.meal;
  const loadQuick = useCallback(() => {
    // A save or Undo for a previous meal can finish after the user switches meals.
    if (p.meal !== activeMeal.current) return;
    const mine = ++quickSeq.current;
    frequentFoods(4, p.meal)
      .then((f) => { if (mine === quickSeq.current) setQuick(f); })
      .catch(() => { if (mine === quickSeq.current) setQuick([]); });
    searchPortions(p.meal)
      .then((f) => { if (mine === quickSeq.current) setHadBefore(new Map(f.map((x) => [x.key, x]))); })
      .catch(() => {});
    // Read with the usual foods, and again whenever they are: a dish logged
    // from either row moves up both.
    recentRestaurantDishes(8)
      .then((d) => { if (mine === quickSeq.current) setDishes(d); })
      .catch(() => { if (mine === quickSeq.current) setDishes([]); });
    recentHomeDishes(8)
      .then((d) => { if (mine === quickSeq.current) setSavedEstimates(d); })
      .catch(() => { if (mine === quickSeq.current) setSavedEstimates([]); });
  }, [p.meal]);

  useEffect(() => {
    if (!p.active) return;
    setQuick([]);
    setHadBefore(new Map());
    loadQuick();
    return () => { quickSeq.current++; };
  }, [loadQuick, p.active]);

  /*
    Recipes and supplements sit among the person's own things now rather than
    behind tabs of their own, so they are read with the screen. A failure is
    swallowed, as the usual foods' is: nothing here was asked for, and an alert
    over the search because a list could not be read would be noise.
  */
  const loadKitchen = useCallback(() => {
    listRecipes().then(setRecipes).catch(() => setRecipes([]));
    listSupplements().then(setSupplements).catch(() => setSupplements([]));
  }, []);

  useEffect(() => { loadKitchen(); }, [loadKitchen]);

  useEffect(() => {
    if (tab === "water") listBottles().then(setBottles).catch((e) => setError(String(e)));
  }, [tab]);

  const runSearch = useCallback((q: string) => {
    const mine = ++seq.current;
    setBusy(true);
    searchFoods(q, 40, false, false, true)
      .then((r) => { if (mine === seq.current) setResults({ query: q, hits: r }); })
      .catch((e) => {
        if (mine !== seq.current) return;
        setResults({ query: q, hits: [] });
        setError(String(e));
      })
      .finally(() => { if (mine === seq.current) setBusy(false); });
  }, []);

  /**
   * A query handed over by the command palette.
   *
   * Keyed on the value and when it was asked for, rather than run once on
   * mount: this screen stays mounted behind the asides, so a second ⌘K while it
   * is already open, for other words or the same, has to replace the search
   * rather than be ignored. Any food already picked is dropped — the user has
   * just said what they are looking for, and leaving the previous pick beside a
   * new list would put a stale weight field next to results it has nothing to
   * do with.
   */
  useEffect(() => {
    const q = (p.seed ?? "").trim();
    // Taken once. Coming back to this search from an aside over it (a pot
    // corrected, a bowl weighed) returns the same `q` to the hash, and running
    // it again would drop the food picked since and the weight typed for it.
    // Released only while this screen is in front with no search asked for, so
    // Back from there runs it again. While an aside covers it the hash has no
    // `q` either, and that must not count.
    if (q === "") {
      if (p.active) seedTaken.current = null;
      return;
    }
    if (q === seedTaken.current && p.asked <= takenAt.current) return;
    seedTaken.current = q;
    takenAt.current = p.asked;
    setTab("foods");
    setQuery(q);
    nextPick();
    setPicked(null); setFamily(null); setPickedCustom(null); setPickedRecipe(null);
    setPickedCook(null); setPickedSupplement(null); setTicked([]);
    runSearch(q);
    searchRef.current?.focus();
  }, [p.seed, p.asked, p.active, runSearch]);

  /**
   * A food handed over by a home-screen widget.
   *
   * Sets the TAB as well as the pick, which is the whole trick: this screen
   * renders one branch of a `tab === …` chain and stays mounted across
   * navigation, so a user whose last visit ended on the Water tab would
   * otherwise land on the bottle list with a food invisibly picked behind it.
   * The `seed` effect above sets the tab for exactly the same reason.
   *
   * Keyed on the token and when it was asked for, so a second tap while the
   * screen is already open, on another food or the same one, replaces the pick
   * rather than being ignored — and so an ordinary re-render of App does not
   * reset a weight already entered.
   */
  useEffect(() => {
    const target = parsePick(p.preselect ?? null);
    if (target === null) {
      // Reached with nothing picked — the + sheet's Food, the Add widget, ⌘K's
      // Add food — while this screen stayed mounted on the water or activity
      // pane: the route says the food search, so the search is what shows.
      // Only while in front, for the same reason as the search above.
      if (p.active) {
        pickTaken.current = null;
        setTab("foods");
        setActivityId(null);
        setLikeLast(false);
      }
      return;
    }
    // Taken once, for the reason the search above is: Back from the bowl
    // library to a widget's food brings its token back into the hash, and
    // picking it again would reset the reading the person had already made.
    if (p.preselect === pickTaken.current && p.asked <= takenAt.current) return;
    pickTaken.current = p.preselect ?? null;
    takenAt.current = p.asked;
    let live = true;
    clearPicks();

    if (target.kind === "water") {
      // Water is logged from this screen's own water tab. The bottle library is
      // an inventory screen — it is where a jug's full weight is recorded, not
      // where a drink is — so a widget button pointed there would have looked
      // like it worked and logged nothing.
      setTab("water");
      return;
    }
    if (target.kind === "activity" || target.kind === "strength") {
      setActivityId(target.id);
      setLikeLast(target.kind === "strength");
      setTab("activity");
      return;
    }

    setTab("foods");
    (async () => {
      try {
        if (target.kind === "cook") {
          // A jar tapped on Today or in the kitchen: its pot, counted the way it is counted.
          const [pots, known] = await Promise.all([listOpenCooks(), listMeasures()]);
          const c = pots.find((x) => x.id === target.id);
          if (!live) return;
          if (!c) throw new Error("gone");
          setMeasures(known);
          await openCook(c, known);
        } else if (target.kind === "custom") {
          const d = await getCustomFoodDetail(target.id as string);
          if (!live) return;
          setPicked(null);
          setPickedCustom(d);
          setShowPanel(false);
          startOwn(d);
          openAmount();
          await recall({ customFoodId: target.id as string });
        } else {
          const fdc = Number(target.id);
          const d = await getFoodDetail(fdc);
          if (!live) return;
          setPickedCustom(null);
          await openReference(d);
          if (!live) return;
          openAmount();
          // A widget names one USDA row, not the food it is a form of. Its
          // forms are asked for beside the panel rather than before it.
          loadForms(fdc);
          await recall({ fdcId: fdc });
        }
      } catch {
        // A widget is a snapshot, and a food thrown away since it was written is
        // the one case where the row outlives the thing. Say so and leave a
        // blank search field rather than showing the backend's plumbing: the
        // user tapped a name, and what they need to know is that it has gone.
        if (!live) return;
        setPicked(null); setPickedCustom(null);
        setError("That food is no longer in your list, so it could not be opened.");
      }
    })();
    return () => { live = false; };
    // `recall` is stable, and `setNet` and `loadForms` are plain functions on
    // this component; re-running this for any of them would defeat the point
    // of keying on the token.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.preselect, p.asked, p.active]);

  /**
   * A changed result set invalidates the highlight — row 3 of the old list is
   * a different food from row 3 of the new one, and Enter must never log
   * something the user has not looked at.
   */
  useEffect(() => { setActiveHit(0); setKeyboardNav(false); }, [hits]);

  // Re-read on every return to the front. The vessel library and the custom-food
  // screens are separate routes, but this screen stays mounted behind them so the
  // picked food and its scale reading are not thrown away — which means a vessel
  // weighed there, or a food just transcribed from a pack, has to be picked up
  // here explicitly rather than by a remount. Re-running the search is the whole
  // point of the trip out: you go and add the food you were looking for.
  useEffect(() => {
    if (!p.active) return;
    listVessels().then(setVessels).catch((e) => setError(String(e)));
    listMeasures().then(setMeasures).catch(() => undefined);
    // The trip out may have been to the cook sheet, and the whole point of that
    // trip is that a pot now exists. Without this the Available tab would not
    // appear until the user happened to switch tabs — and Foods is one of the
    // screens that stays mounted behind the cook sheet, so no remount will do
    // it for us.
    loadCooks();
    // Quick foods refresh separately when the meal changes or Add comes forward.
    loadKitchen();
    if (tab === "water") listBottles().then(setBottles).catch((e) => setError(String(e)));
    const q = query.trim();
    if (q.length >= 2) runSearch(q);
    // Deliberately only on coming forward; `query` is read as it stands then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.active]);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { ++seq.current; setResults(null); setBusy(false); return; }
    const timer = setTimeout(() => runSearch(q), 160);
    return () => clearTimeout(timer);
  }, [query, runSearch]);

  async function openSavedEstimate(f: FrequentFood) {
    if (!f.custom_food_id) return;
    clearPicks();
    try {
      const d = await getCustomFoodDetail(f.custom_food_id);
      setPicked(null);
      setPickedCustom(d);
      setShowPanel(false);
      startOwn(d);
      openAmount();
      await recall({ customFoodId: f.custom_food_id });
    } catch (e) { setError(String(e)); }
  }

  async function pick(hit: FoodHit) {
    clearPicks();
    try {
      if (hit.kind === "custom") {
        if (hit.custom_food_id === null) {
          setError("That result is missing its food, so it cannot be opened.");
          return;
        }
        const d = await getCustomFoodDetail(hit.custom_food_id);
        setPicked(null);
        setPickedCustom(d);
        setShowPanel(false);
        startOwn(d);
        openAmount();
        await recall({ customFoodId: hit.custom_food_id });
      } else {
        if (hit.fdc_id === null) {
          setError("That result has no reference entry behind it.");
          return;
        }
        const d = await getFoodDetail(hit.fdc_id);
        setPickedCustom(null);
        // One row for a food in several forms: it opens on the form the
        // backend chose (`hit.fdc_id`), and its forms go with it to the panel.
        setFamily(familyOf(hit));
        await openReference(d);
        openAmount();
        await recall({ fdcId: hit.fdc_id });
      }
    } catch (e) { setError(String(e)); }
  }

  /** Only one thing is ever picked: each card beside the list commits its own. */
  function clearPicks() {
    setError(null);
    nextPick();
    setPicked(null); setFamily(null); setPickedCustom(null); setPickedRecipe(null); setPickedCook(null);
    setPickedSupplement(null); setTicked([]); setCounting(false); setOil(1); setBy(null);
  }

  /**
   * The forms of a reference food that reached the panel without a search hit
   * to carry them. Never waited for: the panel opens on the food at once, and
   * the chips join it when they come, or never, if the call fails — they
   * were not asked for, so a failure says nothing.
   */
  function loadForms(fdcId: number) {
    const gen = pickGen.current;
    getFoodForms(fdcId)
      .then((f) => { if (gen === pickGen.current && f.forms.length >= 2) setFamily(f); })
      .catch(() => { /* the panel stands without its chips */ });
  }

  /**
   * Another form of the picked food, chosen at the scale.
   *
   * In place, and nothing like `pick`: the sheet stays up, a reading typed or
   * kept stays with the bowls ticked under it, a serving follows its own name
   * to the new form (`readoutOnSwitch`), and tags the person chose stay. Only
   * tags that were merely recalled, or none at all, are looked up again for
   * the new row. The detail is read FIRST and the swap made in one go, so the
   * panel never stands empty between the two forms. What is logged is then
   * the new form's own id and full description, as with any pick.
   */
  async function switchForm(fdcId: number) {
    const was = picked;
    const gen = pickGen.current;
    // Taken before the check below, so going back to the form on screen also
    // drops a change still on its way.
    const mine = ++switchSeq.current;
    if (was === null || was.fdc_id === fdcId) return;
    try {
      const d = await getFoodDetail(fdcId);
      if (gen !== pickGen.current || mine !== switchSeq.current) return;
      // Two handfuls stay two handfuls, at what one of the new form weighs.
      if (counting && measure?.noun === HANDFUL && handful([d.description], d.portions)) setBy(HANDFUL);
      else if (counting) startCount(`food:${d.fdc_id}`, startGrams(d));
      else setReadout((r) => readoutOnSwitch(r, servingsOf(was), servingsOf(d), startGrams(d)));
      setPicked(d);
      if (recalled || (origin === null && cuisine === null)) await recall({ fdcId });
    } catch (e) { setError(String(e)); }
  }

  /**
   * Open one of the user's own foods on what its pack calls a serving: by the
   * piece where the pack counts it, else in its own unit — grams, or ml for a
   * can. A starting figure, to be typed over.
   */
  function startOwn(d: CustomFoodDetail) {
    if (isHomeEstimate(d.food)) {
      // The estimate may cover a whole pot. Never suggest that as a serving.
      const last = hadBefore.get(`custom:${d.food.id}`)?.last_grams;
      setReadout({ digits: last ? digitsOf(last) : "", from: "guess" });
      setTicked([]);
      setCounting(false);
      return;
    }
    const byPiece = d.food.serving_pieces != null && !!d.food.piece_noun;
    if (!byPiece && d.food.serving_ml == null && !isRestaurantDish(d.food)) {
      startCount(`custom:${d.food.id}`, round(d.food.serving_g));
      return;
    }
    setCounting(byPiece);
    setNet(String(byPiece ? d.food.serving_pieces : round(d.food.serving_ml ?? d.food.serving_g)));
  }

  /** Open on one of the user's own measure of the food where they have one, else on `grams`. */
  function startCount(key: string, grams: number, known = measures, ladled = false) {
    // A pot is ladled out, so any ladle will do; other foods count only by a measure of their own.
    const has = known.some((m) => m.food === key || (ladled && m.food === ANY_FOOD));
    setCounting(has);
    setNet(String(has ? 1 : grams));
  }

  /**
   * A reference food on the panel at its first portion, or a typical recipe
   * counted from one piece where it is a dish people count — idli, chapati.
   */
  async function openReference(d: FoodDetail) {
    const t = d.data_type === TYPICAL_RECIPE ? await getTypicalRecipe(d.fdc_id) : null;
    setPicked(d);
    setPickedRecipeOf(t);
    if (t?.piece_g != null) { setCounting(true); setNet("1"); }
    else startCount(`food:${d.fdc_id}`, startGrams(d));
  }

  /** Count pieces, or go back to weighing or measuring, starting from a serving either way. */
  function countIn(on: boolean, noun: string | null = by) {
    // `noun` is the measure just tapped, which `by` does not hold until the next render.
    if (!(packCounts && noun !== HANDFUL) && each) {
      setCounting(on);
      setNet(String(on ? 1 : round(each.each)));
      return;
    }
    const f = pickedCustom?.food;
    if (!f) return;
    setCounting(on);
    setNet(String(on && f.serving_pieces != null ? f.serving_pieces : round(f.serving_ml ?? f.serving_g)));
  }

  /*
    Opening a pot, a recipe or a supplement: what the rows of their old tabs
    did, unchanged, now that they sit in one list with everything else.
  */
  async function openCook(c: Cook, known = measures) {
    clearPicks();
    setPickedCook(c);
    // Half of what is left, rounded — a helping, not the pot. Nothing here
    // knows how much you eat, so it is a figure to correct rather than one to
    // trust.
    startCount(cookMeasureKey(c), Math.max(1, Math.round(c.remaining_g / 2)), known, true);
    openAmount();
    await recall({ cookId: c.id });
    // A pot never eaten from falls back to what the cook sheet carried over
    // from the recipe — the user's own statement, not a guess from the name.
    setOrigin((o) => o ?? c.default_origin);
    setCuisine((x) => x ?? c.default_cuisine);
  }

  async function openRecipe(r: Recipe) {
    clearPicks();
    setPickedRecipe(r);
    startCount(`recipe:${r.id}`, defaultPortion(r));
    openAmount();
    await recall({ recipeId: r.id });
    // A recipe never logged falls back to what was said in the builder.
    setOrigin((o) => o ?? r.default_origin);
    setCuisine((c) => c ?? r.default_cuisine);
  }

  function openSupplement(sup: Supplement) {
    clearPicks();
    setPickedSupplement(sup);
    setDoseUnits(String(sup.default_units ?? sup.serving_units));
    openAmount();
  }

  /**
   * Open the window on a newly picked food's starting figure: the app's own
   * guess, ready to be typed over. That drops any scale reading — it
   * was taken for one plate of one dish and must not follow the user to the
   * next.
   */
  function setNet(g: string) {
    setReadout({ digits: digitsOf(Number(g)), from: "guess" });
    setTicked([]);
  }

  /** On a phone, the amount rises over the list. */
  function openAmount() {
    if (!wide) amountSheet.show();
  }

  /**
   * Both paths log the same net weight, and in scale mode it arrives already
   * derived from the ticked vessels — so one check covers an empty field and a
   * tare that swallowed the whole reading, which the field reports as no net.
   */
  function netOrError(): number | null {
    const g = Number(grams);
    if (!grams.trim() || !Number.isFinite(g) || g <= 0) {
      setError(counted ? "Enter how many, greater than zero."
        : measured ? "Enter a volume greater than zero." : "Enter a weight greater than zero.");
      return null;
    }
    // A count by a measure of your own, or of a typical recipe's pieces, is
    // logged as its weight.
    return eachG !== null ? g * eachG : g;
  }

  /** Call what the window reads one of `noun`, and count by it from here on. */
  async function remember(noun: string, grams: number) {
    if (!ownKey) return;
    try {
      await saveMeasure(ownKey, noun, grams);
      setMeasures(await listMeasures());
      setBy(noun);
      setCounting(true);
      setNet("1");
    } catch (e) { setError(String(e)); }
  }

  /** Call so many of the ladle the window counts by one `noun` of this dish: one dosa. */
  async function nameLadles(noun: string, n: number) {
    if (!measureKey || !measure) return;
    try {
      await saveMeasure(measureKey, noun, 0, measure.noun, n);
      setMeasures(await listMeasures());
      setBy(noun);
      setNet("1");
    } catch (e) { setError(String(e)); }
  }

  async function forget() {
    if (!measure) return;
    try {
      await deleteMeasure(measure.food, measure.noun);
      setMeasures(await listMeasures());
      setBy(null);
      setCounting(false);
      setNet(String(round(measure.grams)));
    } catch (e) { setError(String(e)); }
  }

  /**
   * Log a portion out of a pot.
   *
   * Deliberately does not check the portion against what is left. Going over
   * is allowed and is not even remarked on: the yield is one measurement of a
   * pot that has been stirred, served and put in the fridge, and a reading that
   * says 40 g remain when there are 60 is the ordinary case. Refusing the entry
   * would make the arithmetic the authority over the food.
   */
  /*
    A log made here stays here: the amount step shuts, the day behind is read
    again in place, and the app's bar says what was written with the way back
    — so a meal of four things is four logs and no trips to Today and back.
  */
  const changedRef = useRef(p.onChanged);
  changedRef.current = p.onChanged;
  function landed(id: string, name: string) {
    amountSheet.hide();
    p.onChanged();
    announce({
      message: `${name} added to ${p.meal}`,
      undo: async () => {
        await deleteLogEntry(id);
        changedRef.current();
        loadCooks();
        loadQuick();
      },
    });
  }

  async function commitCook() {
    if (!pickedCook) return;
    const g = netOrError();
    if (g === null) return;
    setSaving(true);
    try {
      const id = weighed
        ? await addWeighedLogEntry(p.date, p.meal, { cookId: pickedCook.id }, pickedCook.name,
          weighed.grossG, weighed.vesselIds, sent)
        : await addLogEntry(p.date, p.meal, { cookId: pickedCook.id }, pickedCook.name, g, sent);
      const name = pickedCook.name;
      setPickedCook(null); setTicked([]);
      setOrigin(null); setCuisine(null); setRecalled(false);
      // Re-read before the parent refreshes: what is left has just changed.
      loadCooks();
      landed(id, name);
    } catch (e) { setError(String(e)); } finally { setSaving(false); }
  }

  async function closePot(c: Cook) {
    if (!window.confirm(`Finished with ${c.name}? Days that ate from it keep their entries.`)) return;
    try {
      await finishCook(c.id, true);
      if (pickedCook?.id === c.id) {
        setPickedCook(null);
        amountSheet.hide();
      }
      loadCooks();
    } catch (e) { setError(String(e)); }
  }

  async function commitRecipe() {
    if (!pickedRecipe) return;
    const g = netOrError();
    if (g === null) return;
    setSaving(true);
    try {
      const id = weighed
        ? await addWeighedLogEntry(p.date, p.meal, { recipeId: pickedRecipe.id }, pickedRecipe.name,
          weighed.grossG, weighed.vesselIds, sent)
        : await addLogEntry(p.date, p.meal, { recipeId: pickedRecipe.id }, pickedRecipe.name, g, sent);
      const name = pickedRecipe.name;
      setPickedRecipe(null); setQuery(""); setTicked([]);
      setOrigin(null); setCuisine(null); setRecalled(false);
      landed(id, name);
    } catch (e) { setError(String(e)); } finally { setSaving(false); }
  }

  async function commitCustom() {
    if (!pickedCustom) return;
    const g = netOrError();
    if (g === null) return;
    const food = pickedCustom.food;
    const name = foodLabel(food);
    setSaving(true);
    try {
      // Pieces: the window read a count, and nothing was weighed.
      // A can, a carton: the window read millilitres, and nothing was weighed.
      const id = counted && byPack ? await addCountedLogEntry(p.date, p.meal, food.id, name, g, sent)
        : food.serving_ml != null ? await addMeasuredLogEntry(p.date, p.meal, food.id, name, g, sent)
          : weighed ? await addWeighedLogEntry(p.date, p.meal, { customFoodId: food.id }, name,
            weighed.grossG, weighed.vesselIds, sent)
            : await addLogEntry(p.date, p.meal, { customFoodId: food.id }, name, g, sent);
      setPickedCustom(null); setQuery(""); setResults(null); setTicked([]);
      setOrigin(null); setCuisine(null); setRecalled(false);
      // The screen stays mounted after a log, and the list it is about to show
      // again has just changed underneath it — this very entry may be what
      // puts the food into the window in the first place.
      loadQuick();
      landed(id, name);
    } catch (e) { setError(String(e)); } finally { setSaving(false); }
  }

  async function commitSupplement() {
    if (!pickedSupplement) return;
    const u = Number(doseUnits);
    if (!doseUnits.trim() || !Number.isFinite(u) || u <= 0) {
      setError("Enter how many you took.");
      return;
    }
    setSaving(true);
    try {
      const name = supplementLabel(pickedSupplement);
      const id = await addSupplementLogEntry(p.date, p.meal, pickedSupplement.id, name, u);
      setPickedSupplement(null);
      landed(id, name);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  async function commitWater() {
    if (!pickedBottle) return;
    const g = Number(currentG);
    const minG = pickedBottle.empty_g ?? 0;
    if (!currentG.trim() || !Number.isFinite(g) || g < 0) {
      setError(
        minG > 0
          ? `Enter what the bottle reads now — ${Math.round(minG)} g if it is empty.`
          : "Enter what the bottle reads now — zero if it is empty.",
      );
      return;
    }
    if (pickedBottle.empty_g !== null && g < pickedBottle.empty_g) {
      setError(
        `${pickedBottle.name} reads ${Math.round(g)} g, which is less than its empty ` +
          `weight of ${Math.round(pickedBottle.empty_g)} g.`,
      );
      return;
    }
    if (g >= pickedBottle.full_g) {
      setError(
        `${pickedBottle.name} reads ${Math.round(g)} g, which is not less than its full ` +
          `weight of ${Math.round(pickedBottle.full_g)} g — nothing to log.`,
      );
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await logWater(p.date, pickedBottle.id, g);
      setPickedBottle(null);
      setCurrentG("");
      p.onLogged();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  async function commit() {
    if (!picked || !referenceServing) return;
    const g = netOrError();
    if (g === null) return;
    setSaving(true);
    try {
      // The gross weight goes over as-is; the backend does the subtraction from the
      // stored vessel weights, so the log can never disagree with the library.
      const id = weighed
        ? await addWeighedLogEntry(p.date, p.meal, referenceServing, picked.description,
          weighed.grossG, weighed.vesselIds, sent)
        : await addLogEntry(p.date, p.meal, referenceServing, picked.description, g, sent);
      const name = displayName(picked);
      setPicked(null); setFamily(null); setQuery(""); setResults(null); setTicked([]);
      setOrigin(null); setCuisine(null); setRecalled(false);
      loadQuick();
      landed(id, name);
    } catch (e) { setError(String(e)); } finally { setSaving(false); }
  }

  const unmeasured = picked
    ? picked.nutrients.filter((n) => n.value.kind === "absent" || n.value.kind === "zero_unknown").length
    : 0;

  const ownHits = hits.filter((h) => h.kind === "custom");
  // Everyday dishes as typical home batches, apart from the USDA rows.
  const typicalHits = hits.filter((h) => h.kind === "reference" && h.data_type === TYPICAL_RECIPE);
  const refs = hits.filter((h) => h.kind === "reference" && h.data_type !== TYPICAL_RECIPE);
  const best = android && refs.length > 1 ? bestReferenceMatch(query, refs) : undefined;
  // Use one order for tapping, selection with a keyboard and assistive technology.
  const refHits = best ? [best, ...refs.filter((h) => h !== best)] : refs;
  /*
    Your own pots, recipes and supplements answer a search too, matched on
    their names here: they are few, and already read for the list.
  */
  const typed = query.trim().length >= 2;
  const potHits = typed ? cooks.filter((c) => nameHas(c.name, query)) : [];
  const recipeHits = typed ? recipes.filter((r) => nameHas(r.name, query)) : [];
  const suppHits = typed ? supplements.filter((x) => nameHas(supplementLabel(x), query)) : [];
  const yoursCount = potHits.length + recipeHits.length + suppHits.length + ownHits.length;
  /** Every result in the order drawn, from the field outwards — what ↑, ↓ and Enter walk. */
  const choices: { key: string; open: () => void }[] = [
    ...potHits.map((c) => ({ key: `pot-${c.id}`, open: () => void openCook(c) })),
    ...recipeHits.map((r) => ({ key: `rec-${r.id}`, open: () => void openRecipe(r) })),
    ...suppHits.map((x) => ({ key: `sup-${x.id}`, open: () => openSupplement(x) })),
    ...ownHits.map((h) => ({ key: `c-${h.custom_food_id}`, open: () => void pick(h) })),
    ...typicalHits.map((h) => ({ key: `t-${h.fdc_id}`, open: () => void pick(h) })),
    ...refHits.map((h) => ({ key: `r-${h.fdc_id}`, open: () => void pick(h) })),
  ];

  function onSearchKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (choices.length === 0 || e.nativeEvent.isComposing) return;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      // Results rise above a bottom field but run down beside a landscape keyboard.
      const list = bodyRef.current?.querySelector(".food__results");
      const onward = list && getComputedStyle(list).flexDirection === "column-reverse" ? "ArrowUp" : "ArrowDown";
      const next = (activeHit + (e.key === onward ? 1 : -1) + choices.length) % choices.length;
      setActiveHit(next);
      setKeyboardNav(true);
      document.getElementById(`food-hit-${next}`)?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") {
      e.preventDefault();
      choices[activeHit]?.open();
    }
  }

  const anyPicked = picked !== null || pickedCustom !== null || pickedRecipe !== null
    || pickedCook !== null || pickedSupplement !== null;

  /*
    The sheet shut by Back, its scrim or its ×: the food is put down, as the
    old card's "change" did. Not while another screen is in front — a trip to
    the vessel library takes the sheet's param off the hash too, and the
    reading must be there on the way back.
  */
  useEffect(() => {
    if (wide || !p.active || amountSheet.open) return;
    if (anyPicked) clearPicks();
    // Keyed on the sheet alone: a food being picked has not opened it yet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amountSheet.open]);

  /*
    Adjusting a pot is a trip to the cook sheet and back, and what is left in
    it, and so the figures it is valued by, may have changed: the picked pot
    follows the list as it is read again.
  */
  useEffect(() => {
    setPickedCook((c) => (c === null ? c : cooks.find((x) => x.id === c.id) ?? c));
  }, [cooks]);

  /**
   * The picked food per 100 g, for the line under the amount, which scales it
   * by the grams as they are typed. Read on every pick, and again when the
   * picked pot is: adjusting a pot moves its figure.
   *
   * Only ever the picked food. The same figure stood beside every search
   * result for a round, and the user found it weird and asked for it to go:
   * energy is said where there is an amount, not down a list.
   */
  const [per100, setPer100] = useState<{ key: string; value: Per100g | null } | null>(null);
  const pickedSrc: WeighedSource | null = pickedCook ? { cookId: pickedCook.id }
    : pickedRecipe ? { recipeId: pickedRecipe.id }
    : pickedCustom ? { customFoodId: pickedCustom.food.id }
    : referenceServing;
  const pickedKey = pickedSrc === null ? null : valueKey(pickedSrc);
  useEffect(() => {
    if (pickedSrc === null || pickedKey === null) return;
    let live = true;
    per100g([pickedSrc])
      .then(([v]) => { if (live) setPer100({ key: pickedKey, value: v ?? null }); })
      // The line under the amount was not asked for: a failure leaves it blank.
      .catch(() => { if (live) setPer100({ key: pickedKey, value: null }); });
    return () => { live = false; };
    // `pickedSrc` is rebuilt every render from these two.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickedKey, pickedCook]);
  /** Undefined while it is read, so the line stays empty rather than showing the last food's. */
  const pickedPer100 = per100 !== null && per100.key === pickedKey ? per100.value : undefined;

  /*
    Results rise from the field. On a phone the search sits at the foot of the
    screen, so the space above it is held open and the results stand at the
    bottom of it: the best of them, your own, nearest your thumb.

    Measured from where the field actually is, because the keyboard moves it.
    The window is edge to edge and is not resized when the keyboard opens:
    MainActivity reports the keyboard's height as --sys-ime on the root
    element instead, and the field is lifted by that (`.food__dock`). Setting
    it fires no resize, so the root's style is watched. On a wider window the
    field heads the list and none of this applies.
  */
  const bodyRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    const dock = dockRef.current;
    if (!body || !dock) return;
    const docked = () => getComputedStyle(dock).position === "fixed";
    const settle = () => {
      // A landscape keyboard can leave less than two rows of space. Use
      // its actual inset so the split layout lasts through a tap on a hit.
      if (android) {
        const ime = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--sys-ime"));
        dock.parentElement?.toggleAttribute("data-ime", ime > 0);
      }
      if (!docked()) { body.style.removeProperty("--food-fill"); return; }
      // From the top of the results, as they stand unscrolled, to just above the field.
      const fill = dock.getBoundingClientRect().top - (body.getBoundingClientRect().top + window.scrollY) - 16;
      body.style.setProperty("--food-fill", `${Math.max(0, Math.round(fill))}px`);
      // Only when the results outgrow the space: short ones already stand at
      // its foot, and scrolling then would push the meal's title off the top.
      // To where the last of them sits just above the field, and not to the
      // end of the page: the page's own padding clears a bottom bar this
      // screen does not have, and left a band of empty page between the
      // results and the field.
      if (typed && body.scrollHeight > Math.max(0, fill) + 1) {
        const past = body.getBoundingClientRect().bottom - (dock.getBoundingClientRect().top - 16);
        window.scrollTo({ top: window.scrollY + past });
      } else if (typed) {
        // Narrowed to a few, which fit: back to the top, where the title is
        // and where the space they stand at the foot of begins.
        window.scrollTo({ top: 0 });
      }
    };
    if (android) body.scrollTop = 0;
    settle();
    const resized = new ResizeObserver(settle);
    resized.observe(dock);
    const keyboard = new MutationObserver(settle);
    keyboard.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
    window.addEventListener("resize", settle);
    return () => {
      keyboard.disconnect();
      resized.disconnect();
      window.removeEventListener("resize", settle);
    };
  }, [android, typed, hits, anyPicked, tab, yoursCount]);

  /*
    Where the dock's top edge is, for the Undo bar to sit above (styles.css,
    `.toast`). Measured rather than assumed one field tall: the add buttons,
    the scan note and the keyboard all move it. On the body, not the root,
    whose style the keyboard observer above watches. Only while docked and
    in sight: behind an aside this screen is mounted but hidden.
  */
  useLayoutEffect(() => {
    const dock = dockRef.current;
    if (!dock) return;
    const place = () => {
      const r = dock.getBoundingClientRect();
      if (getComputedStyle(dock).position !== "fixed" || r.height === 0) {
        document.body.style.removeProperty("--dock-top");
        return;
      }
      document.body.style.setProperty("--dock-top", `${Math.round(window.innerHeight - r.top)}px`);
    };
    place();
    const seen = new ResizeObserver(place);
    seen.observe(dock);
    // The keyboard lifts the dock without resizing it: --sys-ime on the root.
    const keyboard = new MutationObserver(place);
    keyboard.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
    window.addEventListener("resize", place);
    return () => {
      seen.disconnect();
      keyboard.disconnect();
      window.removeEventListener("resize", place);
      document.body.style.removeProperty("--dock-top");
    };
  }, [tab, p.active]);

  /**
    One tap, at last time's amount, into this meal, with Undo — the same entry
    the long way round would write (see QuickLog.tsx).
  */
  const oneTap = (f: FrequentFood) => (
    <button
      key={f.key}
      className="usual__chip"
      onClick={() => void qlog.log(f)}
      disabled={qlog.pending !== null}
      aria-busy={qlog.pending === f.key}
      aria-label={`Log ${oneTapName(f)}, ${f.last_amount_label}, to ${p.meal}`}
    >
      <PlusGlyph />
      <span className="usual__name">{oneTapName(f)}</span>
      <span className="usual__amt tnum">{f.last_amount_label}</span>
    </button>
  );
  /*
    A restaurant dish, again in one tap: the dish on top and where it came
    from under it, two to a row, so a biryani from one place and one from
    another read as the two different dishes they are. The amount a tap logs
    is printed on it, as on every one-tap control (see QuickLog.tsx).
  */
  const dishTile = (f: FrequentFood) => (
    <button
      key={f.key}
      className="dishtile"
      onClick={() => void qlog.log(f)}
      disabled={qlog.pending !== null}
      aria-busy={qlog.pending === f.key}
      aria-label={`Log ${oneTapName(f)}, ${f.last_amount_label}, to ${p.meal}`}
    >
      <PlusGlyph />
      <span className="dishtile__text">
        <span className="dishtile__name">{displayName(f)}</span>
        <span className="dishtile__line">
          {placeOf(f) && <span className="dishtile__place">{placeOf(f)}</span>}
          <span className="dishtile__amt tnum">{f.last_amount_label}</span>
        </span>
      </span>
    </button>
  );
  /* A restaurant dish already usual at this meal is offered there, not here
     as well — by name and place too, since two pastes of one dish are two
     foods. Only against restaurant rows: a pack or a USDA food that shares a
     dish's name is a different thing. Room is asked for beyond the four
     shown, so the tiles do not come up short after it. */
  const dishKey = (f: FrequentFood) =>
    `${displayName(f)}\u0001${placeOf(f) ?? ""}`.toLowerCase().replace(/\s+/g, " ");
  const usualKeys = new Set(quick.filter((q) => q.restaurant).map(dishKey));
  const fromRestaurants = dishes.filter((d) =>
    !quick.some((q) => q.key === d.key) && !usualKeys.has(dishKey(d))).slice(0, 4);

  /** A row of the list: what leads it, what it is, and what is on its right. */
  const row = (key: string, i: number | null, lead: React.ReactNode, title: string,
    sub: React.ReactNode, right: React.ReactNode, open: () => void, had?: FrequentFood) => {
    const id = i !== null ? `food-hit-${i}` : undefined;
    const hover = i === null ? undefined : () => { setKeyboardNav(false); setActiveHit(i); };
    const main = (
      <>
        {lead}
        <span className="row__main">
          <span className="row__title">{title}</span>
          {sub && <span className="row__sub">{sub}</span>}
        </span>
      </>
    );
    // Had before: the row still opens the amount step, and the plus at its
    // end puts it in the tray at the amount it was last had at, printed under
    // its name. Chosen by the user from rendered options (December 2026).
    if (had) {
      const on = tray.some((x) => x.food.key === had.key);
      return (
        <div key={key} className="tile food__row food__row--tick" data-on={on} data-active={i !== null && i === activeHit}
          onMouseMove={hover}>
          <button className="food__open" id={id} onClick={open}>
            {lead}
            <span className="row__main">
              <span className="row__title">{title}</span>
              <span className="row__sub">{sub}{sub ? ", " : ""}<span className="tnum">{had.last_amount_label}</span> last time</span>
            </span>
          </button>
          <button className="food__tick" aria-pressed={on} disabled={qlog.pending !== null} onClick={() => tick(had)}
            aria-label={`${on ? "Unpick" : "Pick"} ${title}, ${had.last_amount_label}`}>
            <span className="food__plus" aria-hidden>{on ? "✓" : <PlusGlyph />}</span>
          </button>
        </div>
      );
    }
    return (
      <button key={key} className="tile food__row" data-active={i !== null && i === activeHit}
        id={id} onMouseMove={hover} onClick={open}>
        {main}
        {right}
      </button>
    );
  };
  const potLead = <span className="lead lead--cook" aria-hidden><Glyph name="pot" size={20} /></span>;
  const recipeLead = <span className="lead lead--bought" aria-hidden><Glyph name="book" size={20} /></span>;
  const doseLead = <span className="lead lead--dose" aria-hidden><Glyph name="tablet" size={20} /></span>;
  const chev = <span className="food__chev" aria-hidden><Chevron /></span>;

  // A result that represents several forms opens the original family picker.
  const referenceRow = (h: FoodHit, i: number) => {
    const fam = familyOf(h);
    return row(`r-${h.fdc_id}`, yoursCount + typicalHits.length + i,
      <span className={`lead lead--ref${fam ? " lead--stack" : ""}`} aria-hidden>
        {initials(displayName(h))}
      </span>,
      displayName(h), h.note ?? (fam ? formsLine(fam.forms) : null), chev, () => void pick(h),
      hadBefore.get(`food:${h.fdc_id}`));
  };

  /* ── how much ─────────────────────────────────────────────────────────
     One panel for whatever is picked: by weight in the scale's window, or,
     for a supplement, by count. What differs between the kinds is only what
     leads it, what it starts on and what is said at its foot. */
  const recalledNote = recalled ? "From the last time you logged this — change it if today was different." : null;
  const errorInSheet = android && !wide && amountSheet.open && anyPicked;
  /*
    Where it came from, when what is picked already says: a pack with a barcode
    was bought, a recipe or a pot was made here. The backend holds the same
    rule (`store::implied_origin`); this only stops the question being asked.
  */
  const implied: Origin | null = pickedCook || pickedRecipe || homeEstimate ? "home"
    : pickedCustom?.food.barcode?.trim() ? "packaged" : null;
  /* A snack is not asked where it came from, so nothing recalled for it is
     sent either. */
  const sent = p.meal === "snack" ? { origin: null, cuisine: null }
    : { origin: implied ?? origin, cuisine: (implied ?? origin) === "packaged" ? null : cuisine };

  const weigh = (lead: React.ReactNode, name: string, sub: React.ReactNode, servings: Serving[],
    onCommit: () => void, foot: React.ReactNode, note: string | null = recalledNote,
    unit: ServingUnit = "g", piece?: { noun: string; each: number }, forms: FoodFamily | null = null,
    countOnly = false) => {
    const pack = piece !== undefined;
    // A pack's own piece, with the handful beside it where it can have one.
    const packPieces = piece && countable.length > 0 && !countOnly ? [piece, ...countable] : undefined;
    const hand = pack && !byPack;
    piece = (hand ? each : null) ?? piece ?? each ?? undefined;
    const kept = (!pack || hand) && measure && measure.food !== ANY_FOOD && measure !== guess;
    return {
    title: <AmountTitle lead={lead} name={name} sub={sub} />,
    body: (
      /* Keyed by the pick, so a change of form, or a food's forms arriving
         after it, is the same panel with another row under it: the tags and
         bowls left open stay open. Anything else picked is a new panel. */
      <Amount key={`pick:${pickSerial}`}
        lead={lead} name={name} sub={sub} head={wide}
        forms={forms?.forms} form={picked?.fdc_id} onForm={(f) => void switchForm(f)}
        onClose={wide ? clearPicks : undefined}
        readout={readout} setReadout={setReadout}
        ticked={unit === "ml" || (piece && counting) ? NO_VESSELS : ticked} setTicked={setTicked}
        servings={(!pack || hand) && piece && counting ? [] : servings} unit={unit} per100={pickedPer100}
        piece={piece} counting={counting} onCounting={countOnly ? undefined : countIn}
        pieces={pack ? packPieces : countable} onPiece={setBy}
        onNameLadles={!pack && measure?.food === ANY_FOOD ? (noun, n) => void nameLadles(noun, n) : undefined}
        measureNouns={ownKey ? [...(measureKey ? measureNouns(typical?.piece_noun ?? null) : []), ...(guess || own.some((m) => m.noun === HANDFUL) ? [HANDFUL] : [])] : undefined}
        onRemember={(noun, g) => void remember(noun, g)}
        onForget={kept ? () => void forget() : undefined}
        vessels={vessels} onManageVessels={p.onManageVessels}
        meal={p.meal} saving={saving} onCommit={onCommit} error={errorInSheet ? error : null}
        origin={origin} cuisine={cuisine} implied={implied}
        onTags={(o, c) => { setOrigin(o); setCuisine(c); setRecalled(false); }}
        recalledNote={note} foot={foot} keypad={keys} autoFocus={wide && !keys} />
    ),
  }; };
  let panel: { title: React.ReactNode; body: React.ReactNode } | null = null;
  if (pickedCook) {
    const c = pickedCook;
    panel = weigh(potLead, c.name, `${potWhen(c)}, ${potLeft(c)}`,
      // Everything left, for the last helping: the one amount this can offer
      // without inventing one — the pot's own measurement less what is logged.
      c.remaining_g > 0
        ? [{ label: `All that's left · ${Math.round(c.remaining_g)} g`, amount: Math.round(c.remaining_g) }]
        : [],
      commitCook,
      <>
        {c.weighed_yield_g === null && (
          <p className="amount__note">
            Not weighed after cooking, so a helping is valued by what the recipe says the dish
            comes out at.
          </p>
        )}
        <ThinPot cook={c} ladle={measures.find((m) => m.food === ANY_FOOD) ?? null}
          onChange={(next) => { setPickedCook(next); loadCooks(); }} onError={setError}
          actions={[
            { label: "Adjust", glyph: "pencil", onClick: () => p.onEditCook(c.id) },
            { label: "Finished", glyph: "tick", onClick: () => void closePot(c) },
          ]} />
      </>,
      recalled ? "From the last time you ate from this pot — change it if this helping was different." : null);
  } else if (pickedRecipe) {
    const r = pickedRecipe;
    // Only the portions the user named: a derived "1 serving" was a weight
    // nobody had measured dressed up as one they had.
    panel = weigh(recipeLead, r.name, `Your recipe, ${Math.round(r.yield_g).toLocaleString()} g as written`,
      r.serving_options.map((so) => ({ label: `${so.label} · ${Math.round(so.grams)} g`, amount: Math.round(so.grams) })),
      commitRecipe,
      <p className="amount__note">
        Valued as the recipe is written. A pot cooked from it and weighed is valued as it came out.
      </p>);
  } else if (pickedCustom) {
    const { food, nutrients, base_description, from_label, from_base, unknown } = pickedCustom;
    const came = pickedCustom.came ?? (homeEstimate ? "from an estimate" : "off the pack");
    const name = foodLabel(food);
    // A restaurant dish is counted by the portion and nothing else: its
    // serving weight is an estimate, or a stand-in 100 g, and weighing
    // against either would log some multiple of a guess.
    const dish = isRestaurantDish(food);
    // The pack's own serving, in the pack's own words: what every figure it
    // printed is per. A can's is the volume it holds, and it is measured in ml.
    const unit: ServingUnit = food.serving_ml != null ? "ml" : "g";
    const size = round(food.serving_ml ?? food.serving_g);
    const worded = food.serving_label ?? "1 serving";
    // Said once, as a portion of so many grams is: a pack that words its
    // serving "1 can (330 ml)" has already given the amount the chip is for.
    const said = worded.replace(/\s+/g, "").toLowerCase().includes(`${size}${unit}`);
    // A pack that counts its serving can be counted by the piece, each one its
    // share of the serving; its chip is then the serving's count.
    const piece = food.serving_pieces != null && food.piece_noun
      ? { noun: food.piece_noun, each: (food.serving_ml ?? food.serving_g) / food.serving_pieces }
      : undefined;
    const byPiece = piece !== undefined && counting && byPack && food.serving_pieces != null;
    panel = weigh(homeEstimate ? potLead : dish
      ? <span className="lead lead--bought" aria-hidden><Glyph name="bag" size={20} /></span>
      : <span className="lead lead--own" aria-hidden>{initials(name)}</span>,
    name, homeEstimate ? "Home estimate" : dish ? "Restaurant dish" : "Your food",
      homeEstimate ? [] : [byPiece
        ? { label: food.serving_label ?? pieceText(food.serving_pieces ?? 0, piece.noun), amount: food.serving_pieces ?? 0 }
        : { label: said ? worded : `${worded} · ${size} ${unit}`, amount: size }],
      commitCustom,
      <>
        <p className="amount__note">
          {from_label} of {nutrients.length} values came {came}
          {base_description ? `, ${from_base} are from “${base_description}”,` : ""} and {unknown} are
          unmeasured.
        </p>
        {/* Not for a restaurant dish: it is only ever a portion, and figures
            per 100 g of an estimated (or stand-in) weight would mean nothing.
            Its values are on the entry once it is logged. */}
        {!dish && (
          <button className="link" onClick={() => setShowPanel((s) => !s)} aria-expanded={showPanel}>
            {showPanel ? "Hide the values" : `All ${nutrients.length} values, per 100 ${unit}`}
          </button>
        )}
        {!dish && showPanel && (
          <div className="rows amount__panel">
            {nutrients.map((n) => <PanelRow key={n.id} n={n} base={base_description} came={came} />)}
          </div>
        )}
      </>, recalledNote, unit, piece, null, dish);
  } else if (picked && typical) {
    // A dish written down as one typical home batch: counted by the piece
    // where people count it, its figures from the lines in the (i).
    const t = typical;
    const fats = fatLines(t);
    panel = weigh(<span className="lead lead--ref" aria-hidden>{initials(t.name)}</span>,
      t.name, "Typical recipe",
      counting ? [] : picked.portions.map((pt) => ({ label: portionLabel(pt), amount: round(pt.gram_weight) })),
      commit,
      <>
      {fats.length > 0 && (
        <div className="chips" role="group" aria-label={fatWord(t)}>
          <span className="amount__note">{fatWord(t)}</span>
          {OIL_LEVELS.map(([f, label]) => (
            <button type="button" key={f} className="chip" aria-pressed={oil === f} disabled={saving} onClick={() => setOil(f)}>
              {label}
            </button>
          ))}
          <Info title={`How much ${fatWord(t).toLowerCase()}`}>
            <p>
              The recipe is written with {Math.round(fats.reduce((n, l) => n + l.raw_g, 0))} g
              of {fatWord(t).toLowerCase()} in a batch. Less is half of that and more is half as
              much again; none leaves it out, for a dish steamed, baked or air-fried instead.
            </p>
            <p>
              The figures above include your choice. It changes only this helping and keeps the
              same cooked weight. The log marks an adjustment as corrected.
            </p>
          </Info>
        </div>
      )}
      {oil !== 1 && <p className="amount__note">This change applies once. Repeats use the recipe as written.</p>}
      <div className="amount__note amount__typical">
        <span>Valued from a typical home recipe</span>
        <Info title={`What ${t.name} assumes`}>
          <p>{t.note}</p>
          <ul className="typical__lines">
            {t.lines.map((l, i) => (
              <li key={i}>
                {Math.round(l.raw_g).toLocaleString()} g {l.ingredient.toLowerCase()}
                {l.role === "no data" ? ", no data, counted as unmeasured" : l.note ? `, ${l.note}` : ""}
              </li>
            ))}
          </ul>
          <p>
            The batch comes out at {Math.round(t.cooked_g).toLocaleString()} g.{" "}
            {t.source === "no source" ? "An everyday home version, not from a published recipe."
              : `Proportions from ${t.source.replace("INDB", "INDB recipe")}.`}
          </p>
          <p>
            Each ingredient counts at its USDA values, the way a portion of your own recipe does. Your
            own recipe, or a pot you weighed, is closer to what you ate.
          </p>
        </Info>
      </div>
      </>,
      recalledNote);
  } else if (picked) {
    // A food in several forms is titled by the name they share, with its
    // forms as chips under it; its full USDA name, the one the day will
    // carry, is said once at the foot. A food in one form is titled by that,
    // and so is a form whose family is named by one form's description: the
    // title then follows the form chosen, and says all the foot would.
    const form = family?.forms.find((f) => f.fdc_id === picked.fdc_id);
    const forms = family !== null && form !== undefined ? family : null;
    const name = forms !== null && form !== undefined ? familyTitle(forms, form) : picked.description;
    panel = weigh(<span className="lead lead--ref" aria-hidden>{initials(name)}</span>,
      name, "From the USDA",
      picked.portions.slice(0, 8).map((pt) => ({ label: portionLabel(pt), amount: round(pt.gram_weight) })),
      commit,
      forms !== null || unmeasured > 0 ? (
        <>
          {forms !== null && name !== picked.description && (
            <p className="amount__note">Added as “{picked.description}”</p>
          )}
          {unmeasured > 0 && (
            <p className="amount__note">
              {unmeasured} of {picked.nutrients.length} nutrients have no measured value for this food,
              and count as unmeasured rather than as zero.
            </p>
          )}
        </>
      ) : null,
      recalledNote, "g", undefined, forms);
  } else if (pickedSupplement) {
    const s = pickedSupplement;
    const title = <AmountTitle lead={doseLead} name={supplementLabel(s)} sub="Your supplement" />;
    panel = {
      title,
      body: (
        <Dose units={doseUnits} onUnits={setDoseUnits} noun={s.unit_noun} perUnits={s.serving_units}
          meal={p.meal} saving={saving} onCommit={commitSupplement} error={errorInSheet ? error : null}
          head={wide ? (
            <header className="amount__bar">
              {title}
              <button type="button" className="sheet__close" aria-label="Close" onClick={clearPicks}>×</button>
            </header>
          ) : undefined} />
      ),
    };
  }

  /*
    An activity, or water to weigh: chosen before arriving — in the + sheet, on
    Today, in the water sheet — so each is a screen of its own, named for what
    it is. The row of tabs used to stay on top of both, offering food, water
    and activity again to someone who had just picked one of them. It is
    food's alone now: where the food comes from.
  */
  const chosen = tab === "activity" ? "Activity" : tab === "water" ? "Weigh a bottle" : null;

  return (
    <div className="screen">
      {chosen === "Activity" ? (
        /* Over the column it names: the activity pane keeps to a reading
           measure in the middle of a wide window. */
        <div className="activity__head"><ScreenHead title={chosen} /></div>
      ) : chosen ? (
        <ScreenHead title={chosen} />
      ) : (
        /* The meal is the title: which sitting this goes into is the one thing
           to know before anything is logged, and changing it is a tap on it. */
        <header className="head fhead">
          <button className="fhead__meal" onClick={mealSheet.show} aria-haspopup="dialog"
            aria-label={`Logging into ${p.meal}. Change the meal`}>
            <span className="head__title">{mealName(p.meal)}</span>
            <span className="fhead__chev" aria-hidden><Chevron down /></span>
          </button>
          <p className="fhead__day">{dayLine(p.date)}</p>
        </header>
      )}

      {error && !errorInSheet && <p className="alert" role="alert">{error}</p>}

      {tab === "activity" ? (
        /* Its own screen in its own file, drawn here so every way into it — the
           + sheet, Today, a home-screen widget — keeps the address it has always
           had (`foods?pick=activity`). */
        <ActivityPane date={p.date} sessionId={activityId} likeLast={likeLast} onDone={p.onLogged} />
      ) : tab === "water" ? (
        pickedBottle ? (
          <section className="card">
            <div className="card__head">
              <h2 className="picked__title">{pickedBottle.name}</h2>
              <button className="link card__note"
                onClick={() => { setPickedBottle(null); setCurrentG(""); setError(null); }}>change</button>
            </div>
            <p className="rangenote">
              Registered full at {Math.round(pickedBottle.full_g)} g
              {pickedBottle.empty_g !== null ? ` (${Math.round(pickedBottle.empty_g)} g empty)` : ""}.
              {" "}What it reads now, subtracted from that, is what gets logged as water.
            </p>

            {/* No meal picker, and this is the one tab that has none.
                A bottle is refilled and drunk from across a whole day, so
                there is no sitting it was part of — asking which one would
                collect an answer the clock had guessed and store it as the
                user's. The backend refuses a meal for water outright.

                Weighed, like food, never counted — no dose field and no
                vessels: the bottle's own registered full weight is the only
                tare this needs. */}
            <div className="group__name" style={{ marginTop: "var(--s5)" }}>
              What it reads now
            </div>
            <div className="dose">
              <input
                className="field tnum dose__n"
                inputMode="decimal"
                value={currentG}
                onChange={(e) => { setCurrentG(e.target.value); setError(null); }}
                onKeyDown={(e) => e.key === "Enter" && commitWater()}
                aria-label="What the bottle reads now, in grams"
              />
              <span className="dose__unit">g</span>
              {currentG.trim() !== "" &&
                Number.isFinite(Number(currentG)) &&
                Number(currentG) >= (pickedBottle.empty_g ?? 0) &&
                Number(currentG) < pickedBottle.full_g && (
                  <span className="dose__note">
                    {/*
                      The scale gives grams and the bottle turns them into the
                      volume its label puts them in. Grams go in because that
                      is what a scale says; litres come out because that is
                      what a person drank.
                    */}
                    ≈{" "}
                    {describeVolume(
                      volumeOfDrink(pickedBottle, pickedBottle.full_g - Number(currentG)),
                    )}{" "}
                    of water
                  </span>
                )}
            </div>
            {pickedBottle.empty_g !== null &&
              currentG.trim() !== "" &&
              Number.isFinite(Number(currentG)) &&
              Number(currentG) < pickedBottle.empty_g && (
                <p className="alert" role="alert">
                  {pickedBottle.name} weighs {Math.round(pickedBottle.empty_g)} g empty — enter at least{" "}
                  {Math.round(pickedBottle.empty_g)} g.
                </p>
              )}

            {/* "Add to the day", not "Add to breakfast": there is no sitting
                to add it to. */}
            <div className="commit">
              <button className="btn" style={{ marginLeft: "auto" }} onClick={commitWater}
                disabled={saving}>
                {saving ? "Adding…" : "Add to the day"}
              </button>
            </div>
          </section>
        ) : bottles.length === 0 ? (
          <div className="empty">
            <h3>No bottles yet</h3>
            <p>
              Weigh a full bottle once, then weigh it again to log what you drank.
              To enter millilitres directly, go back to Water and use Glass.
            </p>
            <button className="btn" onClick={p.onManageBottles}>Add a bottle</button>
          </div>
        ) : (
          <section className="card">
            <div className="rows">
              {bottles.map((b) => (
                <button className="row" key={b.id} style={{ gridTemplateColumns: "1fr auto" }}
                  onClick={() => {
                    setPickedBottle(b);
                    setCurrentG(b.empty_g !== null && b.empty_g > 0 ? String(b.empty_g) : "0");
                    setError(null);
                  }}>
                  <span className="row__main">
                    <span className="row__title">{b.name}</span>
                    <span className="row__sub">full at {Math.round(b.full_g)} g</span>
                  </span>
                  <span className="row__chev">›</span>
                </button>
              ))}
            </div>
            <div className="card__foot">
              <button className="link" onClick={p.onManageBottles}>Manage your bottles</button>
            </div>
          </section>
        )
      ) : (
        /* The list and the card for what is picked: side by side above 1080px
           and one at a time below it — see `.workbench` in styles.css. */
        <div className="workbench food" data-picked={wide && anyPicked}>
          <div className="workbench__list food__list">
            <div ref={bodyRef} className={`food__body${typed ? " is-results" : ""}`}>
              {!typed ? (
                <>
                  {/* What is already cooked comes first: the food in the
                      kitchen is the likeliest thing being eaten. */}
                  {cooks.length > 0 && (
                    <section className="food__sec" aria-label="On the stove">
                      <h2 className="food__h">On the stove</h2>
                      <div className="tiles">
                        {cooks.map((c) => row(`pot-${c.id}`, null, potLead, c.name, potWhen(c),
                          <span className="food__left tnum">{potLeft(c)}</span>, () => void openCook(c)))}
                      </div>
                    </section>
                  )}

                  {/* One tap each, at last time's amount, into this meal, with
                      Undo — the same entry the long way round would write (see
                      QuickLog.tsx). Its amount is changed from the entry. */}
                  {quick.length > 0 && (
                    <section className="food__sec" aria-label={`Usually at ${p.meal}`}>
                      <h2 className="food__h">Usually at {p.meal}</h2>
                      <div className="usual__chips">{quick.map(oneTap)}</div>
                    </section>
                  )}

                  {/* A restaurant dish had before, again in one tap, from its
                      first order on: the usual list waits for a habit. One
                      already in that list is not offered twice. */}
                  {savedEstimates.length > 0 && (
                    <section className="food__sec" aria-label="Saved AI dishes">
                      <h2 className="food__h">Saved AI dishes</h2>
                      <div className="tiles">
                        {savedEstimates.map((f) => row(`est-${f.custom_food_id ?? f.key}`, null,
                          <span className="lead lead--own" aria-hidden><Glyph name="pot" size={20} /></span>,
                          displayName(f),
                          f.brand ? `${f.brand} · last ${f.last_amount_label}` : `Saved per 100 g · last ${f.last_amount_label}`,
                          chev, () => void openSavedEstimate(f), f))}
                      </div>
                    </section>
                  )}

                  {fromRestaurants.length > 0 && (
                    <section className="food__sec" aria-label="From restaurants">
                      <h2 className="food__h">From restaurants</h2>
                      <div className="dishtiles">{fromRestaurants.map(dishTile)}</div>
                    </section>
                  )}

                  {(recipes.length > 0 || supplements.length > 0) && (
                    <section className="food__sec" aria-label="Also yours">
                      <h2 className="food__h">Also yours</h2>
                      <div className="tiles">
                        {recipes.map((r) => row(`rec-${r.id}`, null, recipeLead, r.name, "Your recipe",
                          chev, () => void openRecipe(r)))}
                        {supplements.map((x) => row(`sup-${x.id}`, null, doseLead, supplementLabel(x),
                          doseText(x), chev, () => openSupplement(x)))}
                      </div>
                    </section>
                  )}

                  {cooks.length === 0 && quick.length === 0 && savedEstimates.length === 0
                    && fromRestaurants.length === 0 && recipes.length === 0 && supplements.length === 0 && (
                    <div className="empty">
                      <h3>What did you eat?</h3>
                      <p>
                        Type what you had. Indian names work: <em>urad dal</em>, <em>besan</em>,{" "}
                        <em>rava</em>.
                      </p>
                    </div>
                  )}
                </>
              ) : (awaiting || busy) && hits.length === 0 && yoursCount === 0 ? (
                <div className="card">
                  {[0, 1, 2, 3, 4].map((i) => (
                    <div className="skel skel--row" key={i} style={{ width: `${92 - i * 9}%` }} />
                  ))}
                </div>
              ) : choices.length === 0 ? (
                /*
                  Two different dead ends, and they need different words.

                  After a SCAN, the honest thing to say is the thing the app has
                  never said out loud: the digits were read on this phone and
                  looked up nowhere, because there is no product database here and
                  nothing left the device.
                */
                <div className="empty">
                  {scanCode !== null && query.trim() === scanCode ? (
                    <>
                      <h3>No food of yours has that barcode</h3>
                      <p>
                        Read on this phone and looked up nowhere. Add it once with Packaged food
                        and this barcode finds it after that.
                      </p>
                      <button className="btn" onClick={() => p.onCreateCustomFood(scanCode)}
                        title={ADD_PACKAGED}>
                        <CameraGlyph /> Packaged food
                      </button>
                    </>
                  ) : (
                    <>
                      <h3>No matches for “{query.trim()}”</h3>
                      <p>Try a simpler word.</p>
                      {/* Keep the same options available after a search without hits. */}
                      <div className="empty__acts">
                        <button className="btn" onClick={homeSheet.show} title={ADD_HOME}>
                          <Glyph name="braces" /> Paste JSON
                        </button>
                        <button className="btn btn--quiet" onClick={pasteSheet.show} title={ADD_RESTAURANT}>
                          <Glyph name="bag" /> Restaurant menu
                        </button>
                        <button className="btn btn--quiet" onClick={() => p.onCreateCustomFood()}
                          title={ADD_PACKAGED}>
                          <CameraGlyph /> Packaged food
                        </button>
                        <button className="btn btn--quiet" onClick={p.onCreateSupplement}
                          title="Add a supplement from its bottle">
                          <Glyph name="tablet" size={20} /> Supplement
                        </button>
                      </div>
                    </>
                  )}
                </div>
              ) : (
                /* Yours, then the reference data, best first in each, in that
                   order in the page. On a phone they stand in reverse above the
                   field, so the best match is the nearest to it
                   (`.food__results`). */
                <div className="food__results" id="food-hits" data-keyboard={keyboardNav}>
                  {yoursCount > 0 && (
                    <section className="food__sec" aria-label="Yours">
                      <h2 className="food__h">Yours</h2>
                      <div className="tiles">
                        {potHits.map((c, i) => row(`pot-${c.id}`, i, potLead, c.name,
                          `${potWhen(c)}, ${potLeft(c)}`, chev, () => void openCook(c)))}
                        {recipeHits.map((r, i) => row(`rec-${r.id}`, potHits.length + i, recipeLead, r.name,
                          "Your recipe", chev, () => void openRecipe(r)))}
                        {suppHits.map((x, i) => row(`sup-${x.id}`, potHits.length + recipeHits.length + i,
                          doseLead, supplementLabel(x), doseText(x), chev, () => openSupplement(x)))}
                        {ownHits.map((h, i) => row(`c-${h.custom_food_id}`,
                          potHits.length + recipeHits.length + suppHits.length + i,
                          h.data_type === "restaurant_dish"
                            ? <span className="lead lead--bought" aria-hidden><Glyph name="bag" size={20} /></span>
                            : <span className="lead lead--own" aria-hidden>{initials(h.description)}</span>,
                          h.description, h.note ?? h.brand, chev, () => void pick(h),
                          hadBefore.get(`custom:${h.custom_food_id}`)))}
                      </div>
                    </section>
                  )}
                  {typicalHits.length > 0 && (
                    <section className="food__sec" aria-label="Typical recipes">
                      <h2 className="food__h">Typical recipes</h2>
                      <div className="tiles">
                        {typicalHits.map((h, i) => row(`t-${h.fdc_id}`, yoursCount + i,
                          <span className="lead lead--ref" aria-hidden>{initials(h.description)}</span>,
                          h.description, h.note, chev, () => void pick(h)))}
                      </div>
                    </section>
                  )}
                  {best && (
                    <section className="food__sec food__best" aria-label="Best USDA match">
                      <h2 className="food__h">Best match <span>USDA</span></h2>
                      <div className="tiles">{referenceRow(best, 0)}</div>
                    </section>
                  )}
                  {refHits.length > 0 && (
                    <section className="food__sec" aria-label={best ? "More USDA results" : "From the USDA"}>
                      <h2 className="food__h">{best ? "More USDA results" : "From the USDA"}</h2>
                      <div className="tiles">
                        {refHits.map((h, i) => best && i === 0 ? null : referenceRow(h, i))}
                      </div>
                    </section>
                  )}
                  {/* The dock's ways of adding stand aside while results
                      show, so the foot of the list carries them. */}
                  <p className="food__foot">
                    {!android && "Not what you had? "}
                    <button className="link" onClick={homeSheet.show} title={ADD_HOME}>Paste JSON</button>
                    {!android && " · "}
                    <button className="link" onClick={() => p.onCreateCustomFood()}
                      title={ADD_PACKAGED}>Packaged food</button>
                    {!android && " · "}
                    <button className="link" onClick={pasteSheet.show}
                      title={ADD_RESTAURANT}>Restaurant menu</button>
                  </p>
                </div>
              )}
            </div>

            {/* The field where the thumb is. Pinned to the foot of a phone's
                screen, and so above the keyboard when it is up; at the top of
                the list on a wider window, where the keyboard is a real one.

                The field holds only what finds a food: the words, and the
                barcode, which is a search by the digits on a pack. What adds
                a food that is not here yet sits above it as two named
                buttons, and steps aside once there are results, whose foot
                then offers the same two. */}
            <div ref={dockRef} className="food__dock">
              {scanNote !== null && (
                <p className="food__scan">
                  {scanNote}{" "}
                  <button className="link" onClick={startBarcode}>Try again</button>
                </p>
              )}
              {tray.length > 0 && (
                <section className="food__tray" aria-label="Selected foods">
                  <div className="food__trayitems">
                    {tray.map(({ food, digits }, i) => {
                      const name = oneTapName(food);
                      const unit = trayUnit(food);
                      return (
                        <div key={food.key} className="food__trayrow">
                          <span>{name}</span>
                          <input className="field tnum" type="text" inputMode="decimal" value={digits}
                            aria-label={`Amount of ${name} in ${unit}`} aria-invalid={portions[i] === null}
                            disabled={qlog.pending !== null} onFocus={(ev) => ev.target.select()}
                            onChange={(ev) => {
                              const next = ev.target.value;
                              setTray((items) => items.map((x) => x.food.key === food.key ? { ...x, digits: next } : x));
                            }} />
                          <span>{unit}</span>
                          <button className="food__unpick" aria-label={`Remove ${name} from selection`}
                            disabled={qlog.pending !== null} onClick={() => tick(food)}>
                            <Glyph name="close" size={18} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                  {invalidAmount && <p role="alert" className="alert">Enter a number greater than zero for each amount.</p>}
                  {qlog.error && <p className="alert" role="alert">{qlog.error}</p>}
                  <div className="food__trayactions">
                    <button className="link" disabled={qlog.pending !== null} onClick={() => setTray([])}>Clear</button>
                    <button className="btn" disabled={qlog.pending !== null || invalidAmount} onClick={addTray}>
                      Add {tray.length} to {p.meal}
                    </button>
                  </div>
                </section>
              )}
              {!typed && (
                <div className="food__adds">
                  <button className="food__add" onClick={homeSheet.show} title={ADD_HOME}>
                    <Glyph name="braces" /> Paste JSON
                  </button>
                  <button className="food__add" onClick={() => p.onCreateCustomFood()}
                    title={ADD_PACKAGED}>
                    <CameraGlyph /> Packaged food
                  </button>
                  <button className="food__add" onClick={pasteSheet.show} title={ADD_RESTAURANT}>
                    <Glyph name="bag" /> Restaurant menu
                  </button>
                </div>
              )}
              <div className="food__field">
                <svg className="food__glass" width="20" height="20" viewBox="0 0 24 24" fill="none"
                  stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden>
                  <circle cx="11" cy="11" r="6.5" />
                  <path d="M16 16l4.5 4.5" />
                </svg>
                <input
                  ref={searchRef}
                  className="food__input"
                  placeholder="Search foods"
                  value={query}
                  onChange={(e) => { setQuery(e.target.value); setScanCode(null); }}
                  onKeyDown={onSearchKey}
                  /* A keyboard sprung on arrival would cover what is to hand,
                     which is the point of the screen on a phone. */
                  autoFocus={!android}
                  enterKeyHint="search"
                  aria-label="Search foods"
                  role="combobox"
                  aria-expanded={choices.length > 0}
                  aria-controls="food-hits"
                  aria-activedescendant={keyboardNav && choices[activeHit] ? `food-hit-${activeHit}` : undefined}
                />
                {query !== "" && (
                  <button className="food__icon" aria-label="Clear the search" title="Clear the search"
                    onClick={() => { setQuery(""); setScanCode(null); searchRef.current?.focus(); }}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                      strokeWidth="2" strokeLinecap="round" aria-hidden>
                      <path d="M7 7l10 10M17 7L7 17" />
                    </svg>
                  </button>
                )}
                {/* Always offered, camera or not — see `startBarcode`. */}
                <button className="food__icon" onClick={startBarcode} ref={barBtn} disabled={scanBusy}
                  aria-label={scanBusy ? "Reading the barcode" : "Find it by its barcode"}
                  title="Find it by its barcode">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                    strokeWidth="1.9" strokeLinecap="round" aria-hidden>
                    <path d="M3.5 7.5V5.6A1.6 1.6 0 0 1 5.1 4H7" />
                    <path d="M17 4h1.9A1.6 1.6 0 0 1 20.5 5.6v1.9" />
                    <path d="M20.5 16.5v1.9a1.6 1.6 0 0 1-1.6 1.6H17" />
                    <path d="M7 20H5.1a1.6 1.6 0 0 1-1.6-1.6v-1.9" />
                    <path d="M7.5 8.5v7M10.5 8.5v7M13.5 8.5v7M16.5 8.5v7" />
                  </svg>
                </button>
              </div>
              {/* The way in with no lens: a photo of the pack already on the
                  phone. Rendered always, because it is also what
                  `startBarcode` falls back to when the permission is refused. */}
              <input
                ref={barFile}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) void readBarcodeFile(f);
                }}
              />
            </div>
          </div>

          <div className="workbench__detail">
            {wide && (panel ? <section className="card amount-card">{panel.body}</section> : (
              /* A blank half-window reads as a rendering fault; this says
                 what the pane is for. */
              <div className="rest">
                <h3>Nothing picked yet</h3>
                <p>Choose something on the left to set how much of it you had.</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Which meal the food goes into. A sheet rather than four chips under
          the title, since it is set by the clock and changed now and then. */}
      <Sheet open={mealSheet.open} onClose={mealSheet.hide} title="Which meal?">
        <div className="tiles mealpick">
          {MEALS.map((m) => (
            <button key={m} className="tile mealpick__row" aria-pressed={m === p.meal}
              onClick={() => { p.onMealChange(m); mealSheet.hide(); }}>
              <span className="lead lead--ref" aria-hidden><Glyph name={m} size={20} /></span>
              <span className="row__title">{mealName(m)}</span>
              {m === p.meal && (
                <svg className="mealpick__tick" width="20" height="20" viewBox="0 0 24 24" fill="none"
                  stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M5 12.5l4.5 4.5L19 7.5" />
                </svg>
              )}
            </button>
          ))}
        </div>
      </Sheet>

      <Sheet open={pasteSheet.open} onClose={pasteSheet.hide} title="Restaurant food">
        <MenuPicker date={p.date} meal={p.meal} onLogged={p.onLogged} />
      </Sheet>

      <HomeDish open={p.active && homeSheet.open} onClose={homeSheet.hide}
        date={p.date} meal={p.meal} search={query.trim()} vessels={vessels}
        ladles={measures.filter((m) => m.food === ANY_FOOD)}
        onManageVessels={p.onManageVessels}
        onLogged={(id, name, grams, closeSheet = true) => {
          if (closeSheet) p.onLogged();
          else {
            changedRef.current();
            loadQuick();
          }
          announce({
            message: `${name}, ${grams.toLocaleString()} g added to ${p.meal} & saved per 100 g`,
            undo: async () => { await deleteLogEntry(id); changedRef.current(); loadQuick(); },
          });
        }} />

      {/* How much, over the list, wherever the panel does not fit beside it. */}
      {!wide && (
        <Sheet open={amountSheet.open && panel !== null} onClose={amountSheet.hide}
          title={panel?.title ?? null} className="amount-sheet"
          /* With a keyboard, the window takes it: the grams are typed there. */
          initialFocus={keys ? undefined
            : () => document.querySelector<HTMLElement>(".amount-sheet .readout__input")}>
          {panel?.body}
        </Sheet>
      )}

      {/* The lens. Open only while the hash says so, so the Android back
          gesture closes it rather than navigating this screen away underneath
          it — see `useCameraRoute`. */}
      {barCam.open && (
        <CameraCapture
          scanKind="barcode"
          onCapture={(b64) => { barCam.closeCam(); void readBarcode(b64); barBtn.current?.focus(); }}
          onCancel={() => { barCam.closeCam(); barBtn.current?.focus(); }}
          /* A denied permission is not a dead end here: `scan_barcode` reads a
             stored photo exactly as it reads a frame. */
          onPickInstead={() => { barCam.closeCam(); barFile.current?.click(); }}
        />
      )}

      {/* What the green button on a "Had it before" row just wrote is said in
          the app's one bar, with its way back (see UndoBar.tsx); only a log
          that failed is said here. */}
      {tray.length === 0 && qlog.error && <p className="alert" role="alert">{qlog.error}</p>}
    </div>
  );
}

/** A restaurant dish pasted in from an estimate: see `restaurant_dish` in store.rs. */
function isRestaurantDish(f: CustomFood): boolean {
  return !!f.import_only && f.serving_pieces != null;
}

function isHomeEstimate(f: CustomFood): boolean {
  return !!f.import_only && f.serving_pieces == null && f.serving_label === "Home estimate";
}

/** One line of a custom food's panel, per 100 g, with where its value came from. */
function PanelRow({ n, base, came = "off the pack" }: { n: CustomNutrientRow; base: string | null; came?: string }) {
  const said =
    n.provenance === "label"
      ? came
      : n.provenance === "inherited"
        ? base ? `from ${base}` : "from the generic entry"
        : "not measured";

  return (
    <div className="row" style={{ gridTemplateColumns: "1fr auto" }}>
      <span className="row__main">
        <span className="row__title" style={{ color: n.provenance === "unknown" ? "var(--ink-3)" : undefined }}>
          {n.name}
        </span>
        <span className="row__sub">{said}</span>
      </span>
      <span className="num" style={{ color: n.provenance === "unknown" ? "var(--ink-3)" : "var(--ink-2)" }}>
        {valueText(n.value, n.magnitude)}
      </span>
    </div>
  );
}

/**
 * One value as text. A bound reads as a bound and an unknown reads as a dash:
 * the only way a bare 0 appears here is if something actually measured one.
 */
function valueText(v: NutrientValue, unit: string): string {
  switch (v.kind) {
    case "measured":
      return fmtAmount(v.amount, unit);
    case "measured_zero":
    case "assumed_zero":
      return fmtAmount(0, unit);
    case "label_zero":
    case "below_loq":
    case "trace":
      return `< ${fmtAmount(v.upper, unit)}`;
    // A zero with nothing to bound it above — worth less than a bound, and it
    // must not be shown as though it were one.
    case "zero_unknown":
      return "0, unbounded";
    case "absent":
      return "—";
  }
}

/**
 * What a custom food is called in the log. The brand leads unless the name
 * already carries it, so a bar the user named "Hershey's Milk Chocolate" does
 * not become "Hershey's Hershey's Milk Chocolate" in every day it appears in.
 */
function foodLabel(f: CustomFood): string {
  // A restaurant dish's brand is its place, which follows the name.
  if (isRestaurantDish(f)) return dishLabel(f.name, f.brand);
  if (!f.brand) return f.name;
  return f.name.toLowerCase().startsWith(f.brand.toLowerCase()) ? f.name : `${f.brand} ${f.name}`;
}

/**
 * One portion means `gram_weight` grams. The amount and unit are shown together
 * so the label can never name a quantity different from the value it encodes —
 * SR Legacy splits these ("10" + "crackers"), and collapsing them into a
 * per-unit weight would under-count an 11-cracker serving elevenfold.
 */
/**
 * What to put in the weight field when a recipe is picked.
 *
 * The smallest portion the user named, because a named portion is a weight
 * they actually decided on. With none named it falls back to 100 g — an
 * obvious placeholder to correct, rather than a figure derived from a batch
 * size that says nothing about what ends up on a plate.
 */
function defaultPortion(r: Recipe): number {
  const named = r.serving_options.map((so) => so.grams).filter((g) => g > 0);
  return Math.round(named.length > 0 ? Math.min(...named) : 100);
}

/**
 * What a serving chip says.
 *
 * `unit` is whatever the source dataset carries there, and FNDDS carries
 * numeric modifier CODES — so this printed “52000 · 9.8 g”, offering a
 * five-digit database key as though it were a portion somebody might
 * recognise. A code is not a name. Anything with no letter in it is dropped
 * and the chip falls back to the one thing that is always true and always
 * useful: what it weighs.
 */
function portionLabel(pt: Portion): string {
  const name = portionName(pt);
  // A portion of so many grams is said once: "100 g", not "100 g · 100 g".
  return name === null ? `${round(pt.gram_weight)} g` : `${name} · ${round(pt.gram_weight)} g`;
}

/** What a portion is called with its weight left off — "1 cup" — or null for one that is only a weight. */
function portionName(pt: Portion): string | null {
  const named = [pt.description, pt.unit].find(
    (v): v is string => typeof v === "string" && /\p{L}/u.test(v),
  );
  if (named === undefined || /^g(rams?)?$/i.test(named.trim())) return null;
  const qty = pt.amount === 1 ? "" : `${trim(pt.amount)} `;
  return `${qty}${named.trim()}`;
}

/**
 * A reference food's serving chips as a change of form matches them, by name:
 * a cup of one form is the cup of the next, whatever each weighs. One that is
 * only a weight is matched by that weight.
 */
function servingsOf(d: FoodDetail): NamedServing[] {
  return d.portions.slice(0, 8).map((pt) => ({
    name: portionName(pt) ?? `${round(pt.gram_weight)} g`,
    amount: round(pt.gram_weight),
  }));
}

/** What a reference food opens on: its first portion, or 100 g where it has none. */
function startGrams(d: FoodDetail): number {
  return d.portions[0] ? round(d.portions[0].gram_weight) : 100;
}

/** No vessels: what a volume has under it. One array, so a render does not make a new one. */
const NO_VESSELS: string[] = [];
const NO_HITS: FoodHit[] = [];

/** The key a food's figure per 100 g is kept under. */
function valueKey(s: WeighedSource): string {
  if ("fdcId" in s) return `food:${s.fdcId}:${s.oilFactor ?? 1}`;
  if ("customFoodId" in s) return `custom:${s.customFoodId}`;
  if ("recipeId" in s) return `recipe:${s.recipeId}`;
  return `cook:${s.cookId}`;
}

/** A sitting's name as a title: "Dinner". */
function mealName(m: Meal): string {
  return m.charAt(0).toUpperCase() + m.slice(1);
}

/** The day being logged into, as Today writes it under its title. */
function dayLine(iso: string): string {
  const dt = new Date(`${iso}T00:00:00`);
  const thisYear = iso.slice(0, 4) === new Date().toISOString().slice(0, 4);
  return dt.toLocaleDateString(undefined, {
    weekday: "long", day: "numeric", month: "long",
    ...(thisYear ? {} : { year: "numeric" as const }),
  });
}

/** When a pot was cooked: "Cooked today", "Cooked Sun, Sep 27". */
function potWhen(c: Cook): string {
  const d = humanDate(c.cooked_on);
  return `Cooked ${d === "Today" || d === "Yesterday" ? d.toLowerCase() : d}`;
}

/**
 * What a pot has left, roughly: the yield is one measurement of a pot that has
 * been stirred and served since — and for a pot never weighed, the recipe's
 * expectation — so the figure is said as about.
 */
function potLeft(c: Cook): string {
  return c.remaining_g > 0 ? `about ${Math.round(c.remaining_g).toLocaleString()} g left` : "none left";
}

/** A supplement's usual dose: "1 tablet", "2 capsules". */
function doseText(sup: Supplement): string {
  const n = sup.default_units ?? sup.serving_units;
  return `${n} ${sup.unit_noun}${n === 1 ? "" : "s"}`;
}

/** The chevron the list's rows end on, and the title's, pointing down. */
function Chevron({ down = false }: { down?: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden
      style={down ? { transform: "rotate(90deg)" } : undefined}>
      <path d="M10 7l5 5-5 5" />
    </svg>
  );
}

/** What a supplement is called in the log — brand first unless the name has it. */
function supplementLabel(s: Supplement): string {
  if (!s.brand) return s.name;
  return s.name.toLowerCase().startsWith(s.brand.toLowerCase()) ? s.name : `${s.brand} ${s.name}`;
}

/** An error string, given a capital and a full stop so it reads as a sentence. */
function sentence(s: string): string {
  const t = s.replace(/^Error:\s*/, "").trim();
  if (t === "") return "That did not work.";
  return t.charAt(0).toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? "" : ".");
}

const round = (n: number) => Math.round(n * 10) / 10;
const trim = (n: number) => (Number.isInteger(n) ? String(n) : String(round(n)));

/**
 * What a weighed amount out of one bottle comes to in millilitres.
 *
 * Mirrors `trackit_core::water::volume_of`, which is the definition — this is
 * the same arithmetic ahead of the round trip, so the preview and the saved
 * entry cannot disagree. A bottle with no empty weight or no stated volume has
 * no scale factor of its own and falls back to the density of water.
 */
function volumeOfDrink(b: Bottle, grams: number): number {
  if (b.empty_g !== null && b.volume_ml !== null) {
    const capacity = b.full_g - b.empty_g;
    if (capacity > 0) return (grams * b.volume_ml) / capacity;
  }
  return grams / 0.9982;
}

/** A pot is measured as its recipe is, so a bowl of dal is the same bowl next week. */
function cookMeasureKey(c: Cook): string {
  return c.recipe_id ? `recipe:${c.recipe_id}` : `cook:${c.id}`;
}

/** What a measure can be called: the dish's own piece first, then what is on the counter. */
function measureNouns(piece: string | null): string[] {
  return [...new Set([...(piece ? [piece] : []), "bowl", "ladle", "glass", "spoon", "piece"])];
}

/** How much of a typical recipe's oil is logged, against what it is written with. */
const OIL_LEVELS: [number, string][] = [[0, "None"], [0.5, "Less"], [1, "As written"], [1.5, "More"]];

/** The lines of a typical recipe that are cooking fat. */
function fatLines(t: TypicalRecipe): TypicalRecipe["lines"] {
  return t.lines.filter((l) => l.cooking_fat);
}

/** "Oil", "Ghee", "Oil and ghee": the fat as the recipe names it. */
function fatWord(t: TypicalRecipe): string {
  const names = [...new Set(fatLines(t).map((l) => l.ingredient.toLowerCase()))].join(" and ");
  return names.charAt(0).toUpperCase() + names.slice(1);
}
