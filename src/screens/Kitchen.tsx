import { useEffect, useState } from "react";
import { ANY_FOOD, listBottles, listCustomFoods, listMeasures, listRecipes, listSupplements, listVessels } from "../api";
import { BoardRow } from "../components/Board";
import Sheet from "../components/Sheet";
import Flap from "../components/Flap";
import Info from "../components/Info";
import Jars, { potMeasure } from "../components/Jars";
import { Rows, Thing } from "../components/KitchenArt";
import ThinPot from "../components/ThinPot";
import ScreenHead from "../components/ScreenHead";
import Unpack from "../components/Unpack";
import { useHashSheet, useHashSheetValue } from "../lib/hashSheet";
import { faded, guess, nameOf, shelvesOf, usedLine } from "../lib/kitchen";
import { shortDate } from "../lib/pantry";
import { pluralNoun } from "../lib/pieces";
import { keyOf, useKitchen } from "../lib/useKitchen";
import type { Measure } from "../types";

interface Props {
  onBack?: () => void;
  onOpenPantry: () => void;
  onOpenFridge: () => void;
  onOpenJars: () => void;
  onOpenPot: (cookId: string) => void;
  /** Add, opened on a pot, to serve from it. */
  onServePot: (cookId: string) => void;
  onOpenRecipes: () => void;
  onOpenCustomFoods: () => void;
  onOpenSupplements: () => void;
  onOpenVessels: () => void;
  onOpenBottles: () => void;
}

/** A count that turns over when it changes, or a dash while it is being read. */
const count = (n: number | undefined, id: string) =>
  n === undefined ? "…" : <Flap value={String(n)} id={`kit-${id}`} />;

const things = (n: number) => (n === 1 ? "1 thing" : `${n} things`);

/**
 * The kitchen: the fridge with its pots as jars on a shelf, the pantry's
 * first shelf under it, each opening on everything in it. A pot's sheet
 * serves from it, loosens it with water, or adjusts it. Everything here fills
 * itself from cooking and logging.
 *
 * Under those, everything else you own: this is a tab now, and what used to
 * sit behind "More" as a separate Library is the list at its foot.
 */
export default function Kitchen(p: Props) {
  const k = useKitchen();
  const { counts, pots } = k;
  const put = useHashSheet("put", "away");
  /** The pot whose sheet is open. In the hash, so Back closes it. */
  const pot = useHashSheetValue("pot");
  const [measures, setMeasures] = useState<Measure[]>([]);
  useEffect(() => { listMeasures().then(setMeasures).catch(() => undefined); }, []);
  const open = pots?.find((c) => c.id === pot.value) ?? null;
  const measure = open ? potMeasure(open, measures) : null;
  /* The pantry's first two rows: what was used last, and the door to the rest. */
  const pantry = shelvesOf(k.foods ?? [], "pantry", k.today).flatMap((x) => x.items).slice(0, 9);
  const [own, setOwn] = useState<Record<string, number>>({});
  const [ownError, setOwnError] = useState<string | null>(null);
  useEffect(() => {
    Promise.all([listRecipes(), listCustomFoods(), listSupplements(), listVessels(), listBottles()])
      .then(([recipes, foods, sups, vessels, bottles]) => setOwn({
        recipes: recipes.length, foods: foods.length, sups: sups.length,
        vessels: vessels.length, bottles: bottles.length,
      }))
      .catch((e) => setOwnError(String(e)));
  }, []);

  return (
    <div className="screen">
      <ScreenHead title="Kitchen" onBack={p.onBack} action={<button className="btn btn--quiet" onClick={put.show}>Put away</button>} />
      {(k.error ?? ownError) && <p className="alert" role="alert">{k.error ?? ownError}</p>}

      {/* The fridge: the pots, each a jar on the shelf. A tap is the pot's sheet. */}
      <section className="shelf-tile" aria-labelledby="kit-fridge">
        <div className="shelf-tile__head">
          <h2 id="kit-fridge" className="sf-h">Fridge</h2>
          <button className="link" onClick={p.onOpenFridge}>
            {counts ? (counts.freezer > 0 ? `${counts.fridge}, and ${counts.freezer} frozen` : things(counts.fridge)) : "…"}
          </button>
        </div>
        {pots && pots.length > 0
          ? <Jars pots={pots} measures={measures} onOpen={(c) => pot.show(c.id)} />
          : <p className="shelf-tile__none">No pots yet. Cook a recipe and it stands here.</p>}
      </section>

      <section className="shelf-tile" aria-labelledby="kit-pantry">
        <div className="shelf-tile__head">
          <h2 id="kit-pantry" className="sf-h">Pantry</h2>
          <button className="link" onClick={p.onOpenPantry}>{counts ? things(counts.pantry) : "…"}</button>
        </div>
        {pantry.length > 0
          ? <Rows items={pantry} per={3} render={(f, j) => (
              <Thing key={keyOf(f)} j={j} art={guess(nameOf(f)).art} name={nameOf(f)} line={usedLine(f, k.today)}
                old={faded(f, k.today)} onClick={p.onOpenPantry} />
            )} />
          : <p className="shelf-tile__none">Nothing put away yet.</p>}
      </section>

      <section>
        <h2 className="kit__h">
          Yours
          <Info title="Where the figures come from">
            <p>
              13,694 reference foods are bundled: USDA Foundation, SR Legacy and FNDDS, with
              Indian-name aliases so <em>urad dal</em> finds the right entry.
            </p>
            <p>
              38 everyday Indian dishes are typical home recipes, valued from their ingredients.
              Proportions follow INDB's recipes (Jaacks et al., 2024) where it has the dish.
            </p>
          </Info>
        </h2>
        <div className="tiles yours">
          <BoardRow glyph="book" title="Recipes" sub="Dishes you cook again" figure={count(own.recipes, "recipes")} onClick={p.onOpenRecipes} />
          <BoardRow glyph="tag" title="Foods you added" sub="Read off a pack" figure={count(own.foods, "foods")} onClick={p.onOpenCustomFoods} />
          <BoardRow glyph="tablet" title="Supplements" sub="Taken by count" figure={count(own.sups, "sups")} onClick={p.onOpenSupplements} />
          <BoardRow glyph="bowl" title="Bowls and ladles" sub="Weighed once" figure={count(own.vessels, "vessels")} onClick={p.onOpenVessels} />
          <BoardRow glyph="drop" tone="water" title="Water bottles" sub="Weighed full once" figure={count(own.bottles, "bottles")} onClick={p.onOpenBottles} />
          <BoardRow glyph="jar" title="Jars you weigh" sub="Salt, oil and the rest" onClick={p.onOpenJars} />
        </div>
      </section>

      <Sheet open={open !== null} onClose={pot.hide} title={open?.name ?? ""}>
        {open && (
          <div className="potsheet">
            <p className="amount__note">
              Cooked {shortDate(open.cooked_on)}, about {Math.round(open.remaining_g).toLocaleString()} g left
              {measure ? `, about ${Math.floor(open.remaining_g / measure.grams)} ${pluralNoun(measure.noun)}` : ""}.
            </p>
            <ThinPot cook={open} ladle={measures.find((m) => m.food === ANY_FOOD) ?? null}
              onChange={() => void k.load()} onError={setOwnError}
              actions={[
                { label: "Serve some", glyph: "bowl", onClick: () => p.onServePot(open.id) },
                { label: "Adjust", glyph: "pencil", onClick: () => p.onOpenPot(open.id) },
              ]} />
          </div>
        )}
      </Sheet>

      <Unpack open={put.open} onClose={put.hide} foods={k.foods ?? []} today={k.today} counts={counts} onChanged={k.load} />
    </div>
  );
}
