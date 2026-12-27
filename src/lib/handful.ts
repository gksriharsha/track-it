import type { Portion } from "../types";

/** The measure for what was eaten out of the bag and never weighed. */
export const HANDFUL = "handful";

/** What one handful of a food is taken to weigh, and what that figure rests on, said for the (i). */
export interface Handful {
  grams: number;
  from: string;
}

const OTAGO = "A University of Otago study, published in 2021, weighed 120 people's handfuls of nuts. This is the middle one: half were lighter and half heavier.";
const BNF = "From the British Nutrition Foundation's portion guide, which counts";
const BDA = "From the British Dietetic Association's portion sizes:";
const FSANZ = "Food Standards Australia New Zealand's list of food measures puts a handful of";
const MIXED = `${FSANZ} mixed nuts and seeds at 36 g.`;
const CRISPS = `${FSANZ} crisps or corn chips at 12 g.`;
const NONE = "No published handful was found for this. It is worked out from what a cup of";
const FRUIT = "\\w*berr|apricot|mango|fig|cherr|grape|apple|fruit";

/*
  A handful by kind of food, where somebody has published one. The first row
  that matches wins, so a narrower name stands above a wider. A row names the
  food in the plural, as the thing itself is named — "almonds", "raisins" —
  because the singular is a flavour: almond milk, a raisin bagel.

  Nuts: Brown et al., "Is a Handful an Effective Way to Guide Nut
  Recommendations?", Int J Environ Res Public Health 2021;18(15):7812, the
  medians of table 2. British Nutrition Foundation, "Find your balance: a full
  list of portion sizes". British Dietetic Association, food fact sheet
  "Portion sizes". Pretzels: "Smart-size Your Portions" (Eating Smart at Home).
  AUSNUT 2023 food measures, (c) Food Standards Australia New Zealand, CC BY
  3.0 AU. Its nuts are mostly lighter than Otago's (almonds 28 g), but Otago
  weighed what 120 people took, so AUSNUT gives only what Otago left out. Its
  popcorn, 3 g, is a set volume and not a handful, and its bhuja mix has a
  density, 0.3 g/ml, and no handful.
*/
const KINDS: [RegExp, number, string][] = [
  [/\b(steak (fries|cut)|wedge cut|oven chips)\b/i, 83, `${BNF} two handfuls of oven chips as 165 g.`],
  // Hot Fries are a corn snack, and French fried onions a topping.
  [/^(?!.*(onion|snack|hot fries|andy capp|chester)).*\b(french fr\w*|fries)\b/i, 40,
    `${BNF} two handfuls of oven chips as 165 g. A fry weighs about half as much as one of those.`],
  [/^(?!.*(caramel|chocolate|coated|candied|toffee|chips|crisps|popcorners)).*\b(pop(ped)?[- ]?corn|kettle ?corn|skinny ?pop)\b(?!,? (cakes?|chicken|shrimp))/i, 7,
    `${BNF} three handfuls of popcorn as 20 g.`],
  [/^(?!.*(almond|badam)).*\b(puffed rice|[mk]urmura|mamra|makhan[ae]|water lily|fox[- ]?nuts)\b/i, 9, `${NONE} puffed rice weighs, 14 g.`],
  [/^(?!.*(vegetable|fruit|rice)).*\b(bhuja|bhujia|sev|chivda|chiwda|namkeen|mixture)\b/i, 21, `${NONE} bhuja mix weighs, 72 g.`],
  [/\b(granola|muesli)\b(?! bars?)/i, 30, `${BNF} one and a half handfuls of dry oats as 45 g, and granola is no lighter.`],
  [/^(?!.*choco).*\bfreeze[- ]+dried\b(?!$)/i, 11, `${NONE} freeze-dried strawberries weighs, 20 g.`],
  [new RegExp(`\\b(raisins|sultanas|banana chips)\\b|\\b(${FRUIT})\\w*,? dried\\b|\\bdr(y|ied) (\\w+ ){0,3}(${FRUIT})`, "i"), 30,
    `${BDA} a small handful of dried fruit is 30 g.`],
  [/\b(mixed nuts|trail mix|nuts (and|&) seeds)\b/i, 36, MIXED],
  [/\balmonds\b/i, 41, OTAGO],
  [/\bcashew(s| nuts| halves| pieces)\b/i, 41, OTAGO],
  [/\b(macadamias|macadamia nuts)\b/i, 38, OTAGO],
  [/\b(hazelnuts|filberts)\b/i, 34, OTAGO],
  [/^(?!.*popcorn).*\b(peanuts|groundnuts)\b/i, 33, OTAGO],
  [/\bwalnut(s| halves| pieces)\b/i, 31, OTAGO],
  [/\bpecan(s| nuts| halves| pieces)\b/i, 30, `${FSANZ} pecans at 30 g.`],
  [/\b(pistachios|pistachio nuts)\b/i, 20, `${FSANZ} pistachios at 20 g.`],
  [/^(?!.*(coconut|crackers?|corn ?nuts|grape[- ]?nuts)).*\b(nuts|(sunflower|pumpkin|melon) seed(s| kernels))\b/i, 36, MIXED],
  [/^(?!.*\b(soft|coat|cover|dipped|fill|chocolate|yogurt|peanut butter)).*\bpretzel(s| sticks| rings| twists)\b/i, 14,
    "From a US hand guide for portions: two handfuls of pretzels are about an ounce."],
  [/^(?!.*(choco|baking|butterscotch|peanut butter|semi-?sweet|ahoy|ice cream)).*(chipp?s|\bcrisps|\bfries|\b(potato|salted|masala|parle['’]?s?) wafers|\bveggie (sticks|stix|straws))\b/i, 12, CRISPS],
  // Brands that make little else eaten by the hand, whose packs may give only a flavour.
  [/\b(lay['’]?s|pringles|doritos|ruffles|takis|fritos(?!$)|tostitos|popcorners|mad angles)\b/i, 12, CRISPS],
  [/^(?!.*(cream puffs|pastry|potato|cereal)).*\b(puffs|extruded|corn snacks|chee(se|z) (balls|curls|doodles)|cheetos|funyuns|kurkure|takatak|tedhe medhe|pork (skins|rinds)|(shrimp|prawn) crackers?)\b/i, 9,
    `${FSANZ} puffed snacks such as cheese puffs at 9 g.`],
  [/\bcroutons\b/i, 10, `${FSANZ} croutons at 10 g.`],
  [/\balfalfa\b/i, 18, `${FSANZ} alfalfa sprouts at 18 g.`],
  [/\b((corn[- ]?|bran |wheat )flakes|hoops|breakfast cereal)\b/i, 13,
    `${BNF} three handfuls of flaked cereal as 40 g.`],
  [/\bgrapes\b/i, 80, `${BDA} a handful of grapes, 10 to 12, is 80 g.`],
  // Cherries only as the food's own first word: "Happy Cherries" are a gummy sweet.
  [/^(?!.*(dried|\btart\b|maraschino)).*((^|; )cherries|\bbaby([ -]cut)? carrots|\bcarrots, baby|\b(grape|cherry) tomatoes|\btomatoes, grape)\b/i, 80,
    `${BDA} a handful of grapes, 10 to 12, is 80 g. These are about the same size.`],
  [/(\w|^|\bmixed )berries\b/i, 40, `${BDA} two cupped hands of berries are 80 g.`],
];

/**
 * What a food is, without what flavours it or goes into it: the first two
 * parts of its name, up to any "with". "Rice with raisins" is rice. A name that
 * opens with a group takes four: "Snacks, corn-based, extruded, chips".
 */
const head = (name: string) => name.split(",")
  .slice(0, /^(snacks|potatoes|pretzels|fast foods|restaurant),/i.test(name) ? 4 : 2)
  .join(",").split(/\bwith(?:out)?\b/i)[0];

/** A pack's serving as a portion, where the pack says how many cups that is: "1 1/2 cups (39g)". */
export function packCup(said: string | null, grams: number): Portion[] {
  // "1½" as one character, as a pack prints it, and "1/ 4" as a camera reads it.
  const plain = (said ?? "").replace(/[¼-¾⅐-⅞]/g, (c) => ` ${c.normalize("NFKC")}`).replace(/ ?[⁄/] ?/g, "/");
  const m = /(?:(\d+)[ -]+(?=\d+\/))?(\d*\.\d+|\d+)(?:\/(\d+))? *cups?\b/i.exec(plain);
  const cups = m ? Number(m[1] ?? 0) + Number(m[2]) / Number(m[3] ?? 1) : 0;
  return cups > 0 ? [{ amount: cups, unit: "cup", description: null, gram_weight: grams }] : [];
}

/** What a cup of the food weighs, from the portions it carries; null where none is a plain cup. */
function cupGrams(portions: Portion[]): number | null {
  for (const p of portions) {
    const unit = (p.unit ?? "").trim();
    const said = (p.description ?? "").trim();
    // A cup of it ground or crushed says nothing of what a hand picks up.
    if (/crushed|ground|mashed|pur[eé]e/i.test(`${unit} ${said}`)) continue;
    if (/^cup\b/i.test(unit) && p.amount > 0) return p.gram_weight / p.amount;
    if (/^1 cup\b/i.test(said)) return p.gram_weight;
  }
  return null;
}

/**
 * What one handful of a food is taken to weigh — or null for a food nobody
 * picks up by the hand, which is one whose cup weighs 200 g or more: milk,
 * oil, curd, soup.
 *
 * By the kind of food first (`KINDS`): a handful of almonds is not a handful
 * of chips, and where one has been weighed or printed that is the figure.
 * `names` is everything that says what the food is — for a pack, its own name
 * and the food it stands in for.
 *
 * For any other food, from what a cup of it weighs: a hand closes on less of
 * a dense food than of a light one, though not in proportion, and 2.5 × √(a
 * cup's grams) comes within a quarter of AUSNUT's own figure for chips and for
 * every nut but pistachios. With no cup weight either, a middling 25 g.
 */
// shortcut: published figures for some twenty kinds and a rule of thumb for the
// rest, out by up to half either way and blind to whose hand it is. A handful
// the person weighs once replaces it for that food.
export function handful(names: string[], portions: Portion[]): Handful | null {
  const cup = cupGrams(portions);
  if (cup !== null && cup >= 200) return null;
  const said = names.map(head).join("; ");
  const kind = KINDS.find(([named]) => named.test(said));
  if (kind) return { grams: kind[1], from: kind[2] };
  if (cup === null) return { grams: 25, from: "There is no figure for this food, so this is a middling handful." };
  return {
    grams: Math.max(5, Math.round(2.5 * Math.sqrt(cup))),
    from: "Worked out from what a cup of this food weighs: a hand closes on less of a dense food than of a light one.",
  };
}
