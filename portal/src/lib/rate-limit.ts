/** Small in-memory fixed-window limiter (one portal process). Returns false when the limit is reached. */
const g = globalThis as unknown as { __portalLimits?: Map<string, { count: number; resetAt: number }> };

export function allow(key: string, limit: number, windowMs: number, now = Date.now()): boolean {
    g.__portalLimits ??= new Map();
    const m = g.__portalLimits;
    if (m.size > 10_000) for (const [k, v] of m) if (v.resetAt <= now) m.delete(k);
    const hit = m.get(key);
    if (!hit || hit.resetAt <= now) {
        m.set(key, { count: 1, resetAt: now + windowMs });
        return true;
    }
    hit.count++;
    return hit.count <= limit;
}

export function resetLimits() {
    g.__portalLimits?.clear();
}
