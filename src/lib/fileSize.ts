/**
 * A file size in the units a person reads, with no rounding that flatters it.
 *
 * One decimal place from a megabyte upward, because the figure sits beside a
 * 25 MB limit and "4 MB" against "25 MB" hides the difference between 4.1 and
 * 4.9 that decides whether the next month of meals still fits.
 */
export function fileSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} kB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
