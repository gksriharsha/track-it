/**
 * A food's colour: the same wherever it is drawn — the dot on its row, its
 * share of the plate's ring, the fill of its jar. Eight tones (`--food-1` to
 * `--food-8`), picked by name, so the dal in the fridge and the dal at lunch
 * agree without anyone assigning anything. Read up to the first comma or
 * bracket, so "Dal tadka (urad and toor)" is the colour of the "Dal tadka" pot.
 */
export function foodColour(name: string): string {
  let h = 0;
  for (const ch of name.split(/[,(]/)[0].trim().toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `var(--food-${(h % 8) + 1})`;
}
