import type { FrequentFood } from "../types.ts";
import { editedPortion, pickFood, trayUnit, writeBatch } from "./foodTray.ts";

const rice: FrequentFood = {
  key: "food:1", source_kind: "food", fdc_id: 1, custom_food_id: null, description: "Rice", brand: null,
  last_grams: 120, last_ml: null, last_pieces: null, last_amount_label: "120 g",
};
const milk: FrequentFood = {
  ...rice, key: "custom:2", source_kind: "custom", description: "Milk", fdc_id: null, custom_food_id: "2",
  last_ml: 250, last_grams: 260, last_amount_label: "250 ml",
};
const figs: FrequentFood = {
  ...milk, key: "custom:3", description: "Figs", custom_food_id: "3", last_pieces: 2, last_ml: null,
  last_grams: 30, last_amount_label: "2 figs",
};

function check(ok: boolean, name: string) {
  if (!ok) throw new Error(name);
}
check(pickFood(rice).digits === "120" && trayUnit(rice) === "g", "uses the suggested grams");
check(editedPortion({ food: rice, digits: "90,5" })?.last_grams === 90.5, "edit with a decimal comma");
check(pickFood(milk).digits === "250" && trayUnit(milk) === "ml", "show volume instead of mass");
check(editedPortion({ food: milk, digits: "180" })?.last_ml === 180, "milk saves in ml");
check(editedPortion(pickFood(figs)) === figs, "unedited count retains its original label");
check(editedPortion({ food: figs, digits: "1.5" })?.last_pieces === 1.5, "counts stay in pieces");
for (const digits of ["", "0", "   ", "-10", "1e5", "1.2.3", "Infinity", "5 g"]) {
  check(editedPortion({ food: rice, digits }) === null, `invalid entry ${digits}`);
}
const saved: string[] = [];
const tray = [rice, milk, figs];
const partial = await writeBatch(tray, async (f) => {
  if (f === milk) throw new Error("unavailable");
  saved.push(f.key);
  return f.key;
});
check(partial.error === "Error: unavailable" && partial.ids.join() === rice.key, "Undo covers just the first row");
const retry = await writeBatch(tray.slice(partial.ids.length), async (f) => {
  saved.push(f.key);
  return f.key;
});
check(retry.error === null && retry.ids.length === 2 && saved.join() === tray.map((f) => f.key).join(),
  "a retry writes only unsaved items");
console.log("food tray: ok");
