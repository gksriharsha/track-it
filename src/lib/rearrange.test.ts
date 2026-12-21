/** node src/lib/rearrange.test.ts */
import assert from "node:assert/strict";
import { byPlace, shifted } from "./rearrange.ts";

assert.deepEqual(shifted(["a", "b", "c", "d"], "a", "c"), ["b", "c", "a", "d"], "dragged down, it lands where the other stood");
assert.deepEqual(shifted(["a", "b", "c", "d"], "d", "b"), ["a", "d", "b", "c"], "dragged up");
assert.deepEqual(shifted(["a", "b"], "a", "a"), ["a", "b"], "onto itself is no move");
assert.deepEqual(shifted(["a", "b"], "x", "a"), ["a", "b"], "a stranger moves nothing");
assert.deepEqual(
  byPlace([
    { id: "1", logged_on: "2026-12-20", meal: "lunch" },
    { id: "2", logged_on: "2026-12-20", meal: "dinner" },
    { id: "3", logged_on: "2026-12-20", meal: "lunch" },
  ]),
  [
    { logged_on: "2026-12-20", meal: "lunch", ids: ["1", "3"] },
    { logged_on: "2026-12-20", meal: "dinner", ids: ["2"] },
  ],
);
console.log("rearrange: ok");
