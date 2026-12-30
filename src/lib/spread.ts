/** Fewer days than this make a handful of points, and a band through them would claim a habit that is not there yet. */
export const ENOUGH_FOR_SPREAD = 5;

/** The middle value, or halfway between the middle two. */
export function median(values: readonly number[]): number {
  const v = [...values].sort((a, b) => a - b);
  const h = Math.floor(v.length / 2);
  return v.length % 2 ? v[h] : (v[h - 1] + v[h]) / 2;
}

/**
 * The middle day of a period, and the two figures half its days fell between.
 *
 * Quartiles by the median-of-halves method, which is stable on the small
 * samples a few weeks of logging produce. Null below `ENOUGH_FOR_SPREAD`.
 */
export function summarise(values: readonly number[]) {
  if (values.length < ENOUGH_FOR_SPREAD) return null;
  const v = [...values].sort((a, b) => a - b);
  const h = Math.floor(v.length / 2);
  return { median: median(v), q1: median(v.slice(0, h)), q3: median(v.slice(v.length % 2 ? h + 1 : h)) };
}
