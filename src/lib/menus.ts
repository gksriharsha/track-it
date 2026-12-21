/**
 * Restaurant chains' vegetarian menus, to build an order from in taps.
 *
 * Every figure is the chain's own, copied from the document named in `source`;
 * nothing is estimated. An order is logged the way a pasted estimate is
 * (`import_log_rows`): a restaurant dish of one portion, offered again under
 * "From restaurants".
 *
 * What is listed is what the chain itself marks vegetarian (Cava, Chipotle).
 * Subway marks nothing, so its ingredient guide was read with the app's own
 * rule (`nonVegetarian`): anything with meat or fish is left out, and `maybe`
 * carries the words that may come from an animal (enzymes in bread and cheese).
 *
 * shortcut: menus are compiled in, so a chain's change needs an app update;
 * move them into the reference database if they go stale often.
 */

import { BURGER_KING, CHICK_FIL_A, CHOOLAAH, EINSTEIN, PANERA, QDOBA, STARBUCKS, TACO_BELL } from "./menusMore.ts";

/** Label nutrients in the order every row below is written. */
export const MENU_NUTRIENTS = [1008, 1004, 1258, 1257, 1253, 1093, 1005, 1079, 2000, 1235, 1003];

/** One figure per `MENU_NUTRIENTS`; null where the chain prints none (or "<1"). */
type Figures = (number | null)[];

export interface MenuItem {
  name: string;
  v: Figures;
  /** Its own figures per size of the dish, where the chain prints each size. */
  by?: Figures[];
  /** Grams, where the chain prints a serving weight. */
  g?: number;
  /** Words on its ingredient list that may come from an animal. */
  maybe?: string;
}

export interface MenuStep {
  name: string;
  /** One of these, or any number. */
  pick: "one" | "many";
  /** Nothing can be added until one is picked. */
  need?: boolean;
  /** The picks share one portion between them: two bases are half of each. */
  split?: boolean;
  items: MenuItem[];
}

export interface MenuDish {
  name: string;
  /** After the one choice that names it: "Veggie Delite" + " wrap". */
  suffix?: string;
  /** What is in it before any choice; absent for a dish that is all choices. */
  base?: MenuItem;
  /** Everything is multiplied by the size picked: a footlong is two 6-inch. */
  sizes?: { name: string; times: number }[];
  steps: MenuStep[];
}

export interface Menu {
  place: string;
  /** The chain's document the figures were copied from, and its date. */
  source: string;
  /** How the chain's portions were read, for the (i). */
  note: string;
  dishes: MenuDish[];
}

/** kcal, fat, sat, trans, chol, sodium, carb, fiber, sugars, added sugars, protein. */
const s = (name: string, g: number, v: Figures, maybe?: string): MenuItem => ({ name, g, v, maybe });
/** The same without added sugars or a weight, as Cava and Chipotle print them. */
const c = (name: string, ...n: number[]): MenuItem =>
  ({ name, v: [...n.slice(0, 9), null, n[9]] });

const ENZ = "enzymes";

const SUB_VEG: MenuStep = {
  name: "Vegetables", pick: "many", items: [
    s("Lettuce", 21, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    s("Tomatoes", 35, [5, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0]),
    s("Cucumbers", 14, [0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0]),
    s("Green peppers", 7, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    s("Onions", 7, [0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0]),
    s("Spinach", 7, [0, 0, 0, 0, 0, 5, 0, 0, 0, 0, 0]),
    s("Black olives", 3, [0, 0, 0, 0, 0, 20, 0, 0, 0, 0, 0]),
    s("Pickles", 12, [0, 0, 0, 0, 0, 160, 0, 0, 0, 0, 0]),
    s("Banana peppers", 4, [0, 0, 0, 0, 0, 65, 0, 0, 0, 0, 0]),
    s("Jalapeños", 4, [0, 0, 0, 0, 0, 70, 0, 0, 0, 0, 0]),
    s("Sliced avocado", 28, [45, 4, 1, 0, 0, 0, 2, 2, 0, 0, 1]),
    s("Smashed avocado", 35, [70, 6, 1, 0, 0, 130, 3, 2, 0, 0, 1]),
  ],
};

const SUB_SAUCE: MenuStep = {
  name: "Sauces", pick: "many", items: [
    s("Baja Chipotle", 14, [70, 7, 1, 0, 5, 125, 1, 0, 1, 0, 0]),
    s("BBQ", 14, [25, 0, 0, 0, 0, 115, 6, 0, 5, 5, 0]),
    s("Buffalo", 14, [0, 0, 0, 0, 0, 440, 1, 0, 0, 0, 0]),
    s("Honey Mustard", 14, [60, 5, 1, 0, 5, 125, 3, 0, 3, 3, 0]),
    s("Hot Honey", 14, [30, 0, 0, 0, 0, 120, 8, 0, 8, 8, 0]),
    s("Mayonnaise", 14, [100, 11, 2, 0, 10, 65, 0, 0, 0, 0, 0]),
    s("Yellow mustard", 14, [10, 1, 0, 0, 0, 170, 1, 0, 0, 0, 0]),
    s("Oil & vinegar", 9, [45, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    s("Parmesan Vinaigrette", 14, [60, 6, 1, 0, 0, 140, 1, 0, 1, 1, 0], "parmesan"),
    s("Peppercorn Ranch", 14, [80, 8, 2, 0, 5, 100, 1, 0, 1, 0, 0]),
    s("Roasted Garlic Aioli", 14, [80, 9, 2, 0, 5, 150, 1, 0, 1, 0, 0]),
    s("Sweet Onion Teriyaki", 14, [30, 0, 0, 0, 0, 130, 7, 0, 6, 6, 0]),
  ],
};

const SUBWAY: Menu = {
  place: "Subway",
  source: "Subway U.S. Nutrition Information and Product Ingredient Guide, October 2026",
  note: "A sub is built from Subway's figures for each part on a 6-inch; a footlong is double, as Subway says. "
    + "Wraps and salads are Subway's own listed figures, with cheese and vegetables; a salad's dressing is not in them.",
  dishes: [
    {
      name: "Sub",
      sizes: [{ name: "6-inch", times: 1 }, { name: "Footlong", times: 2 }],
      steps: [
        { name: "Bread", pick: "one", need: true, items: [
          s("Artisan Italian", 71, [210, 2, 1, 0, 0, 380, 39, 1, 3, 2, 8], ENZ),
          s("Hearty Multigrain", 71, [200, 3, 0, 0, 0, 350, 36, 3, 4, 4, 9], ENZ),
          s("Italian Herbs & Cheese", 82, [250, 5, 2, 0, 10, 580, 42, 2, 3, 2, 10], ENZ),
          s("Jalapeño Cheddar", 82, [240, 5, 2, 0, 5, 500, 39, 2, 3, 2, 9], ENZ),
          s("Flatbread", 78, [220, 4, 1, 0, 0, 380, 39, 1, 2, 2, 6], ENZ),
        ] },
        { name: "Filling", pick: "many", items: [
          s("Veggie patty", 85, [170, 9, 1, 0, 0, 320, 17, 8, 2, 0, 6]),
          s("Egg patty", 85, [180, 15, 4, 0, 240, 220, 2, 0, 0, 0, 10]),
        ] },
        { name: "Cheese", pick: "one", items: [
          s("American", 23, [80, 7, 5, 0, 20, 420, 1, 0, 1, 0, 4], ENZ),
          s("Monterey Cheddar", 28, [110, 9, 5, 0, 25, 170, 1, 0, 0, 0, 7], ENZ),
          s("Pepperjack", 28, [100, 8, 5, 0, 25, 480, 1, 0, 0, 0, 5], ENZ),
          s("Provolone", 25, [90, 7, 4, 0, 20, 220, 1, 0, 0, 0, 6], ENZ),
        ] },
        SUB_VEG,
        SUB_SAUCE,
      ],
    },
    {
      name: "Wrap", suffix: " wrap",
      steps: [
        { name: "Which", pick: "one", need: true, items: [
          s("Veggie Delite", 219, [400, 15, 5, 0, 20, 810, 54, 3, 4, 1, 15], ENZ),
          s("Veggie Patty", 379, [740, 33, 7, 1, 20, 1650, 88, 19, 9, 1, 25], ENZ),
        ] },
        SUB_SAUCE,
      ],
    },
    {
      name: "Salad", suffix: " salad",
      steps: [
        { name: "Which", pick: "one", need: true, items: [
          s("Veggie Delite", 313, [140, 8, 4, 0, 20, 290, 10, 4, 5, 0, 9], ENZ),
          s("Veggie Patty", 395, [300, 17, 5, 0, 20, 810, 28, 12, 8, 0, 13], ENZ),
        ] },
        // "Double sauce values for salad dressing portion": two taps' worth is
        // not offered, so a salad's dressing reads at the sandwich amount.
        { ...SUB_SAUCE, name: "Dressing, sandwich amount" },
      ],
    },
    {
      name: "Cookie or side",
      steps: [
        { name: "Which", pick: "one", need: true, items: [
          s("Chocolate chip cookie", 45, [210, 10, 5, 0, 10, 120, 30, null, 18, 18, 2]),
          s("Double chocolate cookie", 45, [210, 9, 5, 0, 15, 125, 29, 1, 20, 19, 2]),
          s("Oatmeal raisin cookie", 45, [200, 8, 4, 0, 15, 110, 30, 1, 16, 10, 3]),
          s("Raspberry cheesecake cookie", 45, [210, 9, 5, 0, 15, 115, 29, 0, 16, 15, 2], ENZ),
          s("White chip macadamia cookie", 45, [210, 10, 5, 0, 15, 125, 28, null, 17, 17, 2]),
          s("Hash browns", 108, [190, 9, 3, 0, 0, 600, 24, 3, 1, 0, 3]),
          s("Applesauce", 90, [70, 0, 0, 0, 0, 0, 16, 3, 13, 0, 0]),
        ] },
      ],
    },
  ],
};

const CAVA_TOPPINGS: MenuStep = {
  name: "Toppings", pick: "many", items: [
    c("Shredded romaine", 5, 0, 0, 0, 0, 0, 1, 0, 0, 0),
    c("Pita crisps", 70, 4.5, 0, 0, 0, 25, 6, 0, 0, 1),
    c("Cabbage slaw", 30, 1.5, 0, 0, 0, 170, 3, 1, 1, 1),
    c("Tomato + onion", 20, 1.5, 0, 0, 0, 125, 2, 0, 1, 0),
    c("Persian cucumber", 15, 1, 0, 0, 0, 110, 1, 0, 1, 0),
    c("Tomato + cucumber", 5, 0, 0, 0, 0, 0, 1, 0, 1, 0),
    c("Kalamata olives", 35, 3, 0.5, 0, 0, 360, 2, 2, 0, 0),
    c("Fiery broccoli", 35, 2.5, 0, 0, 0, 170, 2, 1, 1, 1),
    c("Pickled onions", 20, 0, 0, 0, 0, 0, 5, 0, 4, 0),
    c("Pickles", 5, 0, 0, 0, 0, 180, 0, 0, 0, 0),
    c("Feta", 35, 2.5, 1.5, 0, 10, 125, 0, 0, 1, 3),
    c("Fire-roasted corn", 45, 2.5, 0, 0, 0, 105, 5, 1, 2, 1),
    c("Avocado", 110, 10, 1.5, 0, 0, 0, 6, 4, 0, 1),
  ],
};
const CAVA_DIPS: MenuStep = {
  name: "Dips", pick: "many", items: [
    c("Hummus", 50, 2.5, 0, 0, 0, 90, 4, 2, 0, 2),
    c("Red pepper hummus", 40, 1.5, 0, 0, 0, 105, 5, 2, 1, 2),
    c("Tzatziki", 30, 2.5, 1.5, 0, 10, 60, 1, 0, 1, 2),
    c("Crazy Feta", 70, 6, 3, 0, 15, 230, 1, 0, 0, 4),
    c("Roasted eggplant", 50, 5, 0.5, 0, 0, 160, 2, 1, 0, 0),
    c("Harissa", 70, 6, 1, 0, 0, 250, 5, 1, 2, 1),
  ],
};
const CAVA_MAINS: MenuStep = {
  name: "Mains", pick: "many", items: [
    c("Falafel", 350, 26, 2, 0, 0, 810, 24, 5, 3, 6),
    c("Roasted vegetables", 100, 4.5, 0.5, 0, 0, 600, 14, 5, 5, 3),
    c("Sweet potatoes", 180, 4, 0.5, 0, 0, 490, 35, 6, 9, 3),
  ],
};
const CAVA_DRESSINGS: MenuStep = {
  name: "Dressings", pick: "many", items: [
    c("Lemon Herb Tahini", 70, 6, 1, 0, 0, 140, 4, 2, 0, 2),
    c("Greek Vinaigrette", 130, 14, 2, 0, 0, 230, 1, 0, 0, 0),
    c("Yogurt Dill", 30, 2, 1, 0, 5, 190, 1, 0, 0, 2),
    c("Skhug", 80, 9, 1, 0, 0, 150, 1, 0, 0, 0),
    c("Garlic Dressing", 180, 20, 1.5, 0, 0, 90, 0, 0, 0, 0),
    c("Hot Harissa Vinaigrette", 70, 7, 1, 0, 0, 270, 1, 0, 1, 0),
    c("Balsamic Date Vinaigrette", 60, 4, 0.5, 0, 0, 250, 7, 1, 5, 0),
    c("Urfa Tahini Caesar", 90, 8, 1, 0, 0, 200, 3, 1, 0, 2),
  ],
};

const CAVA: Menu = {
  place: "Cava",
  source: "CAVA Nutrition and Allergen Guide (WI_27_AN_MKTAN12018), read December 2026",
  note: "Everything listed is marked vegetarian in Cava's guide. Bases share one portion, so two bases count "
    + "half of each; that split is this app's reading, not printed in the guide. Each main, dip, topping and "
    + "dressing counts at Cava's full figure.",
  dishes: [
    {
      name: "Bowl",
      steps: [
        { name: "Base", pick: "many", need: true, split: true, items: [
          c("Saffron basmati rice", 290, 7, 1, 0, 0, 770, 54, 2, 1, 5),
          c("Brown rice", 310, 10, 2, 0, 0, 770, 48, 5, 2, 7),
          c("Black lentils", 270, 7, 1, 0, 0, 520, 37, 15, 3, 18),
          c("Super greens", 35, 0.5, 0, 0, 0, 35, 6, 4, 2, 3),
          c("Power greens", 30, 0, 0, 0, 0, 35, 4, 2, 1, 2),
          c("Arugula", 20, 0.5, 0, 0, 0, 25, 3, 1, 2, 2),
          c("Baby spinach", 20, 0, 0, 0, 0, 70, 3, 2, 0, 3),
          c("Romaine", 20, 0, 0, 0, 0, 10, 4, 3, 1, 1),
        ] },
        CAVA_DIPS, CAVA_MAINS, CAVA_TOPPINGS, CAVA_DRESSINGS,
      ],
    },
    {
      name: "Pita",
      base: c("Whole pita", 320, 6, 1, 0, 0, 700, 54, 6, 3, 13),
      steps: [CAVA_DIPS, CAVA_MAINS, CAVA_TOPPINGS, CAVA_DRESSINGS],
    },
    { name: "Falafel Crunch Bowl", base: c("As Cava makes it", 860, 56, 9, 0, 15, 2210, 88, 18, 13, 24), steps: [] },
    {
      name: "Side",
      steps: [
        { name: "Which", pick: "one", need: true, items: [
          c("Pita chips", 280, 8, 1, 0, 0, 630, 41, 5, 2, 10),
          c("Garlic ranch pita chips", 290, 9, 1, 0, 0, 980, 42, 5, 3, 10),
          c("Side pita", 80, 1.5, 0, 0, 0, 180, 14, 2, 1, 3),
          c("Chocolate chip blondie", 140, 5, 3, 0, 35, 10, 22, 0, 16, 2),
          c("Brownie", 150, 9, 6, 0, 45, 10, 17, 1, 13, 2),
        ] },
        CAVA_DIPS,
      ],
    },
  ],
};

const CHIPOTLE_INSIDE: MenuStep[] = [
  { name: "Rice", pick: "one", items: [
    c("White rice", 210, 4, 0.5, 0, 0, 350, 40, 1, 0, 4),
    c("Brown rice", 210, 6, 1, 0, 0, 190, 36, 2, 0, 4),
  ] },
  { name: "Beans", pick: "one", items: [
    c("Black beans", 130, 1.5, 0, 0, 0, 210, 22, 7, 2, 8),
    c("Pinto beans", 130, 1.5, 0, 0, 0, 210, 21, 8, 1, 8),
  ] },
  { name: "Filling", pick: "many", items: [
    c("Sofritas", 150, 10, 1.5, 0, 0, 560, 9, 3, 5, 8),
    c("Fajita veggies", 20, 0, 0, 0, 0, 150, 5, 1, 2, 1),
    c("Guacamole", 230, 22, 3.5, 0, 0, 370, 8, 6, 1, 2),
  ] },
  { name: "Toppings", pick: "many", items: [
    c("Fresh tomato salsa", 25, 0, 0, 0, 0, 550, 4, 1, 1, 0),
    c("Corn salsa", 80, 1.5, 0, 0, 0, 330, 16, 3, 4, 3),
    c("Green chili salsa", 15, 0, 0, 0, 0, 260, 4, 0, 2, 0),
    c("Red chili salsa", 30, 0, 0, 0, 0, 500, 4, 1, 0, 0),
    c("Cheese", 110, 8, 5, 0, 30, 190, 1, 0, 0, 6),
    c("Sour cream", 110, 9, 7, 0, 40, 30, 2, 0, 2, 2),
    c("Queso blanco", 120, 9, 6, 0, 30, 250, 4, 0, 1, 5),
    c("Romaine lettuce", 5, 0, 0, 0, 0, 0, 1, 1, 0, 0),
    c("Honey vinaigrette", 220, 16, 2.5, 0, 0, 850, 18, 1, 12, 1),
  ] },
];

const CHIPOTLE: Menu = {
  place: "Chipotle",
  source: "Chipotle U.S. nutrition facts sheet, July 2022, and chipotle.com/allergens, read December 2026",
  note: "Chipotle says its tortillas, vegetables, rice, beans, salsas, chips and guacamole are vegetarian, and "
    + "that its cheese and queso use vegetable-based rennet. The figures are from its July 2022 sheet, the "
    + "newest it publishes as a document; a recipe may have changed since.",
  dishes: [
    { name: "Burrito bowl", steps: CHIPOTLE_INSIDE },
    { name: "Burrito", base: c("Flour tortilla", 320, 9, 0.5, 0, 0, 600, 50, 3, 0, 8), steps: CHIPOTLE_INSIDE },
    { name: "Salad", base: c("Supergreens", 15, 0, 0, 0, 0, 15, 3, 2, 1, 1), steps: CHIPOTLE_INSIDE.slice(1) },
    {
      name: "Chips",
      base: c("Chips", 540, 25, 3.5, 0, 0, 390, 73, 7, 1, 7),
      steps: [
        { name: "With", pick: "one", items: [
          c("Guacamole", 230, 22, 3.5, 0, 0, 370, 8, 6, 1, 2),
          c("Queso blanco", 240, 18, 12, 1, 60, 490, 7, 0, 2, 10),
        ] },
      ],
    },
  ],
};

export const MENUS: Menu[] = [SUBWAY, CAVA, CHIPOTLE, PANERA, TACO_BELL, STARBUCKS, BURGER_KING, CHICK_FIL_A, EINSTEIN, QDOBA, CHOOLAAH];

export interface Order {
  /** "Sub, footlong": the dish as the day will name it. */
  name: string;
  /** Whether every step that needs a pick has one. */
  ready: boolean;
  nutrients: { nutrient_id: number; amount: number }[];
  /** The whole order's weight, where every part has one. */
  grams: number | null;
  /** "Artisan Italian (enzymes)": parts that may not be vegetarian. */
  maybe: string[];
  /** Each part as counted, for estimating what the chain does not print. */
  parts: { name: string; kcal: number | null; grams: number | null }[];
}

/**
 * An order added up. `picks[i]` is the items chosen at `dish.steps[i]`, by
 * position. A nutrient any chosen part has no figure for is left out, never
 * counted as zero.
 */
export function orderOf(dish: MenuDish, picks: number[][], size = 0): Order {
  const times = dish.sizes?.[size]?.times ?? 1;
  const parts: { item: MenuItem; share: number }[] = dish.base ? [{ item: dish.base, share: 1 }] : [];
  let ready = true;
  dish.steps.forEach((step, i) => {
    const chosen = (picks[i] ?? []).map((j) => step.items[j]).filter(Boolean);
    if (step.need && chosen.length === 0) ready = false;
    for (const item of chosen) parts.push({ item, share: step.split ? 1 / chosen.length : 1 });
  });

  const nutrients = MENU_NUTRIENTS.flatMap((nutrient_id, k) => {
    let sum = 0;
    for (const { item, share } of parts) {
      const v = (item.by?.[size] ?? item.v)[k];
      if (v === null || v === undefined) return [];
      // A size with figures of its own is not also multiplied.
      sum += v * share * (item.by ? 1 : times);
    }
    return [{ nutrient_id, amount: Math.round(sum * 10) / 10 }];
  });
  const weighed = parts.length > 0 && parts.every((p) => p.item.g !== undefined);
  const grams = weighed ? parts.reduce((t, p) => t + (p.item.g ?? 0) * p.share * times, 0) : null;

  // A dish that is one choice is named by it: "Veggie Delite wrap", "Pita chips".
  const which = dish.steps[0]?.name === "Which" ? dish.steps[0].items[picks[0]?.[0] ?? -1] : undefined;
  const sized = dish.sizes ? `, ${dish.sizes[size]?.name.toLowerCase()}` : "";
  const name = `${which ? `${which.name}${dish.suffix ?? ""}` : dish.name}${sized}`;

  return {
    name,
    ready: ready && parts.length > 0,
    nutrients: parts.length > 0 ? nutrients : [],
    grams,
    maybe: parts.filter((p) => p.item.maybe).map((p) => `${p.item.name} (${p.item.maybe})`),
    parts: parts.map(({ item, share }) => {
      const kcal = (item.by?.[size] ?? item.v)[0];
      const by = share * (item.by ? 1 : times);
      return { name: item.name, kcal: kcal === null ? null : kcal * by, grams: item.g === undefined ? null : item.g * share * times };
    }),
  };
}
