/**
 * Estimates for what a chain does not print: vitamins, minerals, kinds of fat.
 *
 * Each part of an order is matched to a similar food in the bundled USDA data
 * and that food's figures are scaled to the part's printed calories. These are
 * approximations, kept apart from the printed figures, which are never changed.
 *
 * Indian dishes are matched only to their main ingredient (paneer, lentils),
 * never to USDA's own entry for the dish; where there is no fair match the
 * part gets no estimate.
 */
import { MENU_NUTRIENTS } from "./menus.ts";

/**
 * The first match wins. A pattern with ": " in it is tested against
 * "place: dish: item"; any other against the item's name alone, so a dish
 * called Salad does not make its lettuce a salad.
 */
const LIKE: [RegExp, number][] = [
  // Einstein's bagels are named by flavour alone, under the dish "Bagel".
  [/einstein bros: bagel: .*shmear/, 2705760],
  [/einstein bros: bagel: butter/, 2710155],
  [/einstein bros: bagel: strawberry jam/, 2710301],
  [/einstein bros: bagel: (?!peanut|avocado)/, 2707684],
  [/pizza bagel|naan pizza/, 2708616],
  // Choolaah: ingredients only.
  [/choolaah: .*paneer/, 2705740],
  [/choolaah: .*tofu/, 172475],
  [/choolaah: .*chickpea masala/, 2707415],
  [/choolaah: .*lentil daal/, 2707424],
  [/choolaah: .*naan/, 2707613],
  [/choolaah: .*lemonade/, 2710570],
  [/choolaah: (?!.*rice)/, 0],

  [/burger king: .*(french fries|have-sies)/, 170327],
  [/hash ?brown scramble/, 0],
  [/hash ?brown/, 170304],
  [/onion rings/, 170771],
  [/mozzarella fries/, 2705817],
  [/fries/, 2709461],
  [/french toast/, 2708339],
  [/pancake/, 2708299],
  [/croissan'wich|egg & cheese on croissant/, 172076],
  [/oreo shake|cookies & cream milkshake|chocolate (milk)?shake/, 170883],
  [/shake/, 170884],
  [/soft serve|icedream|frosted/, 2705634],
  [/pie\b/, 2708005],
  [/brownie/, 2707904],
  [/cookie|blondie/, 2707909],
  [/english muffin/, 2707598],
  [/chocolate chip muffin|cinnamon chip muffin/, 2707832],
  [/muffin/, 2707830],
  [/cinnamon (bliss )?roll/, 2707668],
  [/scone/, 2707808],
  [/danish/, 2708061],
  [/coffee cake/, 2708079],
  [/banana.* loaf/, 174906],
  [/lemon loaf/, 2707879],
  [/croissant/, 2707678],
  [/bagel/, 2707684],
  [/biscuit/, 2707803],
  [/yeast rolls/, 2707654],
  [/apple pie pastry/, 2707995],

  [/frappuccino/, 2710398],
  [/hot chocolate|mocha/, 2710410],
  [/cappuccino/, 2710472],
  [/oatmilk/, 2705412],
  [/latte|flat white|macchiato|sweet cream/, 2710386],
  [/sweetened iced tea/, 2710515],
  [/diet lemonade/, 0],
  [/lemonade|sunjoy/, 2710570],

  [/grilled cheese/, 2705801],
  [/mac & cheese/, 2708811],
  [/tomato soup/, 2709757],
  [/tortilla soup/, 2709162],
  [/greek salad/, 2709830],
  [/salad/, 2709825],
  [/oatmeal(?! raisin)/, 2708381],
  [/fruit cup/, 2709287],
  [/parfait|yogurt with berries/, 2705450],
  [/applesauce/, 2709216],
  [/potato chips/, 2709422],
  [/falafel pocket/, 2707483],
  [/falafel/, 2707408],
  [/impossible whopper/, 2707481],
  [/veggie patty|impossible|sofritas/, 2707473],

  [/bean burrito|bean & rice burrito|crunchwrap/, 2708548],
  [/quesadilla/, 2708591],
  [/veggie bowl/, 2708564],
  [/soft taco|chalupa/, 2708532],
  [/black beans & rice/, 2708994],
  [/pintos n cheese|pinto beans/, 2707371],
  [/black beans/, 2707359],
  [/nacho cheese/, 2708577],
  [/potatoes/, 2709472],
  [/brown (basmati )?rice/, 2708409],
  [/rice/, 2708403],
  [/black lentils/, 2707424],
  [/whole wheat/, 2707825],
  [/flour tortilla/, 2707824],
  [/tortilla strips|^chips$/, 2708202],
  [/pita (chips|crisps)/, 2708215],
  [/pita|flatbread/, 2707616],
  [/multigrain/, 2707777],
  [/artisan italian|italian herbs|jalapeño cheddar$/, 2707598],
  [/guacamole/, 2709307],
  [/avocado/, 2709223],
  [/pico|fresh tomato salsa|tomato \+/, 2709737],
  [/salsa verde|green chili salsa/, 2709743],
  [/corn/, 2709909],
  [/salsa|harissa$|skhug/, 2709738],
  [/queso/, 2705808],
  [/sour cream/, 2705614],
  [/crazy feta|feta/, 2705714],
  [/provolone/, 2705733],
  [/american/, 2705764],
  [/pepperjack|monterey/, 2705720],
  [/shredded cheese|^cheese$/, 2705741],
  [/hummus/, 2707402],
  [/tzatziki|yogurt dill/, 2705448],
  [/fajita veggies|green peppers/, 2710011],
  [/sweet potatoes/, 2709700],
  [/broccoli/, 2709644],
  [/eggplant/, 2709930],
  [/olives/, 2710090],
  [/spinach|greens|arugula/, 2709614],
  [/lettuce|romaine/, 2709789],
  [/tomatoes/, 2709719],
  [/cucumber/, 2709784],
  [/onions/, 2709795],
  [/pickle/, 2710078],
  [/egg patty/, 2707198],
  [/peanut butter/, 2707537],
  [/mayonnaise|aioli/, 2710204],
];

/** The reference food a part is like, or undefined where there is no fair match. */
export const likeOf = (place: string, dish: string, item: string): number | undefined =>
  LIKE.find(([re]) => re.test((re.source.includes(": ") ? `${place}: ${dish}: ${item}` : item).toLowerCase()))?.[1]
    || undefined;

export const LIKE_IDS = [...new Set(LIKE.map(([, id]) => id).filter(Boolean))];

/**
 * What the parts add up to in the nutrients no chain prints. `refs` holds each
 * reference food's amounts per 100 g. A part is scaled by its printed calories,
 * or by its weight where it has no calories to scale by (lettuce).
 */
export function estimated(
  parts: { like?: number; kcal: number | null; grams: number | null }[],
  refs: Map<number, Map<number, number>>,
): { nutrient_id: number; amount: number }[] {
  const sum = new Map<number, number>();
  for (const p of parts) {
    const ref = p.like === undefined ? undefined : refs.get(p.like);
    if (!ref) continue;
    const per = ref.get(1008) ?? 0;
    const hundreds = p.kcal && per > 0 ? p.kcal / per : (p.grams ?? 0) / 100;
    for (const [id, amount] of ref) {
      // Water follows weight, not calories, so it is not guessed.
      if (MENU_NUTRIENTS.includes(id) || id === 1051) continue;
      sum.set(id, (sum.get(id) ?? 0) + amount * hundreds);
    }
  }
  return [...sum].flatMap(([nutrient_id, a]) => (a > 0 ? [{ nutrient_id, amount: Math.round(a * 100) / 100 }] : []));
}
