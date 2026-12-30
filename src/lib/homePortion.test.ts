import { homeDraft, homePortion } from "./homePortion.ts";
import type { Measure, Vessel } from "../types.ts";

const bowl: Vessel = { id: "b", name: "Katori", grams: 90.5, last_used_at: null };
const plate = { ...bowl, id: "p", name: "Plate", grams: 110 };
const draft = homeDraft({
  name: "Dal", grams: 600, ignored: [], place: null,
  nutrients: [
    { nutrient_id: 1008, label: "Energy", amount: 720 },
    { nutrient_id: 1003, label: "Protein", amount: 30 },
    { nutrient_id: 1253, label: "Cholesterol", amount: 0 },
  ],
});
function check(ok: boolean, claim: string) {
  if (!ok) throw new Error(claim);
}
const portion = (vessels = [bowl, plate]) => homePortion(draft, vessels, "2026-12-01", "lunch");
check(!portion().input, "the whole batch isn't logged by default");
draft.net = "150";
const direct = portion();
check(direct.scaled[1008] === 180 && direct.scaled[1003] === 7.5, "a quarter of the batch");
check(direct.scaled[1253] === 0 && direct.scaled[1093] === undefined, "known zero and absent stay distinct");
check(direct.input?.nutrients[0].amount === 720 && direct.input.basis_g === 600, "send the unscaled estimate");
draft.withBowl = true;
draft.gross = "350,5";
check(!portion().input && !portion().grams, "bowl mode needs a bowl");
draft.selected = ["b", "p"];
const tared = portion();
check(tared.input?.grams === 150 && tared.input.gross_g === 350.5 && tared.tare === 200.5, "tare multiple vessels");
check(tared.scaled[1008] === 180 && tared.input?.vessel_ids.join() === "b,p", "preview agrees with net");
check(!portion([plate]).input, "a removed bowl cannot silently change the weight");
check(portion([{ ...bowl, grams: 100.5 }, plate]).grams === 140, "re-weighing a bowl updates the preview");
draft.gross = "350.75";
check(portion().input?.grams === 150.25, "net matches the saved weight even with a precise scale");
draft.gross = "200.5";
check(!portion().input, "tare must leave food");
draft.withBowl = false;
draft.basis = "100";
draft.values[1008] = "125";
check(portion().scaled[1008] === 187.5 && portion().input?.gross_g === null, "per hundred, edited, no stale bowl");
for (const basis of ["", "0", "-1", "NaN", "Infinity"]) {
  draft.basis = basis;
  check(!portion().input, "no default mass for missing or invalid weights");
}
draft.basis = "100";
draft.values[1003] = "-1";
check(!portion().input && portion().invalid.includes(1003), "negative nutrients block logging");
draft.values[1003] = "";
check(portion().input?.nutrients.length === 2, "clearing one nutrient leaves it unknown");
draft.values = {};
check(!portion().input, "blank estimate can't be submitted");

// Per-100 g proration & ladle mode
const ladle: Measure = { food: "*", noun: "steel ladle", grams: 65, ladle: null, ladles: null };
const ladleDraft = homeDraft({
  name: "Sambar", grams: 500, ignored: [], place: null,
  nutrients: [
    { nutrient_id: 1008, label: "Energy", amount: 400 },
    { nutrient_id: 1003, label: "Protein", amount: 20 },
  ],
});
ladleDraft.mode = "ladle";
ladleDraft.ladleNoun = "steel ladle";
ladleDraft.ladleCount = "1.5";
const byLadle = homePortion(ladleDraft, [bowl, plate], "2026-12-01", "dinner", [ladle]);
check(byLadle.grams === 97.5, "1.5 steel ladles = 97.5 g");
check(byLadle.per100[1008] === 80 && byLadle.per100[1003] === 4, "per-100 g proration is exact");
check(byLadle.scaled[1008] === 78 && Math.abs(byLadle.scaled[1003] - 3.9) < 1e-9, "ladle portion scales from per-100 g");
check(byLadle.input?.grams === 97.5 && byLadle.input.gross_g === null && byLadle.input.vessel_ids.length === 0,
  "ladle log sends net grams with no tare");
ladleDraft.ladleCount = "0";
check(!homePortion(ladleDraft, [bowl, plate], "2026-12-01", "dinner", [ladle]).input, "zero ladles rejected");
ladleDraft.ladleCount = "2";
ladleDraft.ladleNoun = "missing";
check(!homePortion(ladleDraft, [bowl, plate], "2026-12-01", "dinner", [ladle]).input, "missing ladle rejected");

// Unknown LLM basis weight prorated using weighed bowl portion
const reelDraft = homeDraft({
  name: "Instagram Pasta", grams: null, ignored: [], place: "Cafe",
  nutrients: [{ nutrient_id: 1008, label: "Energy", amount: 640 }],
});
check(reelDraft.origin === "ordered_in" && reelDraft.place === "Cafe", "restaurant place sets default origin");
reelDraft.withBowl = true;
reelDraft.selected = ["p"]; // plate = 110 g
reelDraft.gross = "430"; // net = 320 g
const beforeBasis = homePortion(reelDraft, [bowl, plate], "2026-12-01", "lunch");
check(beforeBasis.grams === 320 && !beforeBasis.input, "grams computed even before basis is set");
reelDraft.basis = String(beforeBasis.grams);
const prorated = homePortion(reelDraft, [bowl, plate], "2026-12-01", "lunch");
check(prorated.per100[1008] === 200 && prorated.scaled[1008] === 640, "weighed portion prorates to 200 kcal / 100 g");
check(prorated.input?.origin === "ordered_in" && prorated.input?.place === "Cafe", "origin and place carried to backend");

console.log("home portions and saved bowls: ok");
