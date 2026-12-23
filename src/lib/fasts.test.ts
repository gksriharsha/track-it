/**
 * Fasting days on the calendar. Runs in a bare Node process, like the other
 * tests here:
 *
 *     node src/lib/fasts.test.ts
 *
 * What it guards: the lunar day worked out from the moon agrees with days
 * published almanacs give, read at 6 in the morning in India (00:30 UTC).
 */
import { fastsAt, tithiAt } from "./fasts.ts";

let failed = 0;
let held = 0;
function is(claim: string, got: unknown, want: unknown): void {
  if (JSON.stringify(got) === JSON.stringify(want)) {
    held += 1;
    console.log(`  ok   ${claim}`);
  } else {
    failed += 1;
    console.log(`  FAIL ${claim}\n         got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  }
}
const india = (iso: string) => new Date(`${iso}T00:30:00Z`);

is("Nirjala Ekadashi, 6 June 2025", tithiAt(india("2025-06-06")), 10);
is("Devshayani Ekadashi, 6 July 2025", tithiAt(india("2025-07-06")), 10);
is("Shattila Ekadashi, in the waning half, 14 January 2026", tithiAt(india("2026-01-14")), 25);
is("Guru Purnima, 10 July 2025", tithiAt(india("2025-07-10")), 14);
is("the full moon of Holi, 14 March 2025", tithiAt(india("2025-03-14")), 14);
is("the new moon of Diwali, 21 October 2025", tithiAt(india("2025-10-21")), 29);

is("an Ekadashi is named on its day", fastsAt(india("2025-06-06"), ["ekadashi"]), ["Ekadashi"]);
is("and not the day after", fastsAt(india("2025-06-07"), ["ekadashi"]), []);
is("nothing chosen marks nothing", fastsAt(india("2025-06-06"), []), []);
is("an Ekadashi no sunrise falls in is kept on the day it begins, 30 December 2025",
  fastsAt(india("2025-12-30"), ["ekadashi"]), ["Ekadashi"]);
is("Ramadan is the ninth month, in 2026 from 18 February", fastsAt(india("2026-02-25"), ["ramadan"]), ["Ramadan"]);
is("and is over by April", fastsAt(india("2026-04-01"), ["ramadan"]), []);
// Noon UTC is the same weekday in every zone a test could run in.
is("a weekday fast falls on its weekday",
  fastsAt(new Date("2026-12-21T12:00:00Z"), ["day1"]), ["Monday fast"]);

console.log(`\n${held} held, ${failed} failed`);
// Thrown rather than process.exit: these tests are typechecked with the app,
// which has no Node types.
if (failed > 0) throw new Error(`${failed} claim(s) failed`);
