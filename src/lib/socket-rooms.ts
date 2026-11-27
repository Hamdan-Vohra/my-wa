/**
 * Socket.io rooms per WhatsApp session:
 * - `<sessionId>`         full room: messages, chats, broadcast progress (raw data readers only)
 * - `<sessionId>:status`  connection/QR updates only (anyone who can manage the session)
 */
export const sessionStatusRoom = (sessionId: string) => `${sessionId}:status`;

/** Rooms that should receive connection.update events. */
export const sessionConnectionRooms = (sessionId: string) => [sessionId, sessionStatusRoom(sessionId)];
