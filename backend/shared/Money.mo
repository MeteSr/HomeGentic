/// Limits on amounts of money (ICPSwap audit 2026-12-11).
///
/// A number that drives a charge needs an upper and a lower limit, checked
/// where it comes in: F1, a mistyped bid became a referral fee charged to the
/// contractor's saved card; F5, an in-app payment whose fee is more than the
/// charge, or a charge under Stripe's minimum, fails at Stripe after the fee
/// hold was taken.
module {
  /// The largest bid: $1,000,000 in cents. Anything above it is a typo.
  public let MAX_BID_CENTS : Nat = 100_000_000;

  /// Stripe's smallest charge in USD: 50¢.
  public let STRIPE_MIN_CHARGE_CENTS : Nat = 50;

  /// A bid is at least 1¢ and at most MAX_BID_CENTS.
  public func validBid(cents : Nat) : Bool {
    cents > 0 and cents <= MAX_BID_CENTS
  };

  /// Stripe takes a charge of `amountCents` with `feeCents` kept by
  /// HomeGentic: at least the minimum charge, and the fee no more than it.
  public func chargeable(amountCents : Nat, feeCents : Nat) : Bool {
    amountCents >= STRIPE_MIN_CHARGE_CENTS and feeCents <= amountCents
  };
};
