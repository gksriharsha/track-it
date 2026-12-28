import {
  firstSupplementIssue, loadSupplementDraft, storeSupplementDraft, supplementDraft,
} from "./supplementDraft.ts";

function check(ok: boolean, name: string) {
  if (!ok) throw new Error(name);
}

const draft = supplementDraft(null);
check(firstSupplementIssue(draft, false, -1)?.field === "name", "validate in form order");
draft.name = "Test bottle";
check(firstSupplementIssue(draft, false, -1)?.field === "panel", "need a label line");
draft.unitNoun = "   ";
draft.servingUnits = "0";
check(firstSupplementIssue(draft, false, -1)?.field === "noun", "unit comes before serving size");
draft.unitNoun = "capsule";
check(firstSupplementIssue(draft, false, -1)?.field === "serving", "zero serving size");
draft.servingUnits = "2";
draft.defaultUnits = "-1";
check(firstSupplementIssue(draft, false, -1)?.field === "usual", "invalid default dose");
draft.defaultUnits = "";
draft.lines.push({ nutrientId: 1087, amount: "0.05", unit: "mg", form: "unspecified", read: true });
check(firstSupplementIssue(draft, true, -1)?.field === "review", "confirm tinted lines");
check(firstSupplementIssue(draft, false, 0)?.field === "line-0", "focus an unresolved nutrient");
draft.actives.push({ name: "Ginger", unit: "mg", amount: "Infinity" });
check(firstSupplementIssue(draft, false, -1)?.field === "active-0", "reject non-finite amounts");
draft.actives[0].amount = "";
check(firstSupplementIssue(draft, false, -1) === null, "optional amounts may be blank");

const data = new Map<string, string>();
let blocked = false;
Object.defineProperty(globalThis, "sessionStorage", {
  configurable: true,
  get() {
    if (blocked) throw new Error("blocked");
    return {
      setItem: (k: string, v: string) => data.set(k, v),
      getItem: (k: string) => data.get(k),
      removeItem: (k: string) => data.delete(k),
    };
  },
});

draft.photoPanel = "panel.jpg";
draft.lines.push({ nutrientId: 1090, amount: "0.", unit: "mg", form: "unspecified" });
const edited = { ...draft, id: "existing", name: "Edited" };
storeSupplementDraft(null, JSON.stringify(draft));
storeSupplementDraft(edited.id, JSON.stringify(edited));
const back = loadSupplementDraft(null);
check(back?.name === "Test bottle" && back.lines[1].amount === "0.", "Back keeps incomplete input");
check(back?.lines[0].read === true && back.photoPanel === "panel.jpg", "scan stays unconfirmed");
check(loadSupplementDraft("existing")?.name === "Edited", "per-bottle edit draft");
storeSupplementDraft(null, null);
check(loadSupplementDraft(null) === null && data.size === 1, "clear only the saved or discarded draft");
storeSupplementDraft("other", JSON.stringify(edited));
check(loadSupplementDraft("other") === null, "ignore a draft for the wrong bottle");
storeSupplementDraft(null, "{");
check(loadSupplementDraft(null) === null, "ignore invalid JSON");
storeSupplementDraft(null, JSON.stringify({ ...draft, ingHint: {} }));
check(loadSupplementDraft(null) === null, "ignore malformed camera data");
blocked = true;
storeSupplementDraft(null, JSON.stringify(draft));
check(loadSupplementDraft(null)?.name === "Test bottle", "in-memory fallback when storage is blocked");
storeSupplementDraft(null, null);
check(loadSupplementDraft(null) === null, "clear an in-memory draft");
console.log("supplement drafts and validation: ok");
