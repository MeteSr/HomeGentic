import Array "mo:core/Array";
import Debug "mo:core/Debug";
import Blob "mo:core/Blob";
import Char "mo:core/Char";
import List "mo:core/List";
import Map "mo:core/Map";
import Int "mo:core/Int";
import Iter "mo:core/Iter";
import Nat "mo:core/Nat";
import Nat8 "mo:core/Nat8";
import Nat32 "mo:core/Nat32";
import Option "mo:core/Option";
import Principal "mo:core/Principal";
import Result "mo:core/Result";
import Set "mo:core/Set";
import Text "mo:core/Text";
import Time "mo:core/Time";
import Cycles "mo:core/Cycles";
import ServiceTypes "../../shared/ServiceType";
import ServiceSubtypes "../../shared/ServiceSubtype";
import Notify "../../shared/Notify";
import Index "../../shared/Index";
import RateLimit "../../shared/RateLimit";
import Admin "../../shared/Admin";
import Canisters "../../shared/Canisters";
import ThresholdCost "../../shared/ThresholdCost";
import Inspect "../../shared/Inspect";
import ApiDoc "../ApiDoc";
import AgentKeys "../../shared/AgentKeys";
import Visits "../Visits";
import JobPayments "../JobPayments";
import Money "../../shared/Money";
import NotifyKinds "../../shared/NotifyKinds";
import SealedBidsMixin "../mixins/SealedBids";
import VetKeysMixin "../mixins/VetKeys";
import UsageSharingMixin "../mixins/UsageSharing";
import VisitsMixin "../mixins/Visits";
import ContractorAgentsMixin "../mixins/ContractorAgents";
import Types "../Types";

mixin (
  canisterIds : Types.CanisterIds,
  settings : Types.Settings,
  isAdmin : Principal -> Bool,
  payoutAccounts : Map.Map<Principal, Types.PayoutAccount>,
  acceptedQuote : Text -> Result.Result<(Types.Quote, Types.QuoteRequest), Types.Error>,
  jobPayments : Map.Map<Text, Types.JobPayment>,
  checkoutAttempts : Map.Map<Text, [JobPayments.CheckoutAttempt]>,
  notify : (Text, ?Principal, Text, Text) -> (),
  isNotifier : Principal -> Bool,
  isRequester : (Types.QuoteRequest, Principal) -> Bool,
  requests : Map.Map<Text, Types.QuoteRequest>
) {
  // ─── In-app payments (Stripe Connect) ────────────────────────────────────────

  private func isPaymentRelay(p : Principal) : Bool {
    isAdmin(p) or Admin.contains(settings.paymentRelayEntries, p)
  };

  /// The card price: the bid grossed up so a 2.9% + 30¢ card fee leaves the
  /// bid, rounded up to the cent.
  public query func cardPriceFor(bidCents : Nat) : async Nat { JobPayments.cardPrice(bidCents) };

  /// Admin: allow or revoke the Worker's identity for payments.
  public shared (msg) func addPaymentRelay(p : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    settings.paymentRelayEntries := Admin.add(settings.paymentRelayEntries, p);
    #ok(())
  };

  public shared (msg) func removePaymentRelay(p : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    settings.paymentRelayEntries := Admin.remove(settings.paymentRelayEntries, p);
    #ok(())
  };

  /// Relay only: a contractor's Stripe Connect account, after onboarding and
  /// on every account.updated event. (The Worker checks, before each
  /// checkout, that Stripe's account names this contractor: S-7.)
  public shared (msg) func relaySetPayoutAccount(contractor : Principal, account : Types.PayoutAccount) : async Result.Result<(), Types.Error> {
    if not isPaymentRelay(msg.caller) { return #err(#NotAuthorized) };
    if account.accountId.size() == 0 or account.accountId.size() > JobPayments.MAX_REF_CHARS {
      return #err(#InvalidInput("accountId is invalid"))
    };
    payoutAccounts.add(contractor, { account with updatedAt = Time.now() });
    #ok(())
  };

  /// The caller's own payout account, if they started setting one up.
  public query (msg) func getMyPayoutAccount() : async ?Types.PayoutAccount {
    payoutAccounts.get(msg.caller)
  };

  /// Relay only: a contractor's payout account (null for anyone else).
  public query (msg) func relayGetPayoutAccount(contractor : Principal) : async ?Types.PayoutAccount {
    if not isPaymentRelay(msg.caller) { return null };
    payoutAccounts.get(contractor)
  };

  /// Whether each contractor can be paid in the app, as (principal, ready)
  /// pairs. Open to any caller, like a contractor's profile. At most 100.
  public query func getPayoutReady(contractors : [Principal]) : async [(Principal, Bool)] {
    let out = List.empty<(Principal, Bool)>();
    for c in contractors.sliceToArray(0, Nat.min(contractors.size(), JobPayments.MAX_LOOKUP)).values() {
      out.add((c, switch payoutAccounts.get(c) { case ?a { a.transfersActive } case null { false } }))
    };
    out.toArray()
  };

  /// The accepted quote, its request and the contractor's ready account, or why
  /// it can't be paid in the app by `payer`.
  private func payable(quoteId : Text, payer : Principal) : Result.Result<(Types.Quote, Types.QuoteRequest, Types.PayoutAccount), Types.Error> {
    let (q, r) = switch acceptedQuote(quoteId) { case #err(e) { return #err(e) } case #ok(x) { x } };
    if not isRequester(r, payer) { return #err(#NotAuthorized) };
    if paymentInProgress(quoteId) {
      return #err(#InvalidInput(switch jobPayments.get(quoteId) {
        case ?{ status = #Paid } { "This job is already paid" }
        case _ { "A bank payment for this job is already on its way" }
      }))
    };
    let a = switch payoutAccounts.get(q.contractor) {
      case ?a { a }
      case null { return #err(#InvalidInput("This contractor hasn't set up payments in HomeGentic yet")) }
    };
    if not a.transfersActive { return #err(#InvalidInput("This contractor's payment setup isn't finished yet")) };
    #ok((q, r, a))
  };

  /// True when money for the job has moved or is moving (#Processing or #Paid).
  private func paymentInProgress(quoteId : Text) : Bool {
    switch jobPayments.get(quoteId) {
      case ?p { p.status == #Paid or p.status == #Processing }
      case null { false }
    }
  };

  /// Relay only: `payer` wants to pay `quoteId` in the app. Checks they are
  /// the request's homeowner, the quote is accepted and the contractor can be
  /// paid, holds any referral fee so the saved card isn't charged meanwhile,
  /// and returns the prices.
  public shared (msg) func relayPrepareJobPayment(quoteId : Text, payer : Principal) : async Result.Result<Types.PaymentTerms, Types.Error> {
    if not isPaymentRelay(msg.caller) { return #err(#NotAuthorized) };
    switch payable(quoteId, payer) { case #err(e) { return #err(e) } case #ok(_) {} };
    var referral = 0;
    var held = false;
    if canisterIds.feeCanisterId != "" {
      let res = try { await Canisters.fee(canisterIds.feeCanisterId).holdReferralFeeInApp(quoteId) } catch _ {
        return #err(#Unavailable("Payments are unavailable right now. Please try again."))
      };
      switch res {
        case #ok(?cents) { referral := cents; held := true }
        case #ok(null) {}
        case #err(_) { return #err(#Unavailable("Payments are unavailable right now. Please try again.")) }
      }
    };
    // Re-read after the await.
    switch payable(quoteId, payer) {
      case #ok((q, r, a)) {
        // ICPSwap audit F5: Stripe refuses a charge under 50¢ or one whose
        // fee is more than the charge, so don't start one (and give back the
        // hold, so the fee is charged the usual way).
        // A bid accepted before the F1 maximum existed is checked here too.
        if not Money.validBid(q.amount) or not Money.chargeable(q.amount, referral) {
          if held and not paymentInProgress(quoteId) {
            try { ignore await Canisters.fee(canisterIds.feeCanisterId).releaseReferralFeeInApp(quoteId) } catch _ {}
          };
          return #err(#InvalidInput(
            if q.amount > Money.MAX_BID_CENTS { "This job's price is above what can be paid in the app. Please pay your contractor directly." }
            else { "This job is too small to pay in the app. Please pay your contractor directly." }
          ))
        };
        #ok({
          quoteId;
          requestId = r.id;
          contractor = q.contractor;
          homeowner = r.homeowner;
          accountId = a.accountId;
          bidCents = q.amount;
          cardCents = JobPayments.cardPrice(q.amount);
          referralFeeCents = referral
        })
      }
      case #err(e) {
        // S-9: the payment can't go ahead after all, so the hold just taken
        // would only delay the usual charge. A payment already on its way
        // keeps it.
        if held and not paymentInProgress(quoteId) {
          try { ignore await Canisters.fee(canisterIds.feeCanisterId).releaseReferralFeeInApp(quoteId) } catch _ {}
        };
        #err(e)
      }
    }
  };

  /// Relay only: a checkout was opened for the terms relayPrepareJobPayment
  /// gave. Replaces an earlier Started or Failed attempt; the replaced
  /// checkout is remembered, so a payment made through it still counts (S-2).
  public shared (msg) func relayRecordJobPayment(
    quoteId : Text,
    payer : Principal,
    method : Types.JobPaymentMethod,
    referralFeeCents : Nat,
    checkoutRef : Text
  ) : async Result.Result<Types.JobPayment, Types.Error> {
    if not isPaymentRelay(msg.caller) { return #err(#NotAuthorized) };
    if checkoutRef.size() == 0 or checkoutRef.size() > JobPayments.MAX_REF_CHARS { return #err(#InvalidInput("checkoutRef is invalid")) };
    let (q, r, _) = switch payable(quoteId, payer) { case #err(e) { return #err(e) } case #ok(x) { x } };
    if not Money.validBid(q.amount) or not Money.chargeable(JobPayments.amountFor(method, q.amount), JobPayments.platformFee(method, q.amount, referralFeeCents)) or referralFeeCents > q.amount {
      return #err(#InvalidInput("referralFeeCents is invalid"))
    };
    let now = Time.now();
    let p : Types.JobPayment = {
      quoteId;
      requestId = r.id;
      contractor = q.contractor;
      homeowner = r.homeowner;
      method;
      bidCents = q.amount;
      amountCents = JobPayments.amountFor(method, q.amount);
      platformFeeCents = JobPayments.platformFee(method, q.amount, referralFeeCents);
      referralFeeCents;
      status = #Started;
      checkoutRef;
      paymentRef = "";
      createdAt = now;
      updatedAt = now
    };
    jobPayments.add(quoteId, p);
    let earlier = (checkoutAttempts.get(quoteId) ?? []).filter(func(a : JobPayments.CheckoutAttempt) : Bool { a.checkoutRef != checkoutRef });
    let kept = if earlier.size() >= JobPayments.MAX_ATTEMPTS { earlier.sliceToArray(earlier.size() - JobPayments.MAX_ATTEMPTS + 1 : Int, earlier.size()) } else { earlier };
    checkoutAttempts.add(quoteId, kept.concat([{ checkoutRef; method; referralFeeCents; recordedAt = now }]));
    #ok(p)
  };

  private func notifyPayment(p : Types.JobPayment) {
    let amountLabel = "$" # (p.bidCents / 100).toText();
    switch p.status {
      case #Processing { notify(NotifyKinds.JOB_PAYMENT_PROCESSING, ?p.contractor, p.quoteId, amountLabel) }
      case #Paid {
        notify(NotifyKinds.JOB_PAYMENT_PAID, ?p.contractor, p.quoteId, amountLabel);
        notify(NotifyKinds.JOB_PAYMENT_RECEIPT, ?p.homeowner, p.requestId, amountLabel)
      }
      case #Failed { notify(NotifyKinds.JOB_PAYMENT_FAILED, ?p.homeowner, p.requestId, amountLabel) }
      case #Started {}
    }
  };

  /// Settle a paid payment's referral fee on the fee canister. Idempotent:
  /// the fee canister answers the same for the same payment, so a retried
  /// event settles a fee a failed call left open (S-1, security audit
  /// 2026-11-30) and reports a refund that is still owed again.
  private func settleFee(p : Types.JobPayment) : async* Result.Result<Types.PaymentUpdate, Types.Error> {
    let none = { payment = p; refundCents = 0; refundPayment = false };
    if canisterIds.feeCanisterId == "" or p.referralFeeCents == 0 { return #ok(none) };
    let settled = try { await Canisters.fee(canisterIds.feeCanisterId).settleReferralFeeInApp(p.quoteId, "inapp:" # p.paymentRef) } catch _ {
      return #err(#Unavailable("Could not record the referral fee"))
    };
    switch settled {
      case #ok(true) { #ok(none) }
      case #ok(false) { #ok({ none with refundCents = p.referralFeeCents }) }
      case #err(_) { #err(#Unavailable("Could not record the referral fee")) }
    }
  };

  /// Relay only: Stripe reported a checkout's progress. #Paid settles the
  /// referral fee on the fee canister; when it had already been paid another
  /// way, refundCents says how much of HomeGentic's share to give back. A
  /// payment through a checkout this job no longer needs comes back with
  /// refundPayment = true. Repeating an update is harmless, and a repeat
  /// after a failed fee call finishes the settlement.
  public shared (msg) func relayUpdateJobPayment(
    quoteId : Text,
    checkoutRef : Text,
    status : Types.JobPaymentStatus,
    paymentRef : Text
  ) : async Result.Result<Types.PaymentUpdate, Types.Error> {
    if not isPaymentRelay(msg.caller) { return #err(#NotAuthorized) };
    if paymentRef.size() > JobPayments.MAX_REF_CHARS { return #err(#InvalidInput("paymentRef is invalid")) };
    let p = switch jobPayments.get(quoteId) { case null { return #err(#NotFound) } case ?p { p } };
    let attempt = (checkoutAttempts.get(quoteId) ?? []).find(func(a : JobPayments.CheckoutAttempt) : Bool { a.checkoutRef == checkoutRef });
    let unchanged = { payment = p; refundCents = 0; refundPayment = false };
    switch JobPayments.step(p, attempt, checkoutRef, status, paymentRef, Time.now()) {
      case #invalid(m) { #err(#InvalidInput(m)) }
      case #unchanged { #ok(unchanged) }
      case #duplicate { #ok({ unchanged with refundPayment = true }) }
      case #settleAgain { await* settleFee(p) }
      case #apply(next) {
        jobPayments.add(quoteId, next);
        notifyPayment(next);
        switch next.status {
          case #Paid { await* settleFee(next) }
          case #Failed {
            if canisterIds.feeCanisterId != "" and next.referralFeeCents > 0 {
              try { ignore await Canisters.fee(canisterIds.feeCanisterId).releaseReferralFeeInApp(quoteId) } catch _ {}
            };
            #ok({ unchanged with payment = next })
          }
          case _ { #ok({ unchanged with payment = next }) }
        }
      }
    }
  };

  /// The in-app payments on these quotes the caller can see: the contractor,
  /// the homeowner, admins and the payment relay. At most 100 ids.
  public query (msg) func getJobPayments(quoteIds : [Text]) : async [Types.JobPayment] {
    let out = List.empty<Types.JobPayment>();
    let privileged = isPaymentRelay(msg.caller) or isNotifier(msg.caller);
    for id in quoteIds.sliceToArray(0, Nat.min(quoteIds.size(), JobPayments.MAX_LOOKUP)).values() {
      switch jobPayments.get(id) {
        case ?p {
          let homeowner = switch requests.get(p.requestId) { case ?r { isRequester(r, msg.caller) } case null { false } };
          if privileged or p.contractor == msg.caller or homeowner { out.add(p) }
        }
        case null {}
      }
    };
    out.toArray()
  }

}
