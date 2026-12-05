import { priceFor, type PriceRule } from "./pricing";
import { addDays, dayOfWeek, localParts, zonedToUtc } from "./time";

/**
 * Slot generation (pure). Produces the slots a business should have between `now` and the end of its
 * booking window; the engine inserts the missing ones (unique facility + start time).
 *
 * Opening hours: no rows = open 24/7. Facility-specific rows for a day replace the business-wide rows
 * of that day. closeMinute <= openMinute means closing after midnight (08:00–02:00).
 * Each opening window is cut into slots of `slotDurationMin`, with `bufferMin` between them, starting
 * at the opening time. A slot must end by closing time. For 24/7 each day starts again at 00:00, so a
 * duration + buffer that doesn't divide 24h leaves a short unused gap before midnight.
 */

export interface HoursRow {
    facilityId: string | null;
    dayOfWeek: number;
    openMinute: number;
    closeMinute: number;
    isClosed: boolean;
}

export interface Blackout {
    facilityId: string | null;
    startsAt: Date;
    endsAt: Date;
}

export interface SlotInputs {
    timeZone: string;
    facilities: { id: string; isActive?: boolean }[];
    hours: HoursRow[];
    rules: PriceRule[];
    blackouts: Blackout[];
    slotDurationMin: number;
    bufferMin: number;
    maxAdvanceDays: number;
    now: Date;
}

export interface SlotSpec {
    facilityId: string;
    startsAt: Date;
    endsAt: Date;
    price: number;
    status: "AVAILABLE" | "BLOCKED";
}

/** Opening windows of one facility on one local day, as [start, end) minutes from that day's midnight. */
export function openWindows(hours: HoursRow[], facilityId: string, dow: number): [number, number][] {
    const own = hours.filter((h) => h.facilityId === facilityId && h.dayOfWeek === dow);
    const rows = own.length ? own : hours.filter((h) => h.facilityId === null && h.dayOfWeek === dow);
    if (!hours.length) return [[0, 1440]]; // no hours configured at all: 24/7
    return rows
        .filter((h) => !h.isClosed)
        .map((h): [number, number] => [h.openMinute, h.closeMinute <= h.openMinute ? h.closeMinute + 1440 : h.closeMinute]);
}

/** Start minutes of the slots that fit in a window. */
export function slotStarts([start, end]: [number, number], durationMin: number, bufferMin: number): number[] {
    if (durationMin <= 0) throw new Error("slotDurationMin must be positive");
    const out: number[] = [];
    for (let t = start; t + durationMin <= end; t += durationMin + Math.max(0, bufferMin)) out.push(t);
    return out;
}

/** End of the booking window: local midnight after the last bookable day (today + maxAdvanceDays - 1). */
export function windowEnd(now: Date, timeZone: string, maxAdvanceDays: number): Date {
    return zonedToUtc(addDays(localParts(now, timeZone).date, maxAdvanceDays), 0, timeZone);
}

export function generateSlots(input: SlotInputs): SlotSpec[] {
    const { timeZone: tz, now } = input;
    const today = localParts(now, tz).date;
    const end = windowEnd(now, tz, input.maxAdvanceDays);
    const facilities = input.facilities.filter((f) => f.isActive !== false);
    const out: SlotSpec[] = [];
    const seen = new Set<string>(); // a DST jump can map two wall times to one instant

    // Start a day early: yesterday's after-midnight window can still have future slots
    for (let i = -1; i < input.maxAdvanceDays; i++) {
        const date = addDays(today, i);
        const dow = dayOfWeek(date);
        for (const f of facilities) {
            for (const w of openWindows(input.hours, f.id, dow)) {
                for (const m of slotStarts(w, input.slotDurationMin, input.bufferMin)) {
                    const startsAt = zonedToUtc(date, m, tz);
                    if (startsAt <= now || startsAt >= end) continue;
                    const key = `${f.id}|${startsAt.getTime()}`;
                    if (seen.has(key)) continue;
                    seen.add(key);
                    const endsAt = new Date(startsAt.getTime() + input.slotDurationMin * 60_000);
                    // price by the weekday/minute the slot starts at, in local time
                    const local = localParts(startsAt, tz);
                    const blocked = input.blackouts.some(
                        (b) => (b.facilityId === null || b.facilityId === f.id) && b.startsAt < endsAt && b.endsAt > startsAt
                    );
                    out.push({
                        facilityId: f.id,
                        startsAt,
                        endsAt,
                        price: priceFor(input.rules, f.id, local.dayOfWeek, local.minute),
                        status: blocked ? "BLOCKED" : "AVAILABLE",
                    });
                }
            }
        }
    }
    return out;
}

/**
 * Slots picked for one booking must be back to back on one facility: each starts `bufferMin`
 * after the previous one ends. Returns an error message, or null when they are fine.
 */
export function checkConsecutive(slots: { facilityId: string; startsAt: Date; endsAt: Date }[], bufferMin: number): string | null {
    if (!slots.length) return "No slots selected";
    const sorted = [...slots].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
    for (let i = 1; i < sorted.length; i++) {
        if (sorted[i].facilityId !== sorted[0].facilityId) return "All slots must be on the same court / ground";
        const gap = (sorted[i].startsAt.getTime() - sorted[i - 1].endsAt.getTime()) / 60_000;
        if (gap !== bufferMin) return "Slots must be back to back";
    }
    return null;
}
