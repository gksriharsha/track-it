/**
 * The weight a handful is guessed at. Runs in a bare Node process, like the
 * other tests here:
 *
 *     node src/lib/handful.test.ts
 *
 * What it guards: a handful is the food's own — almonds by the weighed
 * handful, chips by the published one, a cereal by the cup its pack prints — an
 * ingredient or a flavour does not lend its figure to the dish, and a liquid
 * gets no handful.
 */
import type { Portion } from "../types";
import { handful, packCup } from "./handful.ts";

let failed = 0;
let held = 0;
function is(claim: string, got: unknown, want: unknown): void {
  if (JSON.stringify(got) === JSON.stringify(want)) {
    held += 1;
    console.log(`  ok   ${claim}`);
  } else {
    failed += 1;
    console.log(`  FAIL ${claim}\n         got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  }
}
const cup = (g: number, unit = "cup", amount = 1): Portion[] => [{ amount, unit, description: null, gram_weight: g }];
const g = (names: string | string[], portions: Portion[] = []) =>
  handful(typeof names === "string" ? [names] : names, portions)?.grams ?? null;
/** A pack as the sheet asks for it: its name, its serving's words, and the cup those words give. */
const pack = (name: string, serving: string, grams: number) => g([name, serving], packCup(serving, grams));

// By the kind of food, where a handful of it has been weighed or printed.
is("almonds: the weighed handful, not the cup rule", g("Nuts, almonds", cup(143, "cup, whole")), 41);
is("peanuts are not almonds", g("Peanuts, all types, oil-roasted, with salt", cup(144)), 33);
is("a pack of peanuts, by its own name", g("Haldiram's Salted Peanuts"), 33);
is("mixed nuts with peanuts are mixed nuts", g("Nuts, mixed nuts, dry roasted, with peanuts"), 36);
is("chips", g("Snacks, potato chips, plain, salted", [{ amount: 1, unit: "oz", description: null, gram_weight: 28 }]), 12);
is("a pack named by its brand, by the food it stands in for", g(["Lay's Classic", "Snacks, potato chips, plain, salted"]), 12);
is("a pack that counts chips", g(["Classic", "1 oz (28g/About 15 chips)"]), 12);
is("a pack typed in by hand, by the piece it counts", g(["Kettle Brand Sea Salt", "", "13 chips"]), 12);
is("a pack known only by its brand and flavour", g("Lay's American Style Cream & Onion"), 12);
is("corn chips, four parts into the name", g("Snacks, corn-based, extruded, chips, plain"), 12);
is("cheese puffs are lighter than chips", g("Snacks, corn-based, extruded, puffs or twists, cheese-flavor"), 9);
is("popcorn", g("Snacks, popcorn, air-popped", cup(8)), 7);
is("popcorn chips are chips", g("Popcorn chips, plain", cup(30)), 12);
is("popcorn chicken is not popcorn", g("KFC, Popcorn Chicken"), 25);
is("pistachios are not the other nuts", g("Nuts, pistachio nuts, raw", cup(123)), 20);
is("cornflakes", g("Cereals ready-to-eat, corn flakes", cup(28)), 13);
is("raisins", g("Raisins, seedless", cup(145, "cup (not packed)")), 30);
is("grapes", g("Grapes, red or green, raw", cup(151)), 80);
is("cherries, which are the size of grapes", g("Cherries, sweet, raw", cup(138, "cup, with pits, yields")), 80);
is("fries", g("McDONALD'S, french fries"), 40);
is("thick-cut fries weigh twice as much", g("Potatoes, french fried, steak fries, frozen"), 83);
is("Hot Fries are a snack", g("Andy Capp's Hot Fries"), 12);
is("puffed rice by its other names", [g("Murmura"), g("Swad Mamra")], [9, 9]);
is("but Mamra almonds are almonds", g("Mamra Almonds"), 41);
is("dry grapes are raisins", [g("Dry Grapes"), g("Dried Black Grapes")], [30, 30]);
is("walnuts sold as halves", g("Walnut Halves & Pieces"), 31);
is("bhujia, by the cup of a mix like it", g("Haldiram's Aloo Bhujia"), 21);

// The kind is what the food is, not what flavours it or goes into it.
is("peanut butter is not peanuts", g("Peanut butter"), 25);
is("a raisin bagel is not raisins", g("Bagels, cinnamon-raisin, toasted"), 25);
is("nor rice with raisins", g("Rice with raisins"), 25);
is("nor a cookie that says it has none", g("Cookies, raisin-free (without raisins)"), 25);
is("granola with almonds in its name is granola", g("Granola, Honey & Almonds"), 30);
is("crackers with nuts are crackers", g("Crackers, rice and nuts", cup(52)), 18);
is("a coated pretzel is no plain pretzel", g("Pretzels, hard, chocolate coated", cup(86)), 23);
is("freeze-dried fruit is lighter than fresh or dried", [g("Freeze Dried Strawberries; 1 bag"), g("Freeze-Dried Mango; 1 bag")], [11, 11]);
is("unless it is dipped in chocolate", g("Dark Chocolate Covered Freeze-Dried Strawberries; 1/4 cup (30g)"), 30);
is("a sweet named after cherries is not cherries", g("Haribo Happy Cherries"), 25);
is("a mixture of fruit is not the snack", g("Fruit mixture, frozen", cup(150)), 31);
is("an almond bar is not almonds", g("Snacks, granola bars, hard, almond"), 25);
is("chocolate chips are not chips", g("Baking chocolate chips", cup(168)), 32);
is("nor are any others for baking", g(["Semi-Sweet Morsels", "1 Tbsp (14g/About 16 chips)"]), 25);
is("coconut is not a handful of nuts", g("Nuts, coconut meat, raw", cup(80)), 22);

// Any other food: from what a cup of it weighs, or a middling figure.
is("a half-cup portion is read as a cup", g("Roasted gram", cup(60, "cup", 0.5)), 27);
is("a cup named in the description", g("Toasted corn", [{ amount: 1, unit: "52000", description: "1 cup", gram_weight: 64 }]), 20);
is("a crushed cup is passed over", g("Rusks", cup(90, "cup, crushed")), 25);
is("a cereal, by the cup its pack prints", pack("Cheerios", "1 1/2 cups (39g)", 39), 13);
is("the cup said after the weight", pack("Puffcorn", "1 oz (28g/About 2 1/2 cups)", 28), 8);
is("a part of a cup, however it is written", ["2/3 cup (64g)", "⅔ cup (64g)", "2⁄3 cup", "2/ 3 cup"].map((s) => pack("Oat clusters", s, 64)), [24, 24, 24, 24]);
is("or as a decimal", ["0.5 cup", ".5 cup"].map((s) => pack("Oat clusters", s, 48)), [24, 24]);
is("a cup and a half", ["1 1/2 cups", "1½ cups", "1-1/2 cups", "1.5 cups"].map((s) => pack("Cheerios", s, 39)), [13, 13, 13, 13]);
is("a range is not a sum", pack("Oat rings", "3/4-1 cup (30g)", 30), 14);
is("a pack that says no cup", packCup("1 oz (28 g)", 28), []);
is("a pack of soup gets no handful", pack("Lentil soup", "1 cup (245 g)", 245), null);
is("nothing known", g("Roasted chana"), 25);
is("milk gets no handful", g("Milk, whole", cup(244)), null);
is("nor oil", g("Oil, olive", cup(216)), null);
is("the figure says what it rests on", handful(["Almonds"], [])?.from.includes("Otago"), true);

console.log(`\n${held} held, ${failed} failed`);
// Thrown rather than process.exit: these tests are typechecked with the app,
// which has no Node types.
if (failed > 0) throw new Error(`${failed} claim(s) failed`);
