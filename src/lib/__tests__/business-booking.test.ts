import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { addDays, dayOfWeek, isLocalDate, localParts, zonedToUtc } from "../../modules/business/booking/time";
import { matchRule, priceFor, type PriceRule } from "../../modules/business/booking/pricing";
import { checkConsecutive, generateSlots, openWindows, slotStarts, windowEnd, type HoursRow } from "../../modules/business/booking/slots";
import { STEP_LABELS } from "../../modules/business/steps";

const KHI = "Asia/Karachi"; // UTC+5, no DST
const iso = (d: Date) => d.toISOString();

// Rules as seeded by the wizard: off-peak all day, peak 17:00–01:00, weekend all day
const seeded: PriceRule[] = [
    { name: "Off-peak", facilityId: null, dayOfWeek: null, startMinute: 0, endMinute: 1440, pricePerSlot: 3000, priority: 0 },
    { name: "Peak", facilityId: null, dayOfWeek: null, startMinute: 17 * 60, endMinute: 60, pricePerSlot: 5000, priority: 10 },
    { name: "Weekend", facilityId: null, dayOfWeek: 0, startMinute: 0, endMinute: 1440, pricePerSlot: 5500, priority: 20 },
    { name: "Weekend", facilityId: null, dayOfWeek: 6, startMinute: 0, endMinute: 1440, pricePerSlot: 5500, priority: 20 },
];

describe("booking time helpers", () => {
    it("converts wall-clock time in a zone to UTC and back", () => {
        assert.equal(iso(zonedToUtc("2026-12-05", 8 * 60, KHI)), "2026-12-05T03:00:00.000Z");
        assert.equal(iso(zonedToUtc("2026-12-05", 1440 + 60, KHI)), "2026-12-05T20:00:00.000Z");
        assert.deepEqual(localParts(new Date("2026-12-05T03:00:00Z"), KHI), { date: "2026-12-05", dayOfWeek: 6, minute: 480 });
        assert.deepEqual(localParts(new Date("2026-12-05T20:30:00Z"), KHI), { date: "2026-12-06", dayOfWeek: 0, minute: 90 });
    });

    it("handles DST zones", () => {
        // London: clocks go forward 2026-03-29 01:00 → 02:00, back 2026-10-25 02:00 → 01:00
        assert.equal(iso(zonedToUtc("2026-03-29", 0, "Europe/London")), "2026-03-29T00:00:00.000Z");
        assert.equal(iso(zonedToUtc("2026-03-29", 3 * 60, "Europe/London")), "2026-03-29T02:00:00.000Z");
        assert.equal(iso(zonedToUtc("2026-07-01", 12 * 60, "Europe/London")), "2026-07-01T11:00:00.000Z");
        assert.equal(iso(zonedToUtc("2026-12-01", 12 * 60, "Europe/London")), "2026-12-01T12:00:00.000Z");
    });

    it("does date arithmetic on local dates", () => {
        assert.equal(addDays("2026-12-31", 1), "2027-01-01");
        assert.equal(addDays("2028-03-01", -1), "2028-02-29");
        assert.equal(dayOfWeek("2026-12-05"), 6);
        assert.ok(isLocalDate("2026-02-28"));
        assert.ok(!isLocalDate("2026-02-30"));
        assert.ok(!isLocalDate("05-12-2026"));
    });
});

describe("pricing rules", () => {
    const FRI = 5, SAT = 6, SUN = 0, MON = 1;

    it("prices off-peak, peak and weekend like the wizard seeds them", () => {
        assert.equal(priceFor(seeded, "f1", MON, 10 * 60), 3000);
        assert.equal(priceFor(seeded, "f1", MON, 17 * 60), 5000);
        assert.equal(priceFor(seeded, "f1", MON, 23 * 60 + 30), 5000);
        assert.equal(priceFor(seeded, "f1", MON, 30), 5000, "peak runs past midnight");
        assert.equal(priceFor(seeded, "f1", MON, 60), 3000, "end minute is exclusive");
        assert.equal(priceFor(seeded, "f1", SAT, 10 * 60), 5500);
        assert.equal(priceFor(seeded, "f1", SUN, 30), 5500);
    });

    it("assigns the after-midnight part of a day-specific rule to the day it started", () => {
        const fridayNight: PriceRule[] = [
            { name: "Base", facilityId: null, dayOfWeek: null, startMinute: 0, endMinute: 1440, pricePerSlot: 100, priority: 0 },
            { name: "Fri night", facilityId: null, dayOfWeek: FRI, startMinute: 20 * 60, endMinute: 2 * 60, pricePerSlot: 200, priority: 5 },
        ];
        assert.equal(priceFor(fridayNight, "f", FRI, 21 * 60), 200);
        assert.equal(priceFor(fridayNight, "f", SAT, 60), 200);
        assert.equal(priceFor(fridayNight, "f", FRI, 60), 100);
        assert.equal(priceFor(fridayNight, "f", SAT, 21 * 60), 100);
    });

    it("prefers higher priority, then facility-specific rules; skips inactive ones", () => {
        const rules: PriceRule[] = [
            { name: "All", facilityId: null, dayOfWeek: null, startMinute: 0, endMinute: 1440, pricePerSlot: 100, priority: 0 },
            { name: "Court A", facilityId: "a", dayOfWeek: null, startMinute: 0, endMinute: 1440, pricePerSlot: 150, priority: 0 },
            { name: "Promo", facilityId: null, dayOfWeek: null, startMinute: 0, endMinute: 1440, pricePerSlot: 50, priority: 9, isActive: false },
        ];
        assert.equal(matchRule(rules, "a", MON, 600)?.name, "Court A");
        assert.equal(matchRule(rules, "b", MON, 600)?.name, "All");
        assert.equal(priceFor([], "a", MON, 600), 0);
    });
});

describe("slot generation", () => {
    const daily = (open: string, close: string, facilityId: string | null = null): HoursRow[] =>
        [0, 1, 2, 3, 4, 5, 6].map((d) => ({
            facilityId,
            dayOfWeek: d,
            openMinute: Number(open.slice(0, 2)) * 60 + Number(open.slice(3)),
            closeMinute: Number(close.slice(0, 2)) * 60 + Number(close.slice(3)),
            isClosed: false,
        }));

    it("works out opening windows", () => {
        assert.deepEqual(openWindows([], "f", 1), [[0, 1440]], "no hours = 24/7");
        assert.deepEqual(openWindows(daily("08:00", "23:00"), "f", 1), [[480, 1380]]);
        assert.deepEqual(openWindows(daily("08:00", "02:00"), "f", 1), [[480, 1560]], "closes after midnight");
        const withOverride = [...daily("08:00", "23:00"), { facilityId: "f", dayOfWeek: 1, openMinute: 600, closeMinute: 1200, isClosed: false }];
        assert.deepEqual(openWindows(withOverride, "f", 1), [[600, 1200]]);
        assert.deepEqual(openWindows(withOverride, "g", 1), [[480, 1380]]);
        const closedSunday = daily("08:00", "23:00").map((h) => (h.dayOfWeek === 0 ? { ...h, isClosed: true } : h));
        assert.deepEqual(openWindows(closedSunday, "f", 0), []);
        assert.deepEqual(openWindows(daily("08:00", "23:00").filter((h) => h.dayOfWeek !== 2), "f", 2), [], "day without rows is closed");
    });

    it("cuts windows into slots with buffers", () => {
        assert.deepEqual(slotStarts([480, 720], 60, 15), [480, 555, 630]);
        assert.deepEqual(slotStarts([480, 600], 60, 0), [480, 540]);
        assert.deepEqual(slotStarts([480, 530], 60, 0), []);
    });

    const base = {
        timeZone: KHI,
        facilities: [{ id: "f1" }, { id: "f2" }, { id: "off", isActive: false }],
        hours: [] as HoursRow[],
        rules: seeded,
        blackouts: [],
        slotDurationMin: 60,
        bufferMin: 0,
        maxAdvanceDays: 2,
        now: zonedToUtc("2026-12-07", -1, KHI), // Sun 2026-12-06 23:59 local
    };

    it("generates 24/7 slots for the booking window, priced in local time", () => {
        const slots = generateSlots(base);
        // Sunday 23:00 has started already → none left on day 1; Monday has 24 per facility
        assert.equal(iso(windowEnd(base.now, KHI, 2)), iso(zonedToUtc("2026-12-08", 0, KHI)));
        assert.equal(slots.length, 2 * 24, "only active facilities, only the window");
        const f1 = slots.filter((s) => s.facilityId === "f1");
        assert.equal(iso(f1[0].startsAt), iso(zonedToUtc("2026-12-07", 0, KHI)));
        assert.equal(f1[0].price, 5000, "Monday 00:00 is the tail of the 17:00–01:00 peak, not the Sunday rule");
    });

    it("rejects past slots and blocks slots in a blackout", () => {
        const now = zonedToUtc("2026-12-07", 10 * 60 + 30, KHI); // Monday 10:30
        const slots = generateSlots({
            ...base,
            maxAdvanceDays: 1,
            now,
            blackouts: [{ facilityId: "f2", startsAt: zonedToUtc("2026-12-07", 12 * 60, KHI), endsAt: zonedToUtc("2026-12-07", 14 * 60, KHI) }],
        });
        assert.equal(slots.filter((s) => s.facilityId === "f1").length, 13, "11:00 … 23:00");
        const blocked = slots.filter((s) => s.status === "BLOCKED");
        assert.deepEqual(blocked.map((s) => [s.facilityId, localParts(s.startsAt, KHI).minute]), [["f2", 720], ["f2", 780]]);
        const prices = slots.filter((s) => s.facilityId === "f1").map((s) => s.price);
        assert.deepEqual(prices.slice(0, 6), [3000, 3000, 3000, 3000, 3000, 3000]);
        assert.ok(prices.slice(6).every((p) => p === 5000), "17:00 onwards is peak");
    });

    it("keeps yesterday's after-midnight slots and respects closing time", () => {
        const now = zonedToUtc("2026-12-08", 30, KHI); // Tuesday 00:30
        const slots = generateSlots({ ...base, facilities: [{ id: "f1" }], hours: daily("08:00", "02:00"), maxAdvanceDays: 1, now });
        const minutes = slots.map((s) => localParts(s.startsAt, KHI).minute);
        assert.deepEqual(minutes.slice(0, 1), [60], "Monday's 01:00 slot (closes 02:00)");
        assert.equal(minutes[1], 480, "then Tuesday opens at 08:00");
        assert.equal(slots.length, 1 + 16, "01:00, then 08:00 … 23:00 (Tuesday's 00:00/01:00 slots are past the window end)");
    });

    it("never produces two slots at the same instant across a DST change", () => {
        const slots = generateSlots({
            ...base,
            timeZone: "Europe/London",
            facilities: [{ id: "f1" }],
            rules: [],
            maxAdvanceDays: 2,
            now: new Date("2026-03-28T23:30:00Z"), // Sat 23:30 GMT; Sunday is the 23-hour day
        });
        const times = slots.map((s) => s.startsAt.getTime());
        assert.equal(new Set(times).size, times.length);
        assert.equal(slots.length, 23, "the day has 23 hours");
    });
});

describe("booking rules", () => {
    const at = (h: number, facilityId = "f") => ({
        facilityId,
        startsAt: new Date(Date.UTC(2026, 11, 7, h)),
        endsAt: new Date(Date.UTC(2026, 11, 7, h + 1)),
    });

    it("accepts back-to-back slots on one facility only", () => {
        assert.equal(checkConsecutive([at(10), at(11), at(12)], 0), null);
        assert.equal(checkConsecutive([at(12), at(10), at(11)], 0), null, "order doesn't matter");
        assert.match(checkConsecutive([at(10), at(12)], 0) ?? "", /back to back/);
        assert.match(checkConsecutive([at(10), at(11, "g")], 0) ?? "", /same court/);
        assert.match(checkConsecutive([], 0) ?? "", /No slots/);
        const buffered = [at(10), { facilityId: "f", startsAt: new Date(Date.UTC(2026, 11, 7, 11, 15)), endsAt: new Date(Date.UTC(2026, 11, 7, 12, 15)) }];
        assert.equal(checkConsecutive(buffered, 15), null);
    });

    it("labels the new provisioning step", () => {
        assert.ok(STEP_LABELS.generate_slots);
    });
});
