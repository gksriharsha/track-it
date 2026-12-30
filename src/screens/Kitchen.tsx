import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { ANY_FOOD, dayWord, listBottles, listCustomFoods, listMeasures, listRecipes, listSupplements, listVessels } from "../api";
import { HomeList, KitchenError, useHomeJars } from "../components/AtHome";
import Info from "../components/Info";
import { Line, Panel } from "../components/Label";
import { potHelpings, potLevel, potMeasure } from "../components/Pots";
import ScreenHead from "../components/ScreenHead";
import ThinPot from "../components/ThinPot";
import { foodColour } from "../lib/foodColour";
import { useHashSheet } from "../lib/hashSheet";
import { useKitchen } from "../lib/useKitchen";
import type { Cook, Measure } from "../types";
import "./Kitchen.css";

interface Props {
  /** Given at the old address `#/kitchen`, which has no place name above it. */
  onBack?: () => void;
  onOpenJars: () => void;
  /** One jar, on its figures. */
  onOpenJar: (containerId: string) => void;
  onOpenPot: (cookId: string) => void;
  /** Add, opened on a pot, to serve from it. */
  onServePot: (cookId: string) => void;
  onOpenRecipes: () => void;
  onOpenCustomFoods: () => void;
  onOpenSupplements: () => void;
  onOpenVessels: () => void;
  onOpenBottles: () => void;
}

/** What is cooked, what is at home, and the things of your own both are made with. */
export default function Kitchen(p: Props) {
  const k = useKitchen();
  const { jars, error: jarsError } = useHomeJars();
  const put = useHashSheet("put", "away");
  const [measures, setMeasures] = useState<Measure[]>([]);
  useEffect(() => { listMeasures().then(setMeasures).catch(() => undefined); }, []);

  const [own, setOwn] = useState<Record<"recipes" | "foods" | "sups" | "vessels" | "bottles", number> | null>(null);
  const [ownError, setOwnError] = useState<string | null>(null);
  useEffect(() => {
    Promise.all([listRecipes(), listCustomFoods(), listSupplements(), listVessels(), listBottles()])
      .then(([recipes, foods, sups, vessels, bottles]) => setOwn({
        recipes: recipes.length, foods: foods.length, sups: sups.length,
        vessels: vessels.length, bottles: bottles.length,
      }))
      .catch((e) => setOwnError(String(e)));
  }, []);
  const ladles = measures.filter((m) => m.food === ANY_FOOD);

  return (
    <div className="screen screen--wide kitchen">
      {p.onBack && <ScreenHead title="Kitchen" onBack={p.onBack} />}
      <Panel title="Open pots" className="kitchen__pots">
        <KitchenError kitchen={k} />
        {k.pots === null ? !k.error && (
          <div aria-busy="true" aria-label="Loading the pots"><div className="skel" /><div className="skel" /></div>
        ) : k.pots.length === 0 ? (
          <div className="empty">
            <p>Cook a recipe and what is left of it is kept here, to serve from.</p>
            <button type="button" className="key key--main" onClick={p.onOpenRecipes}>Choose a recipe</button>
          </div>
        ) : k.pots.map((c) => (
          <OpenPot key={c.id} cook={c} measures={measures} ladle={ladles[0] ?? null} onChanged={() => void k.load()}
            onServe={() => p.onServePot(c.id)} onAdjust={() => p.onOpenPot(c.id)} />
        ))}
      </Panel>

      <Panel title="At home" className="kitchen__home"
        action={<button type="button" className="key key--sm" onClick={put.show}>Put away</button>}>
        {jarsError && <p className="alert" role="alert">{jarsError}</p>}
        <HomeList kitchen={k} jars={jars} start="pantry" fold onOpenPot={p.onOpenPot} onOpenJar={p.onOpenJar} />
      </Panel>

      <Panel className="kitchen__yours" title={
        <>
          Yours{" "}
          <Info title="Reference data">
            <p>
              13,694 reference foods are bundled: USDA Foundation, SR Legacy and FNDDS, with
              Indian-name aliases so <em>urad dal</em> finds the right entry.
            </p>
            <p>
              38 everyday Indian dishes are typical home recipes, valued from their ingredients.
              Proportions follow INDB's recipes (Jaacks et al., 2024) where it has the dish.
            </p>
          </Info>
        </>
      }>
        {ownError && <p className="alert" role="alert">{ownError}</p>}
        <div className="lines">
          <Line name="Recipes" figure={own?.recipes} onClick={p.onOpenRecipes} />
          <Line name="Foods you added" figure={own?.foods} onClick={p.onOpenCustomFoods} />
          <Line name="Supplements" figure={own?.sups} onClick={p.onOpenSupplements} />
          <Line name="Bowls and ladles" figure={own && own.vessels + ladles.length} onClick={p.onOpenVessels} />
          <Line name="Water bottles" figure={own?.bottles} onClick={p.onOpenBottles} />
          <Line name="Jars you weigh" figure={jarsError ? null : jars?.length} onClick={p.onOpenJars} />
        </div>
      </Panel>
    </div>
  );
}

/** Marks closer than this many to a pot would run together. */
const MOST_MARKS = 30;

/**
 * One pot: what is left of it, as a figure and as a level in its own colour
 * marked off in helpings, and everything that can be done with it. Water
 * stirred in is the part of the level that is water.
 */
function OpenPot(p: {
  cook: Cook;
  measures: Measure[];
  ladle: Measure | null;
  onServe: () => void;
  onAdjust: () => void;
  onChanged: () => void;
}) {
  const c = p.cook;
  const [error, setError] = useState<string | null>(null);
  const made = (c.weighed_yield_g ?? c.expected_yield_g) + c.water_g;
  const measure = potMeasure(c, p.measures);
  const helpings = measure && c.remaining_g > 0 && c.remaining_g < measure.grams
    ? `under 1 ${measure.noun}` : potHelpings(c, p.measures);
  const marks = measure && made / measure.grams <= MOST_MARKS
    ? Array.from({ length: Math.ceil(c.remaining_g / measure.grams) - 1 }, (_, i) => ((i + 1) * measure.grams / made) * 100)
    : [];
  return (
    <article className="pan" style={{ "--food": foodColour(c.name), "--level": `${potLevel(c) * 100}%` } as CSSProperties}>
      <div className="pan__head">
        <h3 className="pan__name">{c.name}<small>Cooked {dayWord(c.cooked_on)}</small></h3>
        <p className="pan__left fig">{Math.round(c.remaining_g).toLocaleString()}<small> g</small></p>
      </div>
      <div className="pan__level" aria-hidden>
        <i className="pan__fill">
          {c.water_g > 0 && <i className="pan__water" style={{ width: `${(1 - 1 / c.thin) * 100}%` }} />}
        </i>
        {marks.map((x) => <i key={x} className="pan__mark" style={{ left: `${x}%` }} />)}
      </div>
      <p className="pan__foot">
        <span>{helpings && `About ${helpings} left`}</span>
        <span className="tnum">of {Math.round(made).toLocaleString()} g</span>
      </p>
      <ThinPot cook={c} ladle={p.ladle} onChange={() => { setError(null); p.onChanged(); }} onError={setError}
        actions={[
          { label: "Serve", main: true, onClick: p.onServe },
          { label: "Adjust", onClick: p.onAdjust },
        ]} />
      {error && <p className="alert" role="alert">{error}</p>}
    </article>
  );
}
