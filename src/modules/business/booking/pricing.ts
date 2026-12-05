/**
 * Slot pricing. A rule covers [startMinute, endMinute) of a day, in local time; endMinute <= startMinute
 * means it runs past midnight (peak 17:00–01:00), and the part after midnight still belongs to the day
 * it started on (a Saturday-only rule from 20:00–02:00 covers Sunday 00:00–02:00).
 *
 * When several rules match: higher priority wins, then a facility-specific rule beats a business-wide one.
 */

export interface PriceRule {
    id?: string;
    name: string;
    facilityId: string | null;
    dayOfWeek: number | null;
    startMinute: number;
    endMinute: number;
    pricePerSlot: number;
    priority: number;
    isActive?: boolean;
}

function covers(rule: PriceRule, dow: number, minute: number): boolean {
    const dayOk = (d: number) => rule.dayOfWeek === null || rule.dayOfWeek === d;
    const { startMinute: s, endMinute: e } = rule;
    if (s < e) return dayOk(dow) && minute >= s && minute < e;
    // wraps past midnight (s === e means the whole day, starting at s)
    return (minute >= s && dayOk(dow)) || (minute < e && dayOk((dow + 6) % 7));
}

/** The rule that prices a slot starting at `minute` on weekday `dow`, or null if none matches. */
export function matchRule<R extends PriceRule>(rules: R[], facilityId: string, dow: number, minute: number): R | null {
    let best: R | null = null;
    for (const r of rules) {
        if (r.isActive === false) continue;
        if (r.facilityId !== null && r.facilityId !== facilityId) continue;
        if (!covers(r, dow, minute)) continue;
        if (
            !best ||
            r.priority > best.priority ||
            (r.priority === best.priority && r.facilityId !== null && best.facilityId === null)
        ) {
            best = r;
        }
    }
    return best;
}

/** Price of a slot; 0 when no rule matches. */
export function priceFor(rules: PriceRule[], facilityId: string, dow: number, minute: number): number {
    return matchRule(rules, facilityId, dow, minute)?.pricePerSlot ?? 0;
}
