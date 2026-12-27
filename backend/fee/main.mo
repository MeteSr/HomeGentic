/**
 * HomeGentic Fee Canister
 * Platform fee tracking for Bid to List. A fee record is created (Owed) the
 * moment a homeowner accepts a proposal; it becomes Paid only on a settled
 * Stripe webhook, which is also what triggers identity release in the
 * listing canister (invariant 04: charge then release, never the reverse).
 *
 * Also the Contractor Free referral-fee ledger (3% of a winning bid, $20
 * minimum). The quote canister records each bid a non-ContractorPro
 * contractor sends and each acceptance; the job canister reports verified
 * jobs. A fee becomes Due when the job is verified, 60 days after acceptance
 * if it never is, or when a verified job matches a bid the homeowner never
 * accepted in the app (same contractor, home and trade within 180 days). The
 * voice Worker charges the contractor's saved card and reports the result.
 */

import Map "mo:core/Map";
import Iter "mo:core/Iter";
import Nat "mo:core/Nat";
import Principal "mo:core/Principal";
import Result "mo:core/Result";
import Text "mo:core/Text";
import Time "mo:core/Time";
import Index "../shared/Index";
import RateLimit "../shared/RateLimit";
import Admin "../shared/Admin";
import Inspect "../shared/Inspect";
import Errors "../shared/Errors";
import Canisters "../shared/Canisters";
import Money "../shared/Money";

actor Fee {

  // ─── Types ──────────────────────────────────────────────────────────────────

  public type FeeStatus = { #Owed; #Invoiced; #Paid; #Waived };

  public type FeeRecord = {
    id : Text;
    requestId : Text;
    proposalId : Text;
    agentId : Principal;
    homeownerId : Principal;
    amountCents : Nat;
    status : FeeStatus;
    createdAt : Int;
    updatedAt : Int
  };

  /// The brokerage that owes a Bid to List referral fee (the winning agent's),
  /// as the agent canister gave it when the seller chose the bid.
  public type FeePayer = {
    brokerageLicense : Text;
    brokerageName : Text;
    broker : Principal;
    billingEmail : Text
  };

  public type Error = Errors.Common or {
    #AlreadyExists
  };

  /// A bid a contractor without ContractorPro sent through HomeGentic.
  public type ReferralBid = {
    quoteId : Text;
    requestId : Text;
    contractor : Principal;
    homeowner : Principal;
    propertyId : Text;
    serviceType : Text;
    bidCents : Nat;
    bidAt : Int
  };

  /// #Pending: bid accepted, job not verified yet.
  /// #Due: ready to charge. #PaymentFailed: the card was declined and an
  /// invoice was sent (payUrl). #Paid / #Waived are final.
  public type ReferralFeeStatus = { #Pending; #Due; #Paid; #PaymentFailed; #Waived };

  public type ReferralFee = {
    id : Text;
    quoteId : Text;
    requestId : Text;
    contractor : Principal;
    homeowner : Principal;
    propertyId : Text;
    serviceType : Text;
    bidCents : Nat;
    feeCents : Nat;
    status : ReferralFeeStatus;
    /// "verified_job" | "accepted_60_days" | "off_app_job", or the admin's
    /// note once waived.
    reason : Text;
    acceptedAt : ?Int;
    jobId : ?Text;
    dueAt : ?Int;
    paymentRef : Text;
    payUrl : Text;
    failedAt : ?Int;
    createdAt : Int;
    updatedAt : Int
  };

  /// The card a contractor saved for referral fees (a Stripe customer and
  /// payment method), and when they agreed to the fee terms.
  public type ReferralCard = {
    customerId : Text;
    paymentMethodId : Text;
    brand : Text;
    last4 : Text;
    agreedAt : Int;
    termsVersion : Text
  };

  public type BidCheck = { #ok; #needsCard; #overdue };

  /// A due fee and the card to charge it to.
  public type ChargeItem = { fee : ReferralFee; card : ?ReferralCard };

  public type Metrics = {
    totalFees : Nat;
    owedCents : Nat;
    paidCents : Nat;
    isPaused : Bool
  };

  // ─── Stable State ────────────────────────────────────────────────────────────

  private var feeCounter : Nat;
  private var isPaused : Bool;
  private var pauseExpiryNs : ?Int;
  private var adminEntries : [Principal];
  private var adminInitialized : Bool;
  /// H-20: Bootstrap nonce — must be set via setBootstrapNonce() before the
  /// first initAdmins() call. Consumed on first successful use.
  private var bootstrapNonce : ?Text;
  private var listingCanisterId : Text;
  /// PT-4 (security review 2026-12-27): where waived and hand-marked fees are logged.
  private var auditCanisterId : ?Principal;

  private let fees : Map.Map<Text, FeeRecord>;
  /// S-8 (security audit 2026-11-30): feeId → the Stripe payment that paid
  /// the platform fee, so a second payment for the same fee is refunded.
  private let platformFeePayments : Map.Map<Text, Text>;

  // Secondary indexes over `fees` (transient, rebuilt on every upgrade).
  // Writes go through Index.put / Index.delete so they stay in step.
  private transient let feesByAgent = Index.empty();
  private transient let feesIndexes : [Index.Keyed<FeeRecord>] = Index.indexed(fees, [
    (feesByAgent, func(r : FeeRecord) : ?Text { ?r.agentId.toText() }),
  ]);
  /// requestId → feeId, so a second recordFeeOwed for the same request is rejected.
  private let feeByRequest : Map.Map<Text, Text>;
  /// feeId → the brokerage that owes it (recordBrokerageFeeOwed). A fee with
  /// no entry is owed by the agent, as before brokerages paid.
  private let feePayers : Map.Map<Text, FeePayer>;
  private transient let feesByBroker = Index.empty();
  private transient let feePayerIndexes : [Index.Keyed<FeePayer>] = Index.indexed(feePayers, [
    (feesByBroker, func(p : FeePayer) : ?Text { ?p.broker.toText() }),
  ]);

  // ─── Referral fees (Contractor Free) ─────────────────────────────────────────

  private var quoteCanisterId : Text;
  private var jobCanisterId : Text;
  /// Identities allowed to save cards and report charges (the voice Worker).
  private var referralRelayEntries : [Principal];
  private var referralCounter : Nat;

  /// quoteId → bid.
  private let referralBids : Map.Map<Text, ReferralBid>;
  /// feeId → fee.
  private let referralFees : Map.Map<Text, ReferralFee>;
  /// quoteId → feeId: one fee per bid.
  private let referralFeeByQuote : Map.Map<Text, Text>;
  /// jobId → feeId: one fee per verified job.
  private let referralFeeByJob : Map.Map<Text, Text>;
  private let referralCards : Map.Map<Principal, ReferralCard>;
  /// feeId → when an in-app payment (quote canister) last claimed it. A held
  /// fee is not charged to the saved card while the payment is in progress;
  /// the hold lapses after IN_APP_HOLD_NS (an abandoned checkout).
  private let inAppHolds : Map.Map<Text, Int>;

  private transient let bidsByContractor = Index.empty();
  private transient let bidIndexes : [Index.Keyed<ReferralBid>] = Index.indexed(referralBids, [
    (bidsByContractor, func(b : ReferralBid) : ?Text { ?b.contractor.toText() }),
  ]);
  private transient let referralFeesByContractor = Index.empty();
  private transient let referralFeeIndexes : [Index.Keyed<ReferralFee>] = Index.indexed(referralFees, [
    (referralFeesByContractor, func(f : ReferralFee) : ?Text { ?f.contractor.toText() }),
  ]);

  private transient let DAY_NS : Int = 86_400_000_000_000;
  /// An accepted bid whose job is never verified is charged after this long.
  private transient let ACCEPTED_FALLBACK_NS : Int = 60 * DAY_NS;
  /// A verified job matches an unaccepted bid sent this long before it.
  private transient let OFF_APP_WINDOW_NS : Int = 180 * DAY_NS;
  /// A fee unpaid this long after the card was declined pauses bidding.
  private transient let OVERDUE_NS : Int = 30 * DAY_NS;
  private transient let MIN_REFERRAL_FEE_CENTS : Nat = 2000;
  /// A bank payment takes up to about a week to clear; two covers retries.
  private transient let IN_APP_HOLD_NS : Int = 14 * DAY_NS;

  private let updateCallLimits : Map.Map<Text, (Nat, Int)>;
  private var maxUpdatesPerMin : Nat;

  // ─── Private Helpers ─────────────────────────────────────────────────────────

  system func inspect({
    caller : Principal;
    arg : Blob;
    msg : {
      #addAdmin : Any;
      #addReferralRelay : Any;
      #getAllFees : Any;
      #getAllReferralFees : Any;
      #getBrokerageFees : Any;
      #getFeeForRequest : Any;
      #getFeesDue : Any;
      #getMyFees : Any;
      #getMyReferralCard : Any;
      #getMyReferralFees : Any;
      #holdReferralFeeInApp : Any;
      #initAdmins : Any;
      #markFeeInvoiced : Any;
      #markFeePaid : Any;
      #metrics : Any;
      #pause : Any;
      #recordBrokerageFeeOwed : Any;
      #recordFeeOwed : Any;
      #recordReferralAccepted : Any;
      #recordReferralBid : Any;
      #recordReferralJobVerified : Any;
      #referralBidAllowed : Any;
      #relayGetFeePayer : Any;
      #relayGetPlatformFee : Any;
      #relayMarkPlatformFeePaid : Any;
      #relayMarkPlatformFeePaidBy : Any;
      #relayMarkReferralFeeFailed : Any;
      #relayMarkReferralFeePaid : Any;
      #relaySetReferralCard : Any;
      #releaseReferralFeeInApp : Any;
      #removeAdmin : Any;
      #removeReferralRelay : Any;
      #setBootstrapNonce : Any;
      #setJobCanisterId : Any;
      #setAuditCanisterId : Any;
      #setListingCanisterId : Any;
      #setQuoteCanisterId : Any;
      #setUpdateRateLimit : Any;
      #settleReferralFeeInApp : Any;
      #takeDueReferralFees : Any;
      #unpause : Any;
      #waiveFee : Any;
      #waiveReferralFee : Any
    }
  }) : Bool {
    // CD-19 (cycle-drain audit 2026-12-16; every plain query since 2026-12-17):
    // clients call these as queries, which cost us nothing. Sent as an update,
    // one would run on every replica at our expense, so it is refused here.
    switch msg {
      case (#getFeeForRequest _ or #getMyFees _ or #getAllFees _ or #getFeesDue _
        or #relayGetPlatformFee _ or #referralBidAllowed _ or #getMyReferralCard _
        or #getMyReferralFees _ or #getAllReferralFees _ or #metrics _
        or #getBrokerageFees _ or #relayGetFeePayer _) { return false }
      case _ {}
    };
    // A caller that has used its per-minute update allowance is refused before
    // the ingress fee is charged. The methods would refuse it anyway.
    if overUpdateLimit(caller) { return false };
    // CD-26: 64 KiB for methods that take free text, records or lists, 8 KiB
    // for the rest (scripts/ci/inspect-gate.mjs sorts them by parameter type).
    let max = switch msg {
      case (#relayMarkPlatformFeePaidBy _ or #recordReferralBid _ or #recordBrokerageFeeOwed _
        or #recordReferralJobVerified _ or #relayMarkReferralFeePaid _
        or #relayMarkReferralFeeFailed _ or #settleReferralFeeInApp _ or #relaySetReferralCard _
        or #waiveReferralFee _ or #initAdmins _) { Inspect.MAX_ARG_BYTES }
      case _ { Inspect.MAX_SMALL_ARG_BYTES }
    };
    Inspect.accept(caller, arg, max)
  };

  private func isAdmin(caller : Principal) : Bool {
    Admin.contains(adminEntries, caller)
  };

  private func isTrusted(caller : Principal) : Bool {
    isAdmin(caller) or caller.toText() == listingCanisterId
  };

  private func tryConsumeUpdateSlot(caller : Principal) : Bool {
    if isAdmin(caller) { return true };
    RateLimit.tryConsume(updateCallLimits, caller.toText(), Time.now(), maxUpdatesPerMin)
  };

  /// Read-only twin of tryConsumeUpdateSlot for `system func inspect`: true
  /// when the caller has already used this minute's update allowance.
  private func overUpdateLimit(caller : Principal) : Bool {
    if isAdmin(caller) { return false };
    RateLimit.isOver(updateCallLimits, caller.toText(), Time.now(), maxUpdatesPerMin)
  };

  private func requireActive(caller : Principal) : Result.Result<(), Error> {
    if caller.isAnonymous() { return #err(#NotAuthorized) };
    if Admin.pausedNow(isPaused, pauseExpiryNs, Time.now()) { return #err(#Paused) };
    if not tryConsumeUpdateSlot(caller) {
      return #err(#RateLimited)
    };
    #ok(())
  };

  private func nextFeeId() : Text {
    feeCounter += 1;
    "FEE_" # feeCounter.toText()
  };

  // ─── Fee lifecycle ───────────────────────────────────────────────────────────

  /// Create a fee-owed record on selection, owed by the agent. Callable by an
  /// admin or by the wired listing canister only — a fee must never be
  /// creatable by an arbitrary caller. The listing canister now uses
  /// recordBrokerageFeeOwed; this stays for callers built before it.
  public shared (msg) func recordFeeOwed(
    requestId : Text,
    proposalId : Text,
    agentId : Principal,
    homeownerId : Principal,
    amountCents : Nat
  ) : async Result.Result<FeeRecord, Error> {
    if not isTrusted(msg.caller) { return #err(#NotAuthorized) };
    owe(requestId, proposalId, agentId, homeownerId, amountCents, null)
  };

  /// As recordFeeOwed, owed by the winning agent's brokerage, paid broker to
  /// broker: its broker sees it (getBrokerageFees) and pays it.
  public shared (msg) func recordBrokerageFeeOwed(
    requestId : Text,
    proposalId : Text,
    agentId : Principal,
    homeownerId : Principal,
    amountCents : Nat,
    payer : FeePayer
  ) : async Result.Result<FeeRecord, Error> {
    if not isTrusted(msg.caller) { return #err(#NotAuthorized) };
    if Text.size(payer.brokerageLicense) == 0 or Text.size(payer.brokerageLicense) > 50
      or Text.size(payer.brokerageName) > 200 or Text.size(payer.billingEmail) > 254 {
      return #err(#InvalidInput("The brokerage's details are incomplete"))
    };
    owe(requestId, proposalId, agentId, homeownerId, amountCents, ?payer)
  };

  private func setPayer(feeId : Text, payer : ?FeePayer) {
    switch payer {
      case ?p { Index.put(feePayers, feePayerIndexes, feeId, p) }
      case null { Index.delete(feePayers, feePayerIndexes, feeId) }
    }
  };

  private func owe(
    requestId : Text,
    proposalId : Text,
    agentId : Principal,
    homeownerId : Principal,
    amountCents : Nat,
    payer : ?FeePayer
  ) : Result.Result<FeeRecord, Error> {
    if amountCents == 0 { return #err(#InvalidInput("amountCents must be positive")) };
    let now = Time.now();
    switch feeByRequest.get(requestId) {
      case ?existingId {
        switch fees.get(existingId) {
          case null { #err(#NotFound) } // unreachable: index and map are kept in sync
          case ?existing {
            if existing.status == #Paid { return #err(#AlreadyExists) };
            // SA-5: waived because its payment came too late and was refunded.
            // Another bid's agent owes it afresh; an admin's waiver stands.
            let refunded = existing.status == #Waived and existing.proposalId != proposalId and platformFeePayments.containsKey(existingId);
            if refunded { platformFeePayments.remove(existingId) };
            // Homeowner re-selected a different bid before payment settled — retarget
            // the still-open fee record rather than erroring.
            let updated = {
              existing with proposalId;
              agentId;
              homeownerId;
              amountCents;
              updatedAt = now;
              status = if refunded { #Owed } else { existing.status }
            };
            Index.put(fees, feesIndexes, existingId, updated);
            setPayer(existingId, payer);
            #ok(updated)
          }
        }
      }
      case null {
        let id = nextFeeId();
        let record : FeeRecord = {
          id;
          requestId;
          proposalId;
          agentId;
          homeownerId;
          amountCents;
          status = #Owed;
          createdAt = now;
          updatedAt = now
        };
        Index.put(fees, feesIndexes, id, record);
        feeByRequest.add(requestId, id);
        setPayer(id, payer);
        #ok(record)
      }
    }
  };

  /// M13: the fee record for a Bid to List request. Read cross-canister by the
  /// listing canister in markListingFeePaid, so an award is only released for
  /// the proposal the homeowner selected and whose fee actually settled.
  /// Admins and the wired listing canister only; everyone else gets null.
  public query (msg) func getFeeForRequest(requestId : Text) : async ?FeeRecord {
    if not isTrusted(msg.caller) { return null };
    switch feeByRequest.get(requestId) {
      case null { null }
      case ?feeId { fees.get(feeId) }
    }
  };

  public query (msg) func getMyFees() : async [FeeRecord] {
    Index.records(feesByAgent, msg.caller.toText(), fees).toArray()
  };

  /// The referral fees the caller's brokerage owes or paid, for its broker.
  public query (msg) func getBrokerageFees() : async [FeeRecord] {
    Index.records(feesByBroker, msg.caller.toText(), fees).toArray()
  };

  /// Relay only: who owes a fee, so the Worker lets only the broker pay it
  /// and sends the receipt to the brokerage's billing address.
  public query (msg) func relayGetFeePayer(feeId : Text) : async ?FeePayer {
    if not isReferralRelay(msg.caller) { return null };
    feePayers.get(feeId)
  };

  public query (msg) func getAllFees() : async Result.Result<[FeeRecord], Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    #ok(fees.values().toArray())
  };

  public query (msg) func getFeesDue() : async Result.Result<[FeeRecord], Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    #ok(fees.values().filter(func(f : FeeRecord) : Bool { f.status == #Owed or f.status == #Invoiced }).toArray())
  };

  public shared (msg) func markFeeInvoiced(feeId : Text) : async Result.Result<FeeRecord, Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    switch fees.get(feeId) {
      case null { #err(#NotFound) }
      case ?f {
        // A paid or waived fee is settled; invoicing it again would reopen it.
        if f.status == #Paid or f.status == #Waived { return #err(#InvalidInput("Fee is already settled")) };
        let updated = { f with status = #Invoiced; updatedAt = Time.now() };
        Index.put(fees, feesIndexes, feeId, updated);
        #ok(updated)
      }
    }
  };

  /// Called only from the settled Stripe webhook (via an admin-held identity).
  /// This is the single trigger for identity release — see invariant 04.
  public shared (msg) func markFeePaid(feeId : Text) : async Result.Result<FeeRecord, Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    switch fees.get(feeId) {
      case null { #err(#NotFound) }
      case ?f {
        if f.status == #Paid { return #ok(f) }; // idempotent on webhook retry
        let updated = { f with status = #Paid; updatedAt = Time.now() };
        Index.put(fees, feesIndexes, feeId, updated);
        await audit("FeeMarkedPaid", ?f.agentId, "fee=" # feeId # " request=" # f.requestId # " caller=" # msg.caller.toText());
        #ok(updated)
      }
    }
  };

  /// 30-day "we did not sign" refund path (H6 / A3's stated refund term), and
  /// any fee an admin chooses not to charge. A waived fee completes the award
  /// the way a paid one does: the listing canister releases both sides'
  /// details. Repeat it after #Unavailable; the waiver itself stands.
  public shared (msg) func waiveFee(feeId : Text) : async Result.Result<FeeRecord, Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let waived = switch fees.get(feeId) {
      case null { return #err(#NotFound) }
      case ?f {
        let updated = { f with status = #Waived; updatedAt = Time.now() };
        Index.put(fees, feesIndexes, feeId, updated);
        updated
      }
    };
    // PT-4: a waived fee completes the award, so it is on record.
    await audit("FeeWaived", ?waived.agentId, "fee=" # feeId # " request=" # waived.requestId # " caller=" # msg.caller.toText());
    if Text.size(listingCanisterId) == 0 { return #err(#Unavailable(Canisters.unavailable("listing"))) };
    let listing = actor (listingCanisterId) : actor {
      markListingFeePaid : (Text, Text) -> async { #ok : (); #err : Errors.Common or { #AlreadyCancelled; #DeadlinePassed; #SlotsFull } }
    };
    switch (try { await listing.markListingFeePaid(waived.requestId, waived.proposalId) } catch _ { #err(#Unavailable(Canisters.unavailable("listing"))) }) {
      case #ok { #ok(waived) }
      case #err(#Unavailable m) { #err(#Unavailable(m)) }
      // A refund after the award, or a request cancelled or bid withdrawn
      // meanwhile: nothing more to award, and the fee stays waived.
      case #err(_) { #ok(waived) }
    }
  };

  // ─── Platform fee paid through Stripe (voice Worker relay) ───────────────────

  /// Relay only: the open platform fee for the bid the seller chose, so the
  /// Worker can start a Stripe Checkout for exactly that amount and fee.
  public query (msg) func relayGetPlatformFee(proposalId : Text) : async ?FeeRecord {
    if not isReferralRelay(msg.caller) { return null };
    fees.values().find(func(f : FeeRecord) : Bool { f.proposalId == proposalId })
  };

  /// Relay only: Stripe says the agent's checkout for `proposalId` settled.
  /// Marks the fee paid, then has the listing canister release both sides'
  /// details (it re-checks this fee itself). Idempotent: a retry after the
  /// listing canister was unreachable sends the release again.
  /// #InvalidInput means the payment can't be applied (the seller moved to a
  /// different bid, cancelled, or the fee was waived) and needs a refund, not a
  /// retry; the fee is then #Waived.
  public shared (msg) func relayMarkPlatformFeePaid(feeId : Text, proposalId : Text) : async Result.Result<FeeRecord, Error> {
    if not isReferralRelay(msg.caller) { return #err(#NotAuthorized) };
    await* markPlatformFeePaid(feeId, proposalId, null)
  };

  /// As relayMarkPlatformFeePaid, naming the Stripe payment (S-8, security
  /// audit 2026-11-30). The first payment recorded for a fee is the one that
  /// counts: the same payment again is a harmless retry, and a different one
  /// is #AlreadyExists, so the Worker refunds it instead of keeping a second
  /// charge.
  public shared (msg) func relayMarkPlatformFeePaidBy(feeId : Text, proposalId : Text, paymentRef : Text) : async Result.Result<FeeRecord, Error> {
    if not isReferralRelay(msg.caller) { return #err(#NotAuthorized) };
    if paymentRef.size() == 0 or paymentRef.size() > 255 { return #err(#InvalidInput("paymentRef is invalid")) };
    await* markPlatformFeePaid(feeId, proposalId, ?paymentRef)
  };

  /// SA-5: the listing canister refused the award for good (the seller
  /// cancelled, or the agent withdrew, while the agent was paying). The caller
  /// refunds the payment, so the fee isn't owed and must not stay #Paid.
  private func waiveRefused(paid : FeeRecord) {
    switch fees.get(paid.id) {
      case ?f {
        if f.status != #Paid or f.proposalId != paid.proposalId { return };
        Index.put(fees, feesIndexes, f.id, { f with status = #Waived; updatedAt = Time.now() })
      }
      case null {}
    }
  };

  private func markPlatformFeePaid(feeId : Text, proposalId : Text, paymentRef : ?Text) : async* Result.Result<FeeRecord, Error> {
    switch (paymentRef, platformFeePayments.get(feeId)) {
      case (?ref, ?first) { if ref != first { return #err(#AlreadyExists) } }
      case _ {}
    };
    let paid = switch fees.get(feeId) {
      case null { return #err(#NotFound) }
      case ?f {
        if f.proposalId != proposalId { return #err(#InvalidInput("This payment was for a different bid than the one the seller chose")) };
        if f.status == #Waived { return #err(#InvalidInput("This fee was waived")) };
        switch paymentRef {
          case ?ref { if platformFeePayments.get(feeId) == null { platformFeePayments.add(feeId, ref) } }
          case null {}
        };
        if f.status == #Paid { f } else {
          let updated = { f with status = #Paid; updatedAt = Time.now() };
          Index.put(fees, feesIndexes, feeId, updated);
          updated
        }
      }
    };
    if Text.size(listingCanisterId) == 0 { return #err(#Unavailable(Canisters.unavailable("listing"))) };
    let listing = actor (listingCanisterId) : actor {
      markListingFeePaid : (Text, Text) -> async { #ok : (); #err : Errors.Common or { #AlreadyCancelled; #DeadlinePassed; #SlotsFull } }
    };
    switch (try { await listing.markListingFeePaid(paid.requestId, paid.proposalId) } catch _ { #err(#Unavailable(Canisters.unavailable("listing"))) }) {
      case #ok { #ok(paid) }
      case #err(#InvalidInput m) { waiveRefused(paid); #err(#InvalidInput(m)) }
      case #err(#Unavailable m) { #err(#Unavailable(m)) }
      case #err(#NotFound) { waiveRefused(paid); #err(#InvalidInput("The listing request no longer exists")) }
      case #err(_) { #err(#Unavailable(Canisters.unavailable("listing"))) }
    }
  };

  // ─── Referral fees (Contractor Free) ─────────────────────────────────────────

  /// 3% of the bid, rounded to the cent, never under $20.
  private func referralFeeFor(bidCents : Nat) : Nat {
    Nat.max(MIN_REFERRAL_FEE_CENTS, (bidCents * 3 + 50) / 100)
  };

  private func isReferralRelay(caller : Principal) : Bool {
    isAdmin(caller) or Admin.contains(referralRelayEntries, caller)
  };

  private func putReferralFee(f : ReferralFee) {
    Index.put(referralFees, referralFeeIndexes, f.id, f)
  };

  private func newReferralFee(bid : ReferralBid, status : ReferralFeeStatus, reason : Text, acceptedAt : ?Int, jobId : ?Text, now : Int) : ReferralFee {
    referralCounter += 1;
    let f : ReferralFee = {
      id = "RF_" # referralCounter.toText();
      quoteId = bid.quoteId;
      requestId = bid.requestId;
      contractor = bid.contractor;
      homeowner = bid.homeowner;
      propertyId = bid.propertyId;
      serviceType = bid.serviceType;
      bidCents = bid.bidCents;
      feeCents = referralFeeFor(bid.bidCents);
      status;
      reason;
      acceptedAt;
      jobId;
      dueAt = if status == #Due { ?now } else { null };
      paymentRef = "";
      payUrl = "";
      failedAt = null;
      createdAt = now;
      updatedAt = now
    };
    putReferralFee(f);
    referralFeeByQuote.add(bid.quoteId, f.id);
    switch jobId { case ?j { referralFeeByJob.add(j, f.id) } case null {} };
    f
  };

  private func bidCheck(contractor : Principal, now : Int) : BidCheck {
    for f in Index.records(referralFeesByContractor, contractor.toText(), referralFees) {
      if f.status == #PaymentFailed {
        switch f.failedAt { case ?t { if now - t >= OVERDUE_NS { return #overdue } } case null {} }
      }
    };
    if referralCards.get(contractor) == null { #needsCard } else { #ok }
  };

  /// May `contractor` send a bid that carries the referral fee? Asked by the
  /// quote canister before a non-ContractorPro bid; the contractor (and
  /// admins) may ask about themselves.
  public query (msg) func referralBidAllowed(contractor : Principal) : async BidCheck {
    if msg.caller != contractor and msg.caller.toText() != quoteCanisterId and not isAdmin(msg.caller) { return #needsCard };
    bidCheck(contractor, Time.now())
  };

  /// Quote canister only: a non-ContractorPro contractor sent a bid.
  public shared (msg) func recordReferralBid(bid : ReferralBid) : async Result.Result<(), Error> {
    if msg.caller.toText() != quoteCanisterId and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    if not Money.validBid(bid.bidCents) { return #err(#InvalidInput("bidCents must be from 1 to " # Money.MAX_BID_CENTS.toText())) };
    if referralBids.get(bid.quoteId) != null { return #err(#AlreadyExists) };
    Index.put(referralBids, bidIndexes, bid.quoteId, bid);
    #ok(())
  };

  /// Quote canister only: the homeowner accepted `quoteId`. Opens a Pending
  /// fee when the bid carried one; no-op otherwise or when already recorded.
  public shared (msg) func recordReferralAccepted(quoteId : Text) : async Result.Result<?ReferralFee, Error> {
    if msg.caller.toText() != quoteCanisterId and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    switch (referralBids.get(quoteId), referralFeeByQuote.get(quoteId)) {
      case (?bid, null) {
        let now = Time.now();
        #ok(?newReferralFee(bid, #Pending, "verified_job", ?now, null, now))
      }
      case _ { #ok(null) }
    }
  };

  /// Job canister only: a job by `contractor` was verified by both parties.
  /// Makes the matching accepted bid's fee Due; with none, an unaccepted bid
  /// by the same contractor on the same home and trade in the last 180 days
  /// becomes a Due fee (the job was arranged outside the app).
  public shared (msg) func recordReferralJobVerified(
    jobId : Text,
    contractor : Principal,
    propertyId : Text,
    serviceType : Text
  ) : async Result.Result<?ReferralFee, Error> {
    if msg.caller.toText() != jobCanisterId and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    if referralFeeByJob.get(jobId) != null { return #ok(null) };
    let now = Time.now();
    let same = func(p : Text, s : Text) : Bool { p == propertyId and s == serviceType };

    // 1. The newest pending fee for this contractor, home and trade.
    var pending : ?ReferralFee = null;
    for f in Index.records(referralFeesByContractor, contractor.toText(), referralFees) {
      if f.status == #Pending and same(f.propertyId, f.serviceType) {
        switch pending {
          case ?p { if f.createdAt > p.createdAt { pending := ?f } }
          case null { pending := ?f }
        }
      }
    };
    switch pending {
      case ?p {
        let due = { p with status = #Due; reason = "verified_job"; jobId = ?jobId; dueAt = ?now; updatedAt = now };
        putReferralFee(due);
        referralFeeByJob.add(jobId, due.id);
        return #ok(?due)
      }
      case null {}
    };

    // 2. The newest bid with no fee yet, sent in the last 180 days.
    var match : ?ReferralBid = null;
    for b in Index.records(bidsByContractor, contractor.toText(), referralBids) {
      if same(b.propertyId, b.serviceType) and now - b.bidAt <= OFF_APP_WINDOW_NS and referralFeeByQuote.get(b.quoteId) == null {
        switch match {
          case ?m { if b.bidAt > m.bidAt { match := ?b } }
          case null { match := ?b }
        }
      }
    };
    switch match {
      case ?b { #ok(?newReferralFee(b, #Due, "off_app_job", null, ?jobId, now)) }
      case null { #ok(null) }
    }
  };

  /// Relay only: moves accepted fees past the 60-day fallback to Due, then
  /// returns every Due fee with the card to charge.
  public shared (msg) func takeDueReferralFees() : async Result.Result<[ChargeItem], Error> {
    if not isReferralRelay(msg.caller) { return #err(#NotAuthorized) };
    let now = Time.now();
    for f in referralFees.values().toArray().values() {
      switch (f.status, f.acceptedAt) {
        case (#Pending, ?t) {
          if now - t >= ACCEPTED_FALLBACK_NS {
            putReferralFee({ f with status = #Due; reason = "accepted_60_days"; dueAt = ?now; updatedAt = now })
          }
        }
        case _ {}
      }
    };
    #ok(referralFees.values()
      .filter(func(f : ReferralFee) : Bool { f.status == #Due and not heldInApp(f.id, now) })
      .map(func(f : ReferralFee) : ChargeItem { { fee = f; card = referralCards.get(f.contractor) } })
      .toArray())
  };

  /// Relay only: the charge (or the emailed invoice) settled. Idempotent.
  public shared (msg) func relayMarkReferralFeePaid(feeId : Text, paymentRef : Text) : async Result.Result<ReferralFee, Error> {
    if not isReferralRelay(msg.caller) { return #err(#NotAuthorized) };
    switch referralFees.get(feeId) {
      case null { #err(#NotFound) }
      case ?f {
        if f.status == #Paid { return #ok(f) };
        if f.status == #Waived or f.status == #Pending { return #err(#InvalidInput("Fee is not due")) };
        let paid = { f with status = #Paid; paymentRef; updatedAt = Time.now() };
        putReferralFee(paid);
        #ok(paid)
      }
    }
  };

  /// Relay only: the saved card was declined; `payUrl` is the invoice sent instead.
  public shared (msg) func relayMarkReferralFeeFailed(feeId : Text, paymentRef : Text, payUrl : Text) : async Result.Result<ReferralFee, Error> {
    if not isReferralRelay(msg.caller) { return #err(#NotAuthorized) };
    switch referralFees.get(feeId) {
      case null { #err(#NotFound) }
      case ?f {
        if f.status != #Due { return #ok(f) };
        let now = Time.now();
        let failed = { f with status = #PaymentFailed; paymentRef; payUrl; failedAt = ?now; updatedAt = now };
        putReferralFee(failed);
        #ok(failed)
      }
    }
  };

  // ─── Referral fees taken by in-app payments ─────────────────────────────────

  private func heldInApp(feeId : Text, now : Int) : Bool {
    switch inAppHolds.get(feeId) { case ?t { now - t < IN_APP_HOLD_NS } case null { false } }
  };

  private func feeForQuote(quoteId : Text) : ?ReferralFee {
    switch referralFeeByQuote.get(quoteId) { case ?id { referralFees.get(id) } case null { null } }
  };

  /// Quote canister only: the homeowner is about to pay `quoteId` in the app.
  /// Returns the referral fee to take from that payment (its cents), and
  /// holds it so the saved card isn't charged meanwhile. Null when the bid
  /// carries no fee, or it is already paid, waived or invoiced.
  public shared (msg) func holdReferralFeeInApp(quoteId : Text) : async Result.Result<?Nat, Error> {
    if msg.caller.toText() != quoteCanisterId and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    switch feeForQuote(quoteId) {
      case ?f {
        if f.status != #Pending and f.status != #Due { return #ok(null) };
        inAppHolds.add(f.id, Time.now());
        #ok(?f.feeCents)
      }
      case null { #ok(null) }
    }
  };

  /// Quote canister only: the in-app payment that took the fee succeeded.
  /// Marks it Paid. Returns false when it was already settled another way (the
  /// saved card was charged first), so the caller can refund its share.
  public shared (msg) func settleReferralFeeInApp(quoteId : Text, paymentRef : Text) : async Result.Result<Bool, Error> {
    if msg.caller.toText() != quoteCanisterId and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    switch feeForQuote(quoteId) {
      case ?f {
        inAppHolds.remove(f.id);
        if f.status == #Pending or f.status == #Due {
          putReferralFee({ f with status = #Paid; paymentRef; dueAt = switch f.dueAt { case null { ?Time.now() } case d { d } }; updatedAt = Time.now() });
          #ok(true)
        } else { #ok(f.status == #Paid and f.paymentRef == paymentRef) }
      }
      case null { #ok(false) }
    }
  };

  /// Quote canister only: the in-app payment failed or was abandoned; the
  /// fee goes back to the usual saved-card charge.
  public shared (msg) func releaseReferralFeeInApp(quoteId : Text) : async Result.Result<(), Error> {
    if msg.caller.toText() != quoteCanisterId and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    switch feeForQuote(quoteId) { case ?f { inAppHolds.remove(f.id) } case null {} };
    #ok(())
  };

  /// Relay only: the contractor saved a card through Stripe Checkout and
  /// agreed to the fee terms on the way.
  public shared (msg) func relaySetReferralCard(contractor : Principal, card : ReferralCard) : async Result.Result<(), Error> {
    if not isReferralRelay(msg.caller) { return #err(#NotAuthorized) };
    if card.customerId.size() == 0 or card.paymentMethodId.size() == 0 { return #err(#InvalidInput("card is incomplete")) };
    if card.termsVersion.size() == 0 or card.termsVersion.size() > 40 { return #err(#InvalidInput("termsVersion is invalid")) };
    referralCards.add(contractor, card);
    #ok(())
  };

  /// The caller's saved card (brand and last four digits) and terms agreement.
  public query (msg) func getMyReferralCard() : async ?ReferralCard {
    referralCards.get(msg.caller)
  };

  public query (msg) func getMyReferralFees() : async [ReferralFee] {
    Index.records(referralFeesByContractor, msg.caller.toText(), referralFees).toArray()
  };

  public query (msg) func getAllReferralFees() : async Result.Result<[ReferralFee], Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    #ok(referralFees.values().toArray())
  };

  /// Admin only: cancel a fee that isn't paid, with a note saying why.
  public shared (msg) func waiveReferralFee(feeId : Text, note : Text) : async Result.Result<ReferralFee, Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    if note.size() == 0 or note.size() > 300 { return #err(#InvalidInput("note must be 1-300 characters")) };
    switch referralFees.get(feeId) {
      case null { #err(#NotFound) }
      case ?f {
        if f.status == #Paid { return #err(#InvalidInput("Fee is already paid")) };
        let waived = { f with status = #Waived; reason = note; updatedAt = Time.now() };
        putReferralFee(waived);
        #ok(waived)
      }
    }
  };

  public shared (msg) func setQuoteCanisterId(id : Text) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    quoteCanisterId := id;
    #ok(())
  };

  public shared (msg) func setJobCanisterId(id : Text) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    jobCanisterId := id;
    #ok(())
  };

  public shared (msg) func addReferralRelay(p : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    referralRelayEntries := Admin.add(referralRelayEntries, p);
    #ok(())
  };

  public shared (msg) func removeReferralRelay(p : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    referralRelayEntries := Admin.remove(referralRelayEntries, p);
    #ok(())
  };

  // ─── Admin ───────────────────────────────────────────────────────────────────

  /// PT-4: the audit canister. Re-read from PUBLIC_CANISTER_ID:audit on upgrade.
  public shared (msg) func setAuditCanisterId(id : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    auditCanisterId := ?id;
    await audit("AuditCanisterSet", ?id, "caller=" # msg.caller.toText());
    #ok(())
  };

  private func audit(action : Text, subject : ?Principal, detail : Text) : async () {
    await* Canisters.auditLog(auditCanisterId, "fee", action, subject, detail)
  };

  public shared (msg) func setListingCanisterId(id : Text) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    listingCanisterId := id;
    #ok(())
  };

  public shared (msg) func setUpdateRateLimit(n : Nat) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    maxUpdatesPerMin := n;
    #ok(())
  };

  /// H-20: Set the one-time bootstrap nonce before calling initAdmins() the first time.
  /// Ignored once adminInitialized = true, and can only be set once.
  public shared (msg) func setBootstrapNonce(nonce : Text) : async () {
    if Admin.canSetNonce(msg.caller, adminInitialized, bootstrapNonce) { bootstrapNonce := ?nonce }
  };

  public shared (msg) func initAdmins(newAdmins : [Principal], nonce : Text) : async Result.Result<(), Error> {
    if adminInitialized { return #err(#NotAuthorized) };
    if msg.caller.isAnonymous() { return #err(#NotAuthorized) };
    if newAdmins.size() == 0 { return #err(#InvalidInput("admin list cannot be empty")) };
    if not Admin.nonceMatches(bootstrapNonce, nonce) { return #err(#NotAuthorized) };
    bootstrapNonce := null;
    adminEntries := newAdmins;
    adminInitialized := true;
    #ok(())
  };

  public shared (msg) func addAdmin(newAdmin : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    adminEntries := Admin.add(adminEntries, newAdmin);
    #ok(())
  };

  public shared (msg) func removeAdmin(target : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    adminEntries := Admin.remove(adminEntries, target);
    #ok(())
  };

  public shared (msg) func pause(durationSeconds : ?Nat) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    isPaused := true;
    pauseExpiryNs := Admin.pauseExpiry(durationSeconds, Time.now());
    #ok(())
  };

  public shared (msg) func unpause() : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    isPaused := false;
    pauseExpiryNs := null;
    #ok(())
  };

  public query func metrics() : async Metrics {
    var owed = 0;
    var paid = 0;
    for f in fees.values() {
      if f.status == #Owed or f.status == #Invoiced { owed += f.amountCents };
      if f.status == #Paid { paid += f.amountCents }
    };
    { totalFees = fees.size(); owedCents = owed; paidCents = paid; isPaused }
  };

  // ─── Sibling canister IDs (M-5) ─────────────────────────────────────────────

  /// Re-read sibling IDs from icp-cli's PUBLIC_CANISTER_ID:<name> variables;
  /// see Canisters.envId. Runs on install and on every upgrade.
  func syncCanisterIds<system>() {
    listingCanisterId := Canisters.envId<system>("listing", listingCanisterId);
    quoteCanisterId := Canisters.envId<system>("quote", quoteCanisterId);
    jobCanisterId := Canisters.envId<system>("job", jobCanisterId);
    auditCanisterId := Canisters.envPrincipal<system>("audit", auditCanisterId)
  };
  syncCanisterIds<system>()
}
