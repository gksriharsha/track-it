/**
 * More chains for `menus.ts`, kept apart so neither file grows past reading.
 *
 * Panera and Starbucks print a figure per size rather than a multiple, so
 * their items carry one row per size (`by`), in the order of the dish's sizes.
 *
 * Panera lists these itself under "Vegetarian"; Taco Bell's are its
 * AVA-certified list. Starbucks marks nothing, so each item's ingredient list
 * on starbucks.com was read with the app's own rule, as Subway's was.
 */
import type { Menu, MenuItem } from "./menus.ts";

type Row = (number | null)[];
/** kcal, fat, sat, trans, chol, sodium, carb, fiber, sugars, protein: no added sugars printed. */
const fig = (n: Row): Row => [...n.slice(0, 9), null, n[9]];
/** One row, or one per size of the dish. */
const z = (name: string, rows: Row[], maybe?: string, g?: number): MenuItem =>
  ({ name, v: fig(rows[0]), by: rows.length > 1 ? rows.map(fig) : undefined, maybe, g });
/** All eleven as printed, added sugars included; null where the chain prints "<1" or "<5". */
const t = (name: string, ...v: Row): MenuItem => ({ name, v });

const ONE = 1;
const WHOLE_HALF = [{ name: "Whole", times: ONE }, { name: "Half", times: ONE }];
const CUPS = [{ name: "Grande", times: ONE }, { name: "Tall", times: ONE }, { name: "Venti", times: ONE }];
const which = (items: MenuItem[]) => [{ name: "Which", pick: "one" as const, need: true, items }];

export const PANERA: Menu = {
  place: "Panera",
  source: "Panera Bread Nutrition Guide, effective 11/4/2026, and the Vegetarian menu on panerabread.com",
  note: "Everything listed is on Panera's own Vegetarian menu, as Panera makes it. A half is Panera's printed "
    + "figure for a half, not the whole divided.",
  dishes: [
    { name: "Sandwich", sizes: WHOLE_HALF, steps: which([
      z("Toasted Caprese Focaccia", [[730, 27, 15, 0.5, 60, 1470, 94, 4, 12, 30], [370, 13, 7, 0, 30, 740, 47, 2, 6, 15]]),
      z("Grilled Cheese", [[810, 42, 26, 1.5, 120, 2540, 74, 5, 16, 32], [400, 21, 13, 0.5, 60, 1270, 37, 3, 8, 16]]),
      z("Mediterranean Veggie", [[520, 14, 4, 0, 15, 1260, 83, 8, 13, 18], [260, 7, 2, 0, 10, 630, 41, 4, 6, 9]]),
    ]) },
    { name: "Salad or bowl", sizes: WHOLE_HALF, steps: which([
      z("Farmhouse Crunch Salad", [[790, 61, 14, 0, 50, 1190, 49, 11, 26, 18], [400, 31, 7, 0, 25, 600, 25, 5, 13, 9]]),
      z("Harvest Medley Salad", [[750, 44, 8, 0, 15, 870, 78, 7, 38, 12], [370, 22, 4, 0, 10, 440, 39, 3, 19, 6]]),
      z("Greek Salad", [[630, 59, 12, 0, 30, 1400, 17, 5, 7, 8], [310, 30, 6, 0, 15, 700, 9, 2, 4, 4]]),
      z("All-In Veggie Market Bowl", [[910, 49, 9, 0.5, 15, 1700, 101, 10, 24, 14], [450, 24, 4.5, 0, 10, 850, 50, 5, 12, 7]]),
    ]) },
    { name: "Soup or mac", sizes: [{ name: "Bowl", times: ONE }, { name: "Cup", times: ONE }], steps: which([
      z("Autumn Squash Soup", [[330, 17, 7, 0, 50, 1210, 41, 5, 33, 8], [220, 11, 5, 0, 35, 800, 27, 3, 22, 5]]),
      z("Creamy Tomato Soup", [[340, 23, 14, 0, 40, 1110, 30, 1, 17, 4], [240, 16, 9, 0, 30, 760, 21, 1, 11, 3]]),
      z("Mac & Cheese", [[980, 64, 32, 2, 165, 2300, 68, 0, 15, 32], [490, 32, 16, 1, 85, 1150, 34, 0, 7, 16]]),
    ]) },
    { name: "Breakfast", steps: which([
      z("Egg & Cheese on Croissant", [[440, 25, 15, 0.5, 315, 590, 33, 2, 6, 19]]),
      z("Egg & Cheese on Ciabatta", [[430, 16, 7, 0, 285, 680, 51, 2, 2, 20]]),
      z("Four Cheese Soufflé", [[470, 30, 16, 1, 185, 830, 36, 1, 8, 14]]),
      z("Greek Yogurt with Berries", [[250, 10, 5, 0, 25, 80, 27, 2, 16, 15]]),
      z("Steel Cut Oatmeal with Strawberries & Pecans", [[330, 13, 1.5, 0, 0, 170, 51, 7, 16, 8]]),
      z("Fruit Cup", [[60, 0, 0, 0, 0, 25, 14, 1, 12, 1]]),
    ]) },
    { name: "Bakery", steps: which([
      z("Plain Bagel", [[280, 1, 0, 0, 0, 590, 59, 3, 8, 7]]),
      z("Everything Bagel", [[300, 2.5, 0.5, 0, 0, 720, 61, 3, 7, 8]]),
      z("Asiago Bagel", [[350, 9, 4, 0, 15, 660, 55, 3, 5, 14]]),
      z("Cinnamon Crunch Bagel", [[430, 7, 4, 0, 0, 460, 78, 3, 25, 13]]),
      z("Blueberry Muffin", [[530, 22, 5, 0, 55, 410, 75, 2, 42, 7]]),
      z("Chocolate Chipper Cookie", [[390, 18, 11, 0, 40, 330, 52, 1, 31, 4]]),
      z("Brownie", [[520, 24, 8, 0, 115, 230, 70, 4, 50, 7]]),
      z("Cinnamon Roll", [[580, 18, 10, 0, 40, 420, 97, 2, 62, 7]]),
      z("Orange Scone", [[540, 21, 13, 1, 80, 850, 77, 2, 39, 8]]),
    ]) },
  ],
};

export const TACO_BELL: Menu = {
  place: "Taco Bell",
  source: "Taco Bell Full Nutrition Information, its Veggie Cravings list, read December 2026",
  note: "These are the items Taco Bell lists as certified vegetarian by the American Vegetarian Association, "
    + "as Taco Bell makes them. Taco Bell says the same frying oil may be used for items with meat.",
  dishes: [
    { name: "Burrito or taco", steps: which([
      t("Bean Burrito", 360, 10, 4.5, 0, 5, 1080, 54, 8, 3, 2, 13),
      t("Cheesy Bean & Rice Burrito", 400, 16, 3.5, 0, null, 950, 56, 6, 3, 2, 9),
      t("Spicy Potato Soft Taco", 240, 11, 3, 0, 10, 470, 28, 2, 1, null, 5),
      t("Black Bean Chalupa Supreme", 340, 17, 3.5, 0, 10, 450, 36, 7, 4, null, 10),
      t("Fiesta Potato Breakfast Burrito", 340, 14, 3.5, 0, 95, 770, 44, 3, 3, 1, 9),
    ]) },
    { name: "Specialty", steps: which([
      t("Black Bean Crunchwrap Supreme", 520, 17, 5, 0, null, 1090, 78, 8, 6, 2, 13),
      t("Cheese Quesadilla", 440, 22, 11, 0, 50, 980, 43, 4, 3, 1, 18),
      t("Veggie Mexican Pizza", 460, 23, 6, 0, 25, 740, 48, 7, 3, null, 14),
      t("Veggie Bowl", 510, 25, 6, 0, 20, 1040, 60, 13, 4, 0, 13),
    ]) },
    { name: "Side", steps: which([
      t("Black Beans", 50, 1.5, 0, 0, 0, 140, 7, 4, 0, 0, 3),
      t("Black Beans & Rice", 160, 4.5, 0, 0, 0, 370, 25, 5, null, 0, 4),
      t("Cheesy Fiesta Potatoes", 240, 12, 1.5, 0, null, 520, 29, 3, 1, 0, 3),
      t("Chips and Nacho Cheese Sauce", 220, 13, 1.5, 0, 0, 280, 24, 2, 1, 0, 3),
      t("Pintos N Cheese", 170, 6, 3, 0, 10, 680, 19, 7, 1, null, 9),
      t("Cinnamon Twists", 170, 6, 0, 0, 0, 150, 27, null, 11, 0, 2),
      t("Hash Brown", 170, 11, 1, 0, 0, 330, 14, 2, null, 0, 2),
    ]) },
  ],
};

const GLY = "mono- and diglycerides";

export const STARBUCKS: Menu = {
  place: "Starbucks",
  source: "starbucks.com menu, each item's nutrition and ingredient list, read December 2026",
  note: "A drink is Starbucks' figure for that size as it is made by default, with its usual milk and toppings; "
    + "a different milk or fewer pumps is not reflected. Nothing listed has meat or fish on its ingredient list.",
  dishes: [
    { name: "Hot drink", sizes: CUPS, steps: which([
      z("Caffè Latte", [[190, 7, 4.5, 0, 30, 170, 19, 0, 18, 13], [150, 6, 3.5, 0, 25, 135, 15, 0, 14, 10], [250, 9, 6, 0, 40, 220, 24, 0, 23, 16]]),
      z("Cappuccino", [[140, 5, 3, 0, 20, 120, 14, 0, 12, 9], [100, 4, 2.5, 0, 15, 90, 10, 0, 9, 7], [200, 8, 5, 0, 30, 180, 20, 0, 19, 13]]),
      z("Flat White", [[220, 11, 7, 0, 35, 150, 18, 0, 17, 12], [170, 9, 5, 0, 25, 115, 14, 0, 13, 9], [290, 15, 9, 0, 45, 200, 24, 0, 22, 15]]),
      z("Caffè Mocha", [[370, 15, 10, 0, 45, 150, 43, 4, 35, 14], [290, 13, 8, 0, 40, 120, 33, 3, 27, 11], [450, 18, 11, 0.5, 55, 190, 54, 5, 45, 18]], GLY),
      z("White Chocolate Mocha", [[390, 17, 11, 0.5, 50, 220, 47, 0, 46, 13], [290, 13, 9, 0, 35, 160, 35, 0, 34, 10], [480, 20, 13, 0.5, 55, 280, 59, 0, 58, 17]], GLY),
      z("Caramel Macchiato", [[250, 7, 4.5, 0, 25, 150, 35, 0, 33, 10], [190, 6, 3.5, 0, 20, 120, 26, 0, 25, 8], [310, 9, 6, 0, 35, 190, 44, 0, 42, 13]], GLY),
      z("Cinnamon Dolce Latte", [[340, 14, 9, 0.5, 50, 160, 43, 0, 40, 12], [270, 12, 7, 0, 40, 130, 33, 0, 31, 9], [420, 16, 10, 0.5, 60, 210, 54, 0, 51, 15]], GLY),
      z("Caffè Americano", [[15, 0, 0, 0, 0, 10, 2, 0, 0, 1], [10, 0, 0, 0, 0, 10, 1, 0, 0, 1], [15, 0, 0, 0, 0, 15, 3, 0, 0, 1]]),
      z("Pike Place Roast", [[5, 0, 0, 0, 0, 10, 0, 0, 0, 1], [5, 0, 0, 0, 0, 10, 0, 0, 0, 0], [5, 0, 0, 0, 0, 10, 0, 0, 0, 1]]),
      z("Chai Latte", [[200, 4.5, 2.5, 0, 15, 110, 33, 0, 31, 7], [130, 3, 2, 0, 10, 75, 21, 0, 20, 5], [270, 6, 4, 0, 25, 160, 44, 0, 42, 10]]),
      z("Matcha Latte", [[220, 6, 4, 0, 25, 140, 31, 1, 29, 11], [170, 5, 3, 0, 20, 115, 22, 1, 21, 8], [290, 8, 5, 0, 30, 190, 41, 1, 39, 14]]),
      z("London Fog Latte", [[180, 4, 2.5, 0, 15, 105, 29, 0, 29, 7], [140, 3, 2, 0, 15, 80, 22, 0, 22, 5], [230, 5, 3.5, 0, 20, 135, 37, 0, 37, 9]]),
      z("Hot Chocolate", [[370, 16, 10, 0.5, 50, 160, 43, 4, 37, 14], [280, 12, 8, 0, 35, 105, 32, 3, 27, 10], [450, 18, 12, 0.5, 55, 200, 54, 5, 46, 17]], GLY),
    ]) },
    { name: "Cold drink", sizes: CUPS, steps: which([
      z("Iced Caffè Latte", [[130, 4.5, 2.5, 0, 20, 115, 13, 0, 11, 8], [100, 3.5, 2, 0, 15, 90, 10, 0, 9, 6], [180, 6, 3, 0, 25, 160, 18, 0, 15, 12]]),
      z("Iced Caramel Macchiato", [[250, 7, 4.5, 0, 25, 150, 37, 0, 34, 10], [180, 5, 3.5, 0, 20, 110, 26, 0, 24, 7], [350, 9, 6, 0, 35, 200, 53, 0, 49, 13]], GLY),
      z("Iced Caffè Mocha", [[350, 17, 11, 0.5, 50, 100, 38, 4, 30, 10], [260, 13, 8, 0, 35, 80, 29, 3, 23, 8], [450, 20, 13, 0.5, 55, 130, 55, 6, 43, 14]], GLY),
      z("Iced White Chocolate Mocha", [[390, 20, 13, 0.5, 55, 190, 44, 0, 42, 11], [290, 14, 10, 0, 40, 140, 33, 0, 32, 8], [520, 23, 16, 0.5, 60, 260, 64, 0, 61, 15]], GLY),
      z("Iced Brown Sugar Oatmilk Shaken Espresso", [[150, 4.5, 0, 0, 0, 150, 27, 2, 15, 2], [100, 3.5, 0, 0, 0, 90, 18, 1, 8, 1], [220, 6, 0.5, 0, 0, 210, 39, 2, 22, 3]]),
      z("Iced Caffè Americano", [[15, 0, 0, 0, 0, 15, 2, 0, 0, 1], [10, 0, 0, 0, 0, 10, 1, 0, 0, 1], [15, 0, 0, 0, 0, 20, 3, 0, 0, 1]]),
      z("Cold Brew", [[5, 0, 0, 0, 0, 15, 0, 0, 0, 0], [5, 0, 0, 0, 0, 10, 0, 0, 0, 0], [5, 0, 0, 0, 0, 20, 0, 0, 0, 0]]),
      z("Vanilla Sweet Cream Cold Brew", [[110, 5, 3.5, 0, 15, 20, 14, 0, 14, 1], [90, 5, 3.5, 0, 15, 20, 9, 0, 9, 1], [200, 11, 7, 0, 35, 35, 23, 0, 23, 2]], GLY),
      z("Iced Coffee", [[5, 0, 0, 0, 0, 10, 0, 0, 0, 0], [0, 0, 0, 0, 0, 10, 0, 0, 0, 0], [5, 0, 0, 0, 0, 15, 0, 0, 0, 0]]),
      z("Iced Chai Latte", [[190, 3.5, 2, 0, 15, 100, 32, 0, 31, 6], [140, 2.5, 1.5, 0, 10, 75, 24, 0, 23, 4], [270, 5, 3, 0, 20, 140, 47, 0, 45, 8]]),
      z("Iced Matcha Latte", [[190, 5, 3, 0, 20, 120, 27, 1, 25, 9], [120, 3.5, 2, 0, 15, 80, 17, 1, 16, 6], [240, 6, 4, 0, 25, 150, 34, 1, 33, 11]]),
      z("Pink Drink", [[140, 2.5, 2.5, 0, 0, 85, 28, 1, 25, 0], [110, 2, 2, 0, 0, 60, 22, 1, 19, 0], [200, 4, 3.5, 0, 0, 130, 40, 1, 36, 1]]),
      z("Strawberry Açaí Refresher", [[90, 0, 0, 0, 0, 40, 23, 1, 21, 0], [70, 0, 0, 0, 0, 25, 18, 1, 16, 0], [130, 0, 0, 0, 0, 55, 33, 1, 30, 0]]),
      z("Caramel Frappuccino", [[380, 16, 10, 0, 50, 230, 55, 0, 54, 4], [260, 11, 7, 0, 35, 160, 38, 0, 37, 3], [470, 17, 11, 0.5, 55, 310, 73, 0, 72, 6]], GLY),
      z("Mocha Frappuccino", [[370, 15, 10, 0, 45, 220, 54, 1, 51, 5], [250, 10, 6, 0, 30, 160, 36, 1, 35, 4], [470, 17, 11, 0.5, 50, 300, 71, 2, 67, 7]], GLY),
      z("Vanilla Bean Crème Frappuccino", [[380, 16, 10, 0.5, 50, 250, 53, 0, 52, 5], [260, 12, 7, 0, 35, 170, 35, 0, 35, 4], [470, 18, 11, 0.5, 55, 330, 68, 0, 68, 7]], GLY),
    ]) },
    { name: "Breakfast", steps: which([
      z("Egg, Pesto & Mozzarella Sandwich", [[390, 16, 6, 0, 175, 790, 36, 2, 1, 21]], "gruyere", 146),
      z("Spinach, Feta & Egg White Wrap", [[290, 8, 3.5, 0, 20, 840, 34, 3, 5, 20]], "enzymes", 159),
      z("Egg White & Roasted Red Pepper Egg Bites", [[170, 8, 5, 0, 25, 470, 11, 0, 3, 12]], `${GLY}, enzymes`, 130),
      z("Potato, Cheddar & Chive Bakes", [[240, 14, 8, 0, 165, 480, 14, 6, 2, 12]], `${GLY}, gruyere`, 130),
      z("Rolled & Steel-Cut Oatmeal", [[160, 2.5, 0.5, 0, 0, 125, 28, 4, 0, 5]], undefined, 42),
      z("Plain Bagel", [[250, 1, 0, 0, 0, 540, 51, 2, 5, 9]], "enzymes", 100),
      z("Everything Bagel", [[270, 2.5, 0.5, 0, 0, 530, 52, 2, 5, 10]], "enzymes", 102),
      z("Avocado Spread", [[90, 8, 1, 0, 0, 210, 5, 4, 0, 1]], undefined, 57),
    ]) },
    { name: "Bakery", steps: which([
      z("Butter Croissant", [[250, 14, 8, 0, 45, 300, 26, 1, 4, 5]], "enzymes", 62),
      z("Chocolate Croissant", [[300, 18, 10, 0, 50, 300, 34, 2, 11, 5]], "enzymes", 80),
      z("Cheese Danish", [[290, 14, 9, 0.5, 45, 400, 33, 1, 11, 7]], "enzymes", 80),
      z("Banana, Walnut & Pecan Loaf", [[380, 20, 3, 0, 50, 300, 46, 2, 26, 6]], GLY, 113),
      z("Iced Lemon Loaf", [[410, 17, 8, 0, 90, 270, 59, 1, 36, 5]], `${GLY}, enzymes`, 115),
      z("Blueberry Streusel Muffin", [[370, 18, 4, 0, 50, 330, 47, 1, 27, 5]], GLY, 105),
      z("Cinnamon Coffee Cake", [[380, 15, 8, 0, 70, 270, 57, 1, 35, 4]], undefined, 100),
      z("Chocolate Chip Cookie", [[370, 19, 11, 0, 65, 230, 47, 2, 31, 5]], undefined, 80),
      z("Double Chocolate Brownie", [[480, 28, 9, 0, 75, 220, 55, 3, 37, 6]], "enzymes", 104),
      z("Birthday Cake Pop", [[160, 8, 4.5, 0, 10, 95, 21, 0, 16, 2]], GLY, 38),
    ]) },
    { name: "Lunch", steps: which([
      z("Crispy Grilled Cheese on Sourdough", [[520, 27, 16, 1, 70, 1040, 47, 4, 1, 21]], "parmesan", 143),
      z("Tomato & Mozzarella on Focaccia", [[360, 12, 4.5, 0, 20, 590, 47, 1, 2, 15]], undefined, 153),
      z("Spicy Falafel Pocket", [[230, 7, 1, 0, 0, 430, 34, 4, 4, 8]], undefined, 94),
    ]) },
  ],
};

const FISH = "fish on shared equipment";

export const BURGER_KING: Menu = {
  place: "Burger King",
  source: "bk.com Nutrition Explorer, each item's nutrition and ingredient list, read December 2026",
  note: "Burger King marks nothing vegetarian. Nothing listed has meat or fish on its ingredient list, "
    + "but Burger King lists fish on shared equipment for most fried sides and does not say how the "
    + "Impossible patty is cooked.",
  dishes: [
    { name: "Fries or rings",
      sizes: [{ name: "Medium", times: ONE }, { name: "Small", times: ONE }, { name: "Value", times: ONE }, { name: "Large", times: ONE }],
      steps: which([
        z("French Fries", [[370, 17, 3, 0, 0, 330, 50, 4, 1, 5], [300, 13, 2.5, 0, 0, 270, 40, 3, 0, 4], [230, 10, 2, 0, 0, 200, 31, 3, 0, 3], [440, 20, 4, 0, 0, 400, 60, 5, 1, 6]]),
        z("Onion Rings", [[290, 13, 2, 0, 0, 530, 39, 4, 4, 4], [230, 11, 1.5, 0, 0, 410, 31, 3, 3, 3], [170, 8, 1, 0, 0, 300, 22, 2, 2, 2], [430, 20, 3, 0, 0, 770, 57, 6, 6, 5]], FISH),
        z("Have-sies", [[350, 16, 3, 0, 0, 490, 47, 4, 3, 4], [280, 13, 2.5, 0, 0, 390, 38, 4, 2, 4], [220, 9, 1.5, 0, 0, 280, 27, 2, 2, 3], [490, 23, 4, 0, 0, 700, 67, 6, 4, 6]], FISH),
      ]) },
    { name: "Sweet", steps: which([
      z("Chocolate Chip Cookies, 2", [[320, 15, 8, 0, 20, 220, 46, 2, 28, 4]]),
      z("Hershey's Sundae Pie", [[310, 18, 12, 0, 10, 230, 32, 1, 22, 3]], GLY),
      z("Snoopy Cookies & Creme Pie", [[270, 13, 8, 0, 5, 230, 37, 1, 23, 3]], GLY),
      z("Soft Serve Cone", [[200, 5, 3.5, 0, 20, 150, 33, 0, 22, 5]], GLY),
      z("Soft Serve Cup", [[180, 5, 3.5, 0, 20, 150, 28, 0, 22, 4]], GLY),
      z("Vanilla Shake", [[560, 14, 9, 0.5, 55, 400, 96, 0, 79, 12]], GLY),
      z("Chocolate Shake", [[590, 14, 9, 0.5, 55, 420, 103, 1, 84, 13]], GLY),
      z("Strawberry Shake", [[610, 14, 9, 0, 55, 420, 110, 1, 92, 12]], GLY),
      z("Classic Oreo Shake", [[640, 17, 10, 0.5, 55, 460, 109, 1, 86, 13]], GLY),
      z("Chocolate Oreo Shake", [[670, 17, 10, 0.5, 55, 470, 116, 2, 91, 13]], GLY),
    ]) },
    { name: "Side", steps: which([
      z("Mozzarella Fries, 4", [[220, 12, 4, 0, 20, 790, 24, 1, 2, 10]], `enzymes, ${FISH}`),
      z("Mozzarella Fries, 8", [[440, 24, 8, 1, 40, 1570, 48, 2, 4, 19]], `enzymes, ${FISH}`),
      z("Mozzarella Fries, 12", [[660, 36, 13, 1, 60, 2270, 71, 3, 5, 29]], `enzymes, ${FISH}`),
      z("Jalapeño Cheddar Bites, 4", [[230, 11, 4.5, 0, 15, 700, 27, 2, 1, 6]], `enzymes, ${FISH}`),
      z("Jalapeño Cheddar Bites, 8", [[460, 21, 9, 0, 30, 1410, 54, 4, 3, 13]], `enzymes, ${FISH}`),
      z("Mott's Applesauce", [[50, 0, 0, 0, 0, 0, 13, 1, 11, 0]]),
    ]) },
    { name: "Sandwich", steps: which([
      z("Impossible Whopper", [[670, 35, 9, 0, 10, 1490, 64, 8, 14, 32]]),
    ]) },
    { name: "Breakfast", steps: which([
      z("Egg & Cheese Croissan'wich", [[310, 17, 9, 1, 240, 640, 28, 3, 4, 12]], "enzymes"),
      z("Egg & Cheese Biscuit", [[380, 22, 11, 0.5, 220, 1180, 31, 2, 2, 13]], "enzymes"),
      z("Pancake Platter", [[400, 9, 2.5, 0, 45, 690, 74, 1, 34, 5]]),
      z("French Toast Sticks, 3", [[340, 13, 1.5, 0, 0, 210, 52, 1, 27, 4]]),
      z("French Toast Sticks, 5", [[500, 21, 2.5, 0, 0, 340, 71, 2, 33, 6]]),
      z("Hash Browns, small", [[270, 16, 4, 0, 0, 570, 29, 3, 0, 2]]),
      z("Hash Browns, medium", [[510, 30, 8, 0, 0, 1060, 55, 5, 0, 4]]),
      z("Hash Browns, large", [[700, 42, 10, 0, 0, 1460, 76, 6, 1, 6]]),
    ]) },
  ],
};

const SML = [{ name: "Medium", times: ONE }, { name: "Small", times: ONE }, { name: "Large", times: ONE }];

export const CHICK_FIL_A: Menu = {
  place: "Chick-fil-A",
  source: "chick-fil-a.com Nutrition & Allergens table and each item's ingredient list, read December 2026",
  note: "Chick-fil-A marks nothing vegetarian. Nothing listed has meat or fish on its ingredient list. "
    + "Chick-fil-A says it uses shared cooking and preparation areas, and does not say whether fries share a fryer.",
  dishes: [
    { name: "Side", steps: which([
      z("Waffle Potato Fries, medium", [[420, 24, 4, 0, 0, 240, 45, 5, 1, 5]], undefined, 125),
      z("Waffle Potato Fries, small", [[320, 19, 3, 0, 0, 190, 35, 4, 1, 4]], undefined, 96),
      z("Waffle Potato Fries, large", [[600, 35, 5, 0, 0, 340, 65, 7, 1, 7]], undefined, 179),
      z("Mac & Cheese, medium", [[450, 29, 16, 0, 70, 1190, 28, 3, 3, 20]], "enzymes", 227),
      z("Mac & Cheese, small", [[270, 17, 10, 0, 40, 710, 17, 2, 2, 12]], "enzymes", 136),
      z("Kale Crunch Side", [[170, 12, 1.5, 0, 0, 250, 13, 4, 8, 4]], undefined, 112),
      z("Side Salad", [[470, 42, 8, 0, 35, 700, 14, 4, 5, 6]], "enzymes", 166),
      z("Fruit Cup, medium", [[70, 0, 0, 0, 0, 0, 16, 2, 12, 1]], undefined, 125),
      z("Fruit Cup, small", [[60, 0, 0, 0, 0, 0, 14, 2, 11, 1]], undefined, 107),
      z("Fruit Cup, large", [[120, 0, 0, 0, 0, 0, 28, 4, 21, 1]], undefined, 215),
      z("Berry Parfait with Granola", [[270, 9, 3.5, 0, 20, 85, 35, 1, 26, 13]], undefined, 206),
      z("Waffle Potato Chips", [[220, 13, 3.5, 0, 0, 250, 25, 2, 0, 3]], undefined, 43),
    ]) },
    { name: "Salad", steps: which([
      z("Spicy Southwest Salad, no chicken", [[570, 47, 9.5, 0, 35, 850, 25, 7, 6, 14]], "enzymes", 339),
      z("Market Salad, no chicken", [[440, 29, 5.5, 0, 10, 640, 40, 5, 26, 7]], "rennet", 241),
    ]) },
    { name: "Breakfast", steps: which([
      z("Hash Brown Scramble Burrito, no meat", [[580, 34, 11, 0.5, 330, 1200, 47, 5, 1, 22]], "enzymes", 251),
      z("Hash Brown Scramble Bowl, no meat", [[350, 24, 8, 0, 330, 770, 16, 3, 1, 17]], "enzymes", 180),
      z("Hash Browns, small", [[270, 18, 2.5, 0, 0, 440, 23, 3, 0, 3]], undefined, 77),
      z("Hash Browns, large", [[420, 29, 4, 0, 0, 700, 35, 4, 0, 4]], undefined, 121),
      z("Buttery Biscuit", [[350, 15, 6, 0, 0, 760, 53, 2, 16, 4]], "cysteine", 81),
      z("English Muffin", [[200, 1, 0, 0, 0, 190, 43, 1, 13, 5]], "no ingredient list published", 58),
      z("Mini Yeast Rolls, 4", [[300, 8, 2.5, 0, 20, 450, 52, 2, 19, 6]], undefined, 70),
    ]) },
    { name: "Treat", steps: which([
      z("Chocolate Chunk Cookie", [[370, 17, 9, 0, 15, 230, 49, 3, 26, 5]], undefined, 78),
      z("Chocolate Fudge Brownie", [[370, 21, 8, 0, 65, 140, 47, 2, 35, 4]], undefined, 85),
      z("Icedream Cone", [[180, 4, 2.5, 0, 15, 90, 32, 0, 25, 4]], GLY, 135),
      z("Icedream Cup", [[140, 3.5, 2.5, 0, 15, 75, 24, 0, 24, 4]], GLY, 122),
      z("Vanilla Milkshake", [[580, 23, 15, 1, 90, 390, 82, 1, 80, 13]], GLY, 409),
      z("Chocolate Milkshake", [[600, 22, 14, 1, 85, 350, 93, 1, 90, 12]], GLY, 409),
      z("Strawberry Milkshake", [[560, 18, 11, 0.5, 70, 370, 92, 1, 86, 10]], GLY, 409),
      z("Cookies & Cream Milkshake", [[630, 25, 15, 1, 85, 430, 91, 1, 84, 13]], GLY, 409),
      z("Frosted Lemonade", [[350, 7, 4.5, 0, 25, 135, 67, 0, 65, 7]], GLY, 383),
      z("Frosted Coffee", [[260, 7, 4.5, 0, 25, 140, 45, 0, 44, 7]], GLY, 374),
    ]) },
    { name: "Drink", sizes: SML, steps: which([
      z("Lemonade", [[260, 0, 0, 0, 0, 0, 66, 0, 60, 0], [190, 0, 0, 0, 0, 0, 49, 0, 45, 0], [380, 0, 0, 0, 0, 0, 98, 1, 90, 1]]),
      z("Diet Lemonade", [[60, 0, 0, 0, 0, 10, 15, 0, 11, 0], [40, 0, 0, 0, 0, 10, 12, 0, 8, 0], [80, 0, 0, 0, 0, 15, 23, 0, 17, 0]]),
      z("Sweetened Iced Tea", [[120, 0, 0, 0, 0, 0, 31, 0, 30, 0], [90, 0, 0, 0, 0, 0, 22, 0, 22, 0], [170, 0, 0, 0, 0, 0, 44, 0, 44, 0]]),
      z("Sunjoy", [[240, 0, 0, 0, 0, 0, 60, 0, 57, 0], [180, 0, 0, 0, 0, 0, 45, 0, 43, 0], [350, 0, 0, 0, 0, 0, 91, 0, 85, 0]]),
    ]) },
  ],
};

const b = (name: string, g: number, ...row: number[]): MenuItem => z(name, [row], undefined, g);

export const EINSTEIN: Menu = {
  place: "Einstein Bros",
  source: "Einstein Bros. Nutrition Information PDF on einsteinbros.com, dated 4 November 2026",
  note: "Einstein marks nothing vegetarian and publishes no ingredient lists, so these are chosen by name and "
    + "by its allergen table showing no fish. Where Einstein prints a separate figure for campus locations, that is the one used.",
  dishes: [
    { name: "Bagel", suffix: " bagel", steps: [
      { name: "Which", pick: "one", need: true, items: [
        b("Plain", 105, 280, 1, 0, 0, 0, 540, 58, 2, 6, 10),
        b("Everything", 105, 280, 1.5, 0, 0, 0, 540, 58, 2, 6, 10),
        b("Sesame Seed", 105, 280, 2, 0, 0, 0, 530, 56, 2, 6, 11),
        b("Honey Whole Wheat", 105, 290, 3.5, 0, 0, 0, 480, 52, 6, 9, 12),
        b("Cinnamon Raisin", 105, 290, 1, 0, 0, 0, 490, 61, 2, 12, 10),
        b("Cranberry", 105, 310, 4, 1, 0, 0, 470, 60, 3, 13, 10),
        b("Blueberry", 105, 280, 1, 0, 0, 0, 490, 59, 2, 10, 10),
        b("Chocolate Chip", 105, 290, 2.5, 1.5, 0, 0, 490, 58, 2, 10, 10),
        b("Asiago Cheese", 110, 310, 2.5, 1.5, 0, 5, 640, 57, 2, 5, 13),
        b("French Toast", 105, 320, 4.5, 1, 0, 0, 500, 60, 2, 11, 10),
        b("Ancient Grain", 106, 290, 5, 0.5, 0, 0, 450, 50, 7, 9, 13),
        b("Onion", 104, 280, 0.5, 0, 0, 0, 510, 58, 2, 6, 10),
        b("Garlic", 104, 280, 1.5, 0, 0, 0, 510, 57, 2, 5, 11),
        b("Poppy Seed", 104, 280, 2, 0, 0, 0, 510, 56, 3, 5, 11),
        b("Pumpernickel", 101, 270, 1, 0, 0, 0, 420, 55, 3, 4, 10),
        b("Cinnamon Sugar", 108, 300, 2, 0.5, 0, 0, 520, 61, 3, 11, 10),
        b("Cheddar Jalapeno", 127, 330, 8, 3.5, 0, 15, 650, 51, 2, 5, 13),
        b("Six-Cheese", 126, 360, 10, 4.5, 0, 20, 650, 51, 2, 5, 16),
        b("Spinach Florentine", 142, 370, 11, 4.5, 0, 15, 560, 52, 3, 5, 14),
        b("Plain Thin", 74, 200, 0, 0, 0, 0, 370, 41, 2, 4, 7),
        b("Everything Thin", 74, 200, 1, 0, 0, 0, 410, 41, 2, 4, 8),
      ] },
      { name: "Shmear or spread", pick: "many", items: [
        b("Plain shmear", 35, 120, 12, 7, 0, 40, 120, 2, 0, 2, 2),
        b("Garden Veggie shmear", 35, 100, 9, 6, 0, 30, 190, 5, 0, 2, 2),
        b("Onion and Chive shmear", 35, 110, 10, 6, 0, 35, 105, 4, 0, 1, 2),
        b("Garlic and Herb shmear", 35, 110, 9, 5, 0, 30, 190, 5, 0, 2, 2),
        b("Jalapeno Salsa shmear", 35, 100, 9, 5, 0, 25, 190, 5, 1, 2, 2),
        b("Honey Almond shmear", 35, 120, 9, 4.5, 0, 25, 80, 10, 0, 7, 2),
        b("Strawberry shmear", 35, 120, 9, 5, 0, 30, 90, 9, 0, 6, 1),
        b("Butter Blend", 14, 110, 12, 5, 0, 0, 85, 0, 0, 0, 0),
        b("Peanut Butter", 43, 240, 21, 4.5, 0, 0, 105, 10, 4, 5, 9),
        b("Strawberry Jam", 28, 60, 0, 0, 0, 0, 0, 16, 0, 14, 0),
        b("Avocado", 28, 50, 4, 0.5, 0, 0, 0, 3, 2, 0, 1),
      ] },
    ] },
    { name: "Sandwich", steps: which([
      b("Cheddar Cheese egg sandwich", 163, 430, 13, 4.5, 0, 135, 740, 60, 2, 6, 18),
      b("Garden Avocado egg sandwich", 248, 510, 21, 3.5, 0, 125, 770, 65, 5, 8, 16),
      b("Avocado Veg Out", 260, 400, 11, 3.5, 0, 15, 640, 66, 5, 9, 14),
      b("Avocado Toast", 162, 380, 9, 1.5, 0, 0, 670, 64, 5, 7, 11),
      b("Cheese Pizza Bagel", 187, 480, 14, 8, 0, 40, 1120, 63, 3, 8, 25),
    ]) },
    { name: "Side or sweet", steps: which([
      b("Twice Baked Hash Brown", 85, 170, 11, 6, 0, 35, 260, 11, 1, 1, 7),
      b("Sea Salt Potato Chips", 28, 150, 9, 1, 0, 0, 95, 17, 1, 1, 2),
      b("Heavenly Chocolate Chip Cookie", 99, 470, 23, 14, 0.5, 45, 230, 62, 2, 38, 5),
      b("Blueberry Muffin", 120, 440, 25, 5, 0, 85, 530, 48, 1, 27, 5),
      b("Chocolate Chip Muffin", 120, 530, 30, 8, 0, 85, 540, 56, 1, 36, 6),
      b("Cinnamon Chip Muffin", 120, 510, 27, 8, 0, 85, 450, 64, 1, 37, 6),
      b("Cinnamon Bliss Roll", 185, 610, 39, 16, 0, 55, 760, 98, 3, 44, 11),
      b("Apple Pie Pastry", 85, 250, 10, 4, 0, 0, 180, 38, 1, 16, 3),
      b("Strawberry and Cream Strudel", 109, 340, 17, 8, 0, 0, 280, 42, 1, 17, 4),
    ]) },
  ],
};

const n = (name: string, ...row: Row): MenuItem => z(name, [row]);

const QDOBA_INSIDE: Menu["dishes"][number]["steps"] = [
  { name: "Rice", pick: "one", items: [
    n("Cilantro lime rice", 190, 3, 1, 0, 0, 390, 38, 1, 0, 3),
    n("Brown rice", 170, 1, 0, 0, 0, 410, 35, 2, 1, 4),
  ] },
  { name: "Beans", pick: "one", items: [
    n("Black beans", 140, 1, 0, 0, 0, 330, 24, 14, 1, 9),
    n("Pinto beans", 130, 1, 0, 0, 0, 350, 23, 14, 1, 8),
  ] },
  { name: "Filling", pick: "many", items: [
    n("Impossible protein", 180, 10, 5, 0, 0, 780, 9, 2, 1, 13),
    n("Fajita veggies", 35, 2, 0, 0, 0, 180, 4, 1, 2, 1),
    n("Seasoned potatoes", 130, 6, 1, 0, 0, 260, 17, 2, 0, 2),
    n("Guacamole", 90, 7, 1, 0, 0, 200, 5, 0, 0, 1),
  ] },
  { name: "Toppings", pick: "many", items: [
    n("Shredded cheese", 110, 9, 5, 0, 30, 180, 1, 0, 0, 7),
    n("3-cheese queso", 90, 8, 5, 0, 25, 350, 3, 0, 1, 3),
    n("Queso diablo", 90, 7, 4, 0, 45, 360, 3, 0, 1, 3),
    n("Sour cream", 50, 5, 3, 0, 15, 10, 3, 0, 1, 1),
    n("Pico de gallo", 10, 0, 0, 0, 0, 70, 3, 1, 2, 0),
    n("Chile corn salsa", 50, 1, 0, 0, 0, 105, 10, 2, 1, 2),
    n("Salsa roja", 20, 0, 0, 0, 0, 460, 4, 1, 2, 1),
    n("Salsa verde", 15, 0, 0, 0, 0, 280, 3, 1, 1, 0),
    n("Habanero salsa", 20, 0, 0, 0, 0, 260, 3, 1, 2, 1),
    n("Pickled jalapeños", 15, 0, 0, 0, 0, 90, 3, 0, 2, 0),
    n("Shredded lettuce", 0, 0, 0, 0, 0, 0, 0, 0, 0, 0),
    n("Tortilla strips", 70, 3, 0.5, 0, 0, 30, 9, 0, 0, 0),
  ] },
];

export const QDOBA: Menu = {
  place: "Qdoba",
  source: "Qdoba's own nutrition guide, headed Nutrition Facts 2020, from the Internet Archive copy of September 2024",
  // shortcut: an old guide, because qdoba.com refuses to be read; replace when a current one is on hand.
  note: "These figures are from an older Qdoba guide, so a recipe or portion may have changed. Qdoba marks only "
    + "its vegan items (rice, beans, tortilla soup); the rest are chosen by name, as it publishes no ingredient lists.",
  dishes: [
    { name: "Burrito bowl", steps: QDOBA_INSIDE },
    { name: "Burrito", base: n("Flour tortilla", 300, 7, 3, 0, 0, 760, 52, 3, 2, 8), steps: QDOBA_INSIDE },
    { name: "Chips", base: n("Chips", 560, 26, 5, 0, 0, 220, 75, 9, 2, 7), steps: [
      { name: "With", pick: "one", items: [
        n("Guacamole", 170, 14, 2, 0, 0, 400, 10, 0, 0, 2),
        n("3-cheese queso", 190, 15, 10, 0.5, 50, 710, 6, 0, 1, 6),
      ] },
    ] },
    { name: "Side or sweet", steps: which([
      n("Tortilla Soup", 100, 5, 1, 0, 0, 1390, 11, 4, 2, 3),
      n("Chocolate Chunk Cookie", 260, 14, 7, 0, 15, 180, 34, 1, 20, 2),
      n("Double Chocolate Brownie", 360, 16, 3, 0, 15, 210, 52, 2, 35, 4),
    ]) },
  ],
};

export const CHOOLAAH: Menu = {
  place: "Choolaah",
  source: "Choolaah Nutritional Information PDF on choolaah.com, updated 04.21.23",
  note: "Choolaah's guide has a Vegetarian column; everything listed is a meatless item from it. A bowl is its "
    + "protein, rice and masala or daal added together, as the guide says to; pick two of a kind for half of each. The guide is from April 2023.",
  dishes: [
    { name: "Bowl", steps: [
      { name: "Protein", pick: "many", split: true, need: true, items: [
        n("Paneer", 480, 34, 21, 1, 125, 290, 10, 3, 2, 33),
        n("Veggie croquettes", 450, 21, 3, 0, 0, 510, 57, 9, 3, 15),
        n("Tofu", 230, 17, 1.5, 0, 0, 100, 0, 0, 0, 20),
        n("Roasted veggies", 240, 14, 1, 0, 0, 270, 26, 6, 10, 4),
      ] },
      { name: "Rice", pick: "one", items: [
        n("White basmati rice", 330, 6, 0, 0, 0, 620, 61, 0, 0, 5),
        n("Brown basmati rice", 330, 6, 0, 0, 0, 620, 61, 2, 0, 7),
        n("Half greens, half white rice", 170, 3, 0, 0, 0, 330, 32, null, 0, 3),
        n("Half greens, half brown rice", 170, 3, 0, 0, 0, 330, 32, 2, 0, 4),
      ] },
      { name: "Masala or daal", pick: "many", split: true, items: [
        n("Tikka masala sauce", 330, 28, 13, 0, 70, 710, 16, 3, 7, 2),
        n("Chickpea masala", 380, 19, 1, 0, 0, 780, 46, 7, 7, 16),
        n("Yellow lentil daal", 250, 9, 1, 0, 0, 540, 31, 7, 2, 11),
        n("Black lentil daal", 310, 17, 8, 0, 40, 710, 30, 7, 3, 10),
        n("Veggie bhaji", 250, 17, 3.5, 0, 10, 880, 24, 6, 5, 4),
      ] },
      { name: "Sauce", pick: "many", items: [
        n("Tamarind apple", 25, 0, 0, 0, 0, 190, 6, 0, 5, 0),
        n("Mint yogurt", 20, 0.5, 0, 0, 5, 135, 3, 0, 2, 1),
        n("Spicy mango", 30, 0, 0, 0, 0, 15, 7, 3, 6, 0),
      ] },
    ] },
    { name: "Wrap", suffix: " wrap", steps: which([
      n("Paneer", 630, 32, 17, 0.5, 115, 810, 56, 3, 8, 29),
      n("Cauliflower & Chickpea", 540, 22, 2, 0, 20, 940, 74, 7, 10, 18),
    ]) },
    { name: "Snack or side", steps: which([
      n("Samosa", 320, 16, 1.5, 0, 0, 450, 36, 3, 4, 6),
      n("Samosa Chaat", 640, 28, 3.5, 0, 10, 1150, 80, 6, 25, 15),
      n("Pav Bhaji", 520, 20, 3.5, 0, 10, 1330, 75, 6, 11, 13),
      n("Naan", 250, 5, 1, 0, 20, 390, 43, 1, 3, 8),
      n("Naan with toppings", 280, 8, 3, 0, 30, 400, 43, 1, 3, 8),
      n("Wheat Naan", 240, 6, null, 0, 0, 320, 40, 4, null, 7),
      n("Wheat Naan with toppings", 280, 9, 1.5, 0, 20, 400, 43, 1, 3, 8),
      n("Cheesy Naan Pizza", 450, 19, 10, 0, 70, 870, 49, 4, 5, 21),
      n("Malai Kulfi", 310, 18, 11, 0, 70, 75, 6, 0, 27, 6),
    ]) },
    { name: "Drink", steps: which([
      n("Mango Lassi", 280, 7, 4.5, 0, 30, 130, 43, 8, 40, 11),
      n("Choolaah Chai", 90, 2, 1, 0, 5, 45, 16, 0, 15, 2),
      n("Mango Lemonade, small", 130, 0, 0, 0, 0, 10, 34, 7, 31, 1),
      n("Mango Lemonade, large", 260, 0, 0, 0, 0, 20, 68, 14, 62, 2),
      n("Mint Ginger Lemonade, small", 130, 0, 0, 0, 0, 85, 33, 0, 30, null),
      n("Mint Ginger Lemonade, large", 260, 0, 0, 0, 0, 170, 66, 0, 60, null),
    ]) },
  ],
};
