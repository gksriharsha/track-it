/**
 * Adding up an order from a chain's menu. Runs in a bare Node process:
 *
 *     node src/lib/menus.test.ts
 */
import { LIKE_IDS, estimated, likeOf } from "./menuLike.ts";
import { MENUS, MENU_NUTRIENTS, orderOf } from "./menus.ts";

let failures = 0;
function same(name: string, got: unknown, want: unknown) {
  if (JSON.stringify(got) === JSON.stringify(want)) return;
  failures++;
  console.error(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
}
const dish = (place: string, name: string) =>
  MENUS.find((m) => m.place === place)!.dishes.find((d) => d.name === name)!;
const of = (o: ReturnType<typeof orderOf>, id: number) => o.nutrients.find((n) => n.nutrient_id === id)?.amount;

for (const m of MENUS) for (const d of m.dishes) for (const it of [d.base, ...d.steps.flatMap((s) => s.items)]) {
  if (it) same(`${m.place} ${d.name} ${it.name} has a figure per nutrient`, it.v.length, MENU_NUTRIENTS.length);
}

const sub = dish("Subway", "Sub");
same("a sub cannot be added without bread", orderOf(sub, []).ready, false);
// Multigrain, veggie patty, provolone, lettuce + tomatoes, mayonnaise.
const six = orderOf(sub, [[1], [0], [3], [0, 1], [5]]);
same("a 6-inch is the sum of its parts", [six.ready, of(six, 1008), of(six, 1003), of(six, 1093), six.grams],
  [true, 565, 21, 955, 251]);
const foot = orderOf(sub, [[1], [0], [3], [0, 1], [5]], 1);
same("a footlong is double", [foot.name, of(foot, 1008), foot.grams], ["Sub, footlong", 1130, 502]);
same("bread and cheese may not be vegetarian", six.maybe, ["Hearty Multigrain (enzymes)", "Provolone (enzymes)"]);
same("a wrap is named by which", orderOf(dish("Subway", "Wrap"), [[0]]).name, "Veggie Delite wrap");
same("a cookie whose fiber prints as <1 has no fiber figure",
  of(orderOf(dish("Subway", "Cookie or side"), [[0]]), 1079), undefined);

const bowl = dish("Cava", "Bowl");
// Half basmati, half super greens, with falafel: (290 + 35) / 2 + 350.
const b = orderOf(bowl, [[0, 3], [], [0]]);
same("two bases are half of each", [of(b, 1008), of(b, 1003)], [512.5, 10]);
same("Cava prints no added sugars, so none is logged", [of(b, 1235), b.grams], [undefined, null]);

const chips = orderOf(dish("Chipotle", "Chips"), [[0]]);
same("chips and guacamole is Chipotle's own 770", [chips.name, of(chips, 1008)], ["Chips", 770]);

const latte = dish("Starbucks", "Hot drink");
same("a size with figures of its own is not multiplied",
  [orderOf(latte, [[0]], 0).name, of(orderOf(latte, [[0]], 0), 1008), of(orderOf(latte, [[0]], 2), 1008)],
  ["Caffè Latte, grande", 190, 250]);
same("a half is Panera's own figure",
  [orderOf(dish("Panera", "Sandwich"), [[1]], 1).name, of(orderOf(dish("Panera", "Sandwich"), [[1]], 1), 1008)],
  ["Grilled Cheese, half", 400]);
same("a figure Taco Bell prints as <5 is left out",
  of(orderOf(dish("Taco Bell", "Burrito or taco"), [[1]]), 1253), undefined);
const bagel = orderOf(dish("Einstein Bros", "Bagel"), [[0], [0]]);
same("a bagel with shmear is the two added", [bagel.name, of(bagel, 1008), bagel.grams], ["Plain bagel", 400, 140]);
// Paneer, white rice, chickpea masala: 480 + 330 + 380, as Choolaah's guide says to add them.
const cb = orderOf(dish("Choolaah", "Bowl"), [[0], [0], [1], []]);
same("a Choolaah bowl is its three parts added", [cb.ready, of(cb, 1008), of(cb, 1003)], [true, 1190, 54]);
// Half paneer, half tofu: (480 + 230) / 2, and nothing can be added with no protein.
same("two Choolaah proteins are half of each",
  [of(orderOf(dish("Choolaah", "Bowl"), [[0, 2], [], [], []]), 1008), orderOf(dish("Choolaah", "Bowl"), [[], [0], [], []]).ready],
  [355, false]);
const qb = orderOf(dish("Qdoba", "Burrito"), [[0], [0], [1], [3]]);
same("a Qdoba burrito starts from its tortilla", of(qb, 1008), 300 + 190 + 140 + 35 + 50);
const rings = orderOf(dish("Burger King", "Fries or rings"), [[1]], 3);
same("Burger King's large onion rings are its own 430, with its shared-equipment note",
  [rings.name, of(rings, 1008), rings.maybe], ["Onion Rings, large", 430, ["Onion Rings (fish on shared equipment)"]]);
for (const m of MENUS) for (const d of m.dishes) for (const it of d.steps.flatMap((s) => s.items)) {
  if (it.by) same(`${m.place} ${it.name} has a row per size`, it.by.length, d.sizes?.length);
}

// Estimates: half a reference food's 200 kcal is half of everything else it has; printed figures and water stay out.
const ref = new Map([[7, new Map([[1008, 200], [1087, 100], [1093, 500], [1051, 60]])]]);
same("an estimate is scaled to the printed calories",
  estimated([{ like: 7, kcal: 100, grams: null }, { kcal: 300, grams: null }], ref), [{ nutrient_id: 1087, amount: 50 }]);
same("a part with no calories is scaled by its weight",
  estimated([{ like: 7, kcal: 0, grams: 20 }], ref), [{ nutrient_id: 1087, amount: 20 }]);
same("what a part is like",
  [likeOf("Burger King", "Sweet", "Chocolate Chip Cookies, 2"), likeOf("Einstein Bros", "Bagel", "Plain"),
    likeOf("Subway", "Salad", "Lettuce"), likeOf("Choolaah", "Snack or side", "Samosa")],
  [2707909, 2707684, 2709789, undefined]);
/* Node's own modules, reached without its type declarations: the app's
   type check (`tsc`, in `pnpm build`) has none, and must still pass. */
const node = globalThis as unknown as { process: { env: Record<string, string | undefined> } };
const { DatabaseSync } = await import("node:sqlite" as string);
let db: { prepare(sql: string): { get(id: number): { amount?: unknown } | undefined } } | null = null;
try {
  db = new DatabaseSync("src-tauri/resources/usda_core.db", { readOnly: true });
} catch {
  // CI tests before it builds the reference database, as the Rust tests do.
  console.log("menus: skipping the reference-food checks, usda_core.db not built");
}
if (db) {
  const kcal = db.prepare("select amount from food_nutrients where fdc_id = ? and nutrient_id = 1008");
  for (const id of LIKE_IDS) same(`reference food ${id} has calories`, ((kcal.get(id)?.amount as number) ?? 0) > 0, true);
  let all = 0, matched = 0;
  for (const m of MENUS) for (const d of m.dishes) for (const it of [...(d.base ? [d.base] : []), ...d.steps.flatMap((s) => s.items)]) {
    all++;
    if (likeOf(m.place, d.name, it.name)) matched++; else if (node.process.env.UNMATCHED) console.log(`  no estimate: ${m.place}: ${d.name}: ${it.name}`);
  }
  console.log(`menus: ${matched} of ${all} parts have an estimate`);
}

if (failures > 0) throw new Error(`${failures} failed`);
console.log("menus: ok");
