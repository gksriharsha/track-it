/**
 * The weight a handful is guessed at. Runs in a bare Node process, like the
 * other tests here:
 *
 *     node src/lib/handful.test.ts
 *
 * What it guards: the guess lands near what dietitians' hand guides give — an
 * ounce of nuts, half an ounce of crisps — and a liquid gets no handful.
 */
import { handfulGrams } from "./handful.ts";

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
const cup = (g: number, unit = "cup", amount = 1) => [{ amount, unit, description: null, gram_weight: g }];

is("almonds, 143 g a cup: about an ounce", handfulGrams("Nuts, almonds", cup(143, "cup, whole")), 30);
is("cornflakes, 28 g a cup", handfulGrams("Cereals, corn flakes", cup(28)), 13);
is("popcorn, 8 g a cup", handfulGrams("Snacks, popcorn, air-popped", cup(8)), 7);
is("a half-cup portion is read as a cup", handfulGrams("Raisins", cup(72.5, "cup", 0.5)), 30);
is("a cup named in the description", handfulGrams("Granola",
  [{ amount: 1, unit: "52000", description: "1 cup", gram_weight: 122 }]), 28);
is("crisps with no cup weight, by name", handfulGrams("Snacks, potato chips, plain, salted",
  [{ amount: 1, unit: "oz", description: null, gram_weight: 28 }]), 15);
is("anything else with no cup weight", handfulGrams("Roasted chana", []), 25);
is("a crushed cup is passed over", handfulGrams("Tortilla chips", cup(90, "cup, crushed")), 15);
is("milk gets no handful", handfulGrams("Milk, whole", cup(244)), null);
is("nor oil", handfulGrams("Oil, olive", cup(216)), null);

console.log(`\n${held} held, ${failed} failed`);
// Thrown rather than process.exit: these tests are typechecked with the app,
// which has no Node types.
if (failed > 0) throw new Error(`${failed} claim(s) failed`);
