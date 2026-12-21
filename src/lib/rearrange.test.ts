/**
 * The order a dragged entry lands in, and the way back from a move. Runs in a
 * bare Node process:
 *
 *     node src/lib/rearrange.test.ts
 */
import { byPlace, shifted } from "./rearrange.ts";

let failures = 0;
function same(name: string, got: unknown, want: unknown) {
  if (JSON.stringify(got) === JSON.stringify(want)) return;
  failures++;
  console.error(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
}

same("dragged down, it lands where the other stood", shifted(["a", "b", "c", "d"], "a", "c"), ["b", "c", "a", "d"]);
same("dragged up", shifted(["a", "b", "c", "d"], "d", "b"), ["a", "d", "b", "c"]);
same("onto itself is no move", shifted(["a", "b"], "a", "a"), ["a", "b"]);
same("a stranger moves nothing", shifted(["a", "b"], "x", "a"), ["a", "b"]);
same("a move is undone sitting by sitting",
  byPlace([
    { id: "1", logged_on: "2026-12-20", meal: "lunch" },
    { id: "2", logged_on: "2026-12-20", meal: "dinner" },
    { id: "3", logged_on: "2026-12-20", meal: "lunch" },
  ]),
  [
    { logged_on: "2026-12-20", meal: "lunch", ids: ["1", "3"] },
    { logged_on: "2026-12-20", meal: "dinner", ids: ["2"] },
  ]);

if (failures > 0) throw new Error(`${failures} failed`);
console.log("rearrange: ok");
