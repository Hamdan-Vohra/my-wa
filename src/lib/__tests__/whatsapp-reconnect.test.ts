import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { classifyDisconnect, describeDisconnect, reconnectDelay, UNLINKED_MAX_ATTEMPTS } from "../../modules/whatsapp/reconnect";

describe("WhatsApp reconnect rules", () => {
    it("backs off 5 s, 10 s, 30 s, 1 min, 2 min, then every 5 min", () => {
        assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 50].map(reconnectDelay), [5_000, 10_000, 30_000, 60_000, 120_000, 300_000, 300_000, 300_000]);
    });

    it("keeps retrying a linked session after network drops, however many", () => {
        for (const code of [428, 408, 500, 503, 405, 411, undefined]) {
            const d = classifyDisconnect(code, true, 40);
            assert.equal(d.action, "retry", `code ${code}`);
        }
    });

    it("stops only where retrying can't help or would fight another connection", () => {
        assert.equal(classifyDisconnect(401, true, 1).action, "logged_out");
        assert.equal(classifyDisconnect(403, true, 1).action, "stop");
        const replaced = classifyDisconnect(440, true, 1);
        assert.equal(replaced.action, "stop");
        assert.match(replaced.reason, /connected somewhere else/);
        assert.equal(classifyDisconnect(515, true, 1).action, "restart_now");
        assert.equal(classifyDisconnect(515, false, 1).action, "restart_now", "normal right after a QR scan");
    });

    it("gives an unlinked session (waiting for a QR scan) a few tries, and stops when the QR expires", () => {
        assert.equal(classifyDisconnect(408, false, 1).action, "stop");
        assert.equal(classifyDisconnect(405, false, UNLINKED_MAX_ATTEMPTS).action, "retry");
        assert.equal(classifyDisconnect(405, false, UNLINKED_MAX_ATTEMPTS + 1).action, "stop");
    });

    it("names the reason in logs", () => {
        assert.equal(describeDisconnect(428, "Connection Closed"), "428 connection closed");
        assert.equal(describeDisconnect(405, "Connection Failure"), "405 client version rejected: Connection Failure");
        assert.equal(describeDisconnect(undefined), "no code");
    });
});
