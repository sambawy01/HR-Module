/**
 * Calendar and clock helpers. A "day" is a `YYYY-MM-DD` string in a site's own
 * time zone (Africa/Cairo by default, which has DST). Instants are Date objects.
 * No library: Intl does the zone arithmetic.
 */

export const DEFAULT_TZ = "Africa/Cairo";
const DAY_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)(:[0-5]\d)?$/;

export function isDay(s: unknown): s is string {
  if (typeof s !== "string" || !DAY_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return d.toISOString().slice(0, 10) === s;
}

export function isTime(s: unknown): s is string {
  return typeof s === "string" && TIME_RE.test(s);
}

function parts(instant: Date, tz: string) {
  const f = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
  const o: Record<string, string> = {};
  for (const p of f.formatToParts(instant)) o[p.type] = p.value;
  return o;
}

/** The zone's offset from UTC at an instant, in minutes (Cairo summer: +180). */
export function offsetMinutes(instant: Date, tz: string): number {
  const p = parts(instant, tz);
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return Math.round((asUtc - Math.floor(instant.getTime() / 1000) * 1000) / 60000);
}

/**
 * The instant at which the wall clock in `tz` reads `day time`. In a DST gap the
 * later valid instant is returned; in an overlap, the earlier one.
 */
export function zonedToUtc(day: string, time: string, tz: string = DEFAULT_TZ): Date {
  if (!isDay(day) || !isTime(time)) throw new Error(`bad local time ${day} ${time}`);
  const [h, m, s = "0"] = time.split(":");
  const naive = Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10), +h, +m, +s);
  let guess = naive - offsetMinutes(new Date(naive), tz) * 60000;
  const second = naive - offsetMinutes(new Date(guess), tz) * 60000;
  if (second !== guess) guess = Math.min(guess, second);
  // In a gap neither guess reads back as the asked time: move forward to the first valid minute.
  if (localTime(new Date(guess), tz) !== time.slice(0, 5) && localTime(new Date(Math.max(guess, second)), tz) === time.slice(0, 5)) {
    guess = Math.max(guess, second);
  }
  return new Date(guess);
}

export function localDay(instant: Date, tz: string = DEFAULT_TZ): string {
  const p = parts(instant, tz);
  return `${p.year}-${p.month}-${p.day}`;
}

export function localTime(instant: Date, tz: string = DEFAULT_TZ): string {
  const p = parts(instant, tz);
  return `${p.hour}:${p.minute}`;
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday, for a calendar day (zone-free). */
export function weekday(day: string): number {
  return new Date(`${day}T00:00:00Z`).getUTCDay();
}

export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

export function isPeriod(s: unknown): s is string {
  return typeof s === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
}

export function periodBounds(period: string): { from: string; to: string } {
  if (!isPeriod(period)) throw new Error(`bad period ${period}`);
  const y = +period.slice(0, 4), m = +period.slice(5, 7);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${period}-01`, to: `${period}-${String(last).padStart(2, "0")}` };
}

/** Whole years from `from` to `to` (both days), as an age or length of service. */
export function wholeYears(from: string, to: string): number {
  let y = +to.slice(0, 4) - +from.slice(0, 4);
  if (to.slice(5) < from.slice(5)) y -= 1;
  return Math.max(0, y);
}

export function addMonths(day: string, n: number): string {
  const y = +day.slice(0, 4), m = +day.slice(5, 7) - 1 + n, d = +day.slice(8, 10);
  const ty = y + Math.floor(m / 12), tm = ((m % 12) + 12) % 12;
  const last = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  return `${ty}-${String(tm + 1).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

export function minutesBetween(a: Date, b: Date): number {
  return Math.round((b.getTime() - a.getTime()) / 60000);
}
