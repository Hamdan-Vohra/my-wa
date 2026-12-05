/**
 * Default WhatsApp message templates for a sports booking business.
 * Placeholders are replaced at send time (phase 5): {business} {customer} {code} {facility}
 * {date} {time} {amount} {currency} {holdMin} {paymentInstructions}
 */
export const DEFAULT_TEMPLATES: Record<string, string> = {
    WELCOME: "Welcome to {business}! Reply *book* to reserve a slot or *my bookings* to see your reservations.",
    SLOT_HELD:
        "{facility} · {date} {time} is held for you for {holdMin} minutes.\nTotal: {currency} {amount}\n\n{paymentInstructions}\n\nSend the payment screenshot here to confirm.",
    PAYMENT_RECEIVED: "Thanks! We received your payment proof for booking *{code}*. We'll confirm shortly.",
    BOOKING_CONFIRMED: "✅ Booking *{code}* confirmed: {facility}, {date} {time}. See you there!",
    PAYMENT_REJECTED: "We couldn't verify the payment for booking *{code}*. Please contact us or send a new proof.",
    HOLD_EXPIRED: "Your hold on {facility} · {date} {time} expired because no payment was received. Reply *book* to try again.",
    REMINDER: "⏰ Reminder: {facility} at {time} today (booking *{code}*).",
    BOOKING_CANCELLED: "Booking *{code}* has been cancelled.",
    HUMAN_HANDOFF: "Connecting you to our team. Someone will reply here shortly.",
};
