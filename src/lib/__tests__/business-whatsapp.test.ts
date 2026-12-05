import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { WAMessage } from "@whiskeysockets/baileys";
import {
    findBookingCode,
    formatDate,
    formatMoney,
    formatRange,
    normalizeCommand,
    parseDateInput,
    parseSelection,
    renderTemplate,
    samePhone,
} from "../../modules/business/whatsapp/format";
import { parseIncoming } from "../../modules/business/whatsapp/message";
import { parseStaffCommand } from "../../modules/business/whatsapp/staff";

const msg = (remoteJid: string, message: object, extra: Record<string, unknown> = {}) =>
    ({ key: { remoteJid, id: "ABC", fromMe: false, ...extra }, message, pushName: "Ali" }) as unknown as WAMessage;

describe("WhatsApp text helpers", () => {
    it("renders templates", () => {
        assert.equal(renderTemplate("Hi {customer}, welcome to {business}!", { business: "Arena", customer: "Ali" }), "Hi Ali, welcome to Arena!");
        assert.equal(renderTemplate("Total {amount}\n\n{paymentInstructions}\n\n\nBye", { amount: 5 }), "Total 5\n\nBye");
        assert.equal(renderTemplate("{unknown}x", {}), "x");
    });

    it("normalises commands", () => {
        assert.equal(normalizeCommand("  Book!! "), "book");
        assert.equal(normalizeCommand("My   Bookings"), "my bookings");
        assert.equal(normalizeCommand("1."), "1");
        assert.equal(normalizeCommand("*cancel BK-7F3KQ*"), "cancel bk-7f3kq");
    });

    it("formats money, dates and times in the business time zone", () => {
        assert.equal(formatMoney(5000, "PKR"), "PKR 5,000");
        assert.equal(formatMoney("2500.5", "PKR"), "PKR 2,500.50");
        const at = new Date("2026-12-05T12:00:00Z");
        assert.equal(formatDate(at, "Asia/Karachi"), "Sat 5 Dec");
        assert.equal(formatRange(at, new Date("2026-12-05T14:00:00Z"), "Asia/Karachi"), "17:00–19:00");
        assert.equal(formatDate(new Date("2026-12-05T20:00:00Z"), "Asia/Karachi"), "Sun 6 Dec", "after local midnight");
    });

    it("reads dates customers type", () => {
        const today = "2026-12-05";
        assert.equal(parseDateInput("today", today), today);
        assert.equal(parseDateInput("Tomorrow", today), "2026-12-06");
        assert.equal(parseDateInput("12/12", today), "2026-12-12");
        assert.equal(parseDateInput("7-1", today), "2027-01-07", "past day/month means next year");
        assert.equal(parseDateInput("5.12", today), "2026-12-05");
        assert.equal(parseDateInput("12/12/26", today), "2026-12-12");
        assert.equal(parseDateInput("2026-12-20", today), "2026-12-20");
        assert.equal(parseDateInput("31/02", today), null);
        assert.equal(parseDateInput("next friday", today), null);
    });

    it("reads menu selections", () => {
        assert.deepEqual(parseSelection("3", 10), [3]);
        assert.deepEqual(parseSelection("3-5", 10), [3, 4, 5]);
        assert.deepEqual(parseSelection("3 to 4", 10), [3, 4]);
        assert.deepEqual(parseSelection("4,3", 10), [3, 4]);
        assert.deepEqual(parseSelection("2 3", 10), [2, 3]);
        assert.equal(parseSelection("11", 10), null);
        assert.equal(parseSelection("0", 10), null);
        assert.equal(parseSelection("5-3", 10), null);
        assert.equal(parseSelection("book", 10), null);
    });

    it("finds booking codes and compares phone numbers", () => {
        assert.equal(findBookingCode("cancel bk-7f3kq"), "BK-7F3KQ");
        assert.equal(findBookingCode("OK BK 7F3KQ"), "BK-7F3KQ");
        assert.equal(findBookingCode("ok"), null);
        assert.ok(samePhone("+92 300-1234567", "923001234567@s.whatsapp.net"));
        assert.ok(samePhone("03001234567", "923001234567"));
        assert.ok(!samePhone("923001234567", "923001234568"));
        assert.ok(!samePhone("", "923001234567"));
    });
});

describe("incoming message parsing", () => {
    it("reads text, captions, button and list replies", () => {
        assert.deepEqual(
            { ...parseIncoming(msg("923001234567@s.whatsapp.net", { conversation: " hi " })), media: null },
            { id: "ABC", jid: "923001234567@s.whatsapp.net", phone: "923001234567", pushName: "Ali", fromMe: false, type: "TEXT", text: "hi", media: null }
        );
        const img = parseIncoming(msg("923001234567@s.whatsapp.net", { imageMessage: { caption: "paid", mimetype: "image/png", fileLength: 1234 } }));
        assert.equal(img?.type, "IMAGE");
        assert.equal(img?.text, "paid");
        assert.deepEqual(img?.media, { kind: "image", mimetype: "image/png", size: 1234 });
        assert.equal(parseIncoming(msg("923001234567@s.whatsapp.net", { listResponseMessage: { singleSelectReply: { selectedRowId: "2" } } }))?.text, "2");
        assert.equal(parseIncoming(msg("923001234567@s.whatsapp.net", { buttonsResponseMessage: { selectedButtonId: "1" } }))?.type, "BUTTON_REPLY");
    });

    it("prefers the phone JID for @lid chats and ignores groups and protocol messages", () => {
        const lid = parseIncoming(msg("12345@lid", { conversation: "hi" }, { remoteJidAlt: "923001234567@s.whatsapp.net" }));
        assert.equal(lid?.jid, "923001234567@s.whatsapp.net");
        assert.equal(lid?.phone, "923001234567");
        const lidOnly = parseIncoming(msg("12345@lid", { conversation: "hi" }));
        assert.equal(lidOnly?.jid, "12345@lid");
        assert.equal(lidOnly?.phone, null);
        assert.equal(parseIncoming(msg("1203@g.us", { conversation: "hi" })), null);
        assert.equal(parseIncoming(msg("status@broadcast", { conversation: "hi" })), null);
        assert.equal(parseIncoming(msg("923001234567@s.whatsapp.net", { reactionMessage: { text: "👍" } })), null);
        assert.equal(parseIncoming(msg("923001234567@s.whatsapp.net", { protocolMessage: { type: 0 } })), null);
    });
});

describe("staff commands", () => {
    it("parses OK / NO / TODAY", () => {
        assert.deepEqual(parseStaffCommand("OK BK-7F3KQ"), { kind: "ok", code: "BK-7F3KQ" });
        assert.deepEqual(parseStaffCommand("approve bk 7f3kq"), { kind: "ok", code: "BK-7F3KQ" });
        assert.deepEqual(parseStaffCommand("NO BK-7F3KQ amount is wrong"), { kind: "no", code: "BK-7F3KQ", reason: "amount is wrong" });
        assert.deepEqual(parseStaffCommand("no bk-7f3kq"), { kind: "no", code: "BK-7F3KQ", reason: undefined });
        assert.deepEqual(parseStaffCommand("today"), { kind: "today" });
        assert.equal(parseStaffCommand("ok"), null);
        assert.equal(parseStaffCommand("book"), null);
    });
});
