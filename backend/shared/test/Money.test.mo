// Unit tests for shared/Money.mo (ICPSwap audit 2026-12-11, F1 and F5).
// Run with scripts/ci/test-motoko-units.sh.
import Money "../Money";

// F1: a bid is 1¢ to $1,000,000.
assert Money.MAX_BID_CENTS == 100_000_000;
assert not Money.validBid(0);
assert Money.validBid(1);
assert Money.validBid(Money.MAX_BID_CENTS);
assert not Money.validBid(Money.MAX_BID_CENTS + 1);

// F5: Stripe charges at least 50¢, and HomeGentic's share can't be more
// than the charge.
assert Money.STRIPE_MIN_CHARGE_CENTS == 50;
assert not Money.chargeable(0, 0);
assert not Money.chargeable(49, 0);
assert Money.chargeable(50, 0);
assert Money.chargeable(50, 50);
assert not Money.chargeable(1_999, 2_000);
assert Money.chargeable(2_000, 2_000);
assert Money.chargeable(66_667, 2_000);
