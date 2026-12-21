import { useEffect, useRef, useState } from "react";
import { getFoodDetail, importLogRows } from "../api";
import type { Meal, Origin } from "../types";
import { MENUS, orderOf } from "../lib/menus";
import { estimated, likeOf } from "../lib/menuLike";
import type { MenuDish, MenuItem } from "../lib/menus";
import PasteDish from "./PasteDish";
import TagPicker from "./TagPicker";
import Info from "./Info";
import Flap from "./Flap";

/**
 * Restaurant food: a chain's vegetarian menu built in taps, or, for anywhere
 * else, an estimate pasted in (`PasteDish`).
 *
 * Chosen from rendered options (December 2026): the place is a tile, the dish
 * a menu with its parts along the top and every option a row with its own
 * energy in the right-hand column. The order's energy and the one button stay
 * at the foot of the sheet. The order is written the way a pasted dish is, so
 * it comes back in one tap under "From restaurants".
 */
export default function MenuPicker(p: {
  date: string;
  meal: Meal;
  onLogged: () => void;
}) {
  /** Which chain; null is "Somewhere else", undefined is not chosen yet. */
  const [at, setAt] = useState<number | null | undefined>(undefined);
  const [dishAt, setDishAt] = useState<number | null>(null);
  const [size, setSize] = useState(0);
  const [picks, setPicks] = useState<number[][]>([]);
  const [tab, setTab] = useState(0);
  const [origin, setOrigin] = useState<Origin | null>(null);
  const [cuisine, setCuisine] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);

  const menu = at === null || at === undefined ? null : MENUS[at];
  const dish = menu && dishAt !== null ? menu.dishes[dishAt] : null;
  const order = dish ? orderOf(dish, picks, size) : null;

  function start(place: number | null | undefined, d: number | null) {
    setAt(place);
    setDishAt(d);
    setSize(0);
    setPicks([]);
    setTab(0);
    setError(null);
  }

  function toggle(step: number, item: number, one: boolean) {
    setPicks((was) => {
      const next = was.slice();
      const had = next[step] ?? [];
      next[step] = had.includes(item) ? had.filter((j) => j !== item) : one ? [item] : [...had, item];
      return next;
    });
  }

  // The tab follows the section under the tabs as the sheet scrolls.
  useEffect(() => {
    const box = root.current?.closest(".sheet__body");
    if (!box || !dish) return;
    const spy = () => {
      const secs = [...root.current!.querySelectorAll<HTMLElement>("[data-sec]")];
      const top = box.getBoundingClientRect().top + 72;
      let on = 0;
      secs.forEach((s, i) => { if (s.getBoundingClientRect().top <= top) on = i; });
      setTab(on);
    };
    box.addEventListener("scroll", spy, { passive: true });
    return () => box.removeEventListener("scroll", spy);
  }, [dish]);

  // The tab in use stays in view along the strip.
  useEffect(() => {
    root.current?.querySelector('.menu__tabs [aria-current="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [tab]);

  async function add() {
    if (!menu || !dish || !order?.ready) return;
    setSaving(true);
    setError(null);
    try {
      // What the chain does not print, from a similar food; without it the order still logs.
      const parts = order.parts.map((pt) => ({ ...pt, like: likeOf(menu.place, dish.name, pt.name) }));
      const ids = [...new Set(parts.flatMap((pt) => (pt.like ? [pt.like] : [])))];
      const found = await Promise.all(ids.map((id) => getFoodDetail(id).catch(() => null)));
      const refs = new Map(found.flatMap((d) => (d ? [[d.fdc_id, new Map(
        d.nutrients.flatMap((n) => (n.value.kind === "measured" ? [[n.id, n.value.amount] as [number, number]] : [])),
      )] as [number, Map<number, number>]] : [])));
      // A snack is never asked where it came from.
      const asked = p.meal !== "snack";
      const summary = await importLogRows([{
        logged_on: p.date,
        meal: p.meal,
        description: order.name,
        nutrients: [...order.nutrients, ...estimated(parts, refs)],
        source_row: 1,
        origin: asked ? origin : null,
        cuisine: asked ? cuisine : null,
        grams: order.grams,
        piece_noun: "portion",
        place: menu.place,
      }]);
      if (summary.failed.length > 0) {
        setError(summary.failed.map((f) => f.reason).join(" "));
        return;
      }
      start(at, null);
      p.onLogged();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  // Choosing: the places as tiles and, under the one chosen, what it serves.
  if (!dish && at !== null) {
    return (
      <div className="menu" ref={root}>
        <div className="menu__places" role="group" aria-label="Restaurant">
          {MENUS.map((m, i) => (
            <button key={m.place} className="menu__place" aria-pressed={at === i} onClick={() => start(i, null)}>
              <PlaceMark place={m.place} />
              {m.place}
            </button>
          ))}
          <button className="menu__place" onClick={() => start(null, null)}>
            <PlaceMark place="" />
            Somewhere else
          </button>
        </div>
        {menu && (
          <div>
            <div className="group__name">Vegetarian at {menu.place}</div>
            <div className="menu__rows">
              {menu.dishes.map((d, i) => (
                <button key={d.name} className="menu__row menu__row--plain" onClick={() => start(at, i)}>
                  {d.name}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  if (!menu || !dish || !order) {
    return (
      <div className="menu" ref={root}>
        <div className="menu__where">
          <PlaceMark place="" />
          <span className="menu__name">Somewhere else</span>
          <button className="link" onClick={() => start(undefined, null)}>Change</button>
        </div>
        <PasteDish date={p.date} meal={p.meal} onLogged={p.onLogged} />
      </div>
    );
  }

  const amount = (id: number) => order.nutrients.find((n) => n.nutrient_id === id)?.amount;
  const kcal = amount(1008);
  const shown = order.ready && kcal !== undefined;
  const beside = ([[1003, "g protein"], [1093, "mg sodium"]] as const).flatMap(([id, unit]) => {
    const a = amount(id);
    return a === undefined ? [] : [`${Math.round(a).toLocaleString()} ${unit}`];
  }).join(", ");
  const missing = dish.steps.find((s, i) => s.need && (picks[i] ?? []).length === 0);
  const waiting = !missing ? "Pick what goes in it"
    : missing.name === "Which" ? "Pick one to see its figures"
    : `Pick a ${missing.name.toLowerCase()} to see its figures`;

  const sections = [
    ...(dish.sizes ? [{ name: "Size", done: true }] : []),
    ...dish.steps.map((s, i) => ({ name: s.name === "Which" ? dish.name : s.name, done: (picks[i] ?? []).length > 0 })),
  ];
  const off = dish.sizes ? 1 : 0;
  const go = (i: number) => {
    setTab(i);
    root.current?.querySelector(`[data-sec="${i}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" });
  };

  return (
    <div className="menu" ref={root}>
      <div className="menu__where">
        <PlaceMark place={menu.place} />
        <span className="menu__name">
          {menu.place}
          <span className="menu__dish">{dish.name}, vegetarian</span>
        </span>
        <Info title={`${menu.place}'s figures`}>
          <p>{menu.note}</p>
          <p>
            Parts marked as may not be vegetarian have a word on their ingredient list, such as
            enzymes, that can come from an animal or a plant.
          </p>
          <p>
            Vitamins, minerals and kinds of fat are not printed by {menu.place}. They are estimated from a
            similar food in USDA data, scaled to the printed calories, and are approximate.
          </p>
          <p>From: {menu.source}.</p>
        </Info>
        <button className="link" onClick={() => start(at, null)}>Change</button>
      </div>

      {sections.length > 1 && (
        <div className="menu__tabs" role="group" aria-label="Parts of the order">
          {sections.map((s, i) => (
            <button key={s.name} aria-current={tab === i} onClick={() => go(i)}>
              {s.name}{s.done && <i aria-label="chosen" />}
            </button>
          ))}
        </div>
      )}

      {dish.sizes && (
        <section data-sec={0}>
          <div className="group__name">Size</div>
          <div className="menu__rows">
            {dish.sizes.map((z, i) => (
              <Row key={z.name} name={z.name} on={size === i} onClick={() => setSize(i)} />
            ))}
          </div>
        </section>
      )}

      {dish.steps.map((step, si) => (
        <section key={step.name} data-sec={si + off}>
          <div className="group__name">{step.name === "Which" ? dish.name : step.name}</div>
          <div className="menu__rows" role="group" aria-label={step.name}>
            {step.items.map((it, ii) => (
              <Row key={it.name} name={it.name} many={step.pick === "many"} fig={energyOf(dish, it, size)}
                on={(picks[si] ?? []).includes(ii)} onClick={() => toggle(si, ii, step.pick === "one")} />
            ))}
          </div>
        </section>
      ))}

      {order.maybe.length > 0 && (
        <p className="paste__note">May not be vegetarian: {order.maybe.join(", ")}</p>
      )}

      {shown && p.meal !== "snack" && (
        <TagPicker origin={origin} cuisine={cuisine} origins={RESTAURANT}
          onChange={(o, c) => { setOrigin(o); setCuisine(c); }} />
      )}

      {error && <p className="alert" role="alert">{error}</p>}

      <div className="menu__dock">
        <div className="menu__total" aria-live="polite">
          {shown && (
            <span className="menu__kcal tnum">
              <Flap value={Math.round(kcal).toLocaleString()} />
              <span className="menu__unit">kcal</span>
            </span>
          )}
          <span className="menu__beside tnum">{shown ? beside : waiting}</span>
        </div>
        <button className="btn" onClick={add} disabled={saving || !shown}>
          {saving ? "Adding…" : `Add to ${p.meal}`}
        </button>
      </div>
    </div>
  );
}

/** A restaurant's dish was either brought to the door or eaten there. */
const RESTAURANT: Origin[] = ["ordered_in", "eaten_out"];

/** One part's own energy at this size, as its row prints it. */
function energyOf(dish: MenuDish, it: MenuItem, size: number): string {
  const v = (it.by?.[size] ?? it.v)[0];
  if (v === null || v === undefined) return "";
  return Math.round(v * (it.by ? 1 : dish.sizes?.[size]?.times ?? 1)).toLocaleString();
}

function Row(p: { name: string; on: boolean; many?: boolean; fig?: string; onClick: () => void }) {
  return (
    <button className="menu__row" aria-pressed={p.on} onClick={p.onClick}>
      <span className={p.many ? "menu__mark menu__mark--many" : "menu__mark"} aria-hidden>
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2"
          strokeLinecap="round" strokeLinejoin="round"><path d="M2.5 6.5l2.5 2.5 4.5-5.5" /></svg>
      </span>
      <span>{p.name}</span>
      <span className="menu__fig tnum">{p.fig}</span>
    </button>
  );
}

/*
  A place's picture on its tile. A chain's own logo is its trademark and is not
  carried in the app: each gets a drawing of what it sells, on its colour.
  A logo file the user puts in src/assets/places/ (subway.svg, taco-bell.png)
  takes the drawing's place.
*/
const LOGOS = import.meta.glob<string>("../assets/places/*.{svg,png,webp}", { eager: true, query: "?url", import: "default" });
const MARKS: Record<string, { bg: string; ink: string; d: string }> = {
  Subway: { bg: "#f7c52d", ink: "#0b5d32", d: "M3.5 12a4 4 0 0 1 4-4h9a4 4 0 0 1 4 4zM3.5 14.6c1.4-1 2.8 1 4.2 0s2.8 1 4.3 0 2.8 1 4.2 0 2.9 1 4.3 0M4.5 17.2h15v.3a1.5 1.5 0 0 1-1.5 1.5H6a1.5 1.5 0 0 1-1.5-1.5z" },
  Cava: { bg: "#2a2622", ink: "#f4c95d", d: "M3.5 12h17a8.5 8.5 0 0 1-17 0zM7.5 8.8c1-1.6 3-1.6 4 0M12.5 8.4c1-1.4 2.8-1.4 3.8 0" },
  Chipotle: { bg: "#8f2412", ink: "#ffffff", d: "M5.5 8.5H16a3.5 3.5 0 0 1 0 7H5.5a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2zM10.5 8.5v7M13.5 8.5c1.2 2.2 1.2 4.8 0 7" },
  Panera: { bg: "#5b6f2e", ink: "#ffffff", d: "M5 18.5V11a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v7.5zM9.5 10.5l1.5 2.2M13 10.5l1.5 2.2" },
  "Taco Bell": { bg: "#5f2a86", ink: "#ffffff", d: "M3.5 17.5a8.5 8.5 0 0 1 17 0zM7 17.5a5 5 0 0 1 10 0M9 7.6l.6 1.2M12 6.5v1.4M15 7.6l-.6 1.2" },
  "Burger King": { bg: "#f5ebdc", ink: "#d62300", d: "M4 11a8 5 0 0 1 16 0zM3.5 13.5h17M4 16h16a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3z" },
  "Chick-fil-A": { bg: "#dd0031", ink: "#ffffff", d: "M12 4.5l1.6 3.2-1.6 3.2-1.6-3.2zM4.5 12l3.2-1.6 3.2 1.6-3.2 1.6zM19.5 12l-3.2 1.6-3.2-1.6 3.2-1.6zM12 19.5l-1.6-3.2 1.6-3.2 1.6 3.2z" },
  "Einstein Bros": { bg: "#f2e6d0", ink: "#3b2a1a", d: "M12 4.5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15zM12 9.8a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4z" },
  Qdoba: { bg: "#7a1f2b", ink: "#ffffff", d: "M12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM14.5 15.5l4 4" },
  Choolaah: { bg: "#e8742a", ink: "#ffffff", d: "M5 9h14l-1.5 9.5h-11zM8 9c0-2.5 1.5-4 4-4s4 1.5 4 4M10 12.5c1.3 1 2.7 1 4 0" },
  Starbucks: { bg: "#0b6b4a", ink: "#ffffff", d: "M7 9h10l-1.2 10.5H8.2zM6 9h12M8.6 9l.8-3h5.2l.8 3M7.6 13.2h8.8" },
};
const BAG = "M6 8.5h12l-1 11H7zM9.2 8.5V7a2.8 2.8 0 0 1 5.6 0v1.5";

function PlaceMark({ place }: { place: string }) {
  const slug = place.toLowerCase().replace(/\s+/g, "-");
  const logo = Object.entries(LOGOS).find(([path]) => path.split("/").pop()!.split(".")[0] === slug)?.[1];
  if (logo) return <img className="menu__mk" src={logo} alt="" />;
  const m = MARKS[place];
  return (
    <span className="menu__mk" style={m ? { background: m.bg, color: m.ink } : undefined} aria-hidden>
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
        strokeLinecap="round" strokeLinejoin="round"><path d={m?.d ?? BAG} /></svg>
    </span>
  );
}
