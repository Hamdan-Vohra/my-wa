import { addDays, isLocalDate } from "../booking/time";

/** Pure text helpers for the WhatsApp booking flow (unit-tested). */

/** Replace {placeholders}; unknown or empty ones become "". Collapses the blank lines that leaves behind. */
export function renderTemplate(body: string, vars: Record<string, string | number | null | undefined>): string {
    return body
        .replace(/\{(\w+)\}/g, (_, k: string) => {
            const v = vars[k];
            return v === null || v === undefined ? "" : String(v);
        })
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

/** Lower-case, trimmed, single-spaced, without surrounding punctuation: " Book! " → "book". */
export function normalizeCommand(text: string): string {
    return text
        .toLowerCase()
        .replace(/\s+/g, " ")
        .trim()
        .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

export function formatMoney(amount: number | string, currency: string): string {
    const n = Number(amount);
    return `${currency} ${n.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: Number.isInteger(n) ? 0 : 2 })}`;
}

const dateFmt = new Map<string, Intl.DateTimeFormat>();
const timeFmt = new Map<string, Intl.DateTimeFormat>();

/** "Sat 5 Dec" in the business time zone. */
export function formatDate(instant: Date, tz: string): string {
    let f = dateFmt.get(tz);
    if (!f) {
        f = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: tz });
        dateFmt.set(tz, f);
    }
    return f.format(instant).replace(",", "");
}

/** "17:00" in the business time zone. */
export function formatTime(instant: Date, tz: string): string {
    let f = timeFmt.get(tz);
    if (!f) {
        f = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: tz });
        timeFmt.set(tz, f);
    }
    return f.format(instant);
}

/** "17:00–19:00" */
export function formatRange(startsAt: Date, endsAt: Date, tz: string): string {
    return `${formatTime(startsAt, tz)}–${formatTime(endsAt, tz)}`;
}

/** A local date ("YYYY-MM-DD") rendered for a customer, e.g. "Sat 5 Dec". */
export function formatLocalDate(date: string): string {
    return formatDate(new Date(`${date}T12:00:00Z`), "UTC");
}

/**
 * A date typed by a customer, relative to the local `today`:
 * "today", "tomorrow", "12/12", "12-12", "12.12", "12/12/2026", "2026-12-12".
 * A day/month without a year that has already passed this year means next year. Returns null if unreadable.
 */
export function parseDateInput(text: string, today: string): string | null {
    const t = normalizeCommand(text);
    if (t === "today" || t === "aaj") return today;
    if (t === "tomorrow" || t === "kal") return addDays(today, 1);
    if (isLocalDate(t)) return t;
    const m = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2}|\d{4}))?$/.exec(t);
    if (!m) return null;
    const day = m[1].padStart(2, "0");
    const month = m[2].padStart(2, "0");
    const thisYear = Number(today.slice(0, 4));
    let year = m[3] ? Number(m[3].length === 2 ? `20${m[3]}` : m[3]) : thisYear;
    let date = `${year}-${month}-${day}`;
    if (!isLocalDate(date)) return null;
    if (!m[3] && date < today) {
        year += 1;
        date = `${year}-${month}-${day}`;
        if (!isLocalDate(date)) return null;
    }
    return date;
}

/**
 * Menu numbers typed by a customer: "3" → [3], "3-5" / "3 to 5" → [3,4,5], "3,4" / "3 4" → [3,4].
 * Returns null unless every number is between 1 and max.
 */
export function parseSelection(text: string, max: number): number[] | null {
    const t = normalizeCommand(text).replace(/\s*(?:to|-|–)\s*/g, "-");
    let nums: number[];
    const range = /^(\d{1,3})-(\d{1,3})$/.exec(t);
    if (range) {
        const [a, b] = [Number(range[1]), Number(range[2])];
        if (b < a || b - a > 20) return null;
        nums = Array.from({ length: b - a + 1 }, (_, i) => a + i);
    } else if (/^\d{1,3}(?:[,\s]+\d{1,3})*$/.test(t)) {
        nums = t.split(/[,\s]+/).map(Number);
    } else {
        return null;
    }
    nums = [...new Set(nums)].sort((x, y) => x - y);
    return nums.length && nums.every((n) => n >= 1 && n <= max) ? nums : null;
}

/** "BK-7F3KQ" from "cancel bk 7f3kq", "OK BK-7F3KQ", … */
export function findBookingCode(text: string): string | null {
    const m = /\bbk[\s-]?([a-z2-9]{5})\b/i.exec(text);
    return m ? `BK-${m[1].toUpperCase()}` : null;
}

/** Digits only; used to compare phone numbers ("+92 300-1234567" → "923001234567"). */
export function phoneDigits(input: string | null | undefined): string {
    return (input ?? "").split("@")[0].split(":")[0].replace(/\D/g, "");
}

/** Same phone number? Compares the last 10 digits, so "03001234567" matches "923001234567". */
export function samePhone(a: string | null | undefined, b: string | null | undefined): boolean {
    const x = phoneDigits(a);
    const y = phoneDigits(b);
    if (x.length < 7 || y.length < 7) return false;
    return x.slice(-10) === y.slice(-10);
}
