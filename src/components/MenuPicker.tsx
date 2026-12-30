import { useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { getFoodDetail, importLogRows } from "../api";
import type { Meal, Origin } from "../types";
import { foodColours } from "../lib/foodColour";
import { estimated, likeOf } from "../lib/menuLike";
import { MENUS, orderOf } from "../lib/menus";
import type { MenuDish, MenuItem, MenuStep } from "../lib/menus";
import Info from "./Info";
import { Line, Panel } from "./Label";
import PasteDish from "./PasteDish";
import TagPicker from "./TagPicker";
import "./Entry.css";

/**
 * Restaurant food: a chain's vegetarian menu built in taps, or, for anywhere
 * else, an estimate pasted in (`PasteDish`).
 *
 * The place, then the dish, then its parts, each taking the last one's room.
 * What has been picked stands at the foot as one strip, a length for each
 * part, over the order's energy and the key that logs it. The order is written
 * the way a pasted dish is, so it comes back in one tap under "From
 * restaurants".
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
    // The next question starts at its top, not wherever the last was pressed.
    root.current?.closest(".sheet__body")?.scrollTo(0, 0);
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
    root.current?.querySelector('.entry-steps [aria-current="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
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
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  if (at === undefined) {
    return (
      <div className="sheet__stack" ref={root}>
        <div className="entry-places" role="group" aria-label="Restaurant">
          {MENUS.map((m, i) => (
            <button key={m.place} type="button" className="key entry-place" onClick={() => start(i, null)}>
              <PlaceMark place={m.place} />{m.place}
            </button>
          ))}
        </div>
        <button type="button" className="key key--wide" onClick={() => start(null, null)}>Somewhere else</button>
      </div>
    );
  }

  if (!menu) {
    return (
      <div className="sheet__stack" ref={root}>
        <Where name="Somewhere else" change="Change restaurant" onChange={() => start(undefined, null)} />
        <PasteDish date={p.date} meal={p.meal} onLogged={p.onLogged} />
      </div>
    );
  }

  if (!dish || !order) {
    return (
      <div className="sheet__stack" ref={root}>
        <Where place={menu.place} name={menu.place} change="Change restaurant" onChange={() => start(undefined, null)} />
        <Panel title={`Vegetarian at ${menu.place}`}>
          <div className="lines">
            {menu.dishes.map((d, i) => {
              const whole = d.steps.length === 0 && !d.sizes ? d.base?.v[0] : null;
              return (
                <Line key={d.name} name={d.name} sub={holds(d)} onClick={() => start(at, i)}
                  figure={whole ?? undefined} unit={whole != null ? "kcal" : undefined} />
              );
            })}
          </div>
        </Panel>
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
  const colours = foodColours(order.parts.map((x) => x.name));
  // One scale for every key of the dish, so a sauce can be compared with a bread.
  const most = Math.max(1, ...dish.steps.flatMap((s) => s.items.map((it) => energyOf(dish, it, size) ?? 0)));

  return (
    <div className="sheet__stack" ref={root}>
      <Where place={menu.place} name={dish.name} sub={`${menu.place}, vegetarian`} change="Change dish" onChange={() => start(at, null)}>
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
      </Where>

      {sections.length > 1 && (
        <div className="entry-steps" role="group" aria-label="Parts of the order">
          {sections.map((s, i) => (
            <button key={s.name} type="button" className="entry-steps__k" aria-current={tab === i} onClick={() => go(i)}>
              {s.name}{s.done && <i role="img" aria-label="chosen" />}
            </button>
          ))}
        </div>
      )}

      {dish.sizes && (
        <section data-sec={0} className="entry-sec">
          <Panel title="Size">
            <div className="keys entry-sizes" role="group" aria-label="Size">
              {dish.sizes.map((z, i) => (
                <button key={z.name} type="button" className="keys__k" aria-pressed={size === i} onClick={() => setSize(i)}>{z.name}</button>
              ))}
            </div>
          </Panel>
        </section>
      )}

      {dish.steps.map((step, si) => (
        <section key={step.name} data-sec={si + off} className="entry-sec">
          <Panel title={step.name === "Which" ? dish.name : step.name} note={rule(step)}>
            <div className="entry-opts" role="group" aria-label={step.name === "Which" ? dish.name : step.name}>
              {step.items.map((it, ii) => {
                const k = energyOf(dish, it, size);
                const on = (picks[si] ?? []).includes(ii);
                const colour = colours[order.parts.findIndex((x) => x.name === it.name)];
                return (
                  <button key={it.name} type="button" className="entry-opt" aria-pressed={on}
                    onClick={() => toggle(si, ii, step.pick === "one")}
                    style={{ "--level": `${((k ?? 0) / most) * 100}%`, "--food": on ? colour : undefined } as CSSProperties}>
                    <span className="entry-opt__name">{it.name}</span>
                    <span className="entry-opt__kcal tnum">{k === null ? "no energy figure" : `${k.toLocaleString()} kcal`}</span>
                  </button>
                );
              })}
            </div>
          </Panel>
        </section>
      ))}

      {order.maybe.length > 0 && (
        <p className="note">May not be vegetarian: {order.maybe.join(", ")}</p>
      )}

      {shown && p.meal !== "snack" && (
        <TagPicker origin={origin} cuisine={cuisine} origins={RESTAURANT}
          onChange={(o, c) => { setOrigin(o); setCuisine(c); }} />
      )}

      <div className="entry-foot">
        <div className="entry-order__strip" aria-hidden>
          {order.parts.map((x, i) => (x.kcal ? <i key={`${i}-${x.name}`} style={{ flexGrow: x.kcal, background: colours[i] }} /> : null))}
        </div>
        {error && <p className="alert" role="alert">{error}</p>}
        <div className="entry-order">
          <p className="entry-order__sum" aria-live="polite">
            {shown && <span className="entry-order__kcal fig">{Math.round(kcal).toLocaleString()}<small>kcal</small></span>}
            <span className="small tnum">{shown ? beside : waiting}</span>
          </p>
          <button type="button" className="key key--main" onClick={add} disabled={saving || !shown}>
            {saving ? "Adding…" : `Add to ${p.meal}`}
          </button>
        </div>
      </div>
    </div>
  );
}

/** A restaurant's dish was either brought to the door or eaten there. */
const RESTAURANT: Origin[] = ["ordered_in", "eaten_out"];

/** One part's own energy at this size, or null where the chain prints none. */
function energyOf(dish: MenuDish, it: MenuItem, size: number): number | null {
  const v = (it.by?.[size] ?? it.v)[0];
  if (v === null || v === undefined) return null;
  return Math.round(v * (it.by ? 1 : dish.sizes?.[size]?.times ?? 1));
}

/** What there is to choose in a dish, in a line: its versions, or its parts. */
function holds(d: MenuDish): string | undefined {
  const [first] = d.steps;
  if (!first) return d.base?.name;
  if (d.steps.length === 1 || first.name === "Which") {
    const names = first.items.map((it) => it.name);
    return names.length <= 3 ? names.join(", ") : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
  }
  const parts = d.steps.map((s) => s.name.toLowerCase()).join(", ");
  return parts.charAt(0).toUpperCase() + parts.slice(1);
}

function rule(s: MenuStep): string {
  if (s.pick === "one") return s.need ? "Pick one" : "One, or none";
  return `${s.need ? "Pick at least one" : "Any number, or none"}${s.split ? ". Several share one portion between them" : ""}`;
}

/** Where the order is from so far, and the way back a step. */
function Where(p: { place?: string; name: string; sub?: string; change: string; onChange: () => void; children?: ReactNode }) {
  return (
    <div className="entry-where">
      {p.place && <PlaceMark place={p.place} />}
      <span className="entry-where__name">{p.name}{p.sub && <small>{p.sub}</small>}</span>
      {p.children}
      <button type="button" className="key key--sm" aria-label={p.change} onClick={p.onChange}>Change</button>
    </div>
  );
}

/** Logo files the user put in src/assets/places/ (subway.svg, taco-bell.png). A place without one shows its initial. */
const LOGOS = import.meta.glob<string>("../assets/places/*.{svg,png,webp}", { eager: true, query: "?url", import: "default" });

function PlaceMark({ place }: { place: string }) {
  const slug = place.toLowerCase().replace(/\s+/g, "-");
  const logo = Object.entries(LOGOS).find(([path]) => path.split("/").pop()!.split(".")[0] === slug)?.[1];
  return logo
    ? <span className="entry-mark"><img src={logo} alt="" /></span>
    : <span className="entry-mark entry-mark--none fig" aria-hidden>{place.charAt(0)}</span>;
}
