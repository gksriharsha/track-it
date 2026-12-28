import { dismissSheet } from "./sheetDrag.ts";
import { storageMessage, userFacingError } from "./userFacingError.ts";

function check(name: string, ok: boolean) {
  if (!ok) throw new Error(name);
  console.log("  ok   " + name);
}

check("small accidental moves stay open", !dismissSheet(12, 2, 10, 350));
check("a horizontal drag does not dismiss", !dismissSheet(75, 89, 80, 180));
check("upward swipes do not dismiss", !dismissSheet(-120, 0, 140, 410));
check("a slow deliberate pull dismisses", dismissSheet(82, 3, 400, 300));
check("a quick downward flick dismisses", dismissSheet(40, 2, 54, 420));
check("tall sheets need no more than 96 dp of travel", dismissSheet(96, 3, 500, 850));

for (const cmd of ["log_water_ml", "log_whole_bottle", "log_bottle_share", "log_water"]) {
  const msg = storageMessage("database or disk is full", cmd);
  check(cmd + " explains what failed and how to retry", !!msg && msg.startsWith("Water wasn’t saved") && msg.includes("Free up space"));
}
check("other commands get general storage advice", storageMessage("SQLITE_FULL (13)", "save_recipe")?.includes("storage") === true);
check("file storage errors also have an actionable message", userFacingError(new Error("ENOSPC: no space left on device")).includes("try again"));
check("a missing field retains the original message", userFacingError("Give it a name") === "Give it a name");
check("unrelated native errors keep their type", storageMessage({ kind: "locked" }) === null);
