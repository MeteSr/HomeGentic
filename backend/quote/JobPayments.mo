/// In-app job payments (Stripe Connect): the types, the prices and the rules
/// for moving a payment along as Stripe reports it. Pure functions; main.mo
/// holds the records, notifies and talks to the fee canister.

import Nat "mo:core/Nat";

module {
  /// A contractor's Stripe Connect account for in-app payments.
  public type PayoutAccount = {
    accountId:       Text;
    transfersActive: Bool;   // Stripe can send this account money
    payoutsEnabled:  Bool;   // Stripe can pay it out to the contractor's bank
    updatedAt:       Int;
  };

  public type JobPaymentMethod = { #Bank; #Card };
  public type JobPaymentStatus = {
    #Started;      // checkout opened, nothing paid yet
    #Processing;   // bank payment submitted, waiting to clear
    #Paid;         // the contractor is being paid
    #Failed;       // the payment failed or the checkout expired
  };

  /// The homeowner paying an accepted quote in the app (side map by quote id).
  public type JobPayment = {
    quoteId:          Text;
    requestId:        Text;
    contractor:       Principal;
    homeowner:        Principal;
    method:           JobPaymentMethod;
    bidCents:         Nat;    // the accepted price
    amountCents:      Nat;    // what the homeowner pays (the card price by card)
    platformFeeCents: Nat;    // HomeGentic's share: the referral fee plus, by card, the card fee
    referralFeeCents: Nat;    // the 3% referral fee in it (0 on ContractorPro)
    status:           JobPaymentStatus;
    checkoutRef:      Text;   // Stripe Checkout session
    paymentRef:       Text;   // Stripe PaymentIntent
    createdAt:        Int;
    updatedAt:        Int;
  };

  /// What an in-app payment of an accepted quote costs, by bank or card.
  public type PaymentTerms = {
    quoteId:          Text;
    requestId:        Text;
    contractor:       Principal;
    homeowner:        Principal;
    accountId:        Text;
    bidCents:         Nat;
    cardCents:        Nat;
    referralFeeCents: Nat;
  };

  /// A payment update. refundCents: how much of HomeGentic's share to give
  /// back because the referral fee had already been paid another way.
  /// refundPayment: this checkout's payment can't be applied (the job was
  /// already paid through another checkout), so the Worker refunds it in full.
  public type PaymentUpdate = { payment: JobPayment; refundCents: Nat; refundPayment: Bool };

  /// One checkout opened for a quote. Kept (the last MAX_ATTEMPTS per quote)
  /// so a payment through a checkout that was later replaced is still
  /// recognised (S-2, security audit 2026-11-30).
  public type CheckoutAttempt = {
    checkoutRef:      Text;
    method:           JobPaymentMethod;
    referralFeeCents: Nat;
    recordedAt:       Int;
  };

  public let MAX_ATTEMPTS : Nat = 10;
  public let MAX_LOOKUP : Nat = 100;
  public let MAX_REF_CHARS : Nat = 255;

  /// Stripe's US card fee, which the card price covers: 2.9% + 30¢. The
  /// card price keeps 971 of every 1,000 cents after the 2.9%.
  let CARD_KEEP_PER_MILLE : Nat = 971;
  let CARD_FEE_FIXED_CENTS : Nat = 30;

  /// The card price: the bid grossed up so the card fee leaves the bid,
  /// rounded up to the cent. Matches the frontend's cardPriceCents.
  public func cardPrice(bidCents : Nat) : Nat {
    ((bidCents + CARD_FEE_FIXED_CENTS) * 1000 + CARD_KEEP_PER_MILLE - 1) / CARD_KEEP_PER_MILLE
  };

  public func amountFor(method : JobPaymentMethod, bidCents : Nat) : Nat {
    switch (method) { case (#Bank) bidCents; case (#Card) cardPrice(bidCents) }
  };

  /// HomeGentic's share: the referral fee, plus the card fee by card.
  public func platformFee(method : JobPaymentMethod, bidCents : Nat, referralFeeCents : Nat) : Nat {
    switch (method) {
      case (#Bank) referralFeeCents;
      case (#Card) referralFeeCents + (cardPrice(bidCents) - bidCents);
    }
  };

  /// `p` as if it had been paid through `a` (another checkout of the same quote).
  public func through(p : JobPayment, a : CheckoutAttempt) : JobPayment {
    {
      p with
      method           = a.method;
      amountCents      = amountFor(a.method, p.bidCents);
      platformFeeCents = platformFee(a.method, p.bidCents, a.referralFeeCents);
      referralFeeCents = a.referralFeeCents;
      checkoutRef      = a.checkoutRef;
    }
  };

  /// What a Stripe report means for the payment record.
  public type Step = {
    #apply : JobPayment;   // store it; notify; settle or release the fee
    #settleAgain;          // already Paid through this checkout: settle the fee again (a retry)
    #unchanged;            // nothing to do
    #duplicate;            // money moved through a checkout the job no longer needs: refund it
    #invalid : Text;
  };

  /// `p` is the stored payment; `attempt` the recorded checkout `checkoutRef`
  /// names, when it isn't p's own.
  public func step(
    p : JobPayment, attempt : ?CheckoutAttempt, checkoutRef : Text,
    status : JobPaymentStatus, paymentRef : Text, now : Int,
  ) : Step {
    if (status == #Started) return #invalid("status is invalid");
    let moving = status == #Processing or status == #Paid;
    let base = if (p.checkoutRef == checkoutRef) p else {
      // Another checkout of this quote.
      let a = switch (attempt) { case (?a) a; case null return #unchanged };
      if (not moving) return #unchanged;   // a replaced checkout expiring or failing changes nothing
      if (p.status == #Processing or p.status == #Paid) return #duplicate;
      through(p, a)
    };
    if (base.status == #Paid) return if (status == #Paid and base.checkoutRef == p.checkoutRef) #settleAgain else #unchanged;
    if (base.status == status and base.checkoutRef == p.checkoutRef) return #unchanged;
    #apply({
      base with status;
      paymentRef = if (paymentRef == "") base.paymentRef else paymentRef;
      updatedAt = now;
    })
  };
};
