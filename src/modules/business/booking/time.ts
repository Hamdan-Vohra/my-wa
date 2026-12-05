/**
 * Time-zone helpers for the booking engine (no dependencies, uses Intl).
 *
 * Business settings are wall-clock times in the tenant's time zone ("open 08:00", "peak 17:00–01:00").
 * Slots are stored as UTC instants. A "local date" is a "YYYY-MM-DD" string in the business time zone.
 */

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
    let f = formatters.get(tz);
    if (!f) {
        f = new Intl.DateTimeFormat("en-US", {
            timeZone: tz,
            hourCycle: "h23",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            weekday: "short",
        });
        formatters.set(tz, f);
    }
    return f;
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export interface LocalParts {
    date: string; // YYYY-MM-DD
    dayOfWeek: number; // 0 = Sunday
    minute: number; // minutes since local midnight
}

function rawParts(instant: Date, tz: string) {
    const p: Record<string, string> = {};
    for (const part of formatter(tz).formatToParts(instant)) p[part.type] = part.value;
    return {
        year: Number(p.year),
        month: Number(p.month),
        day: Number(p.day),
        hour: Number(p.hour),
        minute: Number(p.minute),
        second: Number(p.second),
        weekday: WEEKDAYS[p.weekday],
    };
}

/** Wall-clock date, weekday and minute of an instant in a time zone. */
export function localParts(instant: Date, tz: string): LocalParts {
    const r = rawParts(instant, tz);
    return {
        date: `${r.year}-${String(r.month).padStart(2, "0")}-${String(r.day).padStart(2, "0")}`,
        dayOfWeek: r.weekday,
        minute: r.hour * 60 + r.minute,
    };
}

/** Offset of the time zone from UTC at an instant, in milliseconds (Asia/Karachi → +5h). */
function offsetMs(instant: Date, tz: string): number {
    const r = rawParts(instant, tz);
    const asUtc = Date.UTC(r.year, r.month - 1, r.day, r.hour, r.minute, r.second);
    return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

function parseDate(date: string): [number, number, number] {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    if (!m) throw new Error(`Invalid date "${date}", expected YYYY-MM-DD`);
    return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function isLocalDate(date: string): boolean {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    if (!m) return false;
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

/**
 * UTC instant of a wall-clock time in a time zone. `minute` may exceed 1440 (next day).
 * A time skipped by a DST change resolves to the instant just after the gap.
 */
export function zonedToUtc(date: string, minute: number, tz: string): Date {
    const [y, mo, d] = parseDate(date);
    const wall = Date.UTC(y, mo - 1, d, 0, minute);
    let guess = wall - offsetMs(new Date(wall), tz);
    const corrected = wall - offsetMs(new Date(guess), tz);
    if (corrected !== guess) guess = corrected;
    return new Date(guess);
}

/** "2026-12-31" + 1 → "2027-01-01" */
export function addDays(date: string, days: number): string {
    const [y, mo, d] = parseDate(date);
    return new Date(Date.UTC(y, mo - 1, d + days)).toISOString().slice(0, 10);
}

/** Day of week (0 = Sunday) of a local date. */
export function dayOfWeek(date: string): number {
    const [y, mo, d] = parseDate(date);
    return new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
}

export function isValidTimeZone(tz: string): boolean {
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: tz });
        return true;
    } catch {
        return false;
    }
}
