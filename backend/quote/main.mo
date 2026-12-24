/**
 * HomeGentic Quote Canister
 * Quote request / submission system with tier-based rate limiting.
 * Homeowners post requests; contractors submit quotes; homeowner accepts one.
 */

import Array "mo:core/Array";
import Debug "mo:core/Debug";
import Blob "mo:core/Blob";
import List "mo:core/List";
import Map "mo:core/Map";
import Int "mo:core/Int";
import Iter "mo:core/Iter";
import Nat "mo:core/Nat";
import Nat8 "mo:core/Nat8";
import Option "mo:core/Option";
import Principal "mo:core/Principal";
import Result "mo:core/Result";
import Text "mo:core/Text";
import Time "mo:core/Time";
import ServiceTypes "../shared/ServiceType";
import ServiceSubtypes "../shared/ServiceSubtype";
import Notify "../shared/Notify";
import Index "../shared/Index";
import RateLimit "../shared/RateLimit";
import Admin "../shared/Admin";
import Canisters "../shared/Canisters";
import ThresholdCost "../shared/ThresholdCost";
import Inspect "../shared/Inspect";
import ApiDoc "ApiDoc";
import Visits "Visits";
import JobPayments "JobPayments";
import Money "../shared/Money";
import NotifyKinds "../shared/NotifyKinds";

import Types "Types";
import SealedBidsMixin "mixins/SealedBids";
import VetKeysMixin "mixins/VetKeys";
import UsageSharingMixin "mixins/UsageSharing";
import VisitsMixin "mixins/Visits";
import ContractorAgentsMixin "mixins/ContractorAgents";
import PaymentsMixin "mixins/Payments";
import AccountDeletionMixin "mixins/AccountDeletion";
import QuotesMixin "mixins/Quotes";

actor Quote {

  // ─── Types ──────────────────────────────────────────────────────────────────

  public type ServiceType = Types.ServiceType;

  public type UrgencyLevel = Types.UrgencyLevel;

  public type RequestStatus = Types.RequestStatus;

  public type QuoteStatus = Types.QuoteStatus;

  public type SubscriptionTier = Types.SubscriptionTier;

  public type QuoteRequest = Types.QuoteRequest;

  public type SealedBid = Types.SealedBid;

  public type RevealedBid = Types.RevealedBid;

  public type Quote = Types.Quote;

  public type Error = Types.Error;

  public type SealedBidReveal = Types.SealedBidReveal;

  public type UsageCategory = Types.UsageCategory;

  public type UsageMonth = Types.UsageMonth;

  public type UsageSeries = Types.UsageSeries;

  public type UsageSummary = Types.UsageSummary;

  public type LocalPriceStats = Types.LocalPriceStats;

  public type VisitSlot = Types.VisitSlot;
  public type VisitStatus = Types.VisitStatus;
  public type VisitBooking = Types.VisitBooking;

  public type AgentScope = Types.AgentScope;

  public type AgentStamp = Types.AgentStamp;

  public type AgentActivity = Types.AgentActivity;

  public type AgentQuoteView = Types.AgentQuoteView;

  public type PayoutAccount = Types.PayoutAccount;
  public type JobPaymentMethod = Types.JobPaymentMethod;
  public type JobPaymentStatus = Types.JobPaymentStatus;
  public type JobPayment = Types.JobPayment;
  public type PaymentTerms = Types.PaymentTerms;
  public type PaymentUpdate = Types.PaymentUpdate;

  public type Metrics = Types.Metrics;

  // ─── Stable State ────────────────────────────────────────────────────────────

  private var isPaused : Bool;
  private var pauseExpiryNs : ?Int;
  private var adminListEntries : [Principal];
  /// H-20: Bootstrap nonce — must be set via setBootstrapNonce() before the
  /// first addAdmin() call. Consumed on first successful use.
  private var bootstrapNonce : ?Text;
  /// Payment canister ID — set post-deploy via setPaymentCanisterId().
  /// When set, createQuoteRequest() cross-calls getTierForPrincipal(); without it every
  /// caller is treated as #Free (fail closed).
  private var payCanisterId : Text;
  /// Property canister ID — set post-deploy via setPropertyCanisterId().
  /// When set, quote creation uses the property owner's tier when the caller
  /// is a delegated manager, so managers don't need their own subscription.
  private var propCanisterId : Text;
  /// Contractor canister ID — set post-deploy via setContractorCanisterId().
  /// When set, getOpenRequestsForMe() filters requests by the caller's serviceZips.
  private var contrCanisterId : Text;
  /// Fee canister ID — set post-deploy via setFeeCanisterId(). When set, a
  /// contractor without ContractorPro needs a saved card to bid, and each of
  /// their bids and acceptances is recorded for the 3% referral fee.
  private var feeCanisterId : Text;

  private var reqCounter : Nat;
  private var quoteCounter : Nat;
  private var sealedBidCounter : Nat;

  // ─── Stable State ────────────────────────────────────────────────────────────

  private let requests : Map.Map<Text, QuoteRequest>;
  private let quotes : Map.Map<Text, Quote>;
  private let contractorRateLimits : Map.Map<Principal, (Nat, Int)>;
  private let sealedBids : Map.Map<Text, SealedBid>;
  private let sealedBidsByRequest : Map.Map<Text, [Text]>;
  private let sealedBidsByContractor : Map.Map<Text, Text>;
  /// CD-6: a contractor's sealed bid ids, so deleteMyData doesn't scan every bid.
  private transient let sealedBidsByBidder = Index.build(sealedBids, func(b : SealedBid) : ?Text { ?b.contractor.toText() });
  private let revealedBids : Map.Map<Text, [RevealedBid]>;
  /// requestId → usage the homeowner chose to share with contractors.
  private let usageSummaries : Map.Map<Text, UsageSummary>;
  /// #721: requestId → subtype key ("Septic", see shared/ServiceSubtype.mo)
  /// for #Other requests. A side map, since a new QuoteRequest field is not
  /// stable-compatible and a new ServiceType tag would break installed
  /// clients' Candid. Entries go with the requester's account (deleteMyData).
  private let requestSubtypes : Map.Map<Text, Text>;
  /// Visit times on accepted quotes: quoteId → booking. A side map, so the
  /// Quote record keeps its stable type. Entries go with the homeowner's
  /// request (deleteMyData).
  private let visitBookings : Map.Map<Text, VisitBooking>;
  /// Contractor agent keys (2026-11-30): quoteId → the agent that sent the
  /// quote, and quoteId → the agent that offered the current visit times.
  /// Homeowners who turned agent offers off (principal → when). Side maps,
  /// so no stored type changes; entries go with deleteMyData.
  private let quoteSentByAgent : Map.Map<Text, AgentStamp>;
  private let visitOfferedByAgent : Map.Map<Text, AgentStamp>;
  private let agentOffersOff : Map.Map<Principal, Int>;

  // Secondary indexes (transient, rebuilt on every upgrade). Writes to
  // `requests` / `quotes` go through putRequest / putQuote.
  private transient let requestsByHomeowner = Index.empty();
  /// Requests still taking bids (#Open or #Quoted), all under OPEN_KEY.
  private transient let openRequestIdx = Index.empty();
  private transient let OPEN_KEY = "open";
  private transient let requestIndexes : [Index.Keyed<QuoteRequest>] = Index.indexed(requests, [
    (requestsByHomeowner, func(r : QuoteRequest) : ?Text { ?r.homeowner.toText() }),
    (openRequestIdx, func(r : QuoteRequest) : ?Text {
      if r.status == #Open or r.status == #Quoted { ?OPEN_KEY } else { null }
    }),
  ]);
  private transient let quotesByRequest = Index.empty();
  private transient let quotesByContractor = Index.empty();
  private transient let quoteIndexes : [Index.Keyed<Quote>] = Index.indexed(quotes, [
    (quotesByRequest, func(q : Quote) : ?Text { ?q.requestId }),
    (quotesByContractor, func(q : Quote) : ?Text { ?q.contractor.toText() }),
  ]);

  private func putRequest(r : QuoteRequest) { Index.put(requests, requestIndexes, r.id, r) };
  private func putQuote(q : Quote) { Index.put(quotes, quoteIndexes, q.id, q) };

  private func openRequests() : Iter.Iter<QuoteRequest> {
    Index.records(openRequestIdx, OPEN_KEY, requests)
  };

  private func quotesFor(requestId : Text) : Iter.Iter<Quote> {
    Index.records(quotesByRequest, requestId, quotes)
  };

  /// Push-notification outbox read by the notification relay (see
  /// shared/Notify.mo). notifierEntries are the principals allowed to read it.
  private let notifyLog : Map.Map<Nat, Notify.Event>;
  private var notifyLatestSeq : Nat;
  private var notifierEntries : [Principal];

  /// In-app payments: the voice Worker's identity (paymentRelayEntries) opens
  /// checkouts and reports Stripe events.
  private var paymentRelayEntries : [Principal];
  private let payoutAccounts : Map.Map<Principal, PayoutAccount>;
  private let jobPayments : Map.Map<Text, JobPayment>;
  /// S-2 (security audit 2026-11-30): quoteId → the last checkouts opened
  /// for it, so a payment through a replaced checkout is still recognised.
  private let checkoutAttempts : Map.Map<Text, [JobPayments.CheckoutAttempt]>;
  /// S-6: propertyId → who sold it (written by property on a sale). A seller
  /// stops reading the home's quote records.
  private let homeSellers : Map.Map<Text, [Principal]>;

  // ─── vetKeys IBE (sealed-bid confidentiality) ─────────────────────────────────
  // Domain separator "hg-bid-v1" — must match the context used by @dfinity/vetkeys
  // on the frontend.  Changing this invalidates all existing ciphertexts.
  private transient let IBE_CONTEXT : Blob = Array.toBlob([
    0x68,
    0x67,
    0x2D,
    0x62,
    0x69,
    0x64,
    0x2D,
    0x76,
    0x31 // "hg-bid-v1"
  ]);
  /// vetKD master key. "test_key_1" is the IC's test key; production deploys set
  /// "key_1" via setVetkdKeyName (scripts/deploy.sh does this for ic). Stored —
  /// not a constant — so it can be changed without reinstalling.
  private var vetkdKeyName : Text;
  /// H2/V-1: vetkd_derive_key fee, as the IC prices it for this key (a flat
  /// 10B made every key_1 reveal fail). Unused cycles are refunded.
  private func vetkdDeriveCycles() : Nat { ThresholdCost.vetkdDerive(vetkdKeyName) };
  /// L1: per-request IBE identity. Contractors encrypt to the UTF-8 bytes of
  /// the requestId (not the homeowner principal), so one reveal key opens one
  /// request's bids only — and bidders never need the homeowner's principal.
  private func bidIdentity(requestId : Text) : Blob { requestId.encodeUtf8() };

  /// CD-3 (cycle-drain audit 2026-10-31): each reveal is one vetKD derive
  /// (~26B cycles on key_1). Once the window has closed the bids never
  /// change, so a few reveals per request a day are plenty; the canister-wide
  /// budget bounds spend across every account. Transient: these counts reset
  /// on upgrade (reviewing-motoko S2), and they change no stable type.
  private transient let MAX_REVEALS_PER_REQUEST_PER_DAY : Nat = 5;
  /// CD-17/CD-18 (cycle-drain audit 2026-12-16): Pro has unlimited open
  /// requests, so the per-request cap let one account use the whole
  /// canister-wide budget (then 500, ~$17.6/day) every day. Now a homeowner
  /// gets 10 reveals a day across all their requests, may open 5 sealed-bid
  /// requests a day, and the canister-wide total is 100 (~$3.5/day at most).
  private transient let MAX_REVEALS_PER_HOMEOWNER_PER_DAY : Nat = 10;
  private transient let MAX_SEALED_REQUESTS_PER_DAY : Nat = 5;
  private transient let MAX_REVEALS_PER_DAY_TOTAL : Nat = 100;
  private transient let revealsByRequest = Map.empty<Text, (Nat, Int)>();
  private transient let revealsByHomeowner = Map.empty<Principal, (Nat, Int)>();
  private transient let revealBudget = ThresholdCost.newBudget();
  /// CD-3: a sealed-bid window shorter than this only served to reach the
  /// reveal step (and its vetKD derive) sooner.
  private transient let MIN_SEALED_WINDOW_NS : Int = 3_600_000_000_000;
  private transient let REVEAL_DAY_NS : Int = 86_400_000_000_000;
  /// M2: an IBE ciphertext of a 4-byte amount is ~150 bytes.
  private transient let MAX_CIPHERTEXT_BYTES : Nat = 1024;
  /// Longest timeline a quote or sealed bid may give (3 years). The argument is
  /// an unbounded Nat and is stored, so it is capped (cycle-drain advice review
  /// 2026-12-17).
  private transient let MAX_TIMELINE_DAYS : Nat = 1_095;
  private transient let TIMELINE_TOO_LONG : Text = "Timeline can be at most 1,095 days";

  type VetKdCurve = Types.VetKdCurve;
  type VetKdKeyId = Types.VetKdKeyId;
  type VetKdPublicKeyRequest = Types.VetKdPublicKeyRequest;
  type VetKdPublicKeyResponse = Types.VetKdPublicKeyResponse;
  type VetKdDeriveKeyRequest = Types.VetKdDeriveKeyRequest;
  type VetKdDeriveKeyResponse = Types.VetKdDeriveKeyResponse;

  transient let managementCanister : actor {
    vetkd_public_key : VetKdPublicKeyRequest -> async VetKdPublicKeyResponse;
    vetkd_derive_key : VetKdDeriveKeyRequest -> async VetKdDeriveKeyResponse
  } = actor "aaaaa-aa";

  // ─── Private Helpers ─────────────────────────────────────────────────────────

  private transient let oneDayNs : Int = 24 * 60 * 60 * 1_000_000_000;
  private transient let dailyQuoteLimit : Nat = 20;

  // ─── Rate Limit (cycle-drain protection) ────────────────────────────────────

  private let updateCallLimits : Map.Map<Text, (Nat, Int)>;
  /// Admin-adjustable rate limit — default 30/min.
  private var maxUpdatesPerMin : Nat;
  // ── Ingress inspection ────────────────────────────────────────────────────
  /// Reject anonymous callers and zero-byte payloads before execution.
  /// Empty payload cannot be valid Candid for any method that takes a struct
  /// argument — these are probe / garbage calls that waste cycles.
  system func inspect({
    caller : Principal;
    arg : Blob;
    msg : {
      #acceptQuote : Any;
      #addAdmin : Any;
      #addNotifier : Any;
      #addPaymentRelay : Any;
      #agentGetMyQuotes : Any;
      #agentGetOpenRequests : Any;
      #agentOfferVisitTimes : Any;
      #agentSubmitQuote : Any;
      #askForNewVisitTimes : Any;
      #attachUsageSummary : Any;
      #bookVisitTime : Any;
      #cancelQuoteRequest : Any;
      #cancelVisit : Any;
      #cardPriceFor : Any;
      #closeQuoteRequest : Any;
      #createQuoteRequest : Any;
      #createSealedBidRequest : Any;
      #deleteMyData : Any;
      #getAgentActivity : Any;
      #getAgentOffersAllowed : Any;
      #getApiDoc : Any;
      #getIbePublicKey : Any;
      #getJobPayments : Any;
      #getLocalPriceStats : Any;
      #getMetrics : Any;
      #getMyBid : Any;
      #getMyPayoutAccount : Any;
      #getMyQuoteRequests : Any;
      #getMyQuotes : Any;
      #getNotificationEvents : Any;
      #getOpenRequests : Any;
      #getOpenRequestsForMe : Any;
      #getOpenRequestsPage : Any;
      #getPayoutReady : Any;
      #getQuoteRequest : Any;
      #getQuoteRequestSubtypes : Any;
      #getQuotesForRequest : Any;
      #getRevealedBids : Any;
      #getUsageSummary : Any;
      #getVetkdKeyName : Any;
      #getVisitBookings : Any;
      #hasBidFrom : Any;
      #offerVisitTimes : Any;
      #pause : Any;
      #propertyTransferred : Any;
      #relayGetPayoutAccount : Any;
      #relayPrepareJobPayment : Any;
      #relayRecordJobPayment : Any;
      #relaySetPayoutAccount : Any;
      #relayUpdateJobPayment : Any;
      #removeAdmin : Any;
      #removeNotifier : Any;
      #removePaymentRelay : Any;
      #removeUsageSummary : Any;
      #revealBids : Any;
      #revealBidsEncrypted : Any;
      #setAgentOffersAllowed : Any;
      #setBootstrapNonce : Any;
      #setContractorCanisterId : Any;
      #setFeeCanisterId : Any;
      #setPaymentCanisterId : Any;
      #setPropertyCanisterId : Any;
      #setQuoteRequestSubtype : Any;
      #setUpdateRateLimit : Any;
      #setVetkdKeyName : Any;
      #submitQuote : Any;
      #submitSealedBid : Any;
      #unpause : Any
    }
  }) : Bool {
    // CD-19 (cycle-drain audit 2026-12-16; every plain query since 2026-12-17):
    // clients call these as queries, which cost us nothing. Sent as an update,
    // one would run on every replica at our expense, so it is refused here.
    switch msg {
      case (#getQuoteRequest _ or #getOpenRequests _ or #getOpenRequestsPage _
        or #getMyQuoteRequests _ or #getLocalPriceStats _ or #getMyQuotes _
        or #getQuotesForRequest _ or #getMyBid _ or #getRevealedBids _
        or #getQuoteRequestSubtypes _ or #getVisitBookings _ or #getAgentActivity _
        or #getAgentOffersAllowed _ or #cardPriceFor _ or #getMyPayoutAccount _
        or #relayGetPayoutAccount _ or #getPayoutReady _ or #getJobPayments _
        or #getVetkdKeyName _ or #getNotificationEvents _ or #hasBidFrom _ or #getMetrics _
        or #getApiDoc _) { return false }
      case _ {}
    };
    // A caller that has used its per-minute update allowance is refused before
    // the ingress fee is charged. The methods would refuse it anyway.
    if overUpdateLimit(caller) { return false };
    // CD-26: 64 KiB for methods that take free text, records or lists, 8 KiB
    // for the rest (scripts/ci/inspect-gate.mjs sorts them by parameter type).
    let max = switch msg {
      case (#createQuoteRequest _ or #createSealedBidRequest _ or #submitSealedBid _
        or #revealBidsEncrypted _ or #attachUsageSummary _ or #setQuoteRequestSubtype _
        or #offerVisitTimes _ or #agentOfferVisitTimes _ or #relaySetPayoutAccount _
        or #relayRecordJobPayment _ or #relayUpdateJobPayment _) { Inspect.MAX_ARG_BYTES }
      case _ { Inspect.MAX_SMALL_ARG_BYTES }
    };
    Inspect.accept(caller, arg, max)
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

  private func isAdmin(caller : Principal) : Bool {
    Admin.contains(adminListEntries, caller)
  };

  private func isNotifier(p : Principal) : Bool {
    Admin.contains(notifierEntries, p)
  };

  private func notify(kind : Text, recipient : ?Principal, refId : Text, summary : Text) {
    notifyLatestSeq := Notify.record(notifyLog, notifyLatestSeq, kind, recipient, refId, summary)
  };

  private func requireActive(caller : Principal) : Result.Result<(), Error> {
    if caller.isAnonymous() { return #err(#NotAuthorized) };
    if Admin.pausedNow(isPaused, pauseExpiryNs, Time.now()) { return #err(#Paused) };
    if not tryConsumeUpdateSlot(caller) {
      return #err(#RateLimited)
    };
    #ok(())
  };

  type ContractorStats = Types.ContractorStats;

  /// Registered-contractor stats from the contractor canister (null = not a contractor).
  /// #Unavailable when the contractor canister didn't answer (M-4).
  private func contractorStats(p : Principal) : async* Result.Result<?ContractorStats, Error> {
    let contrActor = actor (contrCanisterId) : actor {
      getContractorStats : shared query (Principal) -> async ?ContractorStats
    };
    try { #ok(await contrActor.getContractorStats(p)) }
    catch _ { #err(#Unavailable(Canisters.unavailable("contractor"))) }
  };

  /// Whether a request is visible to a contractor: service-zip match, then the
  /// homeowner's quality thresholds (verified contractors bypass thresholds).
  private func contractorMatches(r : QuoteRequest, s : ContractorStats) : Bool {
    // Zip filter: if contractor has no serviceZips, they see all zips
    let zipOk : Bool = if s.serviceZips.size() == 0 { true }
    else {
      switch r.zipCode {
        case null { true }
        case ?zip { Option.isSome(s.serviceZips.find(func(z) { z == zip })) }
      }
    };
    if not zipOk { return false };

    // Verified contractors bypass all quality thresholds
    if s.isVerified { return true };

    switch r.minTrustScore {
      case null {}
      case ?minT { if s.trustScore < minT { return false } }
    };
    switch r.minJobsCompleted {
      case null {}
      case ?minJ { if s.jobsCompleted < minJ { return false } }
    };
    switch r.minReviews {
      case null {}
      case ?minR { if s.reviewCount < minR { return false } }
    };
    true
  };

  /// Property-ownership check against the property canister (caller == owner
  /// when it is not wired, local dev). A property canister
  /// that didn't answer is #Unavailable, not an opaque reject (M-4).
  private func authorize(propertyId : Text, owner : Principal, caller : Principal, requireWrite : Bool) : async* Result.Result<(), Error> {
    if propCanisterId == "" { return if caller == owner { #ok(()) } else { #err(#NotAuthorized) } };
    await* Canisters.authorize(propCanisterId, propertyId, caller, requireWrite)
  };

  /// L8/H1: strangers (contractors browsing leads) don't get the homeowner
  /// principal or propertyId — either resolves to a street address via the
  /// property canister. The homeowner and admins see the full record.
  /// The notification relay (a notifier) sees the homeowner too, so it never
  /// sends a homeowner who is also a contractor a lead for their own request.
  private func redactFor(r : QuoteRequest, caller : Principal) : QuoteRequest {
    if isRequester(r, caller) or isAdmin(caller) or isNotifier(caller) { r }
    else { { r with propertyId = ""; homeowner = Principal.anonymous() } }
  };

  /// M1: the caller must own or manage (write access) the property before a
  /// request is created against it. Without the property canister (local dev
  /// only — deploy.sh always wires it) there is nothing to check against.
  private func canCreateFor(propertyId : Text, caller : Principal) : async* Result.Result<(), Error> {
    if propCanisterId == "" { return #ok(()) };
    await* Canisters.authorize(propCanisterId, propertyId, caller, true)
  };

  /// M2: only registered contractors the request is visible to (zip + quality
  /// thresholds) may bid. Without the contractor canister (local dev only —
  /// deploy.sh always wires it) the gate can't be evaluated.
  private func canBidOn(r : QuoteRequest, caller : Principal) : async* Result.Result<(), Error> {
    if caller == r.homeowner { return #err(#NotAuthorized) };
    if contrCanisterId == "" { return #ok(()) };
    switch (await* contractorStats(caller)) {
      case #err(e) { #err(e) }
      case #ok(null) { #err(#NotAuthorized) }
      case #ok(?st) { if contractorMatches(r, st) { #ok(()) } else { #err(#NotAuthorized) } }
    }
  };

  /// The tier that limits a request on `propertyId`: the property owner's when
  /// a manager creates it, so managers don't need their own paid plan. Free
  /// when payment isn't wired (fail closed); #Unavailable when a callee
  /// didn't answer (M-4).
  private func requestTier(propertyId : Text, caller : Principal) : async* Result.Result<SubscriptionTier, Error> {
    let effective : Principal = if propCanisterId != "" {
      switch (await* Canisters.ownerOf(propCanisterId, propertyId)) {
        case #err(e) { return #err(e) }
        case #ok(?owner) { owner }
        case #ok(null) { caller }
      }
    } else { caller };
    if payCanisterId == "" { return #ok(#Free) };
    await* Canisters.tierOf(payCanisterId, effective)
  };

  private func nextReqId() : Text {
    reqCounter += 1;
    "REQ_" # reqCounter.toText()
  };

  private func nextQuoteId() : Text {
    quoteCounter += 1;
    "QUOTE_" # quoteCounter.toText()
  };

  private func nextSealedBidId() : Text {
    sealedBidCounter += 1;
    "SB_" # sealedBidCounter.toText()
  };

  /// Decode little-endian Nat8 bytes back to Nat (mock vetKeys IBE decryption).
  /// In production: call vetkd_derive_key to get IBE private key, then decrypt.
  private func mockDecryptBytes(ciphertext : [Nat8]) : Nat {
    var result : Nat = 0;
    var multiplier : Nat = 1;
    for byte in ciphertext.values() {
      result := result + byte.toNat() * multiplier;
      multiplier *= 256
    };
    result
  };

  /// Encode Nat to little-endian Nat8 bytes (mock client-side IBE encryption).
  private func _mockEncryptBytes(amount : Nat) : [Nat8] {
    if amount == 0 { return [0] };
    var n = amount;
    var bytes : [Nat8] = [];
    while n > 0 {
      bytes := bytes.concat([Nat.toNat8(n % 256)]);
      n /= 256
    };
    bytes
  };

  /// Count open requests for a homeowner.
  private func countOpenRequests(homeowner : Principal) : Nat {
    var n = 0;
    for r in Index.records(requestsByHomeowner, homeowner.toText(), requests) {
      if r.status == #Open { n += 1 }
    };
    n
  };

  /// CD-16 (cycle-drain audit 2026-12-16): every new request alerts each
  /// matching contractor (push and email), and cancelling frees the open slot,
  /// so the open-request limit alone let one account create and cancel
  /// requests all day. This caps requests created per homeowner per rolling
  /// day, cancelled and sealed ones included. Counted from the stored
  /// requests, so it needs no new state.
  private transient let MAX_NEW_REQUESTS_PER_DAY_FREE : Nat = 5;
  private transient let MAX_NEW_REQUESTS_PER_DAY_PAID : Nat = 20;
  private transient let NEW_REQUEST_WINDOW_NS : Int = 86_400_000_000_000;

  private func newRequestDailyLimit(tier : SubscriptionTier) : Nat {
    if tier == #Free { MAX_NEW_REQUESTS_PER_DAY_FREE } else { MAX_NEW_REQUESTS_PER_DAY_PAID }
  };

  private func requestsCreatedToday(homeowner : Principal, now : Int) : Nat {
    var n = 0;
    for r in Index.records(requestsByHomeowner, homeowner.toText(), requests) {
      if now - r.createdAt < NEW_REQUEST_WINDOW_NS { n += 1 }
    };
    n
  };

  private func sealedRequestsCreatedToday(homeowner : Principal, now : Int) : Nat {
    var n = 0;
    for r in Index.records(requestsByHomeowner, homeowner.toText(), requests) {
      if r.closeAt != null and now - r.createdAt < NEW_REQUEST_WINDOW_NS { n += 1 }
    };
    n
  };

  /// The refusal for a homeowner at `limit` new requests today, or null.
  private func dailyRequestCapError(homeowner : Principal, limit : Nat) : ?Error {
    if requestsCreatedToday(homeowner, Time.now()) < limit { return null };
    ?#InvalidInput("You can open " # limit.toText() # " new quote requests a day. Please try again tomorrow.")
  };

  /// Max concurrent open requests for a tier. 0 = blocked/unlimited sentinel — see callers.
  /// #Pro is the single homeowner plan ($59/year), with unlimited requests.
  private func tierOpenLimit(tier : SubscriptionTier) : Nat {
    switch tier {
      case #Free { 3 }
      case #Pro { 999_999 } // effectively unlimited
      case #ContractorFree { 999_999 } // effectively unlimited for contractors
      case #ContractorPro { 999_999 } // effectively unlimited
    }
  };

  /// Returns true and bumps the counter if the contractor is under their daily limit.
  /// Resets the window when 24 h have elapsed.
  private func tryConsumeSubmissionSlot(contractor : Principal) : Bool {
    let now = Time.now();
    switch contractorRateLimits.get(contractor) {
      case null {
        contractorRateLimits.add(contractor, (1, now));
        true
      }
      case ?(count, windowStart) {
        if now - windowStart >= oneDayNs {
          // new day — reset window
          contractorRateLimits.add(contractor, (1, now));
          true
        } else if count >= dailyQuoteLimit {
          false
        } else {
          contractorRateLimits.add(contractor, (count + 1, windowStart));
          true
        }
      }
    }
  };

  private func openRequestsFor(caller : Principal) : async* [QuoteRequest] {
    let allOpen = openRequests().map(func(r) { redactFor(r, caller) }).toArray(

    );

    if Text.size(contrCanisterId) == 0 { return allOpen };

    let stats = switch (await* contractorStats(caller)) {
      case #ok(st) { st }
      case #err(_) { return [] } // contractor canister didn't answer: show nothing rather than unfiltered leads
    };

    switch stats {
      case null {
        // Not registered as a contractor — no zip or quality filtering
        allOpen
      }
      case ?s {
        allOpen.filter(func(r : QuoteRequest) : Bool { contractorMatches(r, s) })
      }
    }
  };

  /// Whether `caller`'s bid carries the referral fee (the plan at bid time
  /// decides), or why they can't bid yet. No fee while `fee` isn't wired.
  private func referralGate(caller : Principal) : async* Result.Result<Bool, Error> {
    if feeCanisterId == "" { return #ok(false) };
    let tier : SubscriptionTier = if payCanisterId != "" {
      switch (await* Canisters.tierOf(payCanisterId, caller)) {
        case #err(e) { return #err(e) }
        case #ok(t) { t }
      }
    } else { #ContractorFree };
    if tier == #ContractorPro { return #ok(false) };
    let allowed = try { await Canisters.fee(feeCanisterId).referralBidAllowed(caller) }
                  catch _ { return #err(#Unavailable(Canisters.unavailable("fee"))) };
    switch allowed {
      case #ok { #ok(true) }
      case #needsCard { #err(#InvalidInput("Save a card for the 3% referral fee before you bid (Settings, Subscription on the HomeGentic website).")) }
      case #overdue { #err(#InvalidInput("A referral fee invoice is more than 30 days overdue. Pay it (Settings, Subscription) to bid again.")) }
    }
  };

  /// Tells `fee` about a bid that carries the referral fee. A failed call is
  /// printed, not returned: the bid is already stored.
  private func recordReferralBid(q : Quote, req : QuoteRequest) : async* () {
    try {
      switch (await Canisters.fee(feeCanisterId).recordReferralBid({
        quoteId = q.id;
        requestId = req.id;
        contractor = q.contractor;
        homeowner = req.homeowner;
        propertyId = req.propertyId;
        serviceType = ServiceTypes.toText(req.serviceType);
        bidCents = q.amount;
        bidAt = q.createdAt
      })) {
        case #err(_) { Debug.print("quote: fee.recordReferralBid rejected " # q.id) }
        case #ok(()) {}
      }
    } catch _ { Debug.print("quote: fee.recordReferralBid failed " # q.id) }
  };

  private func submitQuoteAs(
    caller : Principal,
    requestId : Text,
    amount : Nat,
    timeline : Nat,
    validUntil : Time.Time
  ) : async* Result.Result<Quote, Error> {
    // M2: registered contractor the request is visible to (never the homeowner).
    switch requests.get(requestId) {
      case null { return #err(#NotFound) }
      case ?r0 { switch (await* canBidOn(r0, caller)) { case #err(e) { return #err(e) } case #ok(_) {} } }
    };
    let carriesFee = switch (await* referralGate(caller)) {
      case #err(e) { return #err(e) }
      case #ok(b) { b }
    };

    // Everything below re-reads state after the await (TOCTOU).
    switch requests.get(requestId) {
      case null { return #err(#NotFound) }
      case ?req {
        if req.status != #Open and req.status != #Quoted {
          return #err(#InvalidInput(
            if req.status == #Cancelled { "This request has been cancelled" }
            else { "Request is not open for quotes" }
          ))
        };
        // M2: one live quote per contractor per request.
        if (Option.isSome(quotesFor(requestId).find(func(q : Quote) : Bool {
          q.contractor == caller and q.status == #Pending
        }))) { return #err(#InvalidInput("You already have a pending quote on this request")) };
        if amount == 0 { return #err(#InvalidInput("Amount must be greater than 0")) };
        // ICPSwap audit F1: a bid drives the referral fee charged to a saved card.
        if not Money.validBid(amount) { return #err(#InvalidInput("Amount can be at most $1,000,000")) };
        if timeline == 0 { return #err(#InvalidInput("Timeline must be greater than 0")) };
        if timeline > MAX_TIMELINE_DAYS { return #err(#InvalidInput(TIMELINE_TOO_LONG)) };
        if validUntil <= Time.now() { return #err(#InvalidInput("validUntil must be in the future")) };

        // Enforce maxBids cap
        switch req.maxBids {
          case null {}
          case ?cap {
            var bidCount = 0;
            for q in quotesFor(requestId) {
              if q.status == #Pending {
                bidCount += 1
              }
            };
            if bidCount >= cap {
              return #err(#InvalidInput(
                "This request has reached its maximum number of bids (" # cap.toText() # ")"
              ))
            }
          }
        };

        if not tryConsumeSubmissionSlot(caller) {
          return #err(#InvalidInput(
            "Daily quote submission limit reached (20/day per contractor). Resets at midnight UTC."
          ))
        };

        let id = nextQuoteId();
        let q : Quote = {
          id;
          requestId;
          contractor = caller;
          amount;
          timeline;
          validUntil;
          status = #Pending;
          createdAt = Time.now()
        };
        putQuote(q);
        notify(NotifyKinds.QUOTE_RECEIVED, ?req.homeowner, requestId, ServiceTypes.toText(req.serviceType));

        // Advance request status to #Quoted if still #Open
        if req.status == #Open {
          let updated : QuoteRequest = {
            id = req.id;
            propertyId = req.propertyId;
            homeowner = req.homeowner;
            serviceType = req.serviceType;
            description = req.description;
            urgency = req.urgency;
            status = #Quoted;
            createdAt = req.createdAt;
            closeAt = req.closeAt;
            zipCode = req.zipCode;
            minTrustScore = req.minTrustScore;
            minJobsCompleted = req.minJobsCompleted;
            minReviews = req.minReviews;
            maxBids = req.maxBids
          };
          putRequest(updated)
        };
        if carriesFee { await* recordReferralBid(q, req) };

        #ok(q)
      }
    }
  };

  // ─── Admin Functions ──────────────────────────────────────────────────────────

  /// Set the subscription tier for a principal.
  /// Called by an admin when a user's subscription changes.
  /// This is the only authoritative source for tier limits — callers cannot spoof.
  // ─── Subtypes of Other (#721) ─────────────────────────────────────────────────

  /// Most request ids getQuoteRequestSubtypes looks up in one call.
  private transient let MAX_SUBTYPE_LOOKUP = 200;

  /// Record what kind of #Other work the caller's own open request is for
  /// (a key from shared/ServiceSubtype.mo, e.g. "Septic"), or clear it with
  /// null. Only #Other requests take a subtype.
  public shared (msg) func setQuoteRequestSubtype(requestId : Text, subtype : ?Text) : async Result.Result<(), Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let r = switch requests.get(requestId) { case null { return #err(#NotFound) } case ?r { r } };
    if not isRequester(r, msg.caller) { return #err(#NotAuthorized) };
    if r.status != #Open and r.status != #Quoted {
      return #err(#InvalidInput("This request is no longer open"))
    };
    if r.serviceType != #Other {
      return #err(#InvalidInput("Only an Other request can have a subtype"))
    };
    switch subtype {
      case null { requestSubtypes.remove(requestId) }
      case ?k {
        if not ServiceSubtypes.isKey(k) { return #err(#InvalidInput("Unknown kind of work")) };
        requestSubtypes.add(requestId, k)
      }
    };
    #ok(())
  };

  /// The subtypes of these requests, as (requestId, subtype key) pairs.
  /// Requests without one, and unknown ids, are left out. Open to any caller,
  /// like the request's service type itself (getQuoteRequest). At most 200 ids.
  public query func getQuoteRequestSubtypes(requestIds : [Text]) : async [(Text, Text)] {
    let out = List.empty<(Text, Text)>();
    for id in requestIds.sliceToArray(0, Nat.min(requestIds.size(), MAX_SUBTYPE_LOOKUP)).values() {
      switch requestSubtypes.get(id) { case ?k { out.add((id, k)) } case null {} }
    };
    out.toArray()
  };

  /// The accepted quote and its request, or why there isn't one.
  private func acceptedQuote(quoteId : Text) : Result.Result<(Quote, QuoteRequest), Error> {
    let q = switch quotes.get(quoteId) { case null { return #err(#NotFound) } case ?q { q } };
    let r = switch requests.get(q.requestId) { case null { return #err(#NotFound) } case ?r { r } };
    if q.status != #Accepted { return #err(#InvalidInput("Visit times can only be set on an accepted quote")) };
    #ok((q, r))
  };

  private func bookingSummary(r : QuoteRequest) : Text { ServiceTypes.toText(r.serviceType) };

  private func offerVisitTimesAs(caller : Principal, quoteId : Text, slots : [VisitSlot], note : Text) : Result.Result<VisitBooking, Error> {
    let (q, r) = switch acceptedQuote(quoteId) { case #err(e) { return #err(e) } case #ok(x) { x } };
    if q.contractor != caller { return #err(#NotAuthorized) };
    let now = Time.now();
    switch Visits.validate(slots, note, now) { case ?m { return #err(#InvalidInput(m)) } case null {} };
    let booking : VisitBooking = {
      quoteId;
      requestId = q.requestId;
      status = #TimesOffered;
      offered = slots;
      booked = null;
      note;
      updatedAt = now
    };
    visitBookings.add(quoteId, booking);
    notify(NotifyKinds.VISIT_TIMES_OFFERED, ?r.homeowner, quoteId, bookingSummary(r));
    #ok(booking)
  };

  /// True when `caller` is the requester of the request behind `q` (and
  /// hasn't sold the home since).
  private func requesterOfQuote(q : Quote, caller : Principal) : Bool {
    switch requests.get(q.requestId) { case ?r { isRequester(r, caller) } case null { false } }
  };

  type ActingAgent = Types.ActingAgent;
  // ─── Home sales (S-6, security audit 2026-11-30) ──────────────────────────────

  /// True when `caller` asked for `r` and still holds the home: a seller
  /// stops reading the requests, quotes, visits and payments of a home they
  /// sold (as job does since X-8). Co-owners and managers act through the
  /// property canister (authorize), as before.
  private func isRequester(r : QuoteRequest, caller : Principal) : Bool {
    r.homeowner == caller and not soldHome(r.propertyId, caller)
  };

  private func soldHome(propertyId : Text, p : Principal) : Bool {
    switch homeSellers.get(propertyId) {
      case ?list { Option.isSome(list.find(func(x : Principal) : Bool { x == p })) }
      case null { false }
    }
  };

  /// The property canister reports that `from` sold `propertyId` to `to`.
  /// `from` stops reading the home's quote records; `to` loses any earlier
  /// mark, so buying a home back restores the view. Property canister and
  /// admins only.
  public shared (msg) func propertyTransferred(propertyId : Text, from : Principal, to : Principal) : async Result.Result<(), Error> {
    if msg.caller.toText() != propCanisterId and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    if propertyId.size() == 0 or propertyId.size() > 100 { return #err(#InvalidInput("invalid propertyId")) };
    let list = (homeSellers.get(propertyId) ?? []).filter(func(x : Principal) : Bool { x != from and x != to });
    let grown = if from == to { list } else { list.concat([from]) };
    // Keep the 100 most recent sellers of one home.
    let next = if grown.size() > 100 { grown.sliceToArray(grown.size() - 100 : Int, grown.size()) } else { grown };
    if next.size() == 0 { homeSellers.remove(propertyId) } else { homeSellers.add(propertyId, next) };
    #ok(())
  };

  // ─── Notification outbox ────────────────────────────────────────────────────

  /// Allow a principal (the notification relay's identity) to read the outbox.
  public shared (msg) func addNotifier(p : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    notifierEntries := Admin.add(notifierEntries, p);
    #ok(())
  };

  public shared (msg) func removeNotifier(p : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    notifierEntries := Admin.remove(notifierEntries, p);
    #ok(())
  };

  /// Outbox events with seq > afterSeq, oldest first (at most 200 per call).
  /// Notifiers and admins only.
  public query (msg) func getNotificationEvents(afterSeq : Nat, limit : Nat) : async Result.Result<Notify.Page, Error> {
    if not isNotifier(msg.caller) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    #ok(Notify.page(notifyLog, notifyLatestSeq, afterSeq, limit))
  };

  public shared (msg) func setUpdateRateLimit(n : Nat) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    maxUpdatesPerMin := n;
    #ok(())
  };

  /// H-20: Set the one-time bootstrap nonce before calling addAdmin() the first time.
  /// Ignored once the admin list is initialized, and can only be set once.
  public shared (msg) func setBootstrapNonce(nonce : Text) : async () {
    if Admin.canSetNonce(msg.caller, adminListEntries.size() > 0, bootstrapNonce) { bootstrapNonce := ?nonce }
  };

  /// Add an admin. First call requires the bootstrap nonce (H-20).
  public shared (msg) func addAdmin(newAdmin : Principal, nonce : Text) : async Result.Result<(), Error> {
    switch Admin.authorizeAdd(adminListEntries.size() > 0, isAdmin(msg.caller), bootstrapNonce, nonce) {
      case #denied { return #err(#NotAuthorized) }
      case #bootstrap { bootstrapNonce := null } // the nonce is single use
      case #admin {}
    };
    adminListEntries := Admin.add(adminListEntries, newAdmin);
    #ok(())
  };

  /// Remove an existing admin principal (existing admin only).
  public shared (msg) func removeAdmin(target : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    adminListEntries := Admin.remove(adminListEntries, target);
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

  /// Whether `contractor` bid on one of `homeowner`'s requests that is no
  /// longer taking bids (accepted, closed or cancelled), for the contractor
  /// canister's getContractorEmail. Contact details stay hidden while a
  /// request is open, as the app shows them. Contractor canister only.
  public query (msg) func hasBidFrom(homeowner : Principal, contractor : Principal) : async Bool {
    if contrCanisterId == "" or msg.caller.toText() != contrCanisterId { return false };
    let key = contractor.toText();
    for r in Index.records(requestsByHomeowner, homeowner.toText(), requests) {
      if r.status != #Open and r.status != #Quoted {
        let quoted = Option.isSome(Index.records(quotesByRequest, r.id, quotes).find(
          func(q : Quote) : Bool { q.contractor == contractor }
        ));
        if quoted or Option.isSome(sealedBidsByContractor.get(key # ":" # r.id)) { return true }
      }
    };
    false
  };

  public query func getMetrics() : async Metrics {
    var open = 0;
    var accepted = 0;
    for r in requests.values() {
      switch r.status {
        case #Open or #Quoted { open += 1 }
        case #Accepted { accepted += 1 }
        case #Cancelled or #Closed {}
      }
    };
    {
      totalRequests = requests.size();
      openRequests = open;
      acceptedRequests = accepted;
      totalQuotes = quotes.size();
      isPaused
    }
  };

  /// A guide for AI assistants and other integrators to how this canister
  /// behaves: units, auth, what can't be undone, fees (service-discoverability
  /// skill, Layer 3; read through ICP MCP). Text in ./ApiDoc.mo.
  public query func getApiDoc() : async Text { ApiDoc.text() };

  // ─── Sibling canister IDs (M-5) ─────────────────────────────────────────────

  /// Re-read sibling IDs from icp-cli's PUBLIC_CANISTER_ID:<name> variables;
  /// see Canisters.envId. Runs on install and on every upgrade.
  func syncCanisterIds<system>() {
    payCanisterId := Canisters.envId<system>("payment", payCanisterId);
    propCanisterId := Canisters.envId<system>("property", propCanisterId);
    contrCanisterId := Canisters.envId<system>("contractor", contrCanisterId);
    feeCanisterId := Canisters.envId<system>("fee", feeCanisterId)
  };
  func readVetkdKeyName() : Text { vetkdKeyName };
  include SealedBidsMixin(
    tierOpenLimit,
    requireActive,
    MAX_CIPHERTEXT_BYTES,
    MAX_TIMELINE_DAYS,
    requests,
    referralGate,
    sealedBidsByContractor,
    readVetkdKeyName,
    revealedBids,
    nextReqId,
    TIMELINE_TOO_LONG,
    canBidOn,
    sealedBidsByRequest,
    sealedBids,
    isAdmin,
    MIN_SEALED_WINDOW_NS,
    dailyRequestCapError,
    canCreateFor,
    requestTier,
    sealedRequestsCreatedToday,
    countOpenRequests,
    putRequest,
    notify,
    nextSealedBidId,
    authorize,
    mockDecryptBytes,
    isRequester,
    MAX_NEW_REQUESTS_PER_DAY_PAID,
    newRequestDailyLimit,
    MAX_SEALED_REQUESTS_PER_DAY,
    tryConsumeSubmissionSlot,
    sealedBidsByBidder
  );
  include VetKeysMixin(
    readVetkdKeyName,
    requireActive,
    requests,
    managementCanister,
    sealedBidsByRequest,
    IBE_CONTEXT,
    authorize,
    vetkdDeriveCycles,
    revealsByRequest,
    revealsByHomeowner,
    revealBudget,
    bidIdentity,
    sealedBids,
    REVEAL_DAY_NS,
    MAX_REVEALS_PER_DAY_TOTAL,
    MAX_REVEALS_PER_REQUEST_PER_DAY,
    MAX_REVEALS_PER_HOMEOWNER_PER_DAY
  );
  func readContrCanisterId() : Text { contrCanisterId };
  include UsageSharingMixin(
    requireActive,
    requests,
    isRequester,
    usageSummaries,
    quotesFor,
    isAdmin,
    readContrCanisterId,
    contractorStats,
    contractorMatches
  );
  include VisitsMixin(
    offerVisitTimesAs,
    acceptedQuote,
    isAdmin,
    visitBookings,
    requireActive,
    visitOfferedByAgent,
    authorize,
    notify,
    isNotifier,
    quotes,
    bookingSummary,
    requesterOfQuote
  );
  include ContractorAgentsMixin(
    readContrCanisterId,
    tryConsumeUpdateSlot,
    agentOffersOff,
    requests,
    openRequestsFor,
    quotesByContractor,
    submitQuoteAs,
    quotes,
    requireActive,
    visitBookings,
    quoteSentByAgent,
    offerVisitTimesAs,
    requesterOfQuote,
    visitOfferedByAgent,
    isAdmin
  );
  func readPaymentRelayEntries() : [Principal] { paymentRelayEntries };
  func writePaymentRelayEntries(v : [Principal]) { paymentRelayEntries := v };
  func readFeeCanisterId() : Text { feeCanisterId };
  include PaymentsMixin(
    isAdmin,
    readPaymentRelayEntries,
    writePaymentRelayEntries,
    payoutAccounts,
    acceptedQuote,
    jobPayments,
    readFeeCanisterId,
    checkoutAttempts,
    notify,
    isNotifier,
    isRequester,
    requests
  );
  func writeVetkdKeyName(v : Text) { vetkdKeyName := v };
  func readPayCanisterId() : Text { payCanisterId };
  func writePayCanisterId(v : Text) { payCanisterId := v };
  func writeContrCanisterId(v : Text) { contrCanisterId := v };
  func writeFeeCanisterId(v : Text) { feeCanisterId := v };
  func readPropCanisterId() : Text { propCanisterId };
  func writePropCanisterId(v : Text) { propCanisterId := v };
  include AccountDeletionMixin(
    sealedBids,
    jobPayments,
    checkoutAttempts,
    quotesByContractor,
    isAdmin,
    readVetkdKeyName,
    writeVetkdKeyName,
    readPayCanisterId,
    writePayCanisterId,
    readContrCanisterId,
    writeContrCanisterId,
    readFeeCanisterId,
    writeFeeCanisterId,
    readPropCanisterId,
    writePropCanisterId,
    sealedBidsByBidder,
    sealedBidsByContractor,
    sealedBidsByRequest,
    quotes,
    notifyLog,
    requireActive,
    payoutAccounts,
    agentOffersOff,
    requestsByHomeowner,
    quotesFor,
    requests,
    quoteIndexes,
    quoteSentByAgent,
    revealedBids,
    visitBookings,
    visitOfferedByAgent,
    usageSummaries,
    requestSubtypes,
    requestIndexes,
    putRequest
  );
  include QuotesMixin(
    tierOpenLimit,
    requests,
    requireActive,
    openRequestsFor,
    openRequests,
    requestsByHomeowner,
    quotesByContractor,
    submitQuoteAs,
    quotes,
    nextReqId,
    redactFor,
    isRequester,
    quotesFor,
    authorize,
    putQuote,
    notify,
    putRequest,
    readFeeCanisterId,
    dailyRequestCapError,
    canCreateFor,
    requestTier,
    countOpenRequests,
    isAdmin,
    MAX_NEW_REQUESTS_PER_DAY_PAID,
    newRequestDailyLimit
  );
  syncCanisterIds<system>()
}
