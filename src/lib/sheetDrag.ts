/** A deliberate pull or a short, quick flick. The travel cap keeps tall
 * sheets easy to close, even when a thumb starts near the top of the screen. */
export function dismissSheet(down: number, across: number, elapsedMs: number, height: number): boolean {
  if (down <= Math.abs(across)) return false;
  return down >= Math.min(96, Math.max(48, height * 0.25))
    || (down >= 36 && down / Math.max(1, elapsedMs) >= 0.65);
}
