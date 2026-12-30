/** The 1, 2, 2.5 or 5 times a power of ten at or above `raw`: a step a person can count in. */
export function niceStep(raw: number): number {
  if (!(raw > 0)) return 0;
  const ten = 10 ** Math.floor(Math.log10(raw));
  const lead = raw / ten;
  return (lead <= 1 ? 1 : lead <= 2 ? 2 : lead <= 2.5 ? 2.5 : lead <= 5 ? 5 : 10) * ten;
}
