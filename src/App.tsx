// Before the screens, so that a screen's own rule wins over a shared one of the same weight.
import "./styles.css";
import { useCallback, useEffect, useRef, useState } from "react";
import type { TouchEvent } from "react";
import Today from "./screens/Today";
import Foods from "./screens/Foods";
import Nutrients from "./screens/Nutrients";
import Recipes from "./screens/Recipes";
import CookSheet from "./screens/CookSheet";
import History from "./screens/History";
import You from "./screens/You";
import Vessels from "./screens/Vessels";
import Bottles from "./screens/Bottles";
import Pantry from "./screens/Pantry";
import Kitchen from "./screens/Kitchen";
import Shelves from "./screens/Shelves";
import Fridge from "./screens/Fridge";
import ContainerHistory from "./screens/ContainerHistory";
import ContainerEditor from "./screens/ContainerEditor";
import CustomFoods from "./screens/CustomFoods";
import CustomFoodEditor from "./screens/CustomFoodEditor";
import Supplements from "./screens/Supplements";
import Profile from "./screens/Profile";
import Allergies from "./screens/Allergies";
import Household from "./screens/Household";
import Statistics from "./screens/Statistics";
import Settings from "./screens/Settings";
import SupplementEditor from "./screens/SupplementEditor";
import ImportData from "./screens/ImportData";
import ExportData from "./screens/ExportData";
import Backup from "./screens/Backup";
import Nudges from "./screens/Nudges";
import UnlockLog from "./components/UnlockLog";
import CommandPalette from "./components/CommandPalette";
import type { Command } from "./components/CommandPalette";
import Dock from "./components/Dock";
import { AnnounceProvider } from "./components/UndoBar";
import { MOD, isAndroid, useHotkeys, useMedia } from "./lib/desktop";
import { sayActivityChanged } from "./lib/activity";
import { useSessions } from "./lib/useSessions";
import { announceHashMoved, setSheetNavigator } from "./lib/hashSheet";
import { planBack, planBackFrom, planLaunch, planReset, planTab } from "./lib/nav";
import type { HistoryOp } from "./lib/nav";
import { getDay, humanDate, shiftIso, takeWidgetLanding, todayIso } from "./api";
import type { DayView, Meal } from "./types";
import { parsePick } from "./types";

/** Every destination history treats as a tab (see lib/nav.ts), as ⌘K lists them. */
const TABS = [
  { id: "today", label: "Today" },
  { id: "nutrients", label: "Nutrients" },
  { id: "history", label: "Calendar" },
  { id: "library", label: "Kitchen" },
  { id: "you", label: "You" },
] as const;

/**
 * The four places, in one line that is the title and the way between them.
 * Trends is first because it is home: where the app opens and Back ends.
 */
const PLACES = [
  { id: "statistics", label: "Trends" },
  { id: "today", label: "Today" },
  { id: "library", label: "Kitchen" },
  { id: "you", label: "You" },
] as const;

/**
 * The screens inside each place. On a phone these carry their own head, with
 * the way back, where the place names would be; on a wide window the names
 * stay put in the rail and the place they belong to stays lit.
 */
const PLACE_UNDER: Record<string, readonly string[]> = {
  statistics: ["history"],
  today: ["nutrients", "foods"],
  library: ["kitchen", "shelves", "fridge", "pantry", "container", "container-edit", "recipes",
    "custom-foods", "supplements", "vessels", "bottles"],
  you: ["profile", "allergies", "settings", "household", "backup", "nudges", "import", "export"],
};

/** The calendar is the other view of Trends, not a screen inside it: it keeps the place names. */
const IS_PLACE: readonly string[] = [...PLACES.map((x) => x.id), "history"];

/**
 * Where the dock does not belong on a phone: a task rather than a place. Each
 * carries its own primary action at the foot of the screen, and a second row
 * of keys under it would argue about which is the way out.
 */
const TASKS: readonly string[] = [
  "foods",
  "custom-food",
  "container-edit",
  "supplement",
  "cook",
  "import",
  "export",
];

/**
 * Routable, but deliberately not tabs. Add food is wanted from everywhere, not
 * navigated to, so it is the dock's destination rather than a place;
 * Recipes, the vessel library and the two transcription
 * screens are all reached by browsing Library or mid-task from Foods itself;
 * the importer and the profile screens are reached from You. None of them
 * stand permanently alongside Today and Nutrients.
 */
const ASIDES = [
  "foods",
  "recipes",
  "cook",
  "vessels",
  "bottles",
  "kitchen",
  "shelves",
  "fridge",
  "pantry",
  "container",
  "container-edit",
  "custom-foods",
  "custom-food",
  "supplements",
  "supplement",
  "import",
  "export",
  "profile",
  "allergies",
  "household",
  "statistics",
  "settings",
  "backup",
  "nudges",
] as const;

type Tab = (typeof TABS)[number]["id"] | (typeof ASIDES)[number];

/** What each destination is for, in the command palette's own second column. */
const TAB_HINT: Record<string, string> = {
  statistics: "how the last few weeks have gone",
  today: "what you have eaten today",
  nutrients: "every nutrient, and what was not measured",
  history: "pick a day, or average a period",
  library: "the pantry, the fridge and everything you own",
  you: "profile, targets, import and export",
};

/**
 * Where each aside returns to when Escape closes it and nothing recorded
 * where it was opened from — a reload landing straight on one, say. These
 * mirror the `route.from ?? …` fallbacks each screen already passes.
 */
const ASIDE_HOME: Record<string, Tab> = {
  foods: "today",
  recipes: "library",
  cook: "recipes",
  vessels: "foods",
  bottles: "foods",
  kitchen: "library",
  shelves: "library",
  fridge: "library",
  pantry: "library",
  container: "pantry",
  "container-edit": "pantry",
  "custom-foods": "foods",
  "custom-food": "custom-foods",
  supplements: "foods",
  supplement: "supplements",
  import: "history",
  export: "you",
  profile: "you",
  allergies: "you",
  household: "you",
  statistics: "statistics",
  settings: "you",
  backup: "you",
  nudges: "you",
};

const ROUTES: readonly string[] = [...TABS.map((t) => t.id), ...ASIDES];

/**
 * A screen, plus the two things a screen sometimes needs to know that must not
 * live in memory: which record it is on, and where it came from.
 */
interface Route {
  tab: Tab;
  /** The custom food being edited, or null for a new one. */
  id: string | null;
  /** Where an aside returns to when it closes, when that is not its default. */
  from: Tab | null;
  /**
   * A search to open Add food on, from the command palette.
   *
   * In the hash for the same reason the editor's id is: ⌘K is the fastest way
   * into a search, and a reload or an Android back gesture landing on a blank
   * search field would throw away the one thing the user had typed.
   */
  q: string | null;
  /**
   * A food an Android home-screen widget handed over, as `"<kind>:<id>"` — or
   * the literal `"water"` for the bottle tab.
   *
   * In the hash for the same reason `q` is: a widget tap is the fastest way
   * into logging a staple, and a reload or a back gesture landing on a blank
   * Add food screen would throw away the one thing the tap was for. Read by
   * `Foods`, which parses it — never spliced into a hash by hand.
   */
  pick: string | null;
  /**
   * When `q` or `pick` was asked for, or 0. The same food tapped twice on a
   * widget is the same hash twice, and only a later time tells the second tap
   * from Back returning to the first.
   */
  asked: number;
  /**
   * A barcode read off a pack, on its way to the custom-food editor.
   *
   * In the hash for the reason `q` and `pick` are: reading a code off a packet
   * is work the user has already done, and a reload or a back gesture landing
   * on an editor that had thrown it away would ask them to hold the pack up
   * twice for one food.
   */
  code: string | null;
}

/** Where to go, and what the destination should carry in the hash. */
interface Nav {
  id?: string | null;
  from?: Tab;
  q?: string;
  /** A widget's pick token, on its way to `Foods`. See `Route.pick`. */
  pick?: string;
  /** When `q` or `pick` was asked for. See `Route.asked`. */
  asked?: number;
  /** A scanned barcode, on its way to the custom-food editor. See `Route.code`. */
  code?: string;
  /**
   * A sheet to arrive with open, read by the screen that owns it (see
   * `useHashSheetValue`): the + sheet's water row lands on Today's water sheet.
   */
  sheet?: string;
  /**
   * Overwrite the current history entry instead of pushing a new one.
   *
   * For a screen that takes the place of the one showing rather than sitting
   * on it: a drawer row over the open drawer, the + sheet's choice over the
   * sheet, profile and targets swapping for each other, a new container over
   * its saved editor. Pushing would leave the thing replaced one Back away.
   */
  replace?: boolean;
}

/**
 * Hash routing rather than in-memory state.
 *
 * Android's back gesture drives WebView session history, so a screen change
 * has to be a history entry or Back exits the app instead of going back a
 * screen. Hash also survives a reload under the Tauri asset protocol.
 *
 * The editor's target id goes in the hash for exactly those two reasons: held
 * in state it would survive neither, and reopening a reloaded editor on the
 * wrong food — or on a blank new one — would overwrite or lose a transcription.
 */
function readRoute(): Route {
  const raw = window.location.hash.replace(/^#\/?/, "");
  const cut = raw.indexOf("?");
  const path = cut === -1 ? raw : raw.slice(0, cut);
  const params = new URLSearchParams(cut === -1 ? "" : raw.slice(cut + 1));
  const from = params.get("from");
  return {
    /*
      The front door is the aggregate, not the day.

      Every cold start used to land on a single day with the largest number in
      the app at the top of it. A day is a noisy sample — a festival, a travel
      day, an ordinary Tuesday — and opening on it every time is what turns a
      record into a thing to check. Statistics answers the question a person
      actually has between meals, which is how the last few weeks have gone.

      Logging is not made harder by this: the dock stands under every place, and
      Today is the next name along.
    */
    tab: (ROUTES.includes(path) ? path : "statistics") as Tab,
    id: params.get("id"),
    from: from !== null && ROUTES.includes(from) ? (from as Tab) : null,
    q: params.get("q"),
    pick: params.get("pick"),
    asked: Number(params.get("asked")),
    code: params.get("code"),
  };
}

/**
 * How deep into the app this history entry is, stamped into `history.state`.
 *
 * `history.length` cannot answer "is there anywhere to go back to": it counts
 * entries but does not shrink when you go back, so at the very first entry it
 * still reads greater than one and Back would appear to have somewhere to go.
 * A depth ON the entry is exact — zero means this is where the app opened.
 */
function depthOf(): number {
  const st = window.history.state as { d?: number } | null;
  return typeof st?.d === "number" ? st.d : 0;
}

/** The hash a route is written as. Built here only, so nothing splices one by hand. */
function hashOf(t: Tab, nav: Nav = {}): string {
  const q = new URLSearchParams();
  if (nav.id) q.set("id", nav.id);
  if (nav.from) q.set("from", nav.from);
  if (nav.q) q.set("q", nav.q);
  if (nav.pick) q.set("pick", nav.pick);
  if (nav.asked) q.set("asked", String(nav.asked));
  if (nav.code) q.set("code", nav.code);
  if (nav.sheet) q.set("sheet", nav.sheet);
  const s = q.toString();
  return s ? `#/${t}?${s}` : `#/${t}`;
}

/** The ways the app moves through history. See `lib/nav.ts` for the rule. */
interface Navigation {
  route: Route;
  /** Open a screen over this one, or write over this one with `replace`. */
  go: (t: Tab, nav?: Nav) => void;
  /**
   * Leave this screen for the one that opened it, `steps` entries back —
   * counted from `at`, the depth of the screen asking, when it is given (see
   * `planBackFrom`), or from wherever history stands when it runs.
   */
  back: (steps?: number, fallback?: Tab, at?: number) => void;
  /** A bar or sidebar destination: Trends alone, or Trends and the tab. */
  tab: (t: Tab) => void;
  /** Trends, then exactly what is given: where a log or a widget lands. */
  reset: (screens: readonly { t: Tab; nav?: Nav }[]) => void;
  /**
   * Something not held in history that Back should close first — the command
   * palette. Returns true when it closed something.
   */
  backGuard: { current: (() => boolean) | null };
  /** The depth of the entry on screen, as of this render. */
  depth: number;
}

function useHashRoute(): Navigation {
  const [route, setRoute] = useState<Route>(readRoute);
  const [shownDepth, setShownDepth] = useState(depthOf);
  /** The depth of the entry currently showing. Mirrors `history.state.d`. */
  const depth = useRef(0);
  /**
   * Plans waiting their turn, each worked out only when it runs, against the
   * depth history has by then. A plan computed early against a depth a walk
   * is about to change would write its entries in the wrong place.
   */
  const queue = useRef<(() => HistoryOp[])[]>([]);
  /**
   * A walk back is under way: the depth it is going to, and what to write
   * once it gets there. The depth is what tells its landing apart from a
   * late event left over from the walk before it — a traversal fires popstate
   * at once but queues its hashchange, and by the time that arrives the next
   * walk may already have set off.
   */
  const walking = useRef<{ target: number; rest: HistoryOp[] } | null>(null);
  const watchdog = useRef<number | undefined>(undefined);
  const backGuard = useRef<(() => boolean) | null>(null);

  /**
   * Carry out a plan from `ops`, stopping at a walk.
   *
   * A walk is answered by popstate some time later, and the entries after it
   * belong on the entry it reaches, so the rest of the plan waits in
   * `walking` until `sync` hears that it has landed. Everything else is
   * `replaceState`/`pushState`, which take effect at once and fire nothing —
   * so the route is re-read here and the sheet holders told.
   */
  const present = useCallback(() => {
    setRoute(readRoute());
    setShownDepth(depth.current);
  }, []);

  const apply = useCallback((ops: HistoryOp[]) => {
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      if (op.kind === "walk") {
        walking.current = { target: depth.current + op.by, rest: ops.slice(i + 1) };
        // A walk the browser never answers would hold every later move — a
        // go() past the first entry, which Android's WebView ignores. In that
        // case the rest is written where history stands, which shows the
        // right screen even if what lies behind it is not tidy.
        window.clearTimeout(watchdog.current);
        watchdog.current = window.setTimeout(() => {
          const w = walking.current;
          if (w === null) return;
          walking.current = null;
          depth.current = depthOf();
          apply(w.rest);
          drain();
        }, 1500);
        window.history.go(op.by);
        return;
      }
      if (op.kind === "replace") window.history.replaceState({ d: op.d }, "", op.hash);
      else window.history.pushState({ d: op.d }, "", op.hash);
      depth.current = op.d;
    }
    present();
    announceHashMoved();
    // `drain` is declared below and only reads refs, so the closure is safe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const drain = useCallback(() => {
    while (walking.current === null && queue.current.length > 0) {
      const plan = queue.current.shift() as () => HistoryOp[];
      apply(plan());
    }
  }, [apply]);

  /** Run a plan now, or after whatever is already under way. */
  const perform = useCallback((plan: () => HistoryOp[]) => {
    queue.current.push(plan);
    drain();
  }, [drain]);

  // Stamp the entry the app booted on, so the first Back can tell that there is
  // nothing behind it and let Android close the app — and if the page opened
  // somewhere other than Trends, put Trends under it. A second run (StrictMode)
  // finds the work done: the depth is no longer 0.
  useEffect(() => {
    if ((window.history.state as { d?: number } | null)?.d === undefined) {
      window.history.replaceState({ d: 0 }, "");
    }
    depth.current = depthOf();
    perform(() => planLaunch(depth.current, window.location.hash));
  }, [perform]);

  useEffect(() => {
    const sync = () => {
      const st = window.history.state as { d?: number } | null;
      if (st?.d === undefined) {
        // An entry pushed by a plain `location.hash = …`. Nothing in the app
        // writes one any more, but a stamp keeps the count true if something
        // ever does: an unstamped entry would read as depth 0 and close the
        // app on Back.
        depth.current += 1;
        window.history.replaceState({ d: depth.current }, "");
      } else {
        depth.current = st.d;
      }
      const w = walking.current;
      if (w !== null) {
        // Only the walk's own landing finishes it. Anything else — the
        // hashchange of the walk before, which arrives after its popstate —
        // leaves it walking.
        if (depth.current !== w.target) return;
        walking.current = null;
        window.clearTimeout(watchdog.current);
        apply(w.rest);
        drain();
        return;
      }
      present();
    };
    // Both fire for a hash change, and going back fires popstate first. Once a
    // walk is finished, the second call only re-reads the same route.
    window.addEventListener("hashchange", sync);
    window.addEventListener("popstate", sync);
    return () => {
      window.removeEventListener("hashchange", sync);
      window.removeEventListener("popstate", sync);
    };
  }, [apply, drain, present]);

  const back = useCallback((steps = 1, fallback: Tab = "statistics", at?: number) => {
    perform(() => (at === undefined
      ? planBack(depth.current, steps, hashOf(fallback))
      : planBackFrom(depth.current, at, steps, hashOf(fallback))));
  }, [perform]);

  // Sheets move history through the same queue. See `setSheetNavigator`.
  useEffect(() => {
    setSheetNavigator({
      push: (make) => perform(() => {
        const hash = make();
        return hash === null ? [] : [{ kind: "push", d: depth.current + 1, hash }];
      }),
      back: (stillOpen) => perform(() => (stillOpen() ? planBack(depth.current, 1, hashOf("statistics")) : [])),
    });
    return () => setSheetNavigator(null);
  }, [perform]);

  /**
   * The Android back gesture, answered by the app instead of by the WebView.
   *
   * `MainActivity.kt` calls this and closes the app when it does not get back a
   * literal `true`. Every screen change here is a hash change, which the
   * WebView's native back-forward list never records — so `canGoBack()`, which
   * is what Wry asks by default, always says no and Back closed the app from
   * every screen.
   *
   * Anything above depth zero has somewhere to go back to, and depth zero is
   * Trends. A gesture while a move is still under way is swallowed rather than
   * stacked on top of it: the screen it was aimed at is about to change.
   */
  useEffect(() => {
    const w = window as unknown as { __androidBack?: () => boolean };
    w.__androidBack = () => {
      if (backGuard.current?.()) return true;
      if (walking.current !== null || queue.current.length > 0) return true;
      if (depth.current > 0) {
        back();
        return true;
      }
      return false;
    };
    return () => { delete w.__androidBack; };
  }, [back]);

  const go = useCallback((t: Tab, nav: Nav = {}) => {
    perform(() => [
      nav.replace
        ? { kind: "replace", d: depth.current, hash: hashOf(t, nav) }
        : { kind: "push", d: depth.current + 1, hash: hashOf(t, nav) },
    ]);
  }, [perform]);

  const tab = useCallback((t: Tab) => {
    perform(() => planTab(depth.current, window.location.hash, t));
  }, [perform]);

  const reset = useCallback((screens: readonly { t: Tab; nav?: Nav }[]) => {
    perform(() => planReset(depth.current, screens.map((x) => hashOf(x.t, x.nav))));
  }, [perform]);

  return { route, go, back, tab, reset, backGuard, depth: shownDepth };
}

/**
 * The app, inside the one thing every screen shares: the bar that says what was
 * just written and offers the way back (see UndoBar.tsx). Outside the shell so
 * that it outlives any one screen — an Undo is still there after a tap away.
 */
export default function App() {
  return (
    <AnnounceProvider>
      <Shell />
    </AnnounceProvider>
  );
}

function Shell() {
  const { route, go, back: backBy, tab: toTab, reset, backGuard, depth: here } = useHashRoute();
  const tab = route.tab;
  /*
    Every way out of a screen steps back from that screen, not from wherever
    history happens to be when the step runs. A Save that finishes after a
    Back pressed while it was saving has nothing more to do, and one that
    finishes with a camera opened over the form closes both. `here` is the
    depth of the screen this render drew, so each callback carries its own.
  */
  const back = (steps = 1, fallback: Tab = "statistics") => backBy(steps, fallback, here);
  const [date, setDate] = useState(todayIso());
  const [meal, setMeal] = useState<Meal>(defaultMeal());
  // A fresh widget launch must not carry an old tray or portion onto the new day.
  const [widgetSession, setWidgetSession] = useState(0);

  /*
    A tap on an Android home-screen widget, landed on the right screen.

    Two arrivals and one destination. A COLD start's Intent exists long before
    this component mounts, so `MainActivity` writes it to a file and this pulls
    it here — after mount, where writing a hash always takes. A WARM relaunch
    goes the other way: the page is already up, so `MainActivity` pokes
    `window.__widgetTap` and we pull again. The poke carries no data at all,
    only the news that there is something to take, which keeps the Intent's
    untrusted strings out of JavaScript entirely.

    The route is validated here as well as in Kotlin and in Rust. MainActivity
    is exported because it carries LAUNCHER, so any installed app can start it
    with an extra of its choosing — and `go` is given the pick as a value
    rather than having it concatenated into a hash, so a token that got this far
    still cannot become part of a URL it was not designed for.
  */
  useEffect(() => {
    const land = async () => {
      try {
        const l = await takeWidgetLanding();
        if (l === null || !ROUTES.includes(l.route)) return;
        const pick = parsePick(l.pick);
        // A nudge or widget opens a fresh log, even if the app was left on
        // an older day. Use one clock reading in case it is near midnight.
        const now = new Date();
        setDate(todayIso(now));
        setMeal(defaultMeal(now));
        setWidgetSession((n) => n + 1);
        // A widget is a front door, like the launcher icon: whatever was on
        // screen gives way, and Trends stands behind where it lands. A form
        // left open keeps its draft (see each editor's own draft store); the
        // tap is the person saying where they want to be now.
        if (l.route === "statistics") toTab("statistics");
        else if (l.route === "foods" && pick?.kind === "water") {
          reset([{ t: "today" }, { t: "today", nav: { sheet: "water" } }]);
        }
        else reset([{ t: l.route as Tab, nav: pick === null ? {} : { pick: l.pick as string, asked: now.getTime() } }]);
      } catch {
        // Silence, not an alert. The app has simply opened on its usual front
        // door, which is where it opens anyway.
      }
    };
    const w = window as unknown as { __widgetTap?: () => void };
    w.__widgetTap = () => { void land(); };
    void land();
    return () => { delete w.__widgetTap; };
  }, [toTab, reset]);

  const [day, setDay] = useState<DayView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  /**
   * Whether the log is open. Only ever false on Android, and only in two
   * situations — see `UnlockLog`, which decides which and then draws the way
   * through. Everything else on this page waits: a locked session's database
   * connection is deliberately empty, so drawing Today over it would show a
   * missing-table error where a day should be.
   */
  const [opened, setOpened] = useState(false);

  const did = useSessions(date, opened);

  /*
    Only the last read asked for lands. `get_day` runs off the main thread,
    so two reads can finish out of order — a date tapped while the first
    read after launch waits for the food index, a re-read after a log racing
    the one before it — and an earlier answer must not overwrite a later one.
  */
  const asked = useRef(0);
  const refresh = useCallback(async (iso: string) => {
    const mine = ++asked.current;
    try {
      const d = await getDay(iso);
      if (mine !== asked.current) return;
      setDay(d);
      setError(null);
    } catch (e) {
      if (mine !== asked.current) return;
      setError(String(e));
      // What is held may be another day's, and must not stand under this one's date.
      setDay((d) => (d?.logged_on === iso ? d : null));
    } finally {
      if (mine === asked.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!opened) return;
    setLoading(true);
    refresh(date);
  }, [date, refresh, opened]);

  /*
    Re-read the day being shown NOW, whichever that is. For a write whose
    consequences arrive later than the screen that made it: an Undo pressed in
    the bar after the date has moved on must re-read the day on screen, not set
    it to the day the bar was raised on under a heading that says another.
  */
  const dateNow = useRef(date);
  dateNow.current = date;
  const refreshShown = useCallback(() => refresh(dateNow.current), [refresh]);

  /*
    Logged: the day it went into, with only Trends behind it. The + sheet, the
    search and the amount that led here are gone from history, so Back from
    Today goes to Trends and can never reopen any of them (see lib/nav.ts).
    The move comes before the re-read, so a Back pressed while the day loads
    acts on Today rather than on the search it is leaving.
  */
  const onLogged = useCallback(() => {
    reset([{ t: "today" }]);
    void refresh(date);
  }, [date, refresh, reset]);

  /**
   * The three screens that sit over Add food. Foods stays mounted behind all of
   * them for the same reason: each is reached mid-task, from a search that is
   * still worth something when you come back.
   */
  const overFoods =
    // The cook sheet is reached from Available to correct a pot mid-log, which
    // is the same mid-task detour as the others: the search and the weight
    // being entered are still worth something on the way back.
    tab === "cook" ||
    tab === "vessels" ||
    tab === "custom-foods" ||
    tab === "custom-food" ||
    tab === "supplements" ||
    tab === "supplement";

  /** The places and the dock stand in a rail beside the page (styles.css). */
  const wide = useMedia("(min-width: 900px)");
  /** The place this screen is, or is inside. */
  const place = PLACES.findIndex((x) => tab === x.id || PLACE_UNDER[x.id].includes(tab));

  /*
    A swipe across a place goes to the one beside it. Not from the edges, which
    are the system's Back, nor from anything that is itself dragged sideways,
    nor from a sheet: React hands a sheet's touches to the screen that opened
    it, though it is drawn over the top.
  */
  const swipe = useRef<{ x: number; y: number } | null>(null);
  function onTouchStart(e: TouchEvent<HTMLElement>) {
    const t = e.touches[0];
    const from = e.target as Element;
    swipe.current = e.touches.length === 1 && IS_PLACE.includes(tab)
      && t.clientX > 24 && t.clientX < window.innerWidth - 24
      && !from.closest("input, textarea, select, [data-no-swipe], [aria-modal], .is-lifted")
      ? { x: t.clientX, y: t.clientY } : null;
  }
  function onTouchEnd(e: TouchEvent<HTMLElement>) {
    const from = swipe.current;
    swipe.current = null;
    if (from === null || (e.target as Element).closest(".is-lifted")) return;
    const dx = e.changedTouches[0].clientX - from.x;
    const dy = e.changedTouches[0].clientY - from.y;
    if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.8) return;
    const next = PLACES[place + (dx < 0 ? 1 : -1)];
    if (next) toTab(next.id);
  }

  /* The dock's three keys. */
  const addFood = () => {
    // Into the sitting the clock says. The one chosen last can be the morning's.
    setMeal(defaultMeal());
    if (tab !== "foods" || route.pick !== null) go("foods");
  };
  const addActivity = () => { if (route.pick !== "activity") go("foods", { pick: "activity" }); };
  // Today's own water sheet, over Today with Trends behind it: closing it, or
  // logging from it, leaves the day with the water in view.
  const addWater = () => reset([{ t: "today" }, { t: "today", nav: { sheet: "water" } }]);

  const canGoForward = date < todayIso();
  const goToday = () => setDate(todayIso());

  /* ── the keyboard, which is the desktop's real input device ──────────────
     Every shortcut carries the platform command modifier. Bare letters are
     deliberately unused: this app has a search field on most screens and a
     text field that swallows "n" is worse than no shortcut at all. */

  const [palOpen, setPalOpen] = useState(false);

  /**
   * Everything ⌘K can reach. Destinations first, then the actions that are
   * not places.
   */
  /** An aside from the palette, unless it is the screen already showing. */
  const open = (t: Tab, nav: Nav = {}) => {
    const here = tab === t && route.id === (nav.id ?? null) && route.pick === (nav.pick ?? null)
      && route.q === (nav.q ?? null);
    if (here) return;
    go(t, nav);
  };

  /*
    The Food screen with the Restaurant food sheet open over it. The sheet
    rides in the hash as its own entry, like the + sheet's water, so closing
    it is an ordinary Back to a plain Food screen and nothing left in that
    entry can open it again.
  */
  const openRestaurant = () => {
    if (new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("sheet") === "paste") return;
    if (tab !== "foods" || route.pick !== null) go("foods");
    go("foods", { ...(tab === "foods" && route.q !== null ? { q: route.q, asked: route.asked } : {}), sheet: "paste" });
  };

  const openJson = () => {
    if (new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("sheet") === "home-dish") return;
    if (tab !== "foods" || route.pick !== null) go("foods");
    go("foods", { ...(tab === "foods" && route.q !== null ? { q: route.q, asked: route.asked } : {}), sheet: "home-dish" });
  };

  const commands: Command[] = [
    { id: "go-statistics", label: "Trends", hint: TAB_HINT.statistics, group: "Go to", run: () => toTab("statistics") },
    ...TABS.map((t) => ({
      id: `go-${t.id}`,
      label: t.label,
      hint: TAB_HINT[t.id],
      group: "Go to",
      run: () => toTab(t.id),
    })),
    { id: "add", label: "Add food", hint: "search, weigh and log", group: "Do", run: () => open("foods") },
    { id: "add-activity", label: "Add activity", hint: "a walk, a class, a gym session", group: "Do", run: () => open("foods", { pick: "activity" }) },
    // The Food screen's two ways of adding, by the names its buttons give them.
    { id: "json-food", label: "Paste JSON", hint: "ChatGPT/LLM nutrition estimate, saved per 100 g", group: "Do", run: openJson },
    { id: "new-own", label: "Packaged food", hint: "from the pack in front of you", group: "Do", run: () => open("custom-food", { from: "custom-foods" }) },
    { id: "restaurant", label: "Restaurant menu", hint: "a chain's menu, or a pasted estimate", group: "Do", run: openRestaurant },
    { id: "prev", label: "Previous day", hint: humanDate(shiftIso(date, -1)), group: "Do", run: () => { setDate(shiftIso(date, -1)); toTab("today"); } },
    ...(canGoForward
      ? [{ id: "next", label: "Next day", hint: humanDate(shiftIso(date, 1)), group: "Do", run: () => { setDate(shiftIso(date, 1)); toTab("today"); } }]
      : []),
    ...(canGoForward
      ? [{ id: "back-today", label: "Back to today", hint: humanDate(todayIso()), group: "Do", run: () => { setDate(todayIso()); toTab("today"); } }]
      : []),
    { id: "recipes", label: "Recipes", hint: "dishes you cook repeatedly", group: "Library", run: () => open("recipes", { from: "library" }) },
    { id: "own", label: "Foods you added", hint: "transcribed from a pack", group: "Library", run: () => open("custom-foods", { from: "library" }) },
    { id: "sups", label: "Supplements", hint: "taken by count, not by weight", group: "Library", run: () => open("supplements", { from: "library" }) },
    { id: "vessels", label: "Bowls and ladles", hint: "weighed once", group: "Library", run: () => open("vessels", { from: "library" }) },
    { id: "bottles", label: "Water bottles", hint: "weighed full once", group: "Library", run: () => open("bottles", { from: "library" }) },
    { id: "kitchen", label: "Kitchen", hint: "what is in the pantry and the fridge", group: "Library", run: () => toTab("library") },
    { id: "pantry", label: "Jars you weigh", hint: "salt, oil and the rest, read by the jar", group: "Library", run: () => open("pantry", { from: "library" }) },
    { id: "profile", label: "About you", hint: "who the figures are for", group: "Settings", run: () => open("profile", { from: "you" }) },
    { id: "allergies", label: "Allergies", hint: "what to look for on a pack", group: "Settings", run: () => open("allergies", { from: "you" }) },
    { id: "targets", label: "Targets & goals", hint: "what every figure is read against", group: "Settings", run: () => open("settings", { from: "you" }) },
    { id: "import", label: "Import", hint: "a log you kept elsewhere", group: "Settings", run: () => open("import", { from: "you" }) },
    { id: "export", label: "Export", hint: "a spreadsheet you keep", group: "Settings", run: () => open("export", { from: "you" }) },
    { id: "household", label: "Your devices", hint: "the others in this kitchen", group: "Settings", run: () => open("household", { from: "you" }) },
    // Filtered out rather than disabled off Android, for the same reason the
    // drawer item is: a palette entry that cannot go anywhere is worse than an
    // absent one.
    ...(isAndroid()
      ? [
          { id: "backup", label: "Backup", hint: "one sealed file, carried by Google", group: "Settings", run: () => open("backup", { from: "you" }) },
          { id: "nudges", label: "Nudges", hint: "reminders to log, at times you set", group: "Settings", run: () => open("nudges", { from: "you" }) },
        ]
      : []),
  ];

  /*
    The palette is held in state rather than in history, so Back has to be
    told about it: on a tablet it opens by touch, and the gesture should close
    it rather than take the screen from under it.
  */
  backGuard.current = () => {
    if (!palOpen) return false;
    setPalOpen(false);
    return true;
  };

  /*
    Escape is the desktop's Back, on the screens that are a task or a detour
    (the asides): it leaves for whatever opened them, by history, exactly as
    the gesture does on a phone. On a tab it does nothing, as before — a tab is
    a place, not something to be dismissed. Sheets and overlays take Escape
    first and stop it, so one press never closes a sheet and the screen.
  */
  const leaveAside = () => {
    if (tab === "statistics" || !ASIDES.includes(tab as (typeof ASIDES)[number])) return;
    back(1, ASIDE_HOME[tab] ?? "statistics");
  };

  useHotkeys([
    { key: "k", mod: true, run: () => setPalOpen((o) => !o) },
    { key: "n", mod: true, run: addFood },
    { key: "0", mod: true, run: () => toTab("statistics") },
    { key: "1", mod: true, run: () => toTab("today") },
    { key: "2", mod: true, run: () => toTab("nutrients") },
    { key: "3", mod: true, run: () => toTab("history") },
    { key: "4", mod: true, run: () => toTab("library") },
    { key: "5", mod: true, run: () => toTab("you") },
    // The date only means something on Today, so stepping it takes you there
    // rather than silently changing a day you cannot see.
    { key: "ArrowLeft", mod: true, run: () => { setDate(shiftIso(date, -1)); toTab("today"); } },
    { key: "ArrowRight", mod: true, run: () => { if (canGoForward) { setDate(shiftIso(date, 1)); toTab("today"); } } },
    { key: "t", mod: true, shift: true, run: () => { setDate(todayIso()); toTab("today"); } },
    {
      key: "Escape",
      inFields: true,
      run: () => {
        if (palOpen) { setPalOpen(false); return; }
        leaveAside();
      },
    },
  // Not until the log is open: behind the passphrase field there is nothing a
  // shortcut could open, and a move made there would be waiting underneath.
  ], opened);

  /*
    The launch gate, and it returns EARLY rather than overlaying the shell.

    An overlay would leave every screen underneath it querying a database this
    session cannot read, so the first thing behind the passphrase field would be
    a stack of SQLite errors. Placed after every hook above, so the rules of
    hooks hold: what changes is what is rendered, never how many hooks run.

    `UnlockLog` renders nothing at all when there is nothing to ask, which is
    every launch on every platform but a locked or freshly restored Android
    phone — one tick of an empty shell, the same tick the day already spends
    loading.
  */
  if (!opened) {
    return (
      <main className="page">
        <UnlockLog onOpened={() => setOpened(true)} />
      </main>
    );
  }

  return (
    <div className="app">
      {/* ⌘K. Mounted always but only openable from a keyboard, so it costs a
          phone nothing and is the fastest path on a laptop. */}
      <CommandPalette
        open={palOpen}
        onClose={() => setPalOpen(false)}
        commands={commands}
        onSearchFood={(q) => go("foods", { q, asked: Date.now() })}
      />

      {/* On a phone these are two things, the places at the top and the dock
          at the foot. On a wide window they stand together in a rail. */}
      <div className="rail">
        {/* macOS draws its window buttons over this corner, and the strip is
            what the window is dragged by (see `.dragband`). */}
        <div className="dragband" data-tauri-drag-region />
        <nav className={IS_PLACE.includes(tab) ? "mast" : "mast is-within"} aria-label="Places">
          <div className="mast__row">
            {PLACES.map((x, i) => (
              <button key={x.id} type="button" className="mast__place" onClick={() => toTab(x.id)}
                aria-current={i === place ? "page" : undefined}>
                {x.label}
              </button>
            ))}
          </div>
        </nav>
        {(wide || !(TASKS.includes(tab) || /[?&]builder=(new|edit|copy)/.test(window.location.hash))) && (
          <Dock date={date} day={day} sessions={did.sessions}
            onFood={addFood} onActivity={addActivity} onWater={addWater} onToday={goToday} />
        )}
        <div className="rail__more">
          <button type="button" className="key" onClick={() => setPalOpen(true)}>
            Search <kbd className="kbd">{MOD}K</kbd>
          </button>
        </div>
      </div>

      <main className="page" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
          {error && <p className="alert" role="alert">{error}</p>}

          {tab === "today" && (
            <Today
              day={day}
              loading={loading}
              date={date}
              label={humanDate(date)}
              did={did}
              canGoForward={canGoForward}
              onToday={goToday}
              onPickDate={setDate}
              onChanged={refreshShown}
              // A meal's own + opens Add on that sitting: the one choice the
              // press has already made is not asked for again on the next
              // screen. Shared state, so Add's own meal chips agree.
              onAddFood={(m) => { if (m) setMeal(m); go("foods"); }}
              onServePot={(id) => go("foods", { pick: `cook:${id}` })}
              onAddWater={() => go("foods", { pick: "water" })}
              onOpenProfile={() => go("profile", { from: "today" })}
              onOpenActivity={(id) => go("foods", { pick: `activity:${id}`, from: "today" })}
            />
          )}

        {/*
          Kept mounted while an aside covers it, and hidden rather than
          unmounted. The vessel library is only ever reached from the weight
          field, which means a food is always already picked when the user
          leaves — unmounting would throw away the search, the pick and the
          scale reading, and the first-run path (weigh your first katori
          mid-log) would land back on a blank search screen. The custom-food
          screens are reached from a search that found the wrong thing or
          nothing, which is exactly the query you want back afterwards. Foods
          reloads its vessels and re-runs its search when it comes forward.
        */}
        {(tab === "foods" || overFoods) && (
          <div hidden={tab !== "foods"}>
            <Foods
              key={widgetSession}
              date={date}
              day={day}
              meal={meal}
              active={tab === "foods"}
              seed={route.q}
              preselect={route.pick}
              asked={route.asked}
              onBack={leaveAside}
              onMealChange={setMeal}
              onLogged={onLogged}
              onChanged={refreshShown}
              onManageVessels={() => go("vessels")}
              onEditCook={(id) => go("cook", { id, from: "foods" })}
              /* The digits travel in the hash, like every other thing a screen
                 needs to survive a reload or a back gesture. A barcode read off
                 a pack and then dropped on the way to the editor would be asked
                 for twice for one food. */
              onCreateCustomFood={(code) => go("custom-food", { from: "foods", code })}
              onCreateSupplement={() => go("supplement", { from: "foods" })}
              onManageBottles={() => go("bottles")}
            />
          </div>
        )}

        {tab === "nutrients" && (
          <Nutrients day={day} loading={loading} label={humanDate(date)} onBack={() => toTab("today")} />
        )}

        {tab === "history" && (
          <History
            // The day picked is shown on Today, which is a tab like any other:
            // Trends stands behind it, not this calendar (see lib/nav.ts).
            onPickDate={(iso) => {
              setDate(iso);
              toTab("today");
            }}
            onImport={() => go("import", { from: "history" })}
            onOpenTrends={() => toTab("statistics")}
          />
        )}

        {/* `kitchen` is the address this screen had while it sat behind More;
            it is kept so an old link still lands here. */}
        {(tab === "library" || tab === "kitchen") && (
          <Kitchen
            onBack={tab === "kitchen" ? () => back(1, route.from ?? "library") : undefined}
            onOpenJar={(id) => go("container", { id, from: "library" })}
            onOpenJars={() => go("pantry", { from: "library" })}
            onOpenPot={(id) => go("cook", { id, from: "library" })}
            onServePot={(id) => go("foods", { pick: `cook:${id}` })}
            onOpenRecipes={() => go("recipes", { from: "library" })}
            onOpenCustomFoods={() => go("custom-foods", { from: "library" })}
            onOpenSupplements={() => go("supplements", { from: "library" })}
            onOpenVessels={() => go("vessels", { from: "library" })}
            onOpenBottles={() => go("bottles", { from: "library" })}
          />
        )}

        {tab === "you" && (
          <You
            onOpenProfile={() => go("profile", { from: "you" })}
            onOpenSettings={() => go("settings", { from: "you" })}
            onOpenImport={() => go("import", { from: "you" })}
            onOpenAllergies={() => go("allergies", { from: "you" })}
            onOpenExport={() => go("export", { from: "you" })}
            onOpenNudges={() => go("nudges", { from: "you" })}
            onOpenHousehold={() => go("household", { from: "you" })}
            onOpenBackup={() => go("backup", { from: "you" })}
          />
        )}

        {/*
          No nav tab leads here; Library's "Recipes" row is the way in, and it
          goes through the router rather than writing the hash itself, same as
          every other aside.
        */}
        {tab === "recipes" && (
          <Recipes
            onBack={() => back(1, route.from ?? "library")}
            // Over the row's own sheet, which is what was tapped: Back from the pot
            // lands on the list, not on a sheet already answered.
            onCook={(recipeId) => go("cook", { id: `r:${recipeId}`, from: "recipes", replace: true })}
          />
        )}
        {/* The id carries which of the two things this sheet was opened on:
            `r:` a recipe, to start a fresh pot from, or a bare cook id to
            re-open one. Both go in the hash for the reason every other editor's
            does — a reload or an Android back gesture must land on the same
            pot, not on a blank new one. */}
        {tab === "cook" && (
          <CookSheet
            cookId={route.id?.startsWith("r:") ? null : route.id}
            recipeId={route.id?.startsWith("r:") ? route.id.slice(2) : null}
            // Saved or abandoned, the pot returns to whatever opened it — the
            // recipes, or Add food mid-log — and is not left behind it, where
            // Back would have started a fresh pot from the recipe again.
            onBack={() => back(1, route.from ?? "recipes")}
            onSaved={() => back(1, route.from ?? "recipes")}
            onManageVessels={() => go("vessels", { id: route.id, from: "cook" })}
          />
        )}

        {/*
          No nav tab leads here either; History's own action is the way in, and
          it goes through the router rather than writing the hash itself, same
          as the other asides. Foods does not need to stay mounted behind this
          one — unlike the vessel/custom-food/supplement asides, nothing about
          reaching the importer starts from an in-progress search.
        */}
        {tab === "import" && (
          <ImportData
            onBack={() => back(1, route.from ?? "history")}
            onDone={() => back(1, route.from ?? "history")}
            onImported={refreshShown}
          />
        )}

        {/*
          Beside the importer, and reached the same way. There is deliberately
          no second action on History's own header for this: `ScreenHead`'s
          `action` prop takes ONE primary action and "Import data" is already
          it, so getting here from a period on History goes through the menu.
          This screen carries the same four presets, which makes that cheap.
        */}
        {tab === "export" && <ExportData onBack={() => back(1, route.from ?? "you")} />}

        {/*
          `onChanged` re-reads the day. Targets are the denominator of every
          percentage on it, so changing one has to move the dashboard behind
          this screen rather than waiting for the next navigation.
        */}
        {tab === "profile" && (
          <Profile
            onBack={() => back(1, route.from ?? "you")}
            // Profile and targets lead to each other. Each swaps for the other
            // rather than stacking, so going back and forth between them does
            // not build a trail, and Back from either returns to whatever
            // opened the first.
            onOpenSettings={() => go("settings", { from: route.from ?? "you", replace: true })}
            onChanged={() => refresh(date)}
          />
        )}

        {tab === "settings" && (
          <Settings
            onBack={() => back(1, route.from ?? "you")}
            onOpenProfile={() => go("profile", { from: route.from ?? "you", replace: true })}
            onChanged={() => refresh(date)}
          />
        )}

        {tab === "household" && <Household onBack={() => back(1, route.from ?? "you")} />}

        {tab === "allergies" && <Allergies onBack={() => back(1, route.from ?? "you")} />}

        {/* Android only, and gated in the render as well as in the drawer:
            the route is reachable by typing a hash, and a desktop build has no
            keystore, no SQLCipher and no Auto Backup to describe. */}
        {tab === "backup" && isAndroid() && (
          <Backup onBack={() => back(1, route.from ?? "you")}
            onRestored={() => { refreshShown(); sayActivityChanged(); }} />
        )}
        {tab === "nudges" && isAndroid() && <Nudges onBack={() => back(1, route.from ?? "you")} />}

        {/* No way back: this is where the app opens. */}
        {tab === "statistics" && (
          <Statistics
            onOpenCalendar={() => toTab("history")}
            onPickDate={(iso) => { setDate(iso); toTab("today"); }}
            onImport={() => go("import", { from: "statistics" })}
            onOpenProfile={() => go("profile", { from: "statistics" })}
            onAddFood={() => go("foods", { from: "statistics" })}
          />
        )}

        {/*
          No nav tab leads here, so the screen carries its own way out, and it
          is the same step Android's Back takes: to the entry that opened it.
          That entry still holds whatever was open there — the amount sheet
          with its reading, the pot being cooked with its id — so nothing has
          to be carried back out in the hash. `from` is only the fallback for a
          screen with nothing behind it.
        */}
        {tab === "vessels" && (
          <Vessels onBack={() => back(1, route.from ?? "foods")} />
        )}

        {tab === "bottles" && (
          <Bottles onBack={() => back(1, route.from ?? "foods")} />
        )}

        {tab === "shelves" && (
          <Shelves onBack={() => back(1, route.from ?? "library")}
            onOpenJar={(id) => go("container", { id, from: "shelves" })}
            onOpenPot={(id) => go("cook", { id, from: "shelves" })} />
        )}

        {tab === "fridge" && (
          <Fridge onBack={() => back(1, route.from ?? "library")}
            onOpenJar={(id) => go("container", { id, from: "fridge" })}
            onOpenPot={(id) => go("cook", { id, from: "fridge" })} />
        )}

        {tab === "pantry" && (
          <Pantry
            onBack={() => back(1, route.from ?? "library")}
            onOpen={(id) => go("container", { id, from: "pantry" })}
            onAdd={() => go("container-edit", { from: "pantry" })}
          />
        )}

        {tab === "container" && route.id && (
          <ContainerHistory
            key={route.id}
            id={route.id}
            onBack={() => back(1, "pantry")}
            onEdit={(id) => go("container-edit", { id, from: "container" })}
          />
        )}

        {/* A container edited returns to its own page, which re-reads it. A
            new one has no page yet, so it takes the editor's place in history:
            Back from it goes to the pantry rather than into a form that has
            already been saved. Deleted from the editor opened on its page,
            both are passed on the way back, since the page now describes
            nothing. */}
        {tab === "container-edit" && (
          <ContainerEditor
            key={route.id ?? "new"}
            id={route.id}
            onDone={(id) => (route.id ? back(1, "pantry") : go("container", { id, from: "pantry", replace: true }))}
            onCancel={() => back(1, "pantry")}
            onDeleted={() => back(route.from === "container" ? 2 : 1, "pantry")}
          />
        )}

        {tab === "custom-foods" && (
          <CustomFoods
            onBack={() => back(1, route.from ?? "foods")}
            // Editing is chosen in the row's sheet, and takes its place in history.
            onEdit={(id) => go("custom-food", { id, from: "custom-foods", replace: id !== null })}
          />
        )}

        {/*
          The id comes off the hash, so a reload and Android's Back both land on
          the same food. `from` carries the way out: a food added from a search
          returns to that search, where it can be logged straight away, while
          one edited from the list returns to the list.
        */}
        {tab === "supplements" && (
          <Supplements
            onBack={() => back(1, route.from ?? "foods")}
            onEdit={(id) => go("supplement", { id, from: "supplements", replace: id !== null })}
          />
        )}

        {/*
          Keyed on the id for the same reason the custom-food editor is: a
          reload and Android's Back both have to land on the same bottle, or a
          transcription gets written over the wrong one.
        */}
        {tab === "supplement" && (
          <SupplementEditor
            key={route.id ?? "new"}
            id={route.id}
            onDone={() => back(1, route.from ?? "supplements")}
            onCancel={(steps = 1) => back(steps, route.from ?? "supplements")}
          />
        )}

        {tab === "custom-food" && (
          <CustomFoodEditor
            key={route.id ?? "new"}
            id={route.id}
            barcode={route.code}
            onDone={() => back(1, route.from ?? "custom-foods")}
            onCancel={() => back(1, route.from ?? "custom-foods")}
          />
        )}
      </main>
    </div>
  );
}

function defaultMeal(now = new Date()): Meal {
  const h = now.getHours();
  if (h < 11) return "breakfast";
  if (h < 16) return "lunch";
  if (h < 21) return "dinner";
  return "snack";
}
