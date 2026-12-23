/*
  Fasting days a person keeps, marked on the calendar: the lunar days of the
  Hindu and Jain calendars, the month of Ramadan, and days of the week.

  A lunar day (tithi) is a twelve-degree step of the moon's angle from the
  sun, thirty to a lunar month, and a day takes the tithi standing at its
  sunrise. That angle is worked out here from the moon's and the sun's mean
  motions with the largest corrections (Meeus, Astronomical Algorithms, ch. 25
  and 47), good to about a tenth of a degree, which is a quarter of an hour.

  shortcut: sunrise is taken as 6 in the morning on the device's clock, so a
  tithi that changes within an hour or so of the real sunrise can land a day
  out. Take a latitude and work out sunrise if that ever matters.
*/

const RAD = Math.PI / 180;

/** The tithi standing at an instant, 0 to 29: 0 the first of the waxing half, 14 the full moon, 29 the new. */
export function tithiAt(at: Date): number {
  const t = (at.getTime() / 86400000 + 2440587.5 - 2451545) / 36525;
  const d = 297.8501921 + 445267.1114034 * t; // moon's mean angle from the sun
  const m = (357.5291092 + 35999.0502909 * t) * RAD; // sun's mean anomaly
  const mm = (134.9633964 + 477198.8675055 * t) * RAD; // moon's mean anomaly
  const f = (93.272095 + 483202.0175233 * t) * RAD; // moon's argument of latitude
  const dr = d * RAD;
  const moon = 6.289 * Math.sin(mm) + 1.274 * Math.sin(2 * dr - mm) + 0.658 * Math.sin(2 * dr)
    + 0.214 * Math.sin(2 * mm) - 0.186 * Math.sin(m) - 0.114 * Math.sin(2 * f)
    + 0.059 * Math.sin(2 * dr - 2 * mm) + 0.057 * Math.sin(2 * dr - m - mm)
    + 0.053 * Math.sin(2 * dr + mm) + 0.046 * Math.sin(2 * dr - m) + 0.041 * Math.sin(mm - m)
    - 0.035 * Math.sin(dr) - 0.031 * Math.sin(mm + m);
  const sun = 1.915 * Math.sin(m) + 0.02 * Math.sin(2 * m);
  const angle = (((d + moon - sun) % 360) + 360) % 360;
  return Math.floor(angle / 12);
}

/** The lunar days that can be marked, by the tithis they fall on. */
const LUNAR: { id: string; name: string; tithis: number[] }[] = [
  { id: "ekadashi", name: "Ekadashi", tithis: [10, 25] },
  { id: "purnima", name: "Purnima", tithis: [14] },
  { id: "amavasya", name: "Amavasya", tithis: [29] },
  { id: "ashtami", name: "Ashtami", tithis: [7, 22] },
  { id: "chaturdashi", name: "Chaturdashi", tithis: [13, 28] },
];

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** Everything that can be chosen, in the order the picker shows it. */
export const FASTS: { id: string; name: string }[] = [
  ...LUNAR.map(({ id, name }) => ({ id, name })),
  { id: "ramadan", name: "Ramadan" },
  // Monday first, as the calendar's own columns are.
  ...[1, 2, 3, 4, 5, 6, 0].map((n) => ({ id: `day${n}`, name: `${WEEKDAYS[n]}s` })),
];

const islamicMonth = new Intl.DateTimeFormat("en-u-ca-islamic-umalqura", { month: "numeric" });

/** The chosen fasts that fall at `at`, the morning of a day, by name. */
export function fastsAt(at: Date, chosen: readonly string[]): string[] {
  if (chosen.length === 0) return [];
  // The tithi at this sunrise, and one that begins and ends before the next:
  // no sunrise falls in it, so it is kept on the day it begins.
  const first = tithiAt(at);
  const span = (tithiAt(new Date(at.getTime() + 86400000)) - first + 30) % 30;
  const tithis = span === 2 ? [first, (first + 1) % 30] : [first];
  const out = LUNAR.filter((l) => chosen.includes(l.id) && l.tithis.some((t) => tithis.includes(t)))
    .map((l) => l.name);
  if (chosen.includes("ramadan") && islamicMonth.format(at) === "9") out.push("Ramadan");
  if (chosen.includes(`day${at.getDay()}`)) out.push(`${WEEKDAYS[at.getDay()]} fast`);
  return out;
}

/** The chosen fasts on a day of the device's own calendar. */
export function fastsOn(iso: string, chosen: readonly string[]): string[] {
  return fastsAt(new Date(`${iso}T06:00:00`), chosen);
}

// shortcut: kept on this device only, outside the log, so it is not in a
// backup or on a paired device; move it beside the profile if that is missed.
const KEY = "trackit.fasts";

export function chosenFasts(): string[] {
  try {
    const got: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(got) ? got.filter((x): x is string => FASTS.some((f) => f.id === x)) : [];
  } catch {
    return [];
  }
}

export function saveChosenFasts(ids: string[]): void {
  try { localStorage.setItem(KEY, JSON.stringify(ids)); } catch { /* shown this visit only */ }
}
