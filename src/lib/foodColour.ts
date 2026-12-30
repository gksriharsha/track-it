/**
 * A food's colour: the same wherever it is drawn — the dot on its row, its
 * share of the plate's ring, the fill of its jar. Eight tones (`--food-1` to
 * `--food-8`), picked by name, so the dal in the fridge and the dal at lunch
 * agree without anyone assigning anything. Read up to the first comma or
 * bracket, so "Dal tadka (urad and toor)" is the colour of the "Dal tadka" pot.
 */
export function foodColour(name: string): string {
  return tone(hueOf(name));
}

/**
 * The colours for foods drawn end to end. Each keeps its own, except where the
 * one before it has the same: eight tones cannot tell every pair of foods
 * apart, and two neighbours alike read as one food.
 */
export function foodColours(names: readonly string[]): string[] {
  let last = -1;
  return names.map((name) => {
    const own = hueOf(name);
    last = own === last ? (own + 3) % 8 : own;
    return tone(last);
  });
}

function hueOf(name: string): number {
  let h = 0;
  for (const ch of name.split(/[,(]/)[0].trim().toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 8;
}

const tone = (i: number) => `var(--food-${i + 1})`;
