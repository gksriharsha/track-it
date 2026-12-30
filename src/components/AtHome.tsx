import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { dayWord, getPantry } from "../api";
import { foodColour } from "../lib/foodColour";
import { useHashSheet, useHashSheetValue } from "../lib/hashSheet";
import { daysBetween, FADE, faded, guess, KITCHEN_DAYS, latest, nameOf, SHELVES, shelvesOf, usedLine } from "../lib/kitchen";
import { amount, lastLine, pantryPeriod } from "../lib/pantry";
import { keyOf, useKitchen } from "../lib/useKitchen";
import type { ContainerSummary, KitchenFood, Place } from "../types";
import Info from "./Info";
import KeptSheet from "./KeptSheet";
import { Line } from "./Label";
import ScreenHead from "./ScreenHead";
import Unpack from "./Unpack";
import "../screens/Kitchen.css";

export const PLACES: readonly [Place, string][] = [["pantry", "Pantry"], ["fridge", "Fridge"], ["freezer", "Freezer"]];

export type HomeJar = { jar: ContainerSummary; description: string };
type Kitchen = ReturnType<typeof useKitchen>;

/** The jars you weigh, which stand on the pantry's shelves. Null until read. */
export function useHomeJars(): { jars: HomeJar[] | null; error: string | null } {
  const [jars, setJars] = useState<HomeJar[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const { from, to } = pantryPeriod();
    getPantry(from, to).then(
      (res) => { if (live) setJars(res.foods.flatMap((f) => f.containers.map((jar) => ({ jar, description: f.description })))); },
      (e) => { if (live) { setJars([]); setError(String(e)); } },
    );
    return () => { live = false; };
  }, []);
  return { jars, error };
}

function jarShelf(j: HomeJar): string {
  const g = guess(j.description);
  return g.place === "pantry" ? g.shelf : "Oils and spices";
}

/* The axis: days since used, from 0 to 100% of the plot. A logarithm, so the
   first week has more room than the last three months. */
const TICKS = [0, 7, 30, 90, KITCHEN_DAYS];
const at = (days: number): number =>
  (Math.log1p(Math.min(KITCHEN_DAYS, Math.max(0, days)) / 4) / Math.log1p(KITCHEN_DAYS / 4)) * 100;
const across = (days: number) => ({ "--x": `${at(days)}%` }) as CSSProperties;

/** On Kitchen a long shelf shows this many and folds the rest into one line. */
const SHOWN = 6;

/**
 * What is at home, one place at a time. Every thing stands on the same axis at
 * how long ago it was used, so what has been sitting is seen by where it is.
 * Holds the sheets for putting things away and for one thing (`put`, `kept` in
 * the hash), which its screens open.
 */
export function HomeList(p: {
  kitchen: Kitchen;
  jars: HomeJar[] | null;
  start: Place;
  /** Fold long shelves, where the list is one part of a page. */
  fold?: boolean;
  onOpenJar: (containerId: string) => void;
  onOpenPot: (cookId: string) => void;
}) {
  const { foods, pots, counts, today, load, error } = p.kitchen;
  const [place, setPlace] = useState<Place>(p.start);
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const put = useHashSheet("put", "away");
  const kept = useHashSheetValue("kept");
  const open = kept.value ? foods?.find((f) => keyOf(f) === kept.value) ?? null : null;

  const kinds = foods ? shelvesOf(foods, place, today) : [];
  const shelves = SHELVES[place].map((shelf) => ({
    shelf,
    jars: place === "pantry" ? (p.jars ?? []).filter((j) => jarShelf(j) === shelf) : [],
    // Pots stand on the fridge's first shelf.
    pots: place === "fridge" && shelf === SHELVES.fridge[0] ? pots ?? [] : [],
    items: kinds.find((s) => s.shelf === shelf)?.items ?? [],
  })).filter((s) => s.jars.length + s.pots.length + s.items.length > 0);
  const ready = foods !== null && p.jars !== null;

  return (
    <div className="home">
      <div className="keys" role="group" aria-label="Where at home">
        {PLACES.map(([id, label]) => (
          <button key={id} type="button" className="keys__k home__place" aria-pressed={place === id} onClick={() => setPlace(id)}>
            {label}{counts && <span className="fig">{counts[id]}</span>}
          </button>
        ))}
      </div>

      {!ready ? error ? (
        <div className="empty home__empty"><p>What is at home could not be read.</p></div>
      ) : (
        <div aria-busy="true" aria-label="Loading what is at home">
          {[80, 68, 56].map((w) => <div className="skel" key={w} style={{ width: `${w}%` }} />)}
        </div>
      ) : shelves.length === 0 ? (
        <Empty place={place} />
      ) : (
        <>
          {kinds.length > 0 && <Scale place={place} />}
          {shelves.map((s) => {
            const folded = p.fold && s.items.length > SHOWN + 1 && !unfolded.has(s.shelf);
            const shown = folded ? s.items.slice(0, SHOWN) : s.items;
            const rest = folded ? s.items.slice(SHOWN) : [];
            return (
              <section key={s.shelf} className="home__shelf">
                {place !== "freezer" && (
                  <h3 className="home__name">{s.shelf}</h3>
                )}
                {s.pots.map((c) => (
                  <Line key={c.id} name={c.name} sub={`Cooked ${dayWord(c.cooked_on)}`}
                    figure={Math.round(c.remaining_g).toLocaleString()} unit="g"
                    onClick={() => p.onOpenPot(c.id)} />
                ))}
                {s.jars.map(({ jar }) => {
                  const last = lastLine(jar.last);
                  return (
                    <Line key={jar.id} name={jar.name}
                      sub={last ? (jar.last!.kind === "poured_in" ? `Last ${last.when}` : `Last read ${last.when}`) : "No reading yet"}
                      figure={jar.last ? amount(jar.last.amount) : undefined} unit={jar.last?.unit} onClick={() => p.onOpenJar(jar.id)} />
                  );
                })}
                {s.items.length > 0 && (
                  <div className="home__things">
                    <Grid place={place} />
                    {shown.map((f) => <Thing key={keyOf(f)} food={f} today={today} onClick={() => kept.show(keyOf(f))} />)}
                    {rest.length > 0 && (
                      <button type="button" className="home__thing" aria-expanded={false}
                        onClick={() => setUnfolded((was) => new Set([...was, s.shelf]))}>
                        <span className="home__words"><span className="home__more">Show {rest.length} more</span></span>
                        <span className="home__plot" aria-hidden>
                          {rest.map((f) => <Mark key={keyOf(f)} food={f} today={today} />)}
                        </span>
                      </button>
                    )}
                  </div>
                )}
              </section>
            );
          })}
        </>
      )}

      <KeptSheet food={open} today={today} onClose={kept.hide} onChanged={load} />
      <Unpack open={put.open} onClose={put.hide} foods={foods ?? []} today={today} counts={counts} onChanged={load} />
    </div>
  );
}

/** Its key is Put away, which stands at the head of both screens that show the list. */
function Empty(p: { place: Place }) {
  const said = {
    pantry: ["Nothing on the shelves yet", "Cooking fills them. So does putting a shop away."],
    fridge: ["Nothing in the fridge yet", "Pots go in by themselves. So does what you cook with."],
    freezer: ["Nothing frozen", "Put a shop away, or press a thing in the pantry or the fridge to move it here."],
  }[p.place];
  return (
    <div className="empty home__empty">
      <h3>{said[0]}</h3>
      <p>{said[1]}</p>
    </div>
  );
}

/** What the axis measures, once, above the lines that share it. */
function Scale({ place }: { place: Place }) {
  return (
    <div className="home__scale">
      <span>Days since used or <span className="home__last">put away <HomeInfo /></span></span>
      <span className="home__ticks" aria-hidden>
        <i className="home__past" style={across(FADE[place])} />
        {TICKS.map((d) => <span key={d} className="fig" style={across(d)}>{d}</span>)}
      </span>
    </div>
  );
}

function Grid({ place }: { place: Place }) {
  return (
    <div className="home__grid" aria-hidden>
      <i className="home__past" style={across(FADE[place])} />
      {TICKS.map((d) => <i key={d} className="home__rule" style={across(d)} />)}
    </div>
  );
}

function Mark({ food, today }: { food: KitchenFood; today: string }) {
  return (
    <i className="home__mark" style={{
      ...across(daysBetween(latest(food), today)),
      background: faded(food, today) ? "var(--ink-3)" : foodColour(nameOf(food)),
    }} />
  );
}

function Thing({ food, today, onClick }: { food: KitchenFood; today: string; onClick: () => void }) {
  const old = faded(food, today);
  return (
    <button type="button" className={`home__thing${old ? " is-old" : ""}`} aria-haspopup="dialog" onClick={onClick}>
      <span className="home__words">
        <span className="line__name">{nameOf(food)}</span>
        <span className="line__sub">{usedLine(food, today)}{old && <span className="vh">, greyed back</span>}</span>
      </span>
      <span className="home__plot" aria-hidden>
        <i className="home__reach" style={across(daysBetween(latest(food), today))} />
        <Mark food={food} today={today} />
      </span>
    </button>
  );
}

/** How the list keeps itself, behind the (i) on its scale. */
function HomeInfo() {
  return (
    <Info title="What is at home">
      <p>
        The list keeps itself. A food is at home when a pot used it or it was logged at home, and it
        stands at how many days ago that was, or how long ago it was put away. Recent days have more
        room on the scale.
      </p>
      <p>
        Past the start of the shading a thing is greyed back: after {FADE.fridge} days in the fridge,
        and {FADE.pantry} in the pantry or the freezer. It stays on the list and leaves the count beside its
        place. After {KITCHEN_DAYS} days it leaves the list.
      </p>
      <p>
        Where a thing lives is guessed from its name. Press it to move it, or to say it is finished.
        A food kept in a jar you weigh is listed once, as the jar, with its last reading.
      </p>
    </Info>
  );
}

/** The whole list as a screen of its own, opened on one place. */
export function HomeScreen(p: {
  start: Place;
  onBack?: () => void;
  onOpenJar: (containerId: string) => void;
  onOpenPot: (cookId: string) => void;
}) {
  const kitchen = useKitchen();
  const { jars, error } = useHomeJars();
  const put = useHashSheet("put", "away");
  return (
    <div className="screen home-screen">
      <ScreenHead title="At home" onBack={p.onBack}
        action={<button type="button" className="key key--sm" onClick={put.show}>Put away</button>} />
      <KitchenError kitchen={kitchen} />
      {error && <p className="alert" role="alert">{error}</p>}
      <HomeList kitchen={kitchen} jars={jars} start={p.start} onOpenJar={p.onOpenJar} onOpenPot={p.onOpenPot} />
    </div>
  );
}

export function KitchenError({ kitchen }: { kitchen: Kitchen }) {
  if (!kitchen.error) return null;
  return (
    <div className="alert home__failed" role="alert">
      <span>{kitchen.error}</span>
      <button type="button" className="key key--sm" onClick={() => void kitchen.load()}>Try again</button>
    </div>
  );
}
