import { sessionConnectionRooms } from "@/lib/socket-rooms";
import makeWASocket, {
    fetchLatestBaileysVersion,
    fetchLatestWaWebVersion,
    makeCacheableSignalKeyStore,
    WASocket,
    ConnectionState
} from "@whiskeysockets/baileys";
import { prisma } from "@/lib/prisma";
import { usePrismaAuthState } from "./auth/usePrismaAuthState";
import { Server } from "socket.io";
import pino from "pino";
import { bindSessionStore } from "./store";
import { syncGroups } from "./store/groups";
import { bindContactSync } from "./store/contacts";
import { bindAutoReply } from "./store/autoreply";
import { bindPpGuard } from "./store/ppguard";
import { bindBusinessRouter } from "@/modules/business/router";
import { SESSION_MODE } from "@/lib/session-access";
import { antispam } from "./antispam";
import { logger } from "@/lib/logger";
import { isInteractiveContent, handleInteractiveMessageDispatch } from "./interactive";
import { classifyDisconnect } from "./reconnect";

/**
 * Resolve the WhatsApp Web client version dynamically.
 * `fetchLatestBaileysVersion` only tracks the Baileys repo and can trail the
 * live client version, which makes WhatsApp close the handshake with
 * 405/428 "Connection Failure" before any QR is emitted. Prefer the version
 * WhatsApp Web itself serves, and only fall back when that fetch fails.
 * Neither helper throws: they return `{ version, isLatest, error }`.
 * (Upstream v1.7.1-hotfix.1, mrifqidaffaaditya/WA-AKG@67acb95.)
 */
async function resolveWaWebVersion(): Promise<[number, number, number] | undefined> {
    let lastGood: [number, number, number] | undefined;
    for (const fetchVersion of [fetchLatestWaWebVersion, fetchLatestBaileysVersion]) {
        try {
            const { version, isLatest, error } = await fetchVersion();
            if (version) lastGood = version as [number, number, number];
            if (error) logger.warn("Instance", `WA version fetch failed: ${String(error)}`);
            if (isLatest) return version as [number, number, number];
        } catch (e) {
            logger.warn("Instance", "WA version fetch threw", e);
        }
    }
    return lastGood;
}

// Tests replace these with a fake WhatsApp socket (see whatsapp-instance-db.test.ts)
let socketFactory: typeof makeWASocket = makeWASocket;
let versionResolver: () => Promise<[number, number, number] | undefined> = resolveWaWebVersion;

/** Tests only: swap the socket factory and version lookup; call without arguments to restore. */
export function setSocketFactoryForTests(factory?: typeof makeWASocket, resolver?: () => Promise<[number, number, number] | undefined>) {
    socketFactory = factory ?? makeWASocket;
    versionResolver = resolver ?? resolveWaWebVersion;
}

export class WhatsAppInstance {
    socket: WASocket | null = null;
    qr: string | null = null;
    rq: string | null = null;
    status: string = "DISCONNECTED";
    sessionId: string;
    userId: string;
    io: Server;
    config: any = {};
    /** PERSONAL | BUSINESS. Business sessions never store raw WhatsApp data in wa_akg. */
    mode: string = SESSION_MODE.PERSONAL;
    startTime: Date | null = null;
    pairingCode: string | null = null;

    isStopped: boolean = false;
    private reconnectCount: number = 0;
    /*
     * One WhatsApp connection per session at any time. Every new socket gets a new generation; events
     * from an older socket (one we replaced or ended) are ignored. Two live sockets with the same login
     * make WhatsApp cut both again and again, and it ends up logging the device out.
     */
    private generation = 0;
    private initPromise: Promise<void> | null = null;
    private reconnectTimer: NodeJS.Timeout | null = null;
    /** Live creds of the current socket: creds.me is set once the device is linked. */
    private creds: { me?: { id?: string } } | null = null;
    /** Called when instance auto-stops or logs out — lets manager remove it from Map */
    onRemovedFromManager: (() => void) | null = null;

    constructor(sessionId: string, userId: string, io: Server) {
        this.sessionId = sessionId;
        this.userId = userId;
        this.io = io;
    }

    /**
     * Connect. Concurrent calls (a Start click while a retry is starting) share one attempt.
     * Any previous socket is ended first, and a pending scheduled retry is cancelled.
     */
    init(): Promise<void> {
        this.initPromise ??= this.connect().finally(() => {
            this.initPromise = null;
        });
        return this.initPromise;
    }

    private clearReconnectTimer() {
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
    }

    /** End the current socket; its late events are ignored because the generation moves on. */
    private dropSocket() {
        this.generation++;
        const old = this.socket;
        this.socket = null;
        if (old) {
            try {
                old.end(undefined);
            } catch { /* already closed */ }
        }
    }

    private scheduleReconnect(delayMs: number) {
        this.clearReconnectTimer();
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            if (this.isStopped) return;
            this.init().catch((e) => {
                // e.g. database briefly unreachable: count it as a failed attempt and keep going
                logger.error("Instance", `Reconnect of ${this.sessionId} failed to start: ${e instanceof Error ? e.message : e}`);
                this.reconnectCount++;
                const next = classifyDisconnect(undefined, !!this.creds?.me?.id, this.reconnectCount);
                if (next.action === "retry") this.scheduleReconnect(next.delayMs);
            });
        }, delayMs);
    }

    private async connect() {
        this.clearReconnectTimer();
        this.dropSocket();
        const gen = this.generation;
        const current = () => gen === this.generation;

        const sessionData = await prisma.session.findUnique({
            where: { sessionId: this.sessionId },
            include: { botConfig: true }
        });
        if (!sessionData) {
            logger.warn("Instance", `Session ${this.sessionId} not found in DB, aborting init`);
            return;
        }
        this.config = sessionData?.config || {};
        this.mode = sessionData.mode || SESSION_MODE.PERSONAL;
        const isBusiness = this.mode === SESSION_MODE.BUSINESS;
        const botConfig = (sessionData as any)?.botConfig;

        const { state, saveCreds } = await usePrismaAuthState(this.sessionId);
        const version = await versionResolver();
        // Stopped, or replaced by a newer attempt, while we were loading
        if (!current() || this.isStopped) return;
        this.creds = state.creds as { me?: { id?: string } };

        this.socket = socketFactory({
            ...(version ? { version } : {}),
            logger: pino({ level: process.env.BAILEYS_LOG_LEVEL || "error" }) as any,
            printQRInTerminal: false,
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(state.keys, pino({ level: process.env.BAILEYS_LOG_LEVEL || "error" }) as any),
            },
            browser: ["Ubuntu", "Chrome", "20.0.04"],
            markOnlineOnConnect: botConfig?.alwaysOnline ?? true,
            // Business sessions belong to clients: never pull their chat history.
            syncFullHistory: !isBusiness,
            ...(isBusiness ? { shouldSyncHistoryMessage: () => false } : {}),
        });

        // Attach Lekzo Baileys compatible helper methods
        const currentSocket = this.socket as any;
        currentSocket.newsletterId = async (url: string) => {
            const cleanUrl = url.trim();
            const inviteCode = cleanUrl.includes("/") ? cleanUrl.split("/").filter(Boolean).pop()! : cleanUrl;
            const meta = await currentSocket.newsletterMetadata("invite", inviteCode);
            return meta?.id || null;
        };
        currentSocket.checkWhatsApp = async (target: string) => {
            return await currentSocket.onWhatsApp(target);
        };

        // Apply Anti-Spam & Interactive Message Wrapper to sendMessage
        const originalSendMessage = this.socket.sendMessage.bind(this.socket);
        const sessionId = this.sessionId;
        const sock = this.socket;
        this.socket.sendMessage = async function (jid: string, content: any, options?: any) {
            await antispam.enqueue(sessionId, jid, content);
            if (isInteractiveContent(content)) {
                const interactiveMsg = await handleInteractiveMessageDispatch(sock, jid, content, options);
                if (interactiveMsg) {
                    return interactiveMsg;
                }
            }
            return originalSendMessage(jid, content, options);
        } as any;

        if (isBusiness) {
            // No generic store/contact sync/webhooks/bot commands: tenant data stays in the tenant DB
            bindBusinessRouter(this.socket, this.sessionId);
        } else {
            // Bind Store for DB Sync
            bindSessionStore(this.socket, this.sessionId, this.io);

            // Bind Contact Sync
            bindContactSync(this.socket, this.sessionId);
        }

        this.socket.ev.on("creds.update", () => {
            if (current()) void saveCreds();
        });

        this.socket.ev.on("connection.update", async (update) => {
            if (!current()) return; // a socket we already replaced
            await this.handleConnectionUpdate(update);
        });
    }

    async handleConnectionUpdate(update: Partial<ConnectionState>) {
        const { connection, lastDisconnect, qr } = update;

        try {
            if (qr) {
                if (this.isStopped) return;
                // Reset reconnect count on new QR (user is re-scanning)
                this.reconnectCount = 0;
                this.qr = qr;
                this.status = "SCAN_QR";

                this.io?.to(sessionConnectionRooms(this.sessionId)).emit("connection.update", { status: this.status, qr });

                await prisma.session.update({
                    where: { sessionId: this.sessionId },
                    data: { qr, status: "SCAN_QR" }
                });
            }

            if (connection === "close") {
                const err = lastDisconnect?.error as { output?: { statusCode?: number }; message?: string } | undefined;
                const code = err?.output?.statusCode;

                if (this.isStopped) {
                    // Explicitly stopped: preserve creds for restart
                    this.clearReconnectTimer();
                    this.status = "STOPPED";
                    this.socket = null;
                    this.reconnectCount = 0;
                    this.io?.to(sessionConnectionRooms(this.sessionId)).emit("connection.update", { status: "STOPPED", qr: null });

                    await prisma.session.update({
                        where: { sessionId: this.sessionId },
                        data: { status: "STOPPED", qr: null }
                    }).catch(() => {});
                    logger.warn("Instance", `Session ${this.sessionId} stopped. Credentials preserved.`);

                    // Remove from memory manager
                    const { waManager } = require("./manager");
                    waManager.removeInstance(this.sessionId);
                    return;
                }

                const decision = classifyDisconnect(code, !!this.creds?.me?.id, this.reconnectCount + 1, err?.message);

                if (decision.action === "logged_out") {
                    // Logged out: stop permanently, remove from memory
                    this.clearReconnectTimer();
                    this.dropSocket();
                    this.status = "LOGGED_OUT";
                    this.config = {};
                    this.io?.to(sessionConnectionRooms(this.sessionId)).emit("connection.update", { status: "LOGGED_OUT", qr: null });

                    logger.info("Instance", `Session ${this.sessionId} logged out (${decision.reason}). Deleting credentials...`);
                    try {
                        await prisma.$transaction([
                            prisma.session.update({
                                where: { sessionId: this.sessionId },
                                data: { status: "LOGGED_OUT", qr: null }
                            }),
                            prisma.authState.deleteMany({
                                where: { sessionId: this.sessionId }
                            })
                        ]);
                    } catch (e) { /* ignore */ }
                    logger.success("Instance", `Session ${this.sessionId} credentials deleted.`);

                    // Remove from memory manager
                    this.onRemovedFromManager?.();
                    return;
                }

                if (decision.action === "stop") {
                    // Retrying can't help (or would fight another connection): keep creds, wait for a manual Start
                    this.clearReconnectTimer();
                    this.dropSocket();
                    this.status = "STOPPED";
                    this.reconnectCount = 0;
                    this.isStopped = true;
                    this.io?.to(sessionConnectionRooms(this.sessionId)).emit("connection.update", { status: "STOPPED", qr: null });
                    await prisma.session.update({
                        where: { sessionId: this.sessionId },
                        data: { status: "STOPPED", qr: null }
                    }).catch(() => {});
                    logger.error("Instance", `Session ${this.sessionId} stopped: ${decision.reason}`);
                    this.onRemovedFromManager?.();
                    return;
                }

                if (decision.action === "restart_now") {
                    logger.info("Instance", `Session ${this.sessionId}: ${decision.reason}, reconnecting now`);
                    this.scheduleReconnect(500);
                    return;
                }

                // Network-type drop: keep trying with growing gaps. Schedule before any await, so a Start
                // click that arrives meanwhile cancels this retry instead of racing it.
                this.reconnectCount++;
                this.socket = null;
                this.status = "DISCONNECTED";
                this.scheduleReconnect(decision.delayMs);
                logger.warn("Instance",
                    `Session ${this.sessionId} disconnected (${decision.reason}). Reconnect attempt ${this.reconnectCount} in ${Math.round(decision.delayMs / 1000)}s`
                );
                this.io?.to(sessionConnectionRooms(this.sessionId)).emit("connection.update", { status: "DISCONNECTED", qr: null });
                await prisma.session.update({
                    where: { sessionId: this.sessionId },
                    data: { status: "DISCONNECTED", qr: null }
                }).catch(() => {});
            }

            if (connection === "open") {
                // Connected — reset reconnect count
                this.reconnectCount = 0;
                this.isStopped = false;
                this.status = "CONNECTED";
                this.qr = null;
                this.startTime = new Date();

                this.io?.to(sessionConnectionRooms(this.sessionId)).emit("connection.update", { status: "CONNECTED", qr: null });

                if (this.mode !== SESSION_MODE.BUSINESS) {
                    try {
                        await syncGroups(this.socket as WASocket, this.sessionId);
                    } catch (e) {
                        logger.error("Instance", "Group sync failed:", e);
                    }

                    bindAutoReply(this.socket as WASocket, this.sessionId);
                    bindPpGuard(this.socket as WASocket, this.sessionId);
                }

                await prisma.session.update({
                    where: { sessionId: this.sessionId },
                    data: { status: "CONNECTED", qr: null }
                });

                logger.success("Instance", `Session ${this.sessionId} connected and synced successfully`);
            }
        } catch (error: any) {
            if (error.code === 'P2025') {
                logger.warn("Instance", `Session ${this.sessionId} record not found during update. Stopping.`);
                this.socket?.end(undefined);
                this.socket = null;
            } else {
                logger.error("Instance", "Error in handleConnectionUpdate:", error);
            }
        }
    }

    async requestPairingCode(phoneNumber: string) {
        if (!this.socket) {
            throw new Error("Socket not initialized");
        }

        try {
            const cleanNumber = phoneNumber.replace(/[^0-9]/g, '');
            if (!cleanNumber) throw new Error("Invalid phone number");

            const code = await this.socket.requestPairingCode(cleanNumber);
            this.pairingCode = code;
            this.status = "SCAN_QR";

            this.io?.to(sessionConnectionRooms(this.sessionId)).emit("connection.update", {
                status: this.status,
                qr: this.qr,
                pairingCode: code
            });

            return code;
        } catch (error) {
            logger.error("Instance", "Pairing code error:", error);
            throw error;
        }
    }

    /** Clean shutdown without triggering reconnect */
    async shutdown() {
        this.isStopped = true;
        this.clearReconnectTimer();
        this.dropSocket();
        this.reconnectCount = 0;
    }
}
