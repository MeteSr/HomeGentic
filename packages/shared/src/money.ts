/**
 * Limits on amounts of money (ICPSwap audit 2026-12-11, F1/F3). The quote and
 * fee canisters enforce the same maximum (backend/shared/Money.mo).
 */

/** The largest bid: $1,000,000 in cents. Anything above it is a typo. */
export const MAX_BID_CENTS = 100_000_000;

/** A bid is a whole number of cents from 1 to MAX_BID_CENTS. */
export function validBidCents(cents: number): boolean {
  return Number.isInteger(cents) && cents >= 1 && cents <= MAX_BID_CENTS;
}

/**
 * The largest referral fee charged to a saved card without a person looking:
 * $1,500 (3% of a $50,000 bid). A larger one is invoiced instead (F1).
 */
export const AUTO_CHARGE_MAX_CENTS = 150_000;

/** Stripe's smallest USD charge: 50¢ (backend/shared/Money.mo). */
export const STRIPE_MIN_CHARGE_CENTS = 50;
