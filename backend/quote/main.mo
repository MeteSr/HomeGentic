/**
 * HomeGentic Quote Canister
 * Quote request / submission system with tier-based rate limiting.
 * Homeowners post requests; contractors submit quotes; homeowner accepts one.
 */

import Array    "mo:core/Array";
import Debug    "mo:core/Debug";
import Blob     "mo:core/Blob";
import Char     "mo:core/Char";
import List     "mo:core/List";
import Map      "mo:core/Map";
import Int      "mo:core/Int";
import Iter     "mo:core/Iter";
import Nat      "mo:core/Nat";
import Nat8     "mo:core/Nat8";
import Nat32    "mo:core/Nat32";
import Option   "mo:core/Option";
import Principal "mo:core/Principal";
import Result   "mo:core/Result";
import Set      "mo:core/Set";
import Text     "mo:core/Text";
import Time     "mo:core/Time";
import Cycles   "mo:core/Cycles";
import ServiceTypes "../shared/ServiceType";
import ServiceSubtypes "../shared/ServiceSubtype";
import Notify       "../shared/Notify";
import Index        "../shared/Index";
import RateLimit "../shared/RateLimit";
import Admin "../shared/Admin";
import Canisters "../shared/Canisters";
import ThresholdCost "../shared/ThresholdCost";
import Inspect "../shared/Inspect";
import Errors "../shared/Errors";
import ApiDoc "ApiDoc";
import AgentKeys "../shared/AgentKeys";
import Visits "Visits";
import JobPayments "JobPayments";
import Money "../shared/Money";
import NotifyKinds "../shared/NotifyKinds";

persistent actor Quote {

  // ─── Types ──────────────────────────────────────────────────────────────────

  public type ServiceType = ServiceTypes.ServiceType;

  public type UrgencyLevel = {
    #Low;
    #Medium;
    #High;
    #Emergency;
  };

  public type RequestStatus = {
    #Open;
    #Quoted;     // at least one quote submitted
    #Accepted;   // homeowner accepted a quote
    #Closed;     // manually closed by homeowner
    #Cancelled;  // cancelled by homeowner before acceptance; bidders notified
  };

  public type QuoteStatus = {
    #Pending;
    #Accepted;
    #Rejected;
    #Expired;
  };

  public type SubscriptionTier = {
    #Free;             // unsubscribed sentinel — blocked (0)
    #Pro;              // 10
    #ContractorFree;   // unlimited (999_999) — contractors get unlimited quote requests
    #ContractorPro;    // unlimited (999_999)
  };

  public type QuoteRequest = {
    id: Text;
    propertyId: Text;
    homeowner: Principal;
    serviceType: ServiceType;
    description: Text;
    urgency: UrgencyLevel;
    status: RequestStatus;
    createdAt: Time.Time;
    closeAt: ?Time.Time;      // bid-window close time; null = no sealed-bid window
    zipCode: ?Text;           // property zip code; null = visible to all contractors
    minTrustScore:    ?Nat;   // contractor trustScore must be >= this (null = no filter)
    minJobsCompleted: ?Nat;   // contractor jobsCompleted must be >= this
    minReviews:       ?Nat;   // contractor reviewCount must be >= this
    maxBids:          ?Nat;   // cap on total bids accepted (null = unlimited)
  };

  /// A sealed bid submitted by a contractor before the bid window closes.
  /// The amountCents is hidden inside `ciphertext` (IBE-encrypted in production).
  /// In dev/mock: ciphertext is the little-endian Nat8 encoding of amountCents.
  public type SealedBid = {
    id: Text;
    requestId: Text;
    contractor: Principal;
    ciphertext: [Nat8];    // IBE ciphertext; in production: vetKeys IBE output
    timelineDays: Nat;
    submittedAt: Time.Time;
  };

  /// A bid after the homeowner triggers reveal (post closeAt).
  public type RevealedBid = {
    id: Text;
    requestId: Text;
    contractor: Principal;
    amountCents: Nat;
    timelineDays: Nat;
    submittedAt: Time.Time;
    isWinner: Bool;
  };

  public type Quote = {
    id: Text;
    requestId: Text;
    contractor: Principal;
    amount: Nat;        // cents
    timeline: Nat;      // days to complete
    validUntil: Time.Time;
    status: QuoteStatus;
    createdAt: Time.Time;
  };

  public type Error = Errors.Common;

  /// Returned by revealBidsEncrypted — homeowner's IBE private key (encrypted to
  /// their transport public key) plus the raw sealed bids.
  /// The frontend uses @dfinity/vetkeys to decrypt each ciphertext locally.
  public type SealedBidReveal = {
    encryptedKey: Blob;   // vetkd_derive_key response, encrypted to transportPublicKey
    bids:         [SealedBid];
  };

  /// Utility usage a homeowner can attach to a quote request. Only the
  /// utilities relevant to the request's service type are accepted (see
  /// relevantUsage), so e.g. a roofer never receives any bill data.
  public type UsageCategory = { #Electric; #Gas; #Water };

  public type UsageMonth = {
    month:       Text;     // YYYY-MM
    amountCents: Nat;      // billed total for the month
    usage:       ?Float;   // metered usage in `unit`, when every bill reported it
  };

  public type UsageSeries = {
    category: UsageCategory;
    unit:     ?Text;       // "kWh" | "therms" | "gallons" …
    months:   [UsageMonth];
  };

  public type UsageSummary = {
    series: [UsageSeries];
    asOf:   Text;          // YYYY-MM-DD
  };

  /// Shape of the retired getLocalPriceStats reply (always null now).
  public type LocalPriceStats = {
    low:        Nat;   // 25th percentile, cents
    median:     Nat;   // cents
    high:       Nat;   // 75th percentile, cents
    sampleSize: Nat;   // accepted quotes counted
    area:       Text;  // the ZIP, or its first three digits ("327xx")
  };

  /// Visit times on accepted quotes (types and rules in Visits.mo).
  public type VisitSlot = Visits.VisitSlot;
  public type VisitStatus = Visits.VisitStatus;
  public type VisitBooking = Visits.VisitBooking;

  /// Contractor agent keys (2026-11-30). The contractor canister holds the
  /// registry; quote asks it about each agent call (getAgentRegistration).
  public type AgentScope = AgentKeys.AgentScope;

  /// Who sent something on a contractor's behalf: their agent's key and the
  /// name the contractor gave it.
  public type AgentStamp = { agent: Principal; name: Text; at: Int };

  /// What a contractor's agent did on a quote, for the homeowner and contractor.
  public type AgentActivity = {
    quoteId:        Text;
    quoteSentBy:    ?AgentStamp;   // the agent sent the quote
    visitOfferedBy: ?AgentStamp;   // the agent offered the current visit times
  };

  /// One of the contractor's quotes, with its visit, as an agent sees it.
  public type AgentQuoteView = { quote: Quote; visit: ?VisitBooking };

  /// In-app payments (types, prices and rules in JobPayments.mo).
  public type PayoutAccount = JobPayments.PayoutAccount;
  public type JobPaymentMethod = JobPayments.JobPaymentMethod;
  public type JobPaymentStatus = JobPayments.JobPaymentStatus;
  public type JobPayment = JobPayments.JobPayment;
  public type PaymentTerms = JobPayments.PaymentTerms;
  public type PaymentUpdate = JobPayments.PaymentUpdate;

  public type Metrics = {
    totalRequests: Nat;
    openRequests: Nat;
    acceptedRequests: Nat;
    totalQuotes: Nat;
    isPaused: Bool;
  };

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
  private transient let openRequestIdx      = Index.empty();
  private transient let OPEN_KEY            = "open";
  private transient let requestIndexes : [Index.Keyed<QuoteRequest>] = Index.indexed(requests, [
    (requestsByHomeowner, func(r : QuoteRequest) : ?Text { ?r.homeowner.toText() }),
    (openRequestIdx, func(r : QuoteRequest) : ?Text {
      if (r.status == #Open or r.status == #Quoted) ?OPEN_KEY else null
    }),
  ]);
  private transient let quotesByRequest    = Index.empty();
  private transient let quotesByContractor = Index.empty();
  private transient let quoteIndexes : [Index.Keyed<Quote>] = Index.indexed(quotes, [
    (quotesByRequest,    func(q : Quote) : ?Text { ?q.requestId }),
    (quotesByContractor, func(q : Quote) : ?Text { ?q.contractor.toText() }),
  ]);

  private func putRequest(r : QuoteRequest) { Index.put(requests, requestIndexes, r.id, r) };
  private func putQuote(q : Quote)          { Index.put(quotes, quoteIndexes, q.id, q) };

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
    0x68, 0x67, 0x2D, 0x62, 0x69, 0x64, 0x2D, 0x76, 0x31   // "hg-bid-v1"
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
  private func bidIdentity(requestId: Text) : Blob { requestId.encodeUtf8() };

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

  type VetKdCurve              = { #bls12_381_g2 };
  type VetKdKeyId              = { curve: VetKdCurve; name: Text };
  type VetKdPublicKeyRequest   = { canister_id: ?Principal; context: Blob; key_id: VetKdKeyId };
  type VetKdPublicKeyResponse  = { public_key: Blob };
  type VetKdDeriveKeyRequest   = {
    input:                Blob;
    context:              Blob;
    transport_public_key: Blob;
    key_id:               VetKdKeyId;
  };
  type VetKdDeriveKeyResponse  = { encrypted_key: Blob };

  transient let managementCanister : actor {
    vetkd_public_key : VetKdPublicKeyRequest -> async VetKdPublicKeyResponse;
    vetkd_derive_key : VetKdDeriveKeyRequest -> async VetKdDeriveKeyResponse;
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
      #unpause : Any;
    };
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
        or #getApiDoc _) return false;
      case _ {};
    };
    // A caller that has used its per-minute update allowance is refused before
    // the ingress fee is charged. The methods would refuse it anyway.
    if (overUpdateLimit(caller)) return false;
    // CD-26: 64 KiB for methods that take free text, records or lists, 8 KiB
    // for the rest (scripts/ci/inspect-gate.mjs sorts them by parameter type).
    let max = switch msg {
      case (#createQuoteRequest _ or #createSealedBidRequest _ or #submitSealedBid _
        or #revealBidsEncrypted _ or #attachUsageSummary _ or #setQuoteRequestSubtype _
        or #offerVisitTimes _ or #agentOfferVisitTimes _ or #relaySetPayoutAccount _
        or #relayRecordJobPayment _ or #relayUpdateJobPayment _) Inspect.MAX_ARG_BYTES;
      case _ Inspect.MAX_SMALL_ARG_BYTES;
    };
    Inspect.accept(caller, arg, max)
  };


  private func tryConsumeUpdateSlot(caller: Principal) : Bool {
    if (isAdmin(caller)) return true;
    RateLimit.tryConsume(updateCallLimits, caller.toText(), Time.now(), maxUpdatesPerMin)
  };

  /// Read-only twin of tryConsumeUpdateSlot for `system func inspect`: true
  /// when the caller has already used this minute's update allowance.
  private func overUpdateLimit(caller: Principal) : Bool {
    if (isAdmin(caller)) return false;
    RateLimit.isOver(updateCallLimits, caller.toText(), Time.now(), maxUpdatesPerMin)
  };

  private func isAdmin(caller: Principal) : Bool {
    Admin.contains(adminListEntries, caller)
  };

  private func isNotifier(p: Principal) : Bool {
    Admin.contains(notifierEntries, p)
  };

  private func notify(kind: Text, recipient: ?Principal, refId: Text, summary: Text) {
    notifyLatestSeq := Notify.record(notifyLog, notifyLatestSeq, kind, recipient, refId, summary);
  };

  private func requireActive(caller: Principal) : Result.Result<(), Error> {
    if (caller.isAnonymous()) return #err(#NotAuthorized);
    if (Admin.pausedNow(isPaused, pauseExpiryNs, Time.now())) return #err(#Paused);
    if (not tryConsumeUpdateSlot(caller)) {
      return #err(#RateLimited)
    };
    #ok(())
  };

  type ContractorStats = {
    trustScore:    Nat;
    jobsCompleted: Nat;
    reviewCount:   Nat;
    isVerified:    Bool;
    serviceZips:   [Text];
  };

  /// Registered-contractor stats from the contractor canister (null = not a contractor).
  /// #Unavailable when the contractor canister didn't answer (M-4).
  private func contractorStats(p: Principal) : async* Result.Result<?ContractorStats, Error> {
    let contrActor = actor(contrCanisterId) : actor {
      getContractorStats : shared query (Principal) -> async ?ContractorStats;
    };
    try { #ok(await contrActor.getContractorStats(p)) }
    catch (_) { #err(#Unavailable(Canisters.unavailable("contractor"))) }
  };

  /// Whether a request is visible to a contractor: service-zip match, then the
  /// homeowner's quality thresholds (verified contractors bypass thresholds).
  private func contractorMatches(r: QuoteRequest, s: ContractorStats) : Bool {
    // Zip filter: if contractor has no serviceZips, they see all zips
    let zipOk : Bool = if (s.serviceZips.size() == 0) { true }
    else {
      switch (r.zipCode) {
        case null    { true };
        case (?zip)  { Option.isSome(s.serviceZips.find(func(z) { z == zip })) };
      }
    };
    if (not zipOk) return false;

    // Verified contractors bypass all quality thresholds
    if (s.isVerified) return true;

    switch (r.minTrustScore) {
      case null {};
      case (?minT) { if (s.trustScore < minT) return false };
    };
    switch (r.minJobsCompleted) {
      case null {};
      case (?minJ) { if (s.jobsCompleted < minJ) return false };
    };
    switch (r.minReviews) {
      case null {};
      case (?minR) { if (s.reviewCount < minR) return false };
    };
    true
  };

  /// Property-ownership check against the property canister (caller == owner
  /// when it is not wired, local dev). A property canister
  /// that didn't answer is #Unavailable, not an opaque reject (M-4).
  private func authorize(propertyId: Text, owner: Principal, caller: Principal, requireWrite: Bool) : async* Result.Result<(), Error> {
    if (propCanisterId == "") return if (caller == owner) #ok(()) else #err(#NotAuthorized);
    await* Canisters.authorize(propCanisterId, propertyId, caller, requireWrite)
  };

  /// L8/H1: strangers (contractors browsing leads) don't get the homeowner
  /// principal or propertyId — either resolves to a street address via the
  /// property canister. The homeowner and admins see the full record.
  /// The notification relay (a notifier) sees the homeowner too, so it never
  /// sends a homeowner who is also a contractor a lead for their own request.
  private func redactFor(r: QuoteRequest, caller: Principal) : QuoteRequest {
    if (isRequester(r, caller) or isAdmin(caller) or isNotifier(caller)) r
    else { { r with propertyId = ""; homeowner = Principal.anonymous() } }
  };

  /// M1: the caller must own or manage (write access) the property before a
  /// request is created against it. Without the property canister (local dev
  /// only — deploy.sh always wires it) there is nothing to check against.
  private func canCreateFor(propertyId: Text, caller: Principal) : async* Result.Result<(), Error> {
    if (propCanisterId == "") return #ok(());
    await* Canisters.authorize(propCanisterId, propertyId, caller, true)
  };

  /// M2: only registered contractors the request is visible to (zip + quality
  /// thresholds) may bid. Without the contractor canister (local dev only —
  /// deploy.sh always wires it) the gate can't be evaluated.
  private func canBidOn(r: QuoteRequest, caller: Principal) : async* Result.Result<(), Error> {
    if (caller == r.homeowner) return #err(#NotAuthorized);
    if (contrCanisterId == "") return #ok(());
    switch (await* contractorStats(caller)) {
      case (#err(e))     { #err(e) };
      case (#ok(null))   { #err(#NotAuthorized) };
      case (#ok(?st))    { if (contractorMatches(r, st)) #ok(()) else #err(#NotAuthorized) };
    }
  };

  /// The tier that limits a request on `propertyId`: the property owner's when
  /// a manager creates it, so managers don't need their own paid plan. Free
  /// when payment isn't wired (fail closed); #Unavailable when a callee
  /// didn't answer (M-4).
  private func requestTier(propertyId: Text, caller: Principal) : async* Result.Result<SubscriptionTier, Error> {
    let effective : Principal = if (propCanisterId != "") {
      switch (await* Canisters.ownerOf(propCanisterId, propertyId)) {
        case (#err(e))     { return #err(e) };
        case (#ok(?owner)) { owner };
        case (#ok(null))   { caller };
      }
    } else { caller };
    if (payCanisterId == "") return #ok(#Free);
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
  private func mockDecryptBytes(ciphertext: [Nat8]) : Nat {
    var result: Nat = 0;
    var multiplier: Nat = 1;
    for (byte in ciphertext.values()) {
      result      := result + byte.toNat() * multiplier;
      multiplier  := multiplier * 256;
    };
    result
  };

  /// Encode Nat to little-endian Nat8 bytes (mock client-side IBE encryption).
  private func _mockEncryptBytes(amount: Nat) : [Nat8] {
    if (amount == 0) return [0];
    var n = amount;
    var bytes: [Nat8] = [];
    while (n > 0) {
      bytes := bytes.concat([Nat.toNat8(n % 256)]);
      n     := n / 256;
    };
    bytes
  };

  /// Count open requests for a homeowner.
  private func countOpenRequests(homeowner: Principal) : Nat {
    var n = 0;
    for (r in Index.records(requestsByHomeowner, homeowner.toText(), requests)) {
      if (r.status == #Open) { n += 1 };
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

  private func newRequestDailyLimit(tier: SubscriptionTier) : Nat {
    if (tier == #Free) MAX_NEW_REQUESTS_PER_DAY_FREE else MAX_NEW_REQUESTS_PER_DAY_PAID
  };

  private func requestsCreatedToday(homeowner: Principal, now: Int) : Nat {
    var n = 0;
    for (r in Index.records(requestsByHomeowner, homeowner.toText(), requests)) {
      if (now - r.createdAt < NEW_REQUEST_WINDOW_NS) { n += 1 };
    };
    n
  };

  private func sealedRequestsCreatedToday(homeowner: Principal, now: Int) : Nat {
    var n = 0;
    for (r in Index.records(requestsByHomeowner, homeowner.toText(), requests)) {
      if (r.closeAt != null and now - r.createdAt < NEW_REQUEST_WINDOW_NS) { n += 1 };
    };
    n
  };

  /// The refusal for a homeowner at `limit` new requests today, or null.
  private func dailyRequestCapError(homeowner: Principal, limit: Nat) : ?Error {
    if (requestsCreatedToday(homeowner, Time.now()) < limit) return null;
    ?#InvalidInput("You can open " # limit.toText() # " new quote requests a day. Please try again tomorrow.")
  };

  /// Max concurrent open requests for a tier. 0 = blocked/unlimited sentinel — see callers.
  /// #Pro is the single homeowner plan ($59/year), with unlimited requests.
  private func tierOpenLimit(tier: SubscriptionTier) : Nat {
    switch tier {
      case (#Free)             { 3       };
      case (#Pro)              { 999_999 };  // effectively unlimited
      case (#ContractorFree)   { 999_999 };  // effectively unlimited for contractors
      case (#ContractorPro)    { 999_999 };  // effectively unlimited
    }
  };


  /// Returns true and bumps the counter if the contractor is under their daily limit.
  /// Resets the window when 24 h have elapsed.
  private func tryConsumeSubmissionSlot(contractor: Principal) : Bool {
    let now = Time.now();
    switch (contractorRateLimits.get(contractor)) {
      case null {
        contractorRateLimits.add(contractor, (1, now));
        true
      };
      case (?(count, windowStart)) {
        if (now - windowStart >= oneDayNs) {
          // new day — reset window
          contractorRateLimits.add(contractor, (1, now));
          true
        } else if (count >= dailyQuoteLimit) {
          false
        } else {
          contractorRateLimits.add(contractor, (count + 1, windowStart));
          true
        }
      };
    }
  };

  // ─── Core Functions ───────────────────────────────────────────────────────────

  /// Create a quote request for a property.
  /// Open-request quota is enforced against the admin-managed tier — callers
  /// cannot bypass limits by supplying a fake tier.
  public shared(msg) func createQuoteRequest(
    propertyId:       Text,
    serviceType:      ServiceType,
    description:      Text,
    urgency:          UrgencyLevel,
    zipCode:          ?Text,
    minTrustScore:    ?Nat,
    minJobsCompleted: ?Nat,
    minReviews:       ?Nat,
    maxBids:          ?Nat
  ) : async Result.Result<QuoteRequest, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };

    if (Text.size(propertyId)  == 0)   return #err(#InvalidInput("propertyId cannot be empty"));
    if (Text.size(description) == 0)   return #err(#InvalidInput("description cannot be empty"));
    if (Text.size(description) > 5000) return #err(#InvalidInput("description exceeds 5000 characters"));
    if (Text.size(propertyId) > 200)   return #err(#InvalidInput("propertyId too long"));
    switch (zipCode) { case (?z) { if (Text.size(z) > 20) return #err(#InvalidInput("zipCode too long")) }; case null {} };

    // CD-16: cheap check before the inter-canister calls, with the highest
    // limit; the caller's own limit is checked once the tier is known.
    switch (dailyRequestCapError(msg.caller, MAX_NEW_REQUESTS_PER_DAY_PAID)) { case (?e) return #err(e); case null {} };

    // M1: caller must own or manage the property — no requests (and no lead
    // notifications) against other people's homes, no borrowing their tier.
    switch (await* canCreateFor(propertyId, msg.caller)) { case (#err(e)) return #err(e); case (#ok(_)) {} };

    // When payment canister is wired, tier comes from getTierForPrincipal();
    // otherwise falls back to the local admin-grant map.
    // When the caller is a delegated manager (authorisation checked above),
    // use the property owner's tier so managers don't need their own paid
    // subscription.
    let callerTier : SubscriptionTier = switch (await* requestTier(propertyId, msg.caller)) {
      case (#err(e)) { return #err(e) };
      case (#ok(t))  { t };
    };
    switch (dailyRequestCapError(msg.caller, newRequestDailyLimit(callerTier))) { case (?e) return #err(e); case null {} };
    let limit = tierOpenLimit(callerTier);
    if (countOpenRequests(msg.caller) >= limit) {
      // Only Free has an upgrade path: Pro is the single $59/year plan.
      let upgradeHint = switch (callerTier) {
        case (#Free) {
          " Upgrade to Pro ($59/year) for unlimited concurrent requests."
        };
        case _ { "" };
      };
      return #err(#InvalidInput(
        "Open request limit reached for your " # (switch callerTier {
          case (#Free) "Free"; case (#Pro) "Pro"; case (#ContractorFree) "ContractorFree";
          case (#ContractorPro) "ContractorPro";
        }) # " plan (" # limit.toText() # " max)." # upgradeHint
      ));
    };

    let id = nextReqId();
    let req: QuoteRequest = {
      id;
      propertyId;
      homeowner = msg.caller;
      serviceType;
      description;
      urgency;
      status           = #Open;
      createdAt        = Time.now();
      closeAt          = null;
      zipCode;
      minTrustScore;
      minJobsCompleted;
      minReviews;
      maxBids;
    };
    putRequest(req);
    // The relay picks the matching contractors (trade, zip, push opt-in).
    notify(NotifyKinds.NEW_LEAD, null, id, ServiceTypes.toText(serviceType));
    #ok(req)
  };

  /// Fetch a single quote request by ID.
  public query(msg) func getQuoteRequest(requestId: Text) : async Result.Result<QuoteRequest, Error> {
    switch (requests.get(requestId)) {
      case null { #err(#NotFound) };
      case (?r) { #ok(redactFor(r, msg.caller)) };
    }
  };

  /// Fetch open/quoted requests filtered by the caller's declared service zips.
  ///
  /// - If the contractor canister is not wired, returns all requests (backward compatible).
  /// - If the caller has no serviceZips configured (empty), returns all requests (opt-in).
  /// - Otherwise returns only requests whose zipCode is in the caller's serviceZips,
  ///   plus requests with no zipCode set (visible to everyone).
  public shared(msg) func getOpenRequestsForMe() : async [QuoteRequest] {
    // L8: rate-limit — this makes an inter-canister call per invocation.
    switch (requireActive(msg.caller)) { case (#err(_)) return []; case _ {} };
    await* openRequestsFor(msg.caller)
  };

  private func openRequestsFor(caller: Principal) : async* [QuoteRequest] {
    let allOpen = openRequests().map(func(r) { redactFor(r, caller) }).toArray(
      
    );

    if (Text.size(contrCanisterId) == 0) return allOpen;

    let stats = switch (await* contractorStats(caller)) {
      case (#ok(st)) st;
      case (#err(_)) return [];  // contractor canister didn't answer: show nothing rather than unfiltered leads
    };

    switch (stats) {
      case null {
        // Not registered as a contractor — no zip or quality filtering
        allOpen
      };
      case (?s) {
        allOpen.filter(func(r: QuoteRequest) : Bool { contractorMatches(r, s) })
      };
    }
  };

  /// Fetch all open or quoted requests — unfiltered, visible to any contractor.
  /// Capped at 200 entries; use getOpenRequestsPage for full pagination.
  public query(msg) func getOpenRequests() : async [QuoteRequest] {
    let open = openRequests().map(func(r) { redactFor(r, msg.caller) }).toArray(
      
    );
    if (open.size() <= 200) open
    else Array.tabulate(200, func(i) { open[i] })
  };

  public query(msg) func getOpenRequestsPage(from : Nat, limit : Nat) : async [QuoteRequest] {
    let open = openRequests().map(func(r) { redactFor(r, msg.caller) }).toArray(
      
    );
    let total = open.size();
    if (from >= total) return [];
    let bound = Nat.min(from + Nat.min(limit, 100), total);
    Array.tabulate((bound - from : Nat), func(i) { open[from + i] })
  };

  /// Fetch all requests created by the caller.
  public query(msg) func getMyQuoteRequests() : async [QuoteRequest] {
    Index.records(requestsByHomeowner, msg.caller.toText(), requests)
      .filter(func(r : QuoteRequest) : Bool { isRequester(r, msg.caller) })
      .toArray()
  };

  /// Retired: always null. Accepted bids aren't what work finally cost, and
  /// their ranges could give single bids away. Local prices now come from
  /// job.getVerifiedLocalCosts (finished, dual-signed jobs that owners chose
  /// to share). Kept so installed clients still decode the reply.
  public query func getLocalPriceStats(_serviceType : Text, _zip : Text) : async ?LocalPriceStats {
    null
  };

  /// Fetch all quotes submitted by the caller (contractor bid history).
  public query(msg) func getMyQuotes() : async [Quote] {
    Index.records(quotesByContractor, msg.caller.toText(), quotes).toArray(
      
    )
  };

  /// Whether `caller`'s bid carries the referral fee (the plan at bid time
  /// decides), or why they can't bid yet. No fee while `fee` isn't wired.
  private func referralGate(caller: Principal) : async* Result.Result<Bool, Error> {
    if (feeCanisterId == "") return #ok(false);
    let tier : SubscriptionTier = if (payCanisterId != "") {
      switch (await* Canisters.tierOf(payCanisterId, caller)) {
        case (#err(e)) { return #err(e) };
        case (#ok(t))  { t };
      }
    } else { #ContractorFree };
    if (tier == #ContractorPro) return #ok(false);
    let allowed = try { await Canisters.fee(feeCanisterId).referralBidAllowed(caller) }
                  catch (_) { return #err(#Unavailable(Canisters.unavailable("fee"))) };
    switch (allowed) {
      case (#ok)        { #ok(true) };
      case (#needsCard) { #err(#InvalidInput("Save a card for the 3% referral fee before you bid (Settings, Subscription on the HomeGentic website).")) };
      case (#overdue)   { #err(#InvalidInput("A referral fee invoice is more than 30 days overdue. Pay it (Settings, Subscription) to bid again.")) };
    }
  };

  /// Tells `fee` about a bid that carries the referral fee. A failed call is
  /// printed, not returned: the bid is already stored.
  private func recordReferralBid(q: Quote, req: QuoteRequest) : async* () {
    try {
      switch (await Canisters.fee(feeCanisterId).recordReferralBid({
        quoteId = q.id; requestId = req.id; contractor = q.contractor; homeowner = req.homeowner;
        propertyId = req.propertyId; serviceType = ServiceTypes.toText(req.serviceType);
        bidCents = q.amount; bidAt = q.createdAt;
      })) {
        case (#err(_)) { Debug.print("quote: fee.recordReferralBid rejected " # q.id) };
        case (#ok(())) {};
      };
    } catch (_) { Debug.print("quote: fee.recordReferralBid failed " # q.id) };
  };

  /// Submit a quote for an open request.
  /// Subject to 20-submissions-per-day limit per contractor.
  public shared(msg) func submitQuote(
    requestId: Text,
    amount: Nat,
    timeline: Nat,
    validUntil: Time.Time
  ) : async Result.Result<Quote, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    await* submitQuoteAs(msg.caller, requestId, amount, timeline, validUntil)
  };

  private func submitQuoteAs(
    caller: Principal,
    requestId: Text,
    amount: Nat,
    timeline: Nat,
    validUntil: Time.Time
  ) : async* Result.Result<Quote, Error> {
    // M2: registered contractor the request is visible to (never the homeowner).
    switch (requests.get(requestId)) {
      case null { return #err(#NotFound) };
      case (?r0) { switch (await* canBidOn(r0, caller)) { case (#err(e)) return #err(e); case (#ok(_)) {} } };
    };
    let carriesFee = switch (await* referralGate(caller)) {
      case (#err(e)) { return #err(e) };
      case (#ok(b))  { b };
    };

    // Everything below re-reads state after the await (TOCTOU).
    switch (requests.get(requestId)) {
      case null { return #err(#NotFound) };
      case (?req) {
        if (req.status != #Open and req.status != #Quoted)
          return #err(#InvalidInput(
            if (req.status == #Cancelled) "This request has been cancelled"
            else "Request is not open for quotes"
          ));
        // M2: one live quote per contractor per request.
        if (Option.isSome(quotesFor(requestId).find(func(q: Quote) : Bool {
          q.contractor == caller and q.status == #Pending
        }))) return #err(#InvalidInput("You already have a pending quote on this request"));
        if (amount == 0)    return #err(#InvalidInput("Amount must be greater than 0"));
        // ICPSwap audit F1: a bid drives the referral fee charged to a saved card.
        if (not Money.validBid(amount)) return #err(#InvalidInput("Amount can be at most $1,000,000"));
        if (timeline == 0)  return #err(#InvalidInput("Timeline must be greater than 0"));
        if (timeline > MAX_TIMELINE_DAYS) return #err(#InvalidInput(TIMELINE_TOO_LONG));
        if (validUntil <= Time.now()) return #err(#InvalidInput("validUntil must be in the future"));

        // Enforce maxBids cap
        switch (req.maxBids) {
          case null {};
          case (?cap) {
            var bidCount = 0;
            for (q in quotesFor(requestId)) {
              if (q.status == #Pending) {
                bidCount += 1;
              };
            };
            if (bidCount >= cap) {
              return #err(#InvalidInput(
                "This request has reached its maximum number of bids (" # cap.toText() # ")"
              ));
            };
          };
        };

        if (not tryConsumeSubmissionSlot(caller))
          return #err(#InvalidInput(
            "Daily quote submission limit reached (20/day per contractor). Resets at midnight UTC."
          ));

        let id = nextQuoteId();
        let q: Quote = {
          id;
          requestId;
          contractor = caller;
          amount;
          timeline;
          validUntil;
          status = #Pending;
          createdAt = Time.now();
        };
        putQuote(q);
        notify(NotifyKinds.QUOTE_RECEIVED, ?req.homeowner, requestId, ServiceTypes.toText(req.serviceType));

        // Advance request status to #Quoted if still #Open
        if (req.status == #Open) {
          let updated: QuoteRequest = {
            id               = req.id;
            propertyId       = req.propertyId;
            homeowner        = req.homeowner;
            serviceType      = req.serviceType;
            description      = req.description;
            urgency          = req.urgency;
            status           = #Quoted;
            createdAt        = req.createdAt;
            closeAt          = req.closeAt;
            zipCode          = req.zipCode;
            minTrustScore    = req.minTrustScore;
            minJobsCompleted = req.minJobsCompleted;
            minReviews       = req.minReviews;
            maxBids          = req.maxBids;
          };
          putRequest(updated);
        };
        if (carriesFee) await* recordReferralBid(q, req);

        #ok(q)
      };
    }
  };

  /// Fetch all quotes for a given request.
  /// M-05: homeowner and admin see all quotes; contractors see only their own quote.
  public query(msg) func getQuotesForRequest(requestId: Text) : async Result.Result<[Quote], Error> {
    switch (requests.get(requestId)) {
      case null { #err(#NotFound) };
      case (?req) {
        let allQuotes = quotesFor(requestId).toArray(
          
        );
        if (isAdmin(msg.caller) or isRequester(req, msg.caller)) {
          // Admin or homeowner sees all quotes
          #ok(allQuotes)
        } else {
          // Contractor: return only their own quote
          #ok(allQuotes.filter(func(q: Quote) : Bool { q.contractor == msg.caller }))
        }
      };
    }
  };

  /// Accept a quote. Only the request's homeowner may call this.
  /// Accepting one quote rejects all others and closes the request.
  public shared(msg) func acceptQuote(quoteId: Text) : async Result.Result<Quote, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };

    switch (quotes.get(quoteId)) {
      case null { return #err(#NotFound) };
      case (?q) {
        switch (requests.get(q.requestId)) {
          case null { return #err(#NotFound) };
          case (?req) {
            switch (await* authorize(req.propertyId, req.homeowner, msg.caller, true)) { case (#err(e)) return #err(e); case (#ok(_)) {} };

            // Re-read both maps fresh after the await above: a concurrent
            // acceptQuote/closeQuoteRequest/cancelQuoteRequest call could
            // have already mutated this request or quote while this call
            // was suspended waiting on authorize. Validating against
            // the pre-await `req`/`q` snapshot would let two concurrent
            // accepts on the same request both pass.
            switch (requests.get(q.requestId)) {
              case null { return #err(#NotFound) };
              case (?freshReq) {
                switch (quotes.get(quoteId)) {
                  case null { return #err(#NotFound) };
                  case (?freshQ) {
                    if (freshReq.status == #Accepted or freshReq.status == #Closed)
                      return #err(#InvalidInput("Request is already closed"));
                    if (freshReq.status == #Cancelled)
                      return #err(#InvalidInput("Cannot accept a quote on a cancelled request"));
                    if (freshQ.status != #Pending) return #err(#InvalidInput("Quote is no longer pending"));
                    if (freshQ.validUntil <= Time.now()) return #err(#InvalidInput("This quote has expired; ask the contractor for a new one"));

                    // Accept this quote
                    let accepted: Quote = {
                      id         = freshQ.id;
                      requestId  = freshQ.requestId;
                      contractor = freshQ.contractor;
                      amount     = freshQ.amount;
                      timeline   = freshQ.timeline;
                      validUntil = freshQ.validUntil;
                      status     = #Accepted;
                      createdAt  = freshQ.createdAt;
                    };
                    putQuote(accepted);
                    let svcLabel = ServiceTypes.toText(freshReq.serviceType);
                    notify(NotifyKinds.BID_ACCEPTED, ?accepted.contractor, accepted.id, svcLabel);

                    // Reject all other pending quotes for the same request
                    // Snapshot first: the loop writes quotes back.
                    for (other in quotesFor(freshQ.requestId).toArray().values()) {
                      let otherId = other.id;
                      if (otherId != quoteId and other.status == #Pending) {
                        let rejected: Quote = {
                          id         = other.id;
                          requestId  = other.requestId;
                          contractor = other.contractor;
                          amount     = other.amount;
                          timeline   = other.timeline;
                          validUntil = other.validUntil;
                          status     = #Rejected;
                          createdAt  = other.createdAt;
                        };
                        putQuote(rejected);
                        notify(NotifyKinds.BID_DECLINED, ?rejected.contractor, rejected.id, svcLabel);
                      };
                    };

                    // Close the request
                    let closed: QuoteRequest = {
                      id               = freshReq.id;
                      propertyId       = freshReq.propertyId;
                      homeowner        = freshReq.homeowner;
                      serviceType      = freshReq.serviceType;
                      description      = freshReq.description;
                      urgency          = freshReq.urgency;
                      status           = #Accepted;
                      createdAt        = freshReq.createdAt;
                      closeAt          = freshReq.closeAt;
                      zipCode          = freshReq.zipCode;
                      minTrustScore    = freshReq.minTrustScore;
                      minJobsCompleted = freshReq.minJobsCompleted;
                      minReviews       = freshReq.minReviews;
                      maxBids          = freshReq.maxBids;
                    };
                    putRequest(closed);

                    // Opens the referral fee when the bid carried one.
                    if (feeCanisterId != "") {
                      try {
                        switch (await Canisters.fee(feeCanisterId).recordReferralAccepted(quoteId)) {
                          case (#err(_)) { Debug.print("quote: fee.recordReferralAccepted rejected " # quoteId) };
                          case (#ok(_)) {};
                        };
                      } catch (_) { Debug.print("quote: fee.recordReferralAccepted failed " # quoteId) };
                    };

                    #ok(accepted)
                  };
                }
              };
            }
          };
        }
      };
    }
  };

  /// Manually close an open request. Only the homeowner may do this.
  public shared(msg) func closeQuoteRequest(requestId: Text) : async Result.Result<QuoteRequest, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };

    switch (requests.get(requestId)) {
      case null { #err(#NotFound) };
      case (?req) {
        switch (await* authorize(req.propertyId, req.homeowner, msg.caller, true)) { case (#err(e)) return #err(e); case (#ok(_)) {} };

        // Re-read fresh after the await above — a concurrent call could have
        // already accepted/closed/cancelled this request while this call was
        // suspended waiting on authorize.
        switch (requests.get(requestId)) {
          case null { return #err(#NotFound) };
          case (?freshReq) {
            if (freshReq.status == #Accepted or freshReq.status == #Closed)
              return #err(#InvalidInput("Request is already closed"));
            if (freshReq.status == #Cancelled)
              return #err(#InvalidInput("Request is already cancelled"));

            let updated: QuoteRequest = {
              id               = freshReq.id;
              propertyId       = freshReq.propertyId;
              homeowner        = freshReq.homeowner;
              serviceType      = freshReq.serviceType;
              description      = freshReq.description;
              urgency          = freshReq.urgency;
              status           = #Closed;
              createdAt        = freshReq.createdAt;
              closeAt          = freshReq.closeAt;
              zipCode          = freshReq.zipCode;
              minTrustScore    = freshReq.minTrustScore;
              minJobsCompleted = freshReq.minJobsCompleted;
              minReviews       = freshReq.minReviews;
              maxBids          = freshReq.maxBids;
            };
            putRequest(updated);
            #ok(updated)
          };
        }
      };
    }
  };

  /// Cancel an open or quoted request. Only the homeowner may call this.
  /// Only allowed while status is #Open or #Quoted.
  /// Returns the list of contractor principals who submitted bids so the caller
  /// can dispatch notifications outside the canister.
  public shared(msg) func cancelQuoteRequest(requestId: Text) : async Result.Result<[Principal], Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };

    switch (requests.get(requestId)) {
      case null { #err(#NotFound) };
      case (?req) {
        switch (await* authorize(req.propertyId, req.homeowner, msg.caller, true)) { case (#err(e)) return #err(e); case (#ok(_)) {} };

        // Re-read fresh after the await above — a concurrent call could have
        // already accepted/closed/cancelled this request while this call was
        // suspended waiting on authorize.
        switch (requests.get(requestId)) {
          case null { return #err(#NotFound) };
          case (?freshReq) {
            switch (freshReq.status) {
              case (#Open or #Quoted) {};
              case (#Accepted)  { return #err(#InvalidInput("Cannot cancel an accepted request")) };
              case (#Closed)    { return #err(#InvalidInput("Cannot cancel a closed request")) };
              case (#Cancelled) { return #err(#InvalidInput("Request is already cancelled")) };
            };

            let updated: QuoteRequest = {
              id               = freshReq.id;
              propertyId       = freshReq.propertyId;
              homeowner        = freshReq.homeowner;
              serviceType      = freshReq.serviceType;
              description      = freshReq.description;
              urgency          = freshReq.urgency;
              status           = #Cancelled;
              createdAt        = freshReq.createdAt;
              closeAt          = freshReq.closeAt;
              zipCode          = freshReq.zipCode;
              minTrustScore    = freshReq.minTrustScore;
              minJobsCompleted = freshReq.minJobsCompleted;
              minReviews       = freshReq.minReviews;
              maxBids          = freshReq.maxBids;
            };
            putRequest(updated);

            // Collect principals of contractors who bid on this request
            #ok(quotesFor(requestId).map(func(q : Quote) : Principal { q.contractor }).toArray())
          };
        }
      };
    }
  };

  // ─── Sealed-Bid Functions (2.4) ───────────────────────────────────────────────

  /// Create a quote request with a bid-window close time.
  /// After closeAt the canister will accept reveal requests but reject new bids.
  public shared(msg) func createSealedBidRequest(
    propertyId:       Text,
    serviceType:      ServiceType,
    description:      Text,
    urgency:          UrgencyLevel,
    closeAtNs:        Time.Time,
    zipCode:          ?Text,
    minTrustScore:    ?Nat,
    minJobsCompleted: ?Nat,
    minReviews:       ?Nat,
    maxBids:          ?Nat
  ) : async Result.Result<QuoteRequest, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };

    if (Text.size(propertyId)  == 0)   return #err(#InvalidInput("propertyId cannot be empty"));
    if (Text.size(description) == 0)   return #err(#InvalidInput("description cannot be empty"));
    if (Text.size(description) > 5000) return #err(#InvalidInput("description exceeds 5000 characters"));
    if (closeAtNs < Time.now() + MIN_SEALED_WINDOW_NS)
      return #err(#InvalidInput("closeAt must be at least an hour from now"));
    if (Text.size(propertyId) > 200)   return #err(#InvalidInput("propertyId too long"));
    switch (zipCode) { case (?z) { if (Text.size(z) > 20) return #err(#InvalidInput("zipCode too long")) }; case null {} };

    switch (dailyRequestCapError(msg.caller, MAX_NEW_REQUESTS_PER_DAY_PAID)) { case (?e) return #err(e); case null {} };

    // M1: caller must own or manage the property.
    switch (await* canCreateFor(propertyId, msg.caller)) { case (#err(e)) return #err(e); case (#ok(_)) {} };

    let callerTier : SubscriptionTier = switch (await* requestTier(propertyId, msg.caller)) {
      case (#err(e)) { return #err(e) };
      case (#ok(t))  { t };
    };
    if (callerTier == #Free) return #err(#InvalidInput("Quote requests require an active subscription."));
    switch (dailyRequestCapError(msg.caller, newRequestDailyLimit(callerTier))) { case (?e) return #err(e); case null {} };
    // CD-17: each sealed request can lead to paid reveals.
    if (sealedRequestsCreatedToday(msg.caller, Time.now()) >= MAX_SEALED_REQUESTS_PER_DAY)
      return #err(#InvalidInput("You can open " # MAX_SEALED_REQUESTS_PER_DAY.toText() # " sealed-bid requests a day. Please try again tomorrow."));
    let limit = tierOpenLimit(callerTier);
    if (countOpenRequests(msg.caller) >= limit)
      return #err(#InvalidInput("Open request limit reached for your plan"));

    let id  = nextReqId();
    let req: QuoteRequest = {
      id;
      propertyId;
      homeowner        = msg.caller;
      serviceType;
      description;
      urgency;
      status           = #Open;
      createdAt        = Time.now();
      closeAt          = ?closeAtNs;
      zipCode;
      minTrustScore;
      minJobsCompleted;
      minReviews;
      maxBids;
    };
    putRequest(req);
    // The relay picks the matching contractors (trade, zip, push opt-in).
    notify(NotifyKinds.NEW_LEAD, null, id, ServiceTypes.toText(serviceType));
    #ok(req)
  };

  /// Submit a sealed (IBE-encrypted) bid for a request.
  /// Rejects submissions after the bid window closes.
  ///
  /// ciphertext: in production — IBE ciphertext from @dfinity/vetkeys.
  ///             in dev/mock  — little-endian Nat8 encoding of amountCents.
  public shared(msg) func submitSealedBid(
    requestId:    Text,
    ciphertext:   [Nat8],
    timelineDays: Nat
  ) : async Result.Result<SealedBid, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    if (ciphertext.size() > MAX_CIPHERTEXT_BYTES)
      return #err(#InvalidInput("ciphertext too large"));
    if (timelineDays > MAX_TIMELINE_DAYS) return #err(#InvalidInput(TIMELINE_TOO_LONG));

    // M2: registered contractor the request is visible to (never the homeowner).
    switch (requests.get(requestId)) {
      case null { return #err(#NotFound) };
      case (?r0) { switch (await* canBidOn(r0, msg.caller)) { case (#err(e)) return #err(e); case (#ok(_)) {} } };
    };
    // Sealed amounts stay encrypted, so no fee is recorded for them, but the
    // same card and overdue rules apply before a contractor can bid.
    switch (await* referralGate(msg.caller)) { case (#err(e)) return #err(e); case (#ok(_)) {} };

    // Everything below re-reads state after the await (TOCTOU).
    switch (requests.get(requestId)) {
      case null { return #err(#NotFound) };
      case (?req) {
        if (req.status != #Open and req.status != #Quoted)
          return #err(#InvalidInput("Request is not open for bids"));
        if (ciphertext.size() == 0)
          return #err(#InvalidInput("ciphertext cannot be empty"));
        // M2: one sealed bid per contractor per request.
        let contractorKey = msg.caller.toText() # ":" # requestId;
        if (Option.isSome(sealedBidsByContractor.get(contractorKey)))
          return #err(#InvalidInput("You already have a sealed bid on this request"));
        // M2: maxBids applies to sealed bids too.
        let bidCount = switch (sealedBidsByRequest.get(requestId)) { case null 0; case (?xs) xs.size() };
        switch (req.maxBids) {
          case (?cap) { if (bidCount >= cap) return #err(#InvalidInput("This request has reached its maximum number of bids (" # cap.toText() # ")")) };
          case null {};
        };
        if (timelineDays == 0)
          return #err(#InvalidInput("timelineDays must be greater than 0"));

        // Enforce bid window
        switch (req.closeAt) {
          case (?closeAt) {
            if (Time.now() >= closeAt)
              return #err(#InvalidInput("Bid window has closed"));
          };
          case null {};
        };

        // M2: sealed bids share the 20/day submission cap with quotes.
        if (not tryConsumeSubmissionSlot(msg.caller))
          return #err(#InvalidInput("Daily bid submission limit reached (20/day per contractor)."));

        let id  = nextSealedBidId();
        let bid: SealedBid = {
          id;
          requestId;
          contractor  = msg.caller;
          ciphertext;
          timelineDays;
          submittedAt = Time.now();
        };
        sealedBids.add(id, bid);
        Index.add(sealedBidsByBidder, bid.contractor.toText(), id);
        notify(NotifyKinds.QUOTE_RECEIVED, ?req.homeowner, requestId, ServiceTypes.toText(req.serviceType));

        // Index by request
        let existing = switch (sealedBidsByRequest.get(requestId)) {
          case null  { [] };
          case (?xs) { xs };
        };
        sealedBidsByRequest.add(requestId, existing.concat([id]));

        // Index by contractor (one bid per contractor per request)
        let key = msg.caller.toText() # ":" # requestId;
        sealedBidsByContractor.add(key, id);

        #ok(bid)
      };
    }
  };

  /// Returns the caller's own sealed bid for a request (ciphertext only).
  /// Returns #NotFound if the caller has not submitted a bid.
  public query(msg) func getMyBid(requestId: Text) : async Result.Result<SealedBid, Error> {
    let key = msg.caller.toText() # ":" # requestId;
    switch (sealedBidsByContractor.get(key)) {
      case null     { #err(#NotFound) };
      case (?bidId) {
        switch (sealedBids.get(bidId)) {
          case null  { #err(#NotFound) };
          case (?b)  { #ok(b) };
        }
      };
    }
  };

  /// Reveal all sealed bids for a request after the bid window closes.
  ///
  /// Only the homeowner of the request may call this.
  /// Decrypts every ciphertext (mock: reads bytes; production: vetkd_derive_key),
  /// marks the lowest price as winner, stores the result, and returns it.
  ///
  /// Idempotent: calling twice returns the same result.
  ///
  /// V-1/H2: this decodes *mock* ciphertexts (little-endian bytes). Real IBE
  /// ciphertexts would decode to garbage and be cached, so it only runs when
  /// the canister is explicitly in local mock mode (vetKD key "dfx_test_key").
  /// Everywhere else use revealBidsEncrypted and decrypt client-side.
  public shared(msg) func revealBids(requestId: Text) : async Result.Result<[RevealedBid], Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    if (vetkdKeyName != "dfx_test_key")
      return #err(#InvalidInput("Mock reveal is disabled; use revealBidsEncrypted"));

    switch (requests.get(requestId)) {
      case null { return #err(#NotFound) };
      case (?req) {
        switch (await* authorize(req.propertyId, req.homeowner, msg.caller, true)) { case (#err(e)) return #err(e); case (#ok(_)) {} };

        // Enforce: window must be closed before reveal
        switch (req.closeAt) {
          case (?closeAt) {
            if (Time.now() < closeAt)
              return #err(#InvalidInput("Bid window has not yet closed"));
          };
          case null {
            return #err(#InvalidInput("This request does not use sealed bids"));
          };
        };

        // Return cached reveal if already done
        switch (revealedBids.get(requestId)) {
          case (?cached) { return #ok(cached) };
          case null {};
        };

        // Decrypt all bids and determine winner
        let bidIds = switch (sealedBidsByRequest.get(requestId)) {
          case null  { [] };
          case (?xs) { xs };
        };

        var decoded: [(SealedBid, Nat)] = [];
        for (bidId in bidIds.values()) {
          switch (sealedBids.get(bidId)) {
            case null {};
            case (?b) {
              // In production: call vetkd_derive_key to get IBE private key, then decrypt.
              // Mock: decode little-endian bytes back to Nat.
              let amount = mockDecryptBytes(b.ciphertext);
              decoded := decoded.concat([(b, amount)]);
            };
          };
        };

        if (decoded.size() == 0) return #err(#InvalidInput("No bids to reveal"));

        // Find minimum amount
        var minAmount: Nat = decoded[0].1;
        for ((_, amt) in decoded.values()) {
          if (amt < minAmount) { minAmount := amt };
        };

        let revealed: [RevealedBid] = decoded.map(
          func((b, amt)) {
            {
              id          = b.id;
              requestId   = b.requestId;
              contractor  = b.contractor;
              amountCents = amt;
              timelineDays = b.timelineDays;
              submittedAt = b.submittedAt;
              isWinner    = amt == minAmount;
            }
          }
        );

        revealedBids.add(requestId, revealed);
        #ok(revealed)
      };
    }
  };

  /// Returns already-revealed bids for a request, or an empty array if not yet revealed.
  /// L2: the homeowner and admins see every revealed bid; a bidder sees only
  /// their own; anyone else gets [].
  public query(msg) func getRevealedBids(requestId: Text) : async [RevealedBid] {
    let all = switch (revealedBids.get(requestId)) {
      case null  { return [] };
      case (?rb) { rb };
    };
    let full = isAdmin(msg.caller) or (switch (requests.get(requestId)) {
      case (?r) { isRequester(r, msg.caller) };
      case null { false };
    });
    if (full) all else all.filter(func(b) { b.contractor == msg.caller })
  };

  // ─── vetKeys Public Methods ───────────────────────────────────────────────────

  /// Returns the canister's BLS12-381 IBE public key for the sealed-bid context.
  /// Contractors call this before encrypting bid amounts with @dfinity/vetkeys.
  /// vetkd_public_key requires no cycles.
  public func getIbePublicKey() : async Blob {
    switch (ibePublicKeyCache) {
      case (?(name, key)) { if (name == vetkdKeyName) return key };
      case null {};
    };
    let name = vetkdKeyName;
    let response = await managementCanister.vetkd_public_key({
      canister_id = null;
      context     = IBE_CONTEXT;
      key_id      = { curve = #bls12_381_g2; name };
    });
    ibePublicKeyCache := ?(name, response.public_key);
    response.public_key
  };

  /// The public key is fixed for a key name and context, so it is fetched once
  /// per key and upgrade instead of one management call per request.
  private transient var ibePublicKeyCache : ?(Text, Blob) = null;

  /// Derive the homeowner's IBE private key (encrypted to their transport public key)
  /// and return it together with all sealed bids for a request.
  ///
  /// Only the request's homeowner may call this; the bid window must have closed.
  /// The frontend decrypts `encryptedKey` using the transport secret key → VetKey,
  /// then decrypts each bid's ciphertext with IbeCiphertext.deserialize().decrypt(vetKey).
  ///
  /// Costs one vetkd_derive_key fee per call (~26B cycles on key_1).
  public shared(msg) func revealBidsEncrypted(
    requestId:          Text,
    transportPublicKey: Blob
  ) : async Result.Result<SealedBidReveal, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    // Capture caller before any await — required for vetKeys security.
    let caller = msg.caller;

    switch (requests.get(requestId)) {
      case null { return #err(#NotFound) };
      case (?req) {
        switch (await* authorize(req.propertyId, req.homeowner, caller, true)) { case (#err(e)) return #err(e); case (#ok(_)) {} };

        // Bid window must be closed before reveal
        switch (req.closeAt) {
          case (?closeAt) {
            if (Time.now() < closeAt)
              return #err(#InvalidInput("Bid window has not yet closed"));
          };
          case null {
            return #err(#InvalidInput("This request does not use sealed bids"));
          };
        };

        // CD-17: no bids, nothing to open, so no key (and no fee). The
        // frontend opens no key when there are no bids.
        let bidIds = switch (sealedBidsByRequest.get(requestId)) {
          case null  { [] };
          case (?xs) { xs };
        };
        if (bidIds.size() == 0) return #ok({ encryptedKey = ""; bids = [] });

        // CD-3: cycles floor, then the per-request and canister-wide caps.
        // Checked after the auth await, so a stranger can't use up a
        // homeowner's reveals; nothing below awaits before the derive.
        if (not ThresholdCost.affordable(Cycles.balance(), vetkdDeriveCycles()))
          return #err(#Unavailable("Revealing bids is unavailable right now. Please try again later."));
        let now = Time.now();
        let nextCount : (Nat, Int) = switch (revealsByRequest.get(requestId)) {
          case (?(n, start)) {
            if (now - start < REVEAL_DAY_NS) {
              if (n >= MAX_REVEALS_PER_REQUEST_PER_DAY)
                return #err(#InvalidInput("You've opened these bids " # n.toText() # " times today. Please try again tomorrow."));
              (n + 1, start)
            } else { (1, now) }
          };
          case null { (1, now) };
        };
        // CD-17: per homeowner (the request's, so a manager's reveals count
        // against the home's account).
        let nextOwnerCount : (Nat, Int) = switch (revealsByHomeowner.get(req.homeowner)) {
          case (?(n, start)) {
            if (now - start < REVEAL_DAY_NS) {
              if (n >= MAX_REVEALS_PER_HOMEOWNER_PER_DAY)
                return #err(#InvalidInput("You've opened bids " # n.toText() # " times today. Please try again tomorrow."));
              (n + 1, start)
            } else { (1, now) }
          };
          case null { (1, now) };
        };
        if (not ThresholdCost.take(revealBudget, now, MAX_REVEALS_PER_DAY_TOTAL))
          return #err(#InvalidInput("Revealing bids is busy today. Please try again tomorrow."));
        revealsByRequest.add(requestId, nextCount);
        revealsByHomeowner.add(req.homeowner, nextOwnerCount);

        // Derive the homeowner's IBE private key encrypted to their transport key.
        // L1: derive for the request's identity, not the caller's principal —
        // the key opens this request's bids only, and works for a delegated
        // manager as well as the homeowner.
        let deriveResponse = await (with cycles = vetkdDeriveCycles()) managementCanister.vetkd_derive_key({
          input                = bidIdentity(requestId);
          context              = IBE_CONTEXT;
          transport_public_key = transportPublicKey;
          key_id               = { curve = #bls12_381_g2; name = vetkdKeyName };
        });

        // Collect all sealed bids for this request (bidIds read above; no
        // bid can arrive after closeAt).
        var bidList: [SealedBid] = [];
        for (bidId in bidIds.values()) {
          switch (sealedBids.get(bidId)) {
            case null {};
            case (?b) { bidList := bidList.concat([b]) };
          };
        };

        #ok({
          encryptedKey = deriveResponse.encrypted_key;
          bids         = bidList;
        })
      };
    }
  };

  // ─── Admin Functions ──────────────────────────────────────────────────────────

  /// Set the subscription tier for a principal.
  /// Called by an admin when a user's subscription changes.
  /// This is the only authoritative source for tier limits — callers cannot spoof.
  // ─── Usage sharing ───────────────────────────────────────────────────────────

  private transient let MAX_USAGE_MONTHS      : Nat   = 12;
  private transient let MAX_USAGE_MONTH_CENTS : Nat   = 10_000_000;   // $100k/month — anything above is a typo
  private transient let MAX_USAGE_AMOUNT      : Float = 1_000_000_000.0;

  /// Utilities a contractor for this service type has a real use for.
  private func relevantUsage(t: ServiceType) : [UsageCategory] {
    switch t {
      case (#HVAC or #Windows or #Insulation) { [#Electric, #Gas] };   // load sizing, efficiency
      case (#Electrical or #Solar)            { [#Electric] };         // panel/array sizing
      case (#Plumbing or #Landscaping)        { [#Water] };            // leaks, irrigation
      case (#Pool)                            { [#Water, #Electric] }; // fill/leaks, pump
      case (#Roofing or #Painting or #Flooring or #Gutters or #GeneralHandyman or #Pest
            or #Concrete or #Fencing or #Foundation or #Drywall or #KitchenRemodel
            or #BathroomRemodel or #Other) { [] };
    }
  };

  private func validMonth(m: Text) : Bool {
    let cs = m.toArray();
    if (cs.size() != 7 or cs[4] != '-') return false;
    for (i in [0, 1, 2, 3, 5, 6].values()) {
      if (cs[i] < '0' or cs[i] > '9') return false;
    };
    // Digits checked above, so the wrapping ops can't wrap.
    let mm = Nat32.toNat((cs[5].toNat32() -% 48) *% 10 +% (cs[6].toNat32() -% 48));
    mm >= 1 and mm <= 12
  };

  private func validateUsage(r: QuoteRequest, u: UsageSummary) : Result.Result<(), Error> {
    if (Text.size(u.asOf) != 10) return #err(#InvalidInput("asOf must be YYYY-MM-DD"));
    if (u.series.size() == 0) return #err(#InvalidInput("usage summary has no series"));
    let allowed = relevantUsage(r.serviceType);
    for ((s, i) in u.series.values().zip(Nat.range(0, u.series.size()))) {
      if (Option.isNull(allowed.find(func(c) { c == s.category })))
        return #err(#InvalidInput("category not relevant to this service type"));
      for (j in Nat.range(0, i)) {
        if (u.series[j].category == s.category) return #err(#InvalidInput("duplicate category"));
      };
      if (s.months.size() == 0 or s.months.size() > MAX_USAGE_MONTHS)
        return #err(#InvalidInput("each series needs 1–12 months"));
      switch (s.unit) { case (?unit) { if (Text.size(unit) == 0 or Text.size(unit) > 16) return #err(#InvalidInput("invalid unit")) }; case null {} };
      for ((m, k) in s.months.values().zip(Nat.range(0, s.months.size()))) {
        if (not validMonth(m.month)) return #err(#InvalidInput("month must be YYYY-MM"));
        for (l in Nat.range(0, k)) {
          if (s.months[l].month == m.month) return #err(#InvalidInput("duplicate month"));
        };
        if (m.amountCents > MAX_USAGE_MONTH_CENTS) return #err(#InvalidInput("monthly amount out of range"));
        switch (m.usage) {
          // Written so NaN fails too.
          case (?x) { if (not (x >= 0.0 and x <= MAX_USAGE_AMOUNT)) return #err(#InvalidInput("usage out of range")) };
          case null {};
        };
      };
    };
    #ok(())
  };

  /// Attach (or replace) utility usage on the caller's own open request.
  public shared(msg) func attachUsageSummary(requestId: Text, summary: UsageSummary) : async Result.Result<(), Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    switch (requests.get(requestId)) {
      case null { #err(#NotFound) };
      case (?r) {
        if (not isRequester(r, msg.caller)) return #err(#NotAuthorized);
        if (r.status != #Open and r.status != #Quoted)
          return #err(#InvalidInput("request is no longer open"));
        switch (validateUsage(r, summary)) { case (#err(e)) return #err(e); case _ {} };
        usageSummaries.add(requestId, summary);
        #ok(())
      };
    }
  };

  /// Stop sharing usage on the caller's request.
  public shared(msg) func removeUsageSummary(requestId: Text) : async Result.Result<(), Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    switch (requests.get(requestId)) {
      case null { #err(#NotFound) };
      case (?r) {
        if (not isRequester(r, msg.caller) and not isAdmin(msg.caller)) return #err(#NotAuthorized);
        usageSummaries.remove(requestId);
        #ok(())
      };
    }
  };

  /// Usage attached to a request. Readable by the requester, admins, any
  /// contractor who has quoted on it, and — while it's open — registered
  /// contractors the request is visible to (zip + quality thresholds).
  /// Everyone else gets NotAuthorized; no summary is #ok(null).
  public shared(msg) func getUsageSummary(requestId: Text) : async Result.Result<?UsageSummary, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    let r = switch (requests.get(requestId)) {
      case null { return #err(#NotFound) };
      case (?r) r;
    };
    let quoted = Option.isSome(quotesFor(requestId).find(func(q: Quote) : Bool {
      q.contractor == msg.caller
    }));
    if (not isRequester(r, msg.caller) and not isAdmin(msg.caller) and not quoted) {
      if (r.status != #Open and r.status != #Quoted) return #err(#NotAuthorized);
      if (Text.size(contrCanisterId) == 0) return #err(#NotAuthorized);   // can't verify — fail closed
      switch (await* contractorStats(msg.caller)) {
        case (#err(e))   { return #err(e) };
        case (#ok(null)) { return #err(#NotAuthorized) };
        case (#ok(?st))  { if (not contractorMatches(r, st)) return #err(#NotAuthorized) };
      };
    };
    // Re-read after the await: the homeowner may have removed it meanwhile.
    #ok(usageSummaries.get(requestId))
  };

  // ─── Subtypes of Other (#721) ─────────────────────────────────────────────────

  /// Most request ids getQuoteRequestSubtypes looks up in one call.
  private transient let MAX_SUBTYPE_LOOKUP = 200;

  /// Record what kind of #Other work the caller's own open request is for
  /// (a key from shared/ServiceSubtype.mo, e.g. "Septic"), or clear it with
  /// null. Only #Other requests take a subtype.
  public shared(msg) func setQuoteRequestSubtype(requestId: Text, subtype: ?Text) : async Result.Result<(), Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    let r = switch (requests.get(requestId)) { case null { return #err(#NotFound) }; case (?r) r };
    if (not isRequester(r, msg.caller)) return #err(#NotAuthorized);
    if (r.status != #Open and r.status != #Quoted)
      return #err(#InvalidInput("This request is no longer open"));
    if (r.serviceType != #Other)
      return #err(#InvalidInput("Only an Other request can have a subtype"));
    switch (subtype) {
      case null { requestSubtypes.remove(requestId) };
      case (?k) {
        if (not ServiceSubtypes.isKey(k)) return #err(#InvalidInput("Unknown kind of work"));
        requestSubtypes.add(requestId, k);
      };
    };
    #ok(())
  };

  /// The subtypes of these requests, as (requestId, subtype key) pairs.
  /// Requests without one, and unknown ids, are left out. Open to any caller,
  /// like the request's service type itself (getQuoteRequest). At most 200 ids.
  public query func getQuoteRequestSubtypes(requestIds: [Text]) : async [(Text, Text)] {
    let out = List.empty<(Text, Text)>();
    for (id in requestIds.sliceToArray(0, Nat.min(requestIds.size(), MAX_SUBTYPE_LOOKUP)).values()) {
      switch (requestSubtypes.get(id)) { case (?k) out.add((id, k)); case null {} };
    };
    out.toArray()
  };

  // ─── Visit times on accepted quotes ───────────────────────────────────────────

  /// The accepted quote and its request, or why there isn't one.
  private func acceptedQuote(quoteId: Text) : Result.Result<(Quote, QuoteRequest), Error> {
    let q = switch (quotes.get(quoteId)) { case null { return #err(#NotFound) }; case (?q) q };
    let r = switch (requests.get(q.requestId)) { case null { return #err(#NotFound) }; case (?r) r };
    if (q.status != #Accepted) return #err(#InvalidInput("Visit times can only be set on an accepted quote"));
    #ok((q, r))
  };

  private func bookingSummary(r: QuoteRequest) : Text { ServiceTypes.toText(r.serviceType) };

  /// The contractor of an accepted quote offers up to 5 visit times (and a
  /// short note). Replaces any earlier offer; on a booked visit it is a
  /// reschedule, and the homeowner picks again. The homeowner is notified.
  public shared(msg) func offerVisitTimes(quoteId: Text, slots: [VisitSlot], note: Text) : async Result.Result<VisitBooking, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    let res = offerVisitTimesAs(msg.caller, quoteId, slots, note);
    // The contractor's own offer replaces an agent's.
    switch (res) { case (#ok(_)) visitOfferedByAgent.remove(quoteId); case _ {} };
    res
  };

  private func offerVisitTimesAs(caller: Principal, quoteId: Text, slots: [VisitSlot], note: Text) : Result.Result<VisitBooking, Error> {
    let (q, r) = switch (acceptedQuote(quoteId)) { case (#err(e)) return #err(e); case (#ok(x)) x };
    if (q.contractor != caller) return #err(#NotAuthorized);
    let now = Time.now();
    switch (Visits.validate(slots, note, now)) { case (?m) return #err(#InvalidInput(m)); case null {} };
    let booking : VisitBooking = {
      quoteId; requestId = q.requestId; status = #TimesOffered; offered = slots; booked = null; note; updatedAt = now;
    };
    visitBookings.add(quoteId, booking);
    notify(NotifyKinds.VISIT_TIMES_OFFERED, ?r.homeowner, quoteId, bookingSummary(r));
    #ok(booking)
  };

  /// The homeowner (or a manager with write access) books one of the offered
  /// times, by its position in the offer. The contractor is notified, and
  /// both sides get a reminder the day before.
  public shared(msg) func bookVisitTime(quoteId: Text, slotIndex: Nat) : async Result.Result<VisitBooking, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    let (_, r0) = switch (acceptedQuote(quoteId)) { case (#err(e)) return #err(e); case (#ok(x)) x };
    switch (await* authorize(r0.propertyId, r0.homeowner, msg.caller, true)) { case (#err(e)) return #err(e); case (#ok(_)) {} };
    // Re-read after the await: the contractor may have changed the offer.
    let (q, r) = switch (acceptedQuote(quoteId)) { case (#err(e)) return #err(e); case (#ok(x)) x };
    let b = switch (visitBookings.get(quoteId)) { case null { return #err(#NotFound) }; case (?b) b };
    if (b.status != #TimesOffered) return #err(#InvalidInput("There are no offered times to pick from"));
    if (slotIndex >= b.offered.size()) return #err(#InvalidInput("Pick one of the offered times"));
    let slot = b.offered[slotIndex];
    let now = Time.now();
    if (slot.startsAt <= now) return #err(#InvalidInput("That time has passed; ask for other times"));
    let booking : VisitBooking = { b with status = #Booked; booked = ?slot; updatedAt = now };
    visitBookings.add(quoteId, booking);
    notify(NotifyKinds.VISIT_BOOKED, ?q.contractor, quoteId, bookingSummary(r));
    notify(NotifyKinds.VISIT_CONFIRMED, ?r.homeowner, quoteId, bookingSummary(r));
    #ok(booking)
  };

  /// The homeowner asks the contractor for other times (before or after
  /// booking). Any booked time is released.
  public shared(msg) func askForNewVisitTimes(quoteId: Text) : async Result.Result<VisitBooking, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    let (_, r0) = switch (acceptedQuote(quoteId)) { case (#err(e)) return #err(e); case (#ok(x)) x };
    switch (await* authorize(r0.propertyId, r0.homeowner, msg.caller, true)) { case (#err(e)) return #err(e); case (#ok(_)) {} };
    let (q, r) = switch (acceptedQuote(quoteId)) { case (#err(e)) return #err(e); case (#ok(x)) x };
    let b = switch (visitBookings.get(quoteId)) { case null { return #err(#NotFound) }; case (?b) b };
    if (b.status != #TimesOffered and b.status != #Booked)
      return #err(#InvalidInput("There are no times to change"));
    let booking : VisitBooking = { b with status = #NewTimesRequested; booked = null; updatedAt = Time.now() };
    visitBookings.add(quoteId, booking);
    notify(NotifyKinds.VISIT_NEW_TIMES_REQUESTED, ?q.contractor, quoteId, bookingSummary(r));
    #ok(booking)
  };

  /// Either side cancels the visit. The other side is notified. The contractor
  /// can offer new times afterwards.
  public shared(msg) func cancelVisit(quoteId: Text) : async Result.Result<VisitBooking, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    let (q0, r0) = switch (acceptedQuote(quoteId)) { case (#err(e)) return #err(e); case (#ok(x)) x };
    let byContractor = q0.contractor == msg.caller;
    if (not byContractor) {
      switch (await* authorize(r0.propertyId, r0.homeowner, msg.caller, true)) { case (#err(e)) return #err(e); case (#ok(_)) {} };
    };
    let (q, r) = switch (acceptedQuote(quoteId)) { case (#err(e)) return #err(e); case (#ok(x)) x };
    let b = switch (visitBookings.get(quoteId)) { case null { return #err(#NotFound) }; case (?b) b };
    if (b.status == #Cancelled) return #err(#InvalidInput("The visit is already cancelled"));
    let booking : VisitBooking = { b with status = #Cancelled; booked = null; updatedAt = Time.now() };
    visitBookings.add(quoteId, booking);
    notify(NotifyKinds.VISIT_CANCELLED, if (byContractor) ?r.homeowner else ?q.contractor, quoteId, bookingSummary(r));
    #ok(booking)
  };

  /// True when `caller` is the requester of the request behind `q` (and
  /// hasn't sold the home since).
  private func requesterOfQuote(q: Quote, caller: Principal) : Bool {
    switch (requests.get(q.requestId)) { case (?r) isRequester(r, caller); case null false }
  };

  /// The visit bookings on these quotes the caller can see: the quote's
  /// contractor, the request's homeowner, admins and the notification relay.
  /// Quotes with no booking, and ones the caller can't see, are left out.
  /// At most 100 ids.
  public query(msg) func getVisitBookings(quoteIds: [Text]) : async [VisitBooking] {
    let out = List.empty<VisitBooking>();
    let privileged = isAdmin(msg.caller) or isNotifier(msg.caller);
    for (id in quoteIds.sliceToArray(0, Nat.min(quoteIds.size(), Visits.MAX_LOOKUP)).values()) {
      switch (visitBookings.get(id), quotes.get(id)) {
        case (?b, ?q) {
          if (privileged or q.contractor == msg.caller or requesterOfQuote(q, msg.caller)) out.add(b);
        };
        case _ {};
      };
    };
    out.toArray()
  };

  // ─── Contractor agents ──────────────────────────────────────────────────────

  private transient let MAX_AGENT_LOOKUP = 100;

  type ActingAgent = { contractor: Principal; stamp: AgentStamp; maxQuoteCents: ?Nat };

  /// The agent's live registration on the contractor canister, or why it
  /// couldn't be read.
  private func agentRegistration(agent: Principal) : async* Result.Result<?AgentKeys.AgentRegistration, Error> {
    if (contrCanisterId == "") return #err(#Unavailable(Canisters.unavailable("contractor")));
    try { #ok(await AgentKeys.registry(contrCanisterId).getAgentRegistration(agent)) }
    catch (_) { #err(#Unavailable(Canisters.unavailable("contractor"))) }
  };

  /// The contractor `agent` acts for with `scope`, or why it can't. Checked
  /// on every call, so a revoked or expired key stops at once. Agent calls
  /// also use up the contractor's own per-minute allowance, so several agents
  /// can't multiply it.
  /// CD-25 (cycle-drain audit 2026-12-16): any principal could make every
  /// agent* call cost an inter-canister call to contractor. A "not an agent"
  /// answer is remembered for 10 minutes, so a newly linked agent may wait
  /// that long. Transient: resets on upgrade (reviewing-motoko S2).
  private transient let NOT_AGENT_TTL_NS : Int = 600_000_000_000;
  private transient let MAX_NOT_AGENT_ENTRIES : Nat = 10_000;
  private transient let notAgents = Map.empty<Principal, Int>();

  private func knownNotAgent(p: Principal, now: Int) : Bool {
    switch (notAgents.get(p)) { case (?at) now - at < NOT_AGENT_TTL_NS; case null false }
  };

  private func rememberNotAgent(p: Principal, now: Int) {
    if (notAgents.size() >= MAX_NOT_AGENT_ENTRIES) {
      for ((k, at) in notAgents.entries().toArray().values()) {
        if (now - at >= NOT_AGENT_TTL_NS) notAgents.remove(k);
      };
      if (notAgents.size() >= MAX_NOT_AGENT_ENTRIES) notAgents.clear();
    };
    notAgents.add(p, now);
  };

  private func asAgent(agent: Principal, scope: AgentScope) : async* Result.Result<ActingAgent, Error> {
    if (knownNotAgent(agent, Time.now())) return #err(#NotAuthorized);
    let reg = switch (await* agentRegistration(agent)) { case (#err(e)) return #err(e); case (#ok(r)) r };
    switch (reg) {
      case null { rememberNotAgent(agent, Time.now()); #err(#NotAuthorized) };
      case (?r) {
        if (not AgentKeys.hasScope(r.scopes, scope)) return #err(#NotAuthorized);
        if (not tryConsumeUpdateSlot(r.contractor)) return #err(#RateLimited);
        #ok({ contractor = r.contractor; stamp = { agent; name = r.name; at = Time.now() }; maxQuoteCents = r.maxQuoteCents })
      };
    }
  };

  private func acceptsAgentOffers(homeowner: Principal) : Bool {
    Option.isNull(agentOffersOff.get(homeowner))
  };

  /// Whether the homeowner behind `q` lets contractors' agents see and act on it.
  private func quoteOpenToAgents(q: Quote) : Bool {
    switch (requests.get(q.requestId)) { case (?r) acceptsAgentOffers(r.homeowner); case null false }
  };

  private transient let AGENTS_OFF_MSG = "This homeowner takes quotes and visit times from contractors directly, not from their assistants.";

  /// Open requests the agent's contractor can bid on (as getOpenRequestsForMe
  /// for the contractor), leaving out homeowners who turned agent offers off.
  /// Scope ReadLeads.
  public shared(msg) func agentGetOpenRequests() : async Result.Result<[QuoteRequest], Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    let a = switch (await* asAgent(msg.caller, #ReadLeads)) { case (#err(e)) return #err(e); case (#ok(a)) a };
    let open = await* openRequestsFor(a.contractor);
    #ok(open.filter(func(r: QuoteRequest) : Bool {
      switch (requests.get(r.id)) { case (?full) acceptsAgentOffers(full.homeowner); case null false }
    }))
  };

  /// The agent's contractor's quotes, each with its visit. The visit is left
  /// out where the homeowner turned agent offers off (S-5, security audit
  /// 2026-11-30). Scope ReadLeads.
  public composite query(msg) func agentGetMyQuotes() : async Result.Result<[AgentQuoteView], Error> {
    if (msg.caller.isAnonymous()) return #err(#NotAuthorized);
    if (contrCanisterId == "") return #err(#Unavailable(Canisters.unavailable("contractor")));
    let reg = try { await AgentKeys.registry(contrCanisterId).getAgentRegistration(msg.caller) }
              catch (_) { return #err(#Unavailable(Canisters.unavailable("contractor"))) };
    switch (reg) {
      case null { #err(#NotAuthorized) };
      case (?r) {
        if (not AgentKeys.hasScope(r.scopes, #ReadLeads)) return #err(#NotAuthorized);
        #ok(Index.records(quotesByContractor, r.contractor.toText(), quotes)
          .map(func(q: Quote) : AgentQuoteView {
            { quote = q; visit = if (quoteOpenToAgents(q)) visitBookings.get(q.id) else null }
          })
          .toArray())
      };
    }
  };

  /// Send a quote as the agent's contractor, as submitQuote does, up to the
  /// cap the contractor set. The quote is labelled as sent by the agent.
  /// Scope SubmitQuote.
  public shared(msg) func agentSubmitQuote(
    requestId: Text,
    amount: Nat,
    timeline: Nat,
    validUntil: Time.Time
  ) : async Result.Result<Quote, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    let a = switch (await* asAgent(msg.caller, #SubmitQuote)) { case (#err(e)) return #err(e); case (#ok(a)) a };
    switch (a.maxQuoteCents) {
      case (?cap) { if (amount > cap) return #err(#InvalidInput("This quote is above the most your contractor lets you send.")) };
      case null { return #err(#NotAuthorized) };
    };
    switch (requests.get(requestId)) {
      case null { return #err(#NotFound) };
      case (?r) { if (not acceptsAgentOffers(r.homeowner)) return #err(#InvalidInput(AGENTS_OFF_MSG)) };
    };
    let res = await* submitQuoteAs(a.contractor, requestId, amount, timeline, validUntil);
    switch (res) { case (#ok(q)) quoteSentByAgent.add(q.id, a.stamp); case _ {} };
    res
  };

  /// Offer visit times on the contractor's accepted quote, as offerVisitTimes
  /// does. The offer is labelled as the agent's. Scope OfferVisitTimes.
  public shared(msg) func agentOfferVisitTimes(quoteId: Text, slots: [VisitSlot], note: Text) : async Result.Result<VisitBooking, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    let a = switch (await* asAgent(msg.caller, #OfferVisitTimes)) { case (#err(e)) return #err(e); case (#ok(a)) a };
    let q = switch (quotes.get(quoteId)) { case null { return #err(#NotFound) }; case (?q) q };
    if (requests.get(q.requestId) == null) return #err(#NotFound);
    if (not quoteOpenToAgents(q)) return #err(#InvalidInput(AGENTS_OFF_MSG));
    let res = offerVisitTimesAs(a.contractor, quoteId, slots, note);
    switch (res) { case (#ok(_)) visitOfferedByAgent.add(quoteId, a.stamp); case _ {} };
    res
  };

  /// What contractors' agents did on these quotes (at most 100), for the
  /// quote's homeowner, its contractor and admins. Quotes no agent touched
  /// are left out.
  public query(msg) func getAgentActivity(quoteIds: [Text]) : async [AgentActivity] {
    let out = List.empty<AgentActivity>();
    for (id in quoteIds.sliceToArray(0, Nat.min(quoteIds.size(), MAX_AGENT_LOOKUP)).values()) {
      switch (quotes.get(id)) {
        case (?q) {
          if (q.contractor == msg.caller or requesterOfQuote(q, msg.caller) or isAdmin(msg.caller)) {
            let sent = quoteSentByAgent.get(id);
            let offered = visitOfferedByAgent.get(id);
            if (Option.isSome(sent) or Option.isSome(offered)) {
              out.add({ quoteId = id; quoteSentBy = sent; visitOfferedBy = offered });
            };
          };
        };
        case null {};
      };
    };
    out.toArray()
  };

  /// Whether contractors' assistants may send the caller quotes and visit
  /// times (on by default; their offers are always labelled).
  public shared(msg) func setAgentOffersAllowed(allowed: Bool) : async Result.Result<(), Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    if (allowed) agentOffersOff.remove(msg.caller) else agentOffersOff.add(msg.caller, Time.now());
    #ok(())
  };

  public query(msg) func getAgentOffersAllowed() : async Bool {
    acceptsAgentOffers(msg.caller)
  };

  // ─── In-app payments (Stripe Connect) ────────────────────────────────────────

  private func isPaymentRelay(p: Principal) : Bool {
    isAdmin(p) or Admin.contains(paymentRelayEntries, p)
  };

  /// The card price: the bid grossed up so a 2.9% + 30¢ card fee leaves the
  /// bid, rounded up to the cent.
  public query func cardPriceFor(bidCents: Nat) : async Nat { JobPayments.cardPrice(bidCents) };

  /// Admin: allow or revoke the Worker's identity for payments.
  public shared(msg) func addPaymentRelay(p: Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    paymentRelayEntries := Admin.add(paymentRelayEntries, p);
    #ok(())
  };

  public shared(msg) func removePaymentRelay(p: Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    paymentRelayEntries := Admin.remove(paymentRelayEntries, p);
    #ok(())
  };

  /// Relay only: a contractor's Stripe Connect account, after onboarding and
  /// on every account.updated event. (The Worker checks, before each
  /// checkout, that Stripe's account names this contractor: S-7.)
  public shared(msg) func relaySetPayoutAccount(contractor: Principal, account: PayoutAccount) : async Result.Result<(), Error> {
    if (not isPaymentRelay(msg.caller)) return #err(#NotAuthorized);
    if (account.accountId.size() == 0 or account.accountId.size() > JobPayments.MAX_REF_CHARS)
      return #err(#InvalidInput("accountId is invalid"));
    payoutAccounts.add(contractor, { account with updatedAt = Time.now() });
    #ok(())
  };

  /// The caller's own payout account, if they started setting one up.
  public query(msg) func getMyPayoutAccount() : async ?PayoutAccount {
    payoutAccounts.get(msg.caller)
  };

  /// Relay only: a contractor's payout account (null for anyone else).
  public query(msg) func relayGetPayoutAccount(contractor: Principal) : async ?PayoutAccount {
    if (not isPaymentRelay(msg.caller)) return null;
    payoutAccounts.get(contractor)
  };

  /// Whether each contractor can be paid in the app, as (principal, ready)
  /// pairs. Open to any caller, like a contractor's profile. At most 100.
  public query func getPayoutReady(contractors: [Principal]) : async [(Principal, Bool)] {
    let out = List.empty<(Principal, Bool)>();
    for (c in contractors.sliceToArray(0, Nat.min(contractors.size(), JobPayments.MAX_LOOKUP)).values()) {
      out.add((c, switch (payoutAccounts.get(c)) { case (?a) a.transfersActive; case null false }));
    };
    out.toArray()
  };

  /// The accepted quote, its request and the contractor's ready account, or why
  /// it can't be paid in the app by `payer`.
  private func payable(quoteId: Text, payer: Principal) : Result.Result<(Quote, QuoteRequest, PayoutAccount), Error> {
    let (q, r) = switch (acceptedQuote(quoteId)) { case (#err(e)) return #err(e); case (#ok(x)) x };
    if (not isRequester(r, payer)) return #err(#NotAuthorized);
    if (paymentInProgress(quoteId)) {
      return #err(#InvalidInput(switch (jobPayments.get(quoteId)) {
        case (?{ status = #Paid }) "This job is already paid";
        case _ "A bank payment for this job is already on its way";
      }));
    };
    let a = switch (payoutAccounts.get(q.contractor)) {
      case (?a) a;
      case null return #err(#InvalidInput("This contractor hasn't set up payments in HomeGentic yet"));
    };
    if (not a.transfersActive) return #err(#InvalidInput("This contractor's payment setup isn't finished yet"));
    #ok((q, r, a))
  };

  /// True when money for the job has moved or is moving (#Processing or #Paid).
  private func paymentInProgress(quoteId: Text) : Bool {
    switch (jobPayments.get(quoteId)) {
      case (?p) p.status == #Paid or p.status == #Processing;
      case null false;
    }
  };

  /// Relay only: `payer` wants to pay `quoteId` in the app. Checks they are
  /// the request's homeowner, the quote is accepted and the contractor can be
  /// paid, holds any referral fee so the saved card isn't charged meanwhile,
  /// and returns the prices.
  public shared(msg) func relayPrepareJobPayment(quoteId: Text, payer: Principal) : async Result.Result<PaymentTerms, Error> {
    if (not isPaymentRelay(msg.caller)) return #err(#NotAuthorized);
    switch (payable(quoteId, payer)) { case (#err(e)) return #err(e); case (#ok(_)) {} };
    var referral = 0;
    var held = false;
    if (feeCanisterId != "") {
      let res = try { await Canisters.fee(feeCanisterId).holdReferralFeeInApp(quoteId) } catch (_) {
        return #err(#Unavailable("Payments are unavailable right now. Please try again."))
      };
      switch (res) {
        case (#ok(?cents)) { referral := cents; held := true };
        case (#ok(null)) {};
        case (#err(_)) return #err(#Unavailable("Payments are unavailable right now. Please try again."));
      };
    };
    // Re-read after the await.
    switch (payable(quoteId, payer)) {
      case (#ok((q, r, a))) {
        // ICPSwap audit F5: Stripe refuses a charge under 50¢ or one whose
        // fee is more than the charge, so don't start one (and give back the
        // hold, so the fee is charged the usual way).
        // A bid accepted before the F1 maximum existed is checked here too.
        if (not Money.validBid(q.amount) or not Money.chargeable(q.amount, referral)) {
          if (held and not paymentInProgress(quoteId)) {
            try { ignore await Canisters.fee(feeCanisterId).releaseReferralFeeInApp(quoteId) } catch (_) {};
          };
          return #err(#InvalidInput(
            if (q.amount > Money.MAX_BID_CENTS) "This job's price is above what can be paid in the app. Please pay your contractor directly."
            else "This job is too small to pay in the app. Please pay your contractor directly."
          ));
        };
        #ok({
          quoteId; requestId = r.id; contractor = q.contractor; homeowner = r.homeowner; accountId = a.accountId;
          bidCents = q.amount; cardCents = JobPayments.cardPrice(q.amount); referralFeeCents = referral;
        })
      };
      case (#err(e)) {
        // S-9: the payment can't go ahead after all, so the hold just taken
        // would only delay the usual charge. A payment already on its way
        // keeps it.
        if (held and not paymentInProgress(quoteId)) {
          try { ignore await Canisters.fee(feeCanisterId).releaseReferralFeeInApp(quoteId) } catch (_) {};
        };
        #err(e)
      };
    }
  };

  /// Relay only: a checkout was opened for the terms relayPrepareJobPayment
  /// gave. Replaces an earlier Started or Failed attempt; the replaced
  /// checkout is remembered, so a payment made through it still counts (S-2).
  public shared(msg) func relayRecordJobPayment(
    quoteId: Text, payer: Principal, method: JobPaymentMethod, referralFeeCents: Nat, checkoutRef: Text
  ) : async Result.Result<JobPayment, Error> {
    if (not isPaymentRelay(msg.caller)) return #err(#NotAuthorized);
    if (checkoutRef.size() == 0 or checkoutRef.size() > JobPayments.MAX_REF_CHARS) return #err(#InvalidInput("checkoutRef is invalid"));
    let (q, r, _) = switch (payable(quoteId, payer)) { case (#err(e)) return #err(e); case (#ok(x)) x };
    if (not Money.validBid(q.amount) or not Money.chargeable(JobPayments.amountFor(method, q.amount), JobPayments.platformFee(method, q.amount, referralFeeCents)) or referralFeeCents > q.amount)
      return #err(#InvalidInput("referralFeeCents is invalid"));
    let now = Time.now();
    let p : JobPayment = {
      quoteId; requestId = r.id; contractor = q.contractor; homeowner = r.homeowner; method;
      bidCents = q.amount;
      amountCents = JobPayments.amountFor(method, q.amount);
      platformFeeCents = JobPayments.platformFee(method, q.amount, referralFeeCents);
      referralFeeCents; status = #Started; checkoutRef; paymentRef = "";
      createdAt = now; updatedAt = now;
    };
    jobPayments.add(quoteId, p);
    let earlier = (checkoutAttempts.get(quoteId) ?? []).filter(func(a : JobPayments.CheckoutAttempt) : Bool { a.checkoutRef != checkoutRef });
    let kept = if (earlier.size() >= JobPayments.MAX_ATTEMPTS) earlier.sliceToArray(earlier.size() - JobPayments.MAX_ATTEMPTS + 1 : Int, earlier.size()) else earlier;
    checkoutAttempts.add(quoteId, kept.concat([{ checkoutRef; method; referralFeeCents; recordedAt = now }]));
    #ok(p)
  };

  private func notifyPayment(p: JobPayment) {
    let amountLabel = "$" # (p.bidCents / 100).toText();
    switch (p.status) {
      case (#Processing) { notify(NotifyKinds.JOB_PAYMENT_PROCESSING, ?p.contractor, p.quoteId, amountLabel) };
      case (#Paid) {
        notify(NotifyKinds.JOB_PAYMENT_PAID, ?p.contractor, p.quoteId, amountLabel);
        notify(NotifyKinds.JOB_PAYMENT_RECEIPT, ?p.homeowner, p.requestId, amountLabel);
      };
      case (#Failed) { notify(NotifyKinds.JOB_PAYMENT_FAILED, ?p.homeowner, p.requestId, amountLabel) };
      case (#Started) {};
    };
  };

  /// Settle a paid payment's referral fee on the fee canister. Idempotent:
  /// the fee canister answers the same for the same payment, so a retried
  /// event settles a fee a failed call left open (S-1, security audit
  /// 2026-11-30) and reports a refund that is still owed again.
  private func settleFee(p: JobPayment) : async* Result.Result<PaymentUpdate, Error> {
    let none = { payment = p; refundCents = 0; refundPayment = false };
    if (feeCanisterId == "" or p.referralFeeCents == 0) return #ok(none);
    let settled = try { await Canisters.fee(feeCanisterId).settleReferralFeeInApp(p.quoteId, "inapp:" # p.paymentRef) } catch (_) {
      return #err(#Unavailable("Could not record the referral fee"))
    };
    switch (settled) {
      case (#ok(true)) #ok(none);
      case (#ok(false)) #ok({ none with refundCents = p.referralFeeCents });
      case (#err(_)) #err(#Unavailable("Could not record the referral fee"));
    }
  };

  /// Relay only: Stripe reported a checkout's progress. #Paid settles the
  /// referral fee on the fee canister; when it had already been paid another
  /// way, refundCents says how much of HomeGentic's share to give back. A
  /// payment through a checkout this job no longer needs comes back with
  /// refundPayment = true. Repeating an update is harmless, and a repeat
  /// after a failed fee call finishes the settlement.
  public shared(msg) func relayUpdateJobPayment(
    quoteId: Text, checkoutRef: Text, status: JobPaymentStatus, paymentRef: Text
  ) : async Result.Result<PaymentUpdate, Error> {
    if (not isPaymentRelay(msg.caller)) return #err(#NotAuthorized);
    if (paymentRef.size() > JobPayments.MAX_REF_CHARS) return #err(#InvalidInput("paymentRef is invalid"));
    let p = switch (jobPayments.get(quoteId)) { case null return #err(#NotFound); case (?p) p };
    let attempt = (checkoutAttempts.get(quoteId) ?? []).find(func(a : JobPayments.CheckoutAttempt) : Bool { a.checkoutRef == checkoutRef });
    let unchanged = { payment = p; refundCents = 0; refundPayment = false };
    switch (JobPayments.step(p, attempt, checkoutRef, status, paymentRef, Time.now())) {
      case (#invalid(m)) #err(#InvalidInput(m));
      case (#unchanged) #ok(unchanged);
      case (#duplicate) #ok({ unchanged with refundPayment = true });
      case (#settleAgain) await* settleFee(p);
      case (#apply(next)) {
        jobPayments.add(quoteId, next);
        notifyPayment(next);
        switch (next.status) {
          case (#Paid) await* settleFee(next);
          case (#Failed) {
            if (feeCanisterId != "" and next.referralFeeCents > 0) {
              try { ignore await Canisters.fee(feeCanisterId).releaseReferralFeeInApp(quoteId) } catch (_) {};
            };
            #ok({ unchanged with payment = next })
          };
          case _ #ok({ unchanged with payment = next });
        }
      };
    }
  };

  /// The in-app payments on these quotes the caller can see: the contractor,
  /// the homeowner, admins and the payment relay. At most 100 ids.
  public query(msg) func getJobPayments(quoteIds: [Text]) : async [JobPayment] {
    let out = List.empty<JobPayment>();
    let privileged = isPaymentRelay(msg.caller) or isNotifier(msg.caller);
    for (id in quoteIds.sliceToArray(0, Nat.min(quoteIds.size(), JobPayments.MAX_LOOKUP)).values()) {
      switch (jobPayments.get(id)) {
        case (?p) {
          let homeowner = switch (requests.get(p.requestId)) { case (?r) isRequester(r, msg.caller); case null false };
          if (privileged or p.contractor == msg.caller or homeowner) out.add(p);
        };
        case null {};
      };
    };
    out.toArray()
  };

  // ─── Home sales (S-6, security audit 2026-11-30) ──────────────────────────────

  /// True when `caller` asked for `r` and still holds the home: a seller
  /// stops reading the requests, quotes, visits and payments of a home they
  /// sold (as job does since X-8). Co-owners and managers act through the
  /// property canister (authorize), as before.
  private func isRequester(r: QuoteRequest, caller: Principal) : Bool {
    r.homeowner == caller and not soldHome(r.propertyId, caller)
  };

  private func soldHome(propertyId: Text, p: Principal) : Bool {
    switch (homeSellers.get(propertyId)) {
      case (?list) Option.isSome(list.find(func(x : Principal) : Bool { x == p }));
      case null false;
    }
  };

  /// The property canister reports that `from` sold `propertyId` to `to`.
  /// `from` stops reading the home's quote records; `to` loses any earlier
  /// mark, so buying a home back restores the view. Property canister and
  /// admins only.
  public shared(msg) func propertyTransferred(propertyId: Text, from: Principal, to: Principal) : async Result.Result<(), Error> {
    if (msg.caller.toText() != propCanisterId and not isAdmin(msg.caller)) return #err(#NotAuthorized);
    if (propertyId.size() == 0 or propertyId.size() > 100) return #err(#InvalidInput("invalid propertyId"));
    let list = (homeSellers.get(propertyId) ?? []).filter(func(x : Principal) : Bool { x != from and x != to });
    let grown = if (from == to) list else list.concat([from]);
    // Keep the 100 most recent sellers of one home.
    let next = if (grown.size() > 100) grown.sliceToArray(grown.size() - 100 : Int, grown.size()) else grown;
    if (next.size() == 0) homeSellers.remove(propertyId) else homeSellers.add(propertyId, next);
    #ok(())
  };

  // ─── Account Deletion ────────────────────────────────────────────────────────

  /// Removes one sealed bid and its by-request / by-contractor index entries.
  private func deleteSealedBid(bidId: Text) {
    switch (sealedBids.get(bidId)) {
      case null {};
      case (?b) {
        sealedBids.remove(bidId);
        Index.remove(sealedBidsByBidder, b.contractor.toText(), bidId);
        sealedBidsByContractor.remove(b.contractor.toText() # ":" # b.requestId);
        switch (sealedBidsByRequest.get(b.requestId)) {
          case null {};
          case (?xs) {
            let rest = xs.filter(func(x) { x != bidId });
            if (rest.size() == 0) sealedBidsByRequest.remove(b.requestId)
            else sealedBidsByRequest.add(b.requestId, rest);
          };
        };
      };
    };
  };

  /// Forget the payment on a deleted quote only once nothing can come of it.
  func dropFailedPayment(quoteId : Text) {
    switch (jobPayments.get(quoteId)) {
      case (?p) { if (p.status != #Failed) return };
      case null {};
    };
    jobPayments.remove(quoteId);
    checkoutAttempts.remove(quoteId);
  };

  /// Account deletion: removes everything this canister holds for the caller.
  /// Returns how many records were removed.
  ///
  ///   - Quote requests the caller made as homeowner, with every quote, sealed
  ///     bid, revealed-bid snapshot and usage summary on them.
  ///   - Quotes and sealed bids the caller placed as a contractor, but only on
  ///     requests still taking bids (#Open/#Quoted, sealed-bid window not
  ///     closed, not yet revealed). Bids on accepted/closed/cancelled or
  ///     revealed requests are kept: they are the other homeowner's record of
  ///     who bid what.
  ///   - Push-outbox events addressed to the caller or about deleted records.
  ///
  /// Kept on purpose: records of in-app payments that settled or may still
  /// settle (SA-6: a bank payment clears days later, and the contractor and
  /// the referral fee depend on it), which only the contractor, admins and the
  /// payment relay can read afterwards; and the caller's entries in contractorRateLimits /
  /// updateCallLimits (rate-limit windows; deleting them would reset limits).
  public shared(msg) func deleteMyData() : async Result.Result<Nat, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    if (msg.caller.isAnonymous()) return #err(#NotAuthorized);
    let caller = msg.caller;
    let now = Time.now();
    var removed = 0;
    let deletedRefs = Set.empty<Text>();

    payoutAccounts.remove(caller);
    agentOffersOff.remove(caller);

    // 1. The caller's own requests and everything on them.
    let myRequestIds = Index.ids(requestsByHomeowner, caller.toText()).toArray();
    for (reqId in myRequestIds.values()) {
      let quoteIds = quotesFor(reqId).map(func(q) { q.id }).toArray();
      for (qid in quoteIds.values()) {
        Index.delete(quotes, quoteIndexes, qid);
        visitBookings.remove(qid);
        quoteSentByAgent.remove(qid);
        visitOfferedByAgent.remove(qid);
        dropFailedPayment(qid);
        deletedRefs.add(qid);
        removed += 1;
      };
      let bidIds = switch (sealedBidsByRequest.get(reqId)) { case null []; case (?xs) xs };
      for (bidId in bidIds.values()) { deleteSealedBid(bidId); removed += 1 };
      sealedBidsByRequest.remove(reqId);
      revealedBids.remove(reqId);
      usageSummaries.remove(reqId);
      requestSubtypes.remove(reqId);
      Index.delete(requests, requestIndexes, reqId);
      deletedRefs.add(reqId);
      removed += 1;
    };

    // 2. Bids the caller placed on other homeowners' requests that are still open.
    func stillOpen(reqId: Text) : Bool {
      switch (requests.get(reqId)) {
        case null { false };
        case (?r) { r.status == #Open or r.status == #Quoted };
      }
    };
    let myQuoteIds = Index.records(quotesByContractor, caller.toText(), quotes)
      .filter(func(q) { stillOpen(q.requestId) and q.status == #Pending })
      .map(func(q) { q.id })
      .toArray();
    for (qid in myQuoteIds.values()) {
      switch (quotes.get(qid)) {
        case null {};
        case (?q) {
          Index.delete(quotes, quoteIndexes, qid);
          quoteSentByAgent.remove(qid);
          deletedRefs.add(qid);
          removed += 1;
          // A #Quoted request with no quotes left goes back to #Open.
          switch (requests.get(q.requestId)) {
            case (?r) {
              if (r.status == #Quoted and Option.isNull(quotesFor(r.id).next())) {
                putRequest({ r with status = #Open });
              };
            };
            case null {};
          };
        };
      };
    };
    let mySealedBidIds = Index.records(sealedBidsByBidder, caller.toText(), sealedBids)
      .filter(func(b) {
        b.contractor == caller and stillOpen(b.requestId)
          and Option.isNull(revealedBids.get(b.requestId))
          and (switch (requests.get(b.requestId)) {
                 case (?r) { switch (r.closeAt) { case (?c) now < c; case null true } };
                 case null false;
               })
      })
      .map(func(b) { b.id })
      .toArray();
    for (bidId in mySealedBidIds.values()) { deleteSealedBid(bidId); removed += 1 };

    // 3. Outbox events addressed to the caller or about deleted records.
    let eventSeqs = notifyLog.values()
      .filter(func(e) { e.recipient == ?caller or deletedRefs.contains(e.refId) })
      .map(func(e) { e.seq })
      .toArray();
    for (seq in eventSeqs.values()) { notifyLog.remove(seq) };

    #ok(removed)
  };


  /// Select the vetKD master key ("key_1" in production). Admin only.
  public shared(msg) func setVetkdKeyName(name: Text) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    if (name != "key_1" and name != "test_key_1" and name != "dfx_test_key")
      return #err(#InvalidInput("unknown vetKD key name"));
    // Sealed bids are encrypted to the key in use when they were placed; a
    // different key derives a different decryption key and those bids could
    // never be revealed (vetkeys skill: the key name is fixed for the life of
    // the data). deploy.sh sets key_1 before the first bid exists.
    if (name != vetkdKeyName and sealedBids.size() > 0)
      return #err(#InvalidInput("The vetKD key can't change once sealed bids exist"));
    vetkdKeyName := name;
    #ok(())
  };

  public query func getVetkdKeyName() : async Text { vetkdKeyName };

  /// Wire the quote canister to the payment canister for live tier enforcement.
  /// Must be called once after both canisters are deployed.
  public shared(msg) func setPaymentCanisterId(id: Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    payCanisterId := id.toText();
    #ok(())
  };

  /// Wire the quote canister to the contractor canister for service-area filtering.
  /// When set, getOpenRequestsForMe() queries the contractor's serviceZips before filtering.
  public shared(msg) func setContractorCanisterId(id: Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    contrCanisterId := id.toText();
    #ok(())
  };

  /// Wire the quote canister to the fee canister for the Contractor Free
  /// referral fee. fee.setQuoteCanisterId must name this canister too.
  public shared(msg) func setFeeCanisterId(id: Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    feeCanisterId := id.toText();
    #ok(())
  };

  /// Wire the quote canister to the property canister for manager tier bypass.
  /// When set, quote creation uses the property owner's tier when the caller
  /// is a delegated manager.  Must be called once after both canisters are deployed.
  public shared(msg) func setPropertyCanisterId(id: Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    propCanisterId := id.toText();
    #ok(())
  };

  /// Set the update-call rate limit (admin only). Pass 0 to disable enforcement.
  // ─── Notification outbox ────────────────────────────────────────────────────

  /// Allow a principal (the notification relay's identity) to read the outbox.
  public shared(msg) func addNotifier(p: Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    notifierEntries := Admin.add(notifierEntries, p);
    #ok(())
  };

  public shared(msg) func removeNotifier(p: Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    notifierEntries := Admin.remove(notifierEntries, p);
    #ok(())
  };

  /// Outbox events with seq > afterSeq, oldest first (at most 200 per call).
  /// Notifiers and admins only.
  public query(msg) func getNotificationEvents(afterSeq: Nat, limit: Nat) : async Result.Result<Notify.Page, Error> {
    if (not isNotifier(msg.caller) and not isAdmin(msg.caller)) return #err(#NotAuthorized);
    #ok(Notify.page(notifyLog, notifyLatestSeq, afterSeq, limit))
  };

  public shared(msg) func setUpdateRateLimit(n: Nat) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    maxUpdatesPerMin := n;
    #ok(())
  };

  /// H-20: Set the one-time bootstrap nonce before calling addAdmin() the first time.
  /// Ignored once the admin list is initialized, and can only be set once.
  public shared(msg) func setBootstrapNonce(nonce: Text) : async () {
    if (Admin.canSetNonce(msg.caller, adminListEntries.size() > 0, bootstrapNonce)) bootstrapNonce := ?nonce;
  };

  /// Add an admin. First call requires the bootstrap nonce (H-20).
  public shared(msg) func addAdmin(newAdmin: Principal, nonce: Text) : async Result.Result<(), Error> {
    switch (Admin.authorizeAdd(adminListEntries.size() > 0, isAdmin(msg.caller), bootstrapNonce, nonce)) {
      case (#denied)    { return #err(#NotAuthorized) };
      case (#bootstrap) { bootstrapNonce := null };  // the nonce is single use
      case (#admin)     {};
    };
    adminListEntries := Admin.add(adminListEntries, newAdmin);
    #ok(())
  };

  /// Remove an existing admin principal (existing admin only).
  public shared(msg) func removeAdmin(target: Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    adminListEntries := Admin.remove(adminListEntries, target);
    #ok(())
  };

  public shared(msg) func pause(durationSeconds: ?Nat) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    isPaused := true;
    pauseExpiryNs := Admin.pauseExpiry(durationSeconds, Time.now());
    #ok(())
  };

  public shared(msg) func unpause() : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    isPaused := false;
    pauseExpiryNs := null;
    #ok(())
  };

  /// Whether `contractor` bid on one of `homeowner`'s requests that is no
  /// longer taking bids (accepted, closed or cancelled), for the contractor
  /// canister's getContractorEmail. Contact details stay hidden while a
  /// request is open, as the app shows them. Contractor canister only.
  public query(msg) func hasBidFrom(homeowner: Principal, contractor: Principal) : async Bool {
    if (contrCanisterId == "" or msg.caller.toText() != contrCanisterId) return false;
    let key = contractor.toText();
    for (r in Index.records(requestsByHomeowner, homeowner.toText(), requests)) {
      if (r.status != #Open and r.status != #Quoted) {
        let quoted = Option.isSome(Index.records(quotesByRequest, r.id, quotes).find(
          func(q : Quote) : Bool { q.contractor == contractor }
        ));
        if (quoted or Option.isSome(sealedBidsByContractor.get(key # ":" # r.id))) return true;
      };
    };
    false
  };

  public query func getMetrics() : async Metrics {
    var open     = 0;
    var accepted = 0;
    for (r in requests.values()) {
      switch (r.status) {
        case (#Open or #Quoted) { open     += 1 };
        case (#Accepted)        { accepted += 1 };
        case (#Cancelled or #Closed) {};
      };
    };
    {
      totalRequests   = requests.size();
      openRequests    = open;
      acceptedRequests = accepted;
      totalQuotes     = quotes.size();
      isPaused;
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
    feeCanisterId := Canisters.envId<system>("fee", feeCanisterId);
  };
  syncCanisterIds<system>();
}
