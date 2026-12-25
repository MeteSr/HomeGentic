import Array "mo:core/Array";
import Blob "mo:core/Blob";
import Debug "mo:core/Debug";
import Error "mo:core/Error";
import Int "mo:core/Int";
import Iter "mo:core/Iter";
import Map "mo:core/Map";
import Nat "mo:core/Nat";
import Nat32 "mo:core/Nat32";
import Nat64 "mo:core/Nat64";
import Option "mo:core/Option";
import Principal "mo:core/Principal";
import Result "mo:core/Result";
import Text "mo:core/Text";
import Time "mo:core/Time";
import RateLimit "../shared/RateLimit";
import Admin "../shared/Admin";
import Canisters "../shared/Canisters";
import ThresholdCost "../shared/ThresholdCost";
import Cycles "mo:core/Cycles";
import Inspect "../shared/Inspect";
import Errors "../shared/Errors";

actor Payment {

  public type Tier = { #Free; #Pro; #ContractorFree; #ContractorPro };

  public type Subscription = {
    owner : Principal;
    tier : Tier;
    expiresAt : Int;
    createdAt : Int;
    cancelledAt : ?Int // set when user requests cancellation; access remains until expiresAt
  };

  public type Error = Errors.Common or { #PaymentFailed : Text };

  /// Why a running paid plan costs its owner nothing: a Stripe free trial
  /// with no charge yet, an admin's grant, or the free year a buyer gets for
  /// accepting a home's record. A plan someone paid for has no entry.
  public type FreePlan = { #Trial; #Grant; #Handoff };

  public type BillingPeriod = { #Monthly; #Yearly };

  public type GiftMeta = {
    recipientEmail : Text;
    recipientName : Text;
    senderName : Text;
    giftMessage : Text;
    deliveryDate : Text
  };

  public type StripePriceIds = {
    proMonthly : Text;
    proYearly : Text;
    contractorProMonthly : Text;
    contractorProYearly : Text
  };

  public type StripeConfig = {
    secretKey : Text;
    priceIds : StripePriceIds;
    successUrl : Text;
    cancelUrl : Text
  };

  public type CheckoutSession = { id : Text; url : Text };

  public type PendingGift = {
    giftToken : Text;
    tier : Tier;
    billing : BillingPeriod;
    recipientEmail : Text;
    recipientName : Text;
    senderName : Text;
    giftMessage : Text;
    deliveryDate : Text;
    createdAt : Int;
    redeemedBy : ?Principal
  };

  public type AgentCreditBalance = {
    balance : Nat;
    expiresAt : Int // nanoseconds; 0 = never expires
  };

  public type Metrics = {
    totalSubscriptions : Nat;
    activePaid : Nat;
    errorsByMethod : [(Text, Nat)]
  };

  public type SubscriptionStats = {
    total : Nat;
    free : Nat;
    pro : Nat;
    contractorFree : Nat;
    contractorPro : Nat;
    /// Running plans someone paid for (trials, grants and handoff years left out).
    activePaid : Nat;
    /// From running paid plans only.
    estimatedMrrUsd : Nat;
    /// Running Stripe free trials.
    trialing : Nat;
    /// Running admin grants and handoff years.
    granted : Nat
  };

  public type PricingInfo = {
    tier : Tier;
    priceUSD : Nat;
    periodDays : Nat;
    propertyLimit : Nat;
    photosPerJob : Nat;
    quoteRequestsPerMonth : Nat
  };

  // ─── XRC (Exchange Rate Canister) ────────────────────────────────────────────
  // class_ serialises to `class` in Candid (trailing underscore escapes keyword).

  type AssetClass = { #Cryptocurrency; #FiatCurrency };

  type XrcAsset = { symbol : Text; class_ : AssetClass };

  type XrcRequest = {
    base_asset : XrcAsset;
    quote_asset : XrcAsset;
    timestamp : ?Nat64
  };

  type XrcMetadata = {
    decimals : Nat32;
    base_asset_num_queried_sources : Nat32;
    base_asset_num_received_rates : Nat32;
    quote_asset_num_queried_sources : Nat32;
    quote_asset_num_received_rates : Nat32;
    standard_deviation : Nat64;
    forex_timestamp : ?Nat64
  };

  type XrcRate = {
    base_asset : XrcAsset;
    quote_asset : XrcAsset;
    timestamp : Nat64;
    rate : Nat64; // rate * 10^metadata.decimals USD per 1 ICP
    metadata : XrcMetadata
  };

  type XrcError = {
    #AnonymousPrincipalNotAllowed;
    #Pending;
    #CryptoBaseAsset : Text;
    #CryptoQuoteAsset : Text;
    #StablecoinRateTooFewRates;
    #StablecoinRateZeroRate;
    #ForexBaseAsset;
    #ForexQuoteAsset;
    #ForexInvalidTimestamp;
    #ForexAssetsNotFound;
    #RateLimited;
    #NotEnoughCycles;
    #Inconsistent;
    #Other : { code : Nat32; description : Text }
  };

  transient let xrc : actor {
    get_exchange_rate : shared (XrcRequest) -> async { #Ok : XrcRate; #Err : XrcError }
  } = actor "uf6dk-hyaaa-aaaaq-qaaaq-cai";

  // ─── ICP/USD rate (cycle-drain audit CD-14, 2026-10-31) ─────────────────────
  //
  // The XRC charges 1B cycles per request and rejects a call that attaches
  // less (it refunds what a cached answer didn't cost). getPriceQuote is open
  // to any principal, so the rate is cached for five minutes and fresh
  // fetches are capped per day canister-wide; a quote and the subscribe that
  // follows it normally share one fetch.

  private transient let XRC_CYCLES : Nat = 1_000_000_000;
  private transient let RATE_TTL_NS : Int = 5 * 60 * 1_000_000_000;
  private transient let MAX_XRC_CALLS_PER_DAY : Nat = 500;
  private transient let xrcBudget = ThresholdCost.newBudget();
  /// (fetchedAt, rate, decimals)
  private transient var cachedRate : ?(Int, Nat64, Nat32) = null;

  private func icpUsdRate() : async* Result.Result<(Nat64, Nat32), Text> {
    let now = Time.now();
    switch cachedRate {
      case ?(at, rate, decimals) { if now - at < RATE_TTL_NS { return #ok((rate, decimals)) } }
      case null {}
    };
    if not ThresholdCost.affordable(Cycles.balance(), XRC_CYCLES) {
      return #err("Payments are briefly unavailable. Please try again later.")
    };
    if not ThresholdCost.take(xrcBudget, now, MAX_XRC_CALLS_PER_DAY) {
      return #err("Payments are briefly unavailable. Please try again later.")
    };
    let rateResult = try {
      await (with cycles = XRC_CYCLES) xrc.get_exchange_rate({
        base_asset = { symbol = "ICP"; class_ = #Cryptocurrency };
        quote_asset = { symbol = "USD"; class_ = #FiatCurrency };
        timestamp = null
      })
    } catch _ { return #err("Could not fetch ICP/USD exchange rate") };
    switch rateResult {
      case #Err(_) { #err("Could not fetch ICP/USD exchange rate") }
      case #Ok(r) {
        if r.rate == 0 { return #err("Invalid exchange rate: zero") };
        cachedRate := ?(Time.now(), r.rate, r.metadata.decimals);
        #ok((r.rate, r.metadata.decimals))
      }
    }
  };

  // ─── ICP Ledger (ICRC-2) ─────────────────────────────────────────────────────

  type Account = { owner : Principal; subaccount : ?Blob };

  type TransferFromArgs = {
    spender_subaccount : ?Blob;
    from : Account;
    to : Account;
    amount : Nat;
    fee : ?Nat;
    memo : ?Blob;
    created_at_time : ?Nat64
  };

  type TransferFromError = {
    #BadFee : { expected_fee : Nat };
    #BadBurn : { min_burn_amount : Nat };
    #InsufficientFunds : { balance : Nat };
    #InsufficientAllowance : { allowance : Nat };
    #TooOld;
    #CreatedInFuture : { ledger_time : Nat64 };
    #Duplicate : { duplicate_of : Nat };
    #TemporarilyUnavailable;
    #GenericError : { error_code : Nat; message : Text }
  };

  /// Transfer fee for the ICP ledger: 0.0001 ICP = 10_000 e8s.
  private transient let ICP_FEE : Nat = 10_000;

  transient let icpLedger : actor {
    icrc2_transfer_from : shared (TransferFromArgs) -> async { #Ok : Nat; #Err : TransferFromError }
  } = actor "ryjl3-tyaaa-aaaaa-aaaba-cai";

  // ─── Price helpers ───────────────────────────────────────────────────────────

  /// USD price for each tier (whole dollars).
  /// #Pro is the single homeowner plan at $59/year (annual-only; see priceIdFor
  /// and the #Pro-specific duration handling in subscribe/grantSubscription below).
  private func priceUsd(tier : Tier) : Nat {
    switch tier {
      case #Free { 0 }
      case #Pro { 59 }
      case #ContractorFree { 0 }
      case #ContractorPro { 40 }
    }
  };

  /// Compute e8s price from USD using fresh XRC rate.
  /// priceE8s = usdPrice * 10^(8 + decimals) / rate
  private func computeE8s(usdPrice : Nat, rate : Nat64, decimals : Nat32) : Nat {
    let rateNat = rate.toNat();
    let decNat = decimals.toNat();
    let multiplier = Nat.pow(10, 8 + decNat);
    usdPrice * multiplier / rateNat
  };

  // ─── State ───────────────────────────────────────────────────────────────────

  private let subscriptions : Map.Map<Principal, Subscription>;
  private let agentCreditBalances : Map.Map<Principal, AgentCreditBalance>;
  private let errsByMethod : Map.Map<Text, Nat>;

  private func countError(method : Text) {
    let prev = errsByMethod.get(method).get(0);
    errsByMethod.add(method, prev + 1)
  };

  // Admin
  private var adminEntries : [Principal];
  private var adminInitialized : Bool;
  /// Kill switch — payment.mo previously had no way to halt outcall-triggering
  /// endpoints if something went wrong (runaway caller, Stripe/XRC incident).
  private var isPaused : Bool;
  private var pauseExpiryNs : ?Int;
  /// H-20: Bootstrap nonce — must be set via setBootstrapNonce() before the
  /// first initAdmins() call. Consumed on first successful use.
  private var bootstrapNonce : ?Text;
  private var auditCanisterId : ?Principal;
  // ── Ingress inspection ────────────────────────────────────────────────────
  /// Reject anonymous callers and zero-byte payloads before execution.
  /// Empty payload cannot be valid Candid for any method that takes a struct
  /// argument — these are probe / garbage calls that waste cycles.
  system func inspect({
    caller : Principal;
    arg : Blob;
    msg : {
      #addAdmin : Any;
      #addStripeRelay : Any;
      #addTrustedCanister : Any;
      #adminActivateStripeSubscription : Any;
      #adminGrantAgentCredits : Any;
      #cancelSubscription : Any;
      #configureStripe : Any;
      #consumeAgentCredit : Any;
      #createStripeCheckoutSession : Any;
      #getAllPricing : Any;
      #getMetrics : Any;
      #getMyAgentCredits : Any;
      #getMyFreePlan : Any;
      #getMyHandoffGrant : Any;
      #getMySubscription : Any;
      #getPriceQuote : Any;
      #getPricing : Any;
      #getSubscriptionStats : Any;
      #getTierForPrincipal : Any;
      #getTrustedCanisters : Any;
      #grantHandoffYear : Any;
      #grantSubscription : Any;
      #initAdmins : Any;
      #isAdminPrincipal : Any;
      #isStripeConfigured : Any;
      #listPendingGifts : Any;
      #listStripeRelays : Any;
      #pause : Any;
      #redeemGift : Any;
      #removeAdmin : Any;
      #removeStripeRelay : Any;
      #removeTrustedCanister : Any;
      #setAuditCanisterId : Any;
      #setBootstrapNonce : Any;
      #setUpdateRateLimit : Any;
      #stripeActivateSubscription : Any;
      #stripeActivateTrial : Any;
      #stripeDowngrade : Any;
      #stripeGrantAgentCredits : Any;
      #stripeRecordGift : Any;
      #stripeRevokeAgentCredits : Any;
      #stripeVoidGift : Any;
      #subscribe : Any;
      #unpause : Any;
      #verifyStripeSession : Any
    }
  }) : Bool {
    // CD-19 (cycle-drain audit 2026-12-16; every plain query since 2026-12-17):
    // clients call these as queries, which cost us nothing. Sent as an update,
    // one would run on every replica at our expense, so it is refused here.
    switch msg {
      case (#getTrustedCanisters _ or #isAdminPrincipal _ or #listStripeRelays _
        or #isStripeConfigured _ or #getMyHandoffGrant _ or #getMyFreePlan _ or #listPendingGifts _
        or #getMySubscription _ or #getPricing _ or #getAllPricing _ or #getSubscriptionStats _
        or #getMetrics _ or #getTierForPrincipal _ or #getMyAgentCredits _) { return false }
      case _ {}
    };
    // A caller that has used its per-minute update allowance is refused before
    // the ingress fee is charged. The methods would refuse it anyway.
    if overUpdateLimit(caller) { return false };
    // CD-26: 64 KiB for methods that take free text, records or lists, 8 KiB
    // for the rest (scripts/ci/inspect-gate.mjs sorts them by parameter type).
    let max = switch msg {
      case (#initAdmins _ or #configureStripe _ or #createStripeCheckoutSession _
        or #stripeRecordGift _ or #stripeActivateSubscription _ or #stripeActivateTrial _ or #stripeGrantAgentCredits _
        or #stripeRevokeAgentCredits _) { Inspect.MAX_ARG_BYTES }
      case _ { Inspect.MAX_SMALL_ARG_BYTES }
    };
    Inspect.accept(caller, arg, max)
  };

  private func isAdmin(caller : Principal) : Bool {
    Admin.contains(adminEntries, caller)
  };

  /// F-9: the voice Worker's identity only needs to activate Stripe-paid
  /// subscriptions, grant/consume agent credits and downgrade on cancellation.
  /// Relays may call exactly those functions — not addAdmin, configureStripe,
  /// grantSubscription, pause, etc.
  private var stripeRelayEntries : [Principal];

  private func isStripeRelay(caller : Principal) : Bool {
    Admin.contains(stripeRelayEntries, caller)
  };

  private func isAdminOrRelay(caller : Principal) : Bool {
    isAdmin(caller) or isStripeRelay(caller)
  };

  /// P-2 / H-1: Stripe objects that have already produced a grant, keyed by a
  /// reference such as "cs:<checkout session id>", "credits:<session id>" or
  /// "sub:<subscription id>:<period end>". Value = the principal credited.
  /// Never pruned, so a replayed verify / credit purchase / gift is a no-op.
  private let consumedStripeRefs : Map.Map<Text, Principal>;
  /// X-2 (security review 2026-11-11): the Stripe subscription id behind each
  /// principal's current plan, when Stripe sold it. A Stripe event can only
  /// end a plan listed here under the same id, so gifts, ICP payments,
  /// handoff years and admin grants are never wiped by an old subscription's
  /// cancellation or failed card. New stable var, inline initializer.
  private let stripeSource : Map.Map<Principal, Text>;
  /// The plans in `subscriptions` that nobody paid for, and why (FreePlan).
  /// Every write to `subscriptions` sets or clears its entry.
  private let freePlans : Map.Map<Principal, FreePlan>;

  private let pendingGifts : Map.Map<Text, PendingGift>; // key = giftToken
  /// Free Pro year for a buyer who accepts a home's record at closing
  /// (grantHandoffYear): when each buyer got theirs, and when each property
  /// last gave one.
  private let handoffGrantsByBuyer : Map.Map<Principal, Int>;
  private let handoffGrantsByProperty : Map.Map<Text, Int>;

  // ─── Rate Limit (cycle-drain protection) ────────────────────────────────────

  private let updateCallLimits : Map.Map<Text, (Nat, Int)>;
  // CallerGuard: prevents concurrent subscribe() calls from the same principal
  private transient let activeSubscribers : Map.Map<Text, Bool> = Map.empty();
  private var maxUpdatesPerMin : Nat;
  private var trustedCanisterEntries : [Principal];

  // Tiers are not pushed anywhere: property, quote, photo and bills read them
  // live via getTierForPrincipal().

  private func isTrustedCanister(p : Principal) : Bool {
    Admin.contains(trustedCanisterEntries, p)
  };

  private func tryConsumeUpdateSlot(caller : Principal) : Bool {
    if isTrustedCanister(caller) { return true };
    RateLimit.tryConsume(updateCallLimits, caller.toText(), Time.now(), maxUpdatesPerMin)
  };

  /// Read-only twin of tryConsumeUpdateSlot for `system func inspect`: true
  /// when the caller has already used this minute's update allowance.
  private func overUpdateLimit(caller : Principal) : Bool {
    if isTrustedCanister(caller) { return false };
    RateLimit.isOver(updateCallLimits, caller.toText(), Time.now(), maxUpdatesPerMin)
  };

  public shared (msg) func setUpdateRateLimit(n : Nat) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    maxUpdatesPerMin := n;
    #ok(())
  };

  /// Combined guard for endpoints that trigger a real HTTP outcall (Stripe, XRC):
  /// rejects anonymous callers, honors the pause kill-switch, and applies the
  /// per-principal update rate limit.
  private func _requireActive(caller : Principal) : Result.Result<(), Error> {
    if caller.isAnonymous() { return #err(#NotAuthorized) };
    if Admin.pausedNow(isPaused, pauseExpiryNs, Time.now()) { return #err(#Paused) };
    if not tryConsumeUpdateSlot(caller) { return #err(#RateLimited) };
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

  public shared (msg) func addTrustedCanister(p : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    trustedCanisterEntries := Admin.add(trustedCanisterEntries, p);
    try { await auditLog("TrustedCanisterAdded", ?p, "caller=" # msg.caller.toText()) } catch _ { Debug.print("[payment] fire-and-forget call failed") };
    #ok(())
  };

  public shared (msg) func removeTrustedCanister(p : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    trustedCanisterEntries := Admin.remove(trustedCanisterEntries, p);
    #ok(())
  };

  public query func getTrustedCanisters() : async [Principal] {
    trustedCanisterEntries
  };

  // ─── Admin ───────────────────────────────────────────────────────────────────

  /// H-20: Set the one-time bootstrap nonce before calling initAdmins() the first time.
  /// Ignored once adminInitialized = true, and can only be set once.
  public shared (msg) func setBootstrapNonce(nonce : Text) : async () {
    if Admin.canSetNonce(msg.caller, adminInitialized, bootstrapNonce) { bootstrapNonce := ?nonce }
  };

  /// One-time admin bootstrap. Requires the pre-shared bootstrap nonce (H-20) —
  /// without it, anyone racing the deploy could call this first and lock out
  /// the real deployer. Fails if already initialized or called by anonymous principal.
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

  /// Add a new admin principal (existing admin only).
  public shared (msg) func addAdmin(newAdmin : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    adminEntries := Admin.add(adminEntries, newAdmin);
    try { await auditLog("AdminAdded", ?newAdmin, "caller=" # msg.caller.toText()) } catch _ { Debug.print("[payment] fire-and-forget call failed") };
    #ok(())
  };

  /// Remove an existing admin principal (existing admin only).
  public shared (msg) func removeAdmin(target : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    adminEntries := Admin.remove(adminEntries, target);
    try { await auditLog("AdminRemoved", ?target, "caller=" # msg.caller.toText()) } catch _ { Debug.print("[payment] fire-and-forget call failed") };
    #ok(())
  };

  public query func isAdminPrincipal(p : Principal) : async Bool {
    isAdmin(p)
  };

  /// F-9: register a principal (the voice Worker) that may only call the
  /// Stripe activation / agent-credit functions. Use this instead of addAdmin.
  public shared (msg) func addStripeRelay(p : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    if p.isAnonymous() { return #err(#InvalidInput("anonymous principal")) };
    stripeRelayEntries := Admin.add(stripeRelayEntries, p);
    try { await auditLog("StripeRelayAdded", ?p, "caller=" # msg.caller.toText()) } catch _ { Debug.print("[payment] fire-and-forget call failed") };
    #ok(())
  };

  public shared (msg) func removeStripeRelay(p : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    stripeRelayEntries := Admin.remove(stripeRelayEntries, p);
    try { await auditLog("StripeRelayRemoved", ?p, "caller=" # msg.caller.toText()) } catch _ { Debug.print("[payment] fire-and-forget call failed") };
    #ok(())
  };

  public query (msg) func listStripeRelays() : async [Principal] {
    if not isAdmin(msg.caller) { return [] };
    stripeRelayEntries
  };

  public shared (msg) func setAuditCanisterId(id : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    try { await auditLog("AuditCanisterSet", ?id, "caller=" # msg.caller.toText()) } catch _ { Debug.print("[payment] fire-and-forget call failed") };
    auditCanisterId := ?id;
    #ok(())
  };

  private func auditLog(action : Text, subject : ?Principal, detail : Text) : async () {
    await* Canisters.auditLog(auditCanisterId, "payment", action, subject, detail)
  };

  // ─── Stripe (moved off-chain) ────────────────────────────────────────────────
  //
  // M-6: canister memory is readable by node operators, so the Stripe secret
  // key no longer lives here. The voice Worker (agents/voice) holds it, makes
  // every Stripe API call, and reports results through the Stripe-relay-only
  // methods stripeActivateSubscription / stripeGrantAgentCredits /
  // stripeRecordGift. The old outcall methods keep their Candid signatures but
  // only return an error.

  private transient let STRIPE_MOVED_MSG : Text =
    "Stripe moved off-chain: use the voice Worker's /api/stripe/* routes";

  /// M-7: a Stripe Checkout Session id is `cs_test_` / `cs_live_` followed by
  /// letters and digits.
  private func isValidCheckoutSessionId(s : Text) : Bool {
    if s.size() < 9 or s.size() > 255 { return false };
    if not (s.startsWith(#text "cs_test_") or s.startsWith(#text "cs_live_")) { return false };
    var i = 0;
    for c in s.chars() {
      if i >= 8 {
        let ok = (c >= 'a' and c <= 'z') or (c >= 'A' and c <= 'Z') or (c >= '0' and c <= '9');
        if not ok { return false }
      };
      i += 1
    };
    true
  };

  private func durationNsFor(billing : BillingPeriod) : Int {
    switch billing {
      case #Monthly { 30 * 24 * 60 * 60 * 1_000_000_000 }
      case #Yearly { 365 * 24 * 60 * 60 * 1_000_000_000 }
    }
  };

  // ─── Stripe config (retired) ─────────────────────────────────────────────────

  /// Refuses to store a key: Stripe keys live only in the voice Worker.
  public shared (msg) func configureStripe(_config : StripeConfig) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    #err(#InvalidInput("Stripe keys are no longer stored on-chain; set them as voice Worker secrets"))
  };

  /// The canister never makes Stripe calls itself any more, so this is always
  /// false; payments are configured when the voice Worker has its secrets.
  public query func isStripeConfigured() : async Bool {
    false
  };

  // ─── Stripe checkout (retired) ───────────────────────────────────────────────

  public shared (msg) func createStripeCheckoutSession(
    _tier : Tier,
    _billing : BillingPeriod,
    _gift : ?GiftMeta,
  ) : async Result.Result<CheckoutSession, Error> {
    ignore msg;
    #err(#PaymentFailed(STRIPE_MOVED_MSG))
  };

  public shared (msg) func verifyStripeSession(_sessionId : Text) : async Result.Result<Subscription, Error> {
    ignore msg;
    #err(#PaymentFailed(STRIPE_MOVED_MSG))
  };

  /// Register a paid gift checkout so the recipient can redeem it with
  /// redeemGift(giftToken). Stripe relay (the voice Worker) or admin only:
  /// the Worker has verified with Stripe that `giftToken` (the checkout
  /// session id) is paid and complete. Idempotent: an existing gift is never
  /// overwritten, so a replay can't reset `redeemedBy` (H-1).
  public shared (msg) func stripeRecordGift(
    giftToken : Text,
    tier : Tier,
    billing : BillingPeriod,
    meta : GiftMeta,
  ) : async Result.Result<(), Error> {
    if not isAdminOrRelay(msg.caller) { return #err(#NotAuthorized) };
    if not isValidCheckoutSessionId(giftToken) { return #err(#InvalidInput("invalid gift token")) };
    switch tier {
      case #Pro or #ContractorPro {}
      case _ { return #err(#InvalidInput("paid tier required")) }
    };
    let tooLong = func(t : Text) : Bool { t.size() > 500 };
    if (tooLong(meta.recipientEmail) or tooLong(meta.recipientName) or tooLong(meta.senderName)
      or tooLong(meta.giftMessage) or tooLong(meta.deliveryDate)) {
      return #err(#InvalidInput("gift field too long"))
    };
    if Option.isSome(pendingGifts.get(giftToken)) { return #ok(()) };
    // SA-11: refunded or charged back; the paid checkout can't bring it back.
    if consumedStripeRefs.containsKey(voidGiftRef(giftToken)) { return #err(#InvalidInput("This gift was refunded")) };
    pendingGifts.add(giftToken, {
      giftToken;
      tier;
      billing;
      recipientEmail = meta.recipientEmail;
      recipientName = meta.recipientName;
      senderName = meta.senderName;
      giftMessage = meta.giftMessage;
      deliveryDate = meta.deliveryDate;
      createdAt = Time.now();
      redeemedBy = null
    });
    #ok(())
  };

  func voidGiftRef(giftToken : Text) : Text { "gift-void:" # giftToken };

  /// SA-11: the payment for a gift was refunded or charged back. A gift nobody
  /// has redeemed stops working for good (#ok(true), also when repeated). A
  /// redeemed one is the recipient's plan by now, so it is left alone and
  /// #ok(false) tells the Worker to have a person decide. Admin or relay only.
  public shared (msg) func stripeVoidGift(giftToken : Text) : async Result.Result<Bool, Error> {
    if not isAdminOrRelay(msg.caller) { return #err(#NotAuthorized) };
    if not isValidCheckoutSessionId(giftToken) { return #err(#InvalidInput("invalid gift token")) };
    switch pendingGifts.get(giftToken) {
      case ?g { if Option.isSome(g.redeemedBy) { return #ok(false) } }
      case null {}
    };
    pendingGifts.remove(giftToken);
    consumedStripeRefs.add(voidGiftRef(giftToken), msg.caller);
    #ok(true)
  };

  /// For an already-consumed Stripe reference: `?#ok(current subscription)`
  /// when it was consumed by `caller` (an idempotent retry, e.g. a reload of
  /// the success page), `?#err(#NotAuthorized)` when another principal used
  /// it, `null` when it hasn't been consumed.
  private func alreadyConsumed(key : Text, caller : Principal) : ?Result.Result<Subscription, Error> {
    switch consumedStripeRefs.get(key) {
      case null { null }
      case ?owner {
        if owner != caller { return ?#err(#NotAuthorized) };
        switch subscriptions.get(caller) {
          case ?sub { ?#ok(sub) }
          case null { ?#err(#InvalidInput("Session already redeemed")) }
        }
      }
    }
  };

  /// Redeem a pending gift. Any authenticated principal can call this once with
  /// the gift token (= Stripe session ID) they received via email.
  /// Grants the subscription to msg.caller and marks the gift as redeemed.
  public shared (msg) func redeemGift(giftToken : Text) : async Result.Result<Subscription, Error> {
    if msg.caller.isAnonymous() { return #err(#NotAuthorized) };
    switch pendingGifts.get(giftToken) {
      case null { #err(#NotFound) }
      case ?gift {
        if Option.isSome(gift.redeemedBy) { return #err(#InvalidInput("Gift already redeemed")) };
        let now = Time.now();
        // A gift of the plan the recipient already has running adds to it
        // instead of restarting it from today, so no paid time is lost.
        let (createdAt, from) = switch subscriptions.get(msg.caller) {
          case ?e { if e.tier == gift.tier and e.expiresAt > now { (e.createdAt, e.expiresAt) } else { (now, now) } }
          case null { (now, now) }
        };
        let sub : Subscription = {
          owner = msg.caller;
          tier = gift.tier;
          expiresAt = from + durationNsFor(gift.billing);
          createdAt;
          cancelledAt = null
        };
        subscriptions.add(msg.caller, sub);
        stripeSource.remove(msg.caller); // X-2: no longer Stripe's plan
        freePlans.remove(msg.caller); // someone paid for the gift
        // Mark redeemed BEFORE the first await so concurrent calls see the guard
        // and return #err(#InvalidInput) instead of granting a second subscription.
        pendingGifts.add(giftToken, {
          gift with redeemedBy = ?msg.caller
        });
        #ok(sub)
      }
    }
  };

  // ─── Record handoff at closing ────────────────────────────────────────────

  private transient let HANDOFF_YEAR_NS : Int = 365 * 24 * 60 * 60 * 1_000_000_000;

  /// A year of Pro for the buyer who just claimed a home's record through a
  /// transfer link. Called by the property canister (a trusted canister) after
  /// the claim, and only for homes whose ownership was verified. Granted once
  /// per buyer, at most once a year per property, and only when the buyer has
  /// no paid plan running (a paid plan is never shortened or replaced).
  public shared (msg) func grantHandoffYear(buyer : Principal, propertyId : Text) : async Result.Result<Subscription, Error> {
    if not isTrustedCanister(msg.caller) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    if buyer.isAnonymous() { return #err(#InvalidInput("anonymous buyer")) };
    let now = Time.now();
    if handoffGrantsByBuyer.containsKey(buyer) { return #err(#InvalidInput("already granted to this buyer")) };
    switch handoffGrantsByProperty.get(propertyId) {
      case ?at { if now - at < HANDOFF_YEAR_NS { return #err(#InvalidInput("already granted for this home this year")) } }
      case null {}
    };
    switch subscriptions.get(buyer) {
      case ?s {
        let running = s.expiresAt == 0 or s.expiresAt > now;
        if running and s.tier != #Free and s.tier != #ContractorFree { return #err(#InvalidInput("buyer already has a paid plan")) }
      }
      case null {}
    };
    let sub : Subscription = {
      owner = buyer;
      tier = #Pro;
      expiresAt = now + HANDOFF_YEAR_NS;
      createdAt = now;
      cancelledAt = null
    };
    subscriptions.add(buyer, sub);
    stripeSource.remove(buyer); // X-2
    freePlans.add(buyer, #Handoff);
    handoffGrantsByBuyer.add(buyer, now);
    handoffGrantsByProperty.add(propertyId, now);
    try { await auditLog("HandoffYearGranted", ?buyer, "property=" # propertyId) } catch _ { Debug.print("[payment] fire-and-forget call failed") };
    #ok(sub)
  };

  /// When the caller got a free Pro year for accepting a home's record, if ever.
  public query (msg) func getMyHandoffGrant() : async ?Int {
    handoffGrantsByBuyer.get(msg.caller)
  };

  /// Admin: list all pending (unredeemed) gifts.
  public query (msg) func listPendingGifts() : async Result.Result<[PendingGift], Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let arr = pendingGifts.values().toArray();
    #ok(arr.filter(func(g) { Option.isNull(g.redeemedBy) }))
  };

  // ─── Payment quote ───────────────────────────────────────────────────────────

  /// Returns the subscription price in e8s with a 5% buffer.
  /// Frontend calls this before icrc2_approve so it knows the allowance to set.
  /// Returns 0 for the Free tier (no payment needed).
  public shared (msg) func getPriceQuote(tier : Tier) : async Result.Result<Nat, Error> {
    switch _requireActive(msg.caller) { case #err(e) { return #err(e) } case #ok(()) {} };
    let usdPrice = priceUsd(tier);
    if usdPrice == 0 { return #ok(0) };
    switch (await* icpUsdRate()) {
      case #err(m) { #err(#PaymentFailed(m)) }
      case #ok((rate, decimals)) {
        let exact = computeE8s(usdPrice, rate, decimals);
        // 5% buffer covers rate fluctuation between approve and subscribe
        let withBuffer = exact * 105 / 100;
        #ok(withBuffer)
      }
    }
  };

  // ─── Subscribe ───────────────────────────────────────────────────────────────

  /// Subscribe to a tier.
  /// For paid tiers: reads the ICP/USD rate (cached up to 5 minutes) and pulls payment via icrc2_transfer_from.
  /// The frontend must call icrc2_approve on the ICP ledger first (use getPriceQuote for amount).
  /// For Free: records the subscription immediately with no payment.
  public shared (msg) func subscribe(tier : Tier) : async Result.Result<Subscription, Error> {
    if msg.caller.isAnonymous() { return #err(#NotAuthorized) };
    if not tryConsumeUpdateSlot(msg.caller) { return #err(#RateLimited) };

    // CallerGuard: block concurrent subscribe calls from the same principal.
    // Without this, two concurrent calls could both pass the rate-limit check,
    // then both await xrc and both await icrc2_transfer_from — double-charging.
    let callerKey = msg.caller.toText();
    if Option.isSome(activeSubscribers.get(callerKey)) {
      return #err(#RateLimited)
    };
    activeSubscribers.add(callerKey, true);
    // The lock is released in `finally`, which runs even when the ledger or
    // XRC call is rejected or the callback traps (canister-security skill,
    // CallerGuard). A manual release on each return path missed the rejected
    // icrc2_transfer_from, leaving the caller locked out until an upgrade.
    try {
      await* subscribeLocked(msg.caller, tier)
    } catch _ {
      #err(#PaymentFailed("The payment couldn't be completed. Please try again."))
    } finally {
      activeSubscribers.remove(callerKey)
    }
  };

  /// subscribe's body, run while the caller's lock is held.
  private func subscribeLocked(caller : Principal, tier : Tier) : async* Result.Result<Subscription, Error> {
    let usdPrice = priceUsd(tier);
    if usdPrice > 0 {
      // Rate at subscription time (cached up to 5 minutes; the quote carries a 5% buffer)
      let priceE8s = switch (await* icpUsdRate()) {
        case #err(m) {
          return #err(#PaymentFailed(m))
        }
        case #ok((rate, decimals)) { computeE8s(usdPrice, rate, decimals) }
      };

      let transferResult = await icpLedger.icrc2_transfer_from({
        spender_subaccount = null;
        from = { owner = caller; subaccount = null };
        to = { owner = Principal.fromActor(Payment); subaccount = null };
        amount = priceE8s;
        fee = ?ICP_FEE;
        memo = ?Array.toBlob([]);
        // created_at_time gives the ledger a 24-hour deduplication window, preventing
        // replay of an approved allowance if the client retries after a timeout.
        created_at_time = ?Int.abs(Time.now()).toNat64()
      });
      switch transferResult {
        case #Err(e) {
          let errMsg = switch e {
            case #InsufficientFunds({ balance }) {
              "Insufficient ICP. Need " # Nat.toText(priceE8s + ICP_FEE) #
              " e8s, have " # balance.toText()
            }
            case #InsufficientAllowance({ allowance }) {
              "ICP allowance too low. Have " # allowance.toText() #
              " e8s, need " # Nat.toText(priceE8s + ICP_FEE) # ". Please re-approve."
            }
            case #BadFee({ expected_fee }) {
              "Wrong fee. Expected " # expected_fee.toText() # " e8s"
            }
            case _ { "Payment transfer failed" }
          };
          return #err(#PaymentFailed(errMsg))
        }
        case #Ok(_) {}
      }
    };

    let durationNs : Int = switch tier {
      case #Free or #ContractorFree { 0 }
      case #Pro { 365 * 24 * 60 * 60 * 1_000_000_000 } // Pro is annual-only, $59/year
      case _ { 30 * 24 * 60 * 60 * 1_000_000_000 }
    };
    let now = Time.now();
    // X-2: paying for the plan already running adds to it, so no paid time
    // is lost (as redeemGift does).
    let (createdAt, from) = switch subscriptions.get(caller) {
      case ?e { if durationNs > 0 and e.tier == tier and e.expiresAt > now { (e.createdAt, e.expiresAt) } else { (now, now) } }
      case null { (now, now) }
    };
    let sub : Subscription = {
      owner = caller;
      tier;
      expiresAt = if durationNs == 0 { 0 } else { from + durationNs };
      createdAt;
      cancelledAt = null
    };
    subscriptions.add(caller, sub);
    stripeSource.remove(caller); // X-2: paid in ICP, not Stripe's plan
    freePlans.remove(caller); // paid in ICP (or moved to a free tier)
    #ok(sub)
  };

  /// Admin: set a subscription to `tier` for `months` from now.
  /// Stripe relays (the voice Worker) may only use it to downgrade to a free
  /// tier (cancellation / failed payment); paid activations go through
  /// stripeActivateSubscription, which is idempotent per Stripe reference and
  /// takes its expiry from Stripe instead of "now + months".
  public shared (msg) func adminActivateStripeSubscription(
    userPrincipal : Principal,
    tier : Tier,
    months : Nat,
  ) : async Result.Result<Subscription, Error> {
    let relayOnly = not isAdmin(msg.caller);
    if relayOnly {
      if not isStripeRelay(msg.caller) { return #err(#NotAuthorized) };
      switch tier {
        case #Free or #ContractorFree {}
        case _ { return #err(#NotAuthorized) }
      };
      // X-2: a relay downgrade only ends a plan Stripe sold. Others (gift,
      // ICP, handoff, admin grant) stay; the current plan comes back unchanged.
      if not stripeSource.containsKey(userPrincipal) {
        let now0 = Time.now();
        return #ok(switch subscriptions.get(userPrincipal) {
          case ?s { s }
          case null { ({ owner = userPrincipal; tier = #Free; expiresAt = 0; createdAt = now0; cancelledAt = null }) }
        })
      }
    };
    let now = Time.now();
    let durationNs : Int = months.toInt() * 30 * 24 * 60 * 60 * 1_000_000_000;
    let sub : Subscription = {
      owner = userPrincipal;
      tier;
      expiresAt = now + durationNs;
      createdAt = now;
      cancelledAt = null
    };
    subscriptions.add(userPrincipal, sub);
    stripeSource.remove(userPrincipal); // X-2: a downgrade or an admin's plan
    freePlans.remove(userPrincipal);
    try { await auditLog("TierActivated", ?userPrincipal, "months=" # months.toText() # " caller=" # msg.caller.toText()) } catch _ { Debug.print("[payment] fire-and-forget call failed") };
    #ok(sub)
  };

  /// P-2 / F-3: activate a Stripe-paid subscription, idempotently.
  /// `stripeRef` identifies the paid Stripe object and period (the Worker uses
  /// "sub:<subscription id>:<current_period_end>"); `expiresAt` is Stripe's
  /// period end in nanoseconds. Replaying the same reference changes nothing,
  /// so re-verifying a subscription can never extend it past what Stripe says.
  /// Admin or Stripe relay only.
  public shared (msg) func stripeActivateSubscription(
    userPrincipal : Principal,
    tier : Tier,
    expiresAt : Int,
    stripeRef : Text,
  ) : async Result.Result<Subscription, Error> {
    await* activateStripePlan(msg.caller, userPrincipal, tier, expiresAt, stripeRef, false)
  };

  /// A Stripe subscription in its free trial (`trialing`, nothing charged
  /// yet): the same as stripeActivateSubscription with `expiresAt` = the
  /// trial's end, except the plan is recorded as a trial (getMyFreePlan,
  /// getSubscriptionStats). Stripe's first paid invoice then comes through
  /// stripeActivateSubscription and makes it a paid plan; a trial that ends
  /// with no card is cancelled by Stripe and ends through stripeDowngrade.
  /// Admin or Stripe relay only.
  public shared (msg) func stripeActivateTrial(
    userPrincipal : Principal,
    tier : Tier,
    trialEndsAt : Int,
    stripeRef : Text,
  ) : async Result.Result<Subscription, Error> {
    await* activateStripePlan(msg.caller, userPrincipal, tier, trialEndsAt, stripeRef, true)
  };

  private func activateStripePlan(
    caller : Principal,
    userPrincipal : Principal,
    tier : Tier,
    expiresAt : Int,
    stripeRef : Text,
    trial : Bool,
  ) : async* Result.Result<Subscription, Error> {
    if not isAdminOrRelay(caller) { return #err(#NotAuthorized) };
    switch tier {
      case #Pro or #ContractorPro {}
      case _ { return #err(#InvalidInput("paid tier required")) }
    };
    if stripeRef.size() == 0 or stripeRef.size() > 200 { return #err(#InvalidInput("invalid stripeRef")) };
    let now = Time.now();
    let maxAhead : Int = 400 * 24 * 60 * 60 * 1_000_000_000;
    if expiresAt <= now or expiresAt > now + maxAhead { return #err(#InvalidInput("expiresAt out of range")) };

    switch alreadyConsumed(stripeRef, userPrincipal) {
      case ?r { return r }
      case null {}
    };

    let existing = subscriptions.get(userPrincipal);
    let (createdAt, finalExpiry) = switch existing {
      // Same paid tier still running (e.g. a gift): don't shorten it.
      case ?e {
        if e.tier == tier and e.expiresAt > expiresAt { (e.createdAt, e.expiresAt) }
        else if e.tier == tier { (e.createdAt, expiresAt) }
        else { (now, expiresAt) }
      }
      case null { (now, expiresAt) }
    };
    let sub : Subscription = {
      owner = userPrincipal;
      tier;
      expiresAt = finalExpiry;
      createdAt;
      cancelledAt = null
    };
    // Consume and write before any await.
    consumedStripeRefs.add(stripeRef, userPrincipal);
    subscriptions.add(userPrincipal, sub);
    // X-2: Stripe owns the plan when its period is the one in effect; a longer
    // running plan (a gift) it only topped up stays the other source's.
    if finalExpiry == expiresAt {
      switch subscriptionIdOf(stripeRef) {
        case ?id { stripeSource.add(userPrincipal, id) }
        case null { stripeSource.remove(userPrincipal) }
      };
      if trial { freePlans.add(userPrincipal, #Trial) } else { freePlans.remove(userPrincipal) }
    };
    let event = if trial { "TrialActivated" } else { "TierActivated" };
    try { await auditLog(event, ?userPrincipal, "ref=" # stripeRef # " caller=" # caller.toText()) } catch _ { Debug.print("[payment] fire-and-forget call failed") };
    #ok(sub)
  };

  /// The subscription id in a Stripe reference "sub:<id>:<period end>".
  private func subscriptionIdOf(stripeRef : Text) : ?Text {
    let parts = stripeRef.split(#char ':').toArray();
    if parts.size() >= 2 and parts[0] == "sub" and parts[1].size() > 0 { ?parts[1] } else { null }
  };

  /// X-2: end the plan Stripe subscription `subscriptionId` sold to
  /// `userPrincipal` (cancelled, unpaid, or out of payment retries). Does
  /// nothing, and returns false, when the current plan came from somewhere
  /// else: another subscription, a gift, an ICP payment, a handoff year or an
  /// admin grant. Admin or Stripe relay only.
  public shared (msg) func stripeDowngrade(userPrincipal : Principal, subscriptionId : Text) : async Result.Result<Bool, Error> {
    if not isAdminOrRelay(msg.caller) { return #err(#NotAuthorized) };
    if subscriptionId.size() == 0 or subscriptionId.size() > 200 { return #err(#InvalidInput("invalid subscriptionId")) };
    if stripeSource.get(userPrincipal) != ?subscriptionId { return #ok(false) };
    let now = Time.now();
    let free : Tier = switch subscriptions.get(userPrincipal) {
      case ?s { if s.tier == #ContractorPro or s.tier == #ContractorFree { #ContractorFree } else { #Free } }
      case null { #Free }
    };
    subscriptions.add(userPrincipal, { owner = userPrincipal; tier = free; expiresAt = now; createdAt = now; cancelledAt = null });
    stripeSource.remove(userPrincipal);
    freePlans.remove(userPrincipal);
    try { await auditLog("StripeDowngrade", ?userPrincipal, "sub=" # subscriptionId # " caller=" # msg.caller.toText()) } catch _ { Debug.print("[payment] fire-and-forget call failed") };
    #ok(true)
  };

  /// Admin helper: grant a subscription without payment (Pro 365 days,
  /// ContractorPro 30). Use for local development and support tickets; the
  /// pilot's free trials are Stripe trials (stripeActivateTrial).
  public shared (msg) func grantSubscription(principal : Principal, tier : Tier) : async Result.Result<Subscription, Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let durationNs : Int = switch tier {
      case #Free or #ContractorFree { 0 }
      case #Pro { 365 * 24 * 60 * 60 * 1_000_000_000 } // Pro is annual-only, $59/year
      case _ { 30 * 24 * 60 * 60 * 1_000_000_000 }
    };
    let now = Time.now();
    let sub : Subscription = {
      owner = principal;
      tier;
      expiresAt = if durationNs == 0 { 0 } else { now + durationNs };
      createdAt = now;
      cancelledAt = null
    };
    subscriptions.add(principal, sub);
    stripeSource.remove(principal); // X-2
    if durationNs == 0 { freePlans.remove(principal) } else { freePlans.add(principal, #Grant) };
    try { await auditLog("TierGranted", ?principal, "caller=" # msg.caller.toText()) } catch _ { Debug.print("[payment] fire-and-forget call failed") };
    #ok(sub)
  };

  /// Why the caller's running plan is free (a trial, a grant or a handoff
  /// year), or null for a plan someone paid for, a free tier or no plan.
  public query (msg) func getMyFreePlan() : async ?FreePlan {
    switch (subscriptions.get(msg.caller), freePlans.get(msg.caller)) {
      case (?s, ?kind) { if isPaidAndRunning(s, Time.now()) { ?kind } else { null } }
      case _ { null }
    }
  };

  private func isPaidAndRunning(s : Subscription, now : Int) : Bool {
    switch s.tier {
      case #Free or #ContractorFree { false }
      case #Pro or #ContractorPro { s.expiresAt == 0 or s.expiresAt > now }
    }
  };

  public query (msg) func getMySubscription() : async Result.Result<Subscription, Error> {
    switch subscriptions.get(msg.caller) {
      case null { #ok({ owner = msg.caller; tier = #Free; expiresAt = 0; createdAt = Time.now(); cancelledAt = null }) }
      case ?s { #ok(s) }
    }
  };

  /// Mark the caller's subscription as cancelled-at-end-of-period.
  /// Access is retained until expiresAt; the tier is not changed immediately.
  public shared (msg) func cancelSubscription() : async Result.Result<Subscription, Error> {
    if msg.caller.isAnonymous() { return #err(#NotAuthorized) };
    switch subscriptions.get(msg.caller) {
      case null { #err(#NotFound) }
      case ?sub {
        let now = Time.now();
        if sub.expiresAt > 0 and sub.expiresAt <= now {
          return #err(#InvalidInput("Subscription has already expired"))
        };
        if Option.isSome(sub.cancelledAt) {
          return #err(#InvalidInput("Subscription is already cancelled"))
        };
        let updated : Subscription = {
          owner = sub.owner;
          tier = sub.tier;
          expiresAt = sub.expiresAt;
          createdAt = sub.createdAt;
          cancelledAt = ?now
        };
        subscriptions.add(msg.caller, updated);
        #ok(updated)
      }
    }
  };

  // ─── Pricing queries ─────────────────────────────────────────────────────────

  public query func getPricing(tier : Tier) : async PricingInfo {
    switch tier {
      case #Free { { tier = #Free; priceUSD = 0; periodDays = 0; propertyLimit = 1; photosPerJob = 5; quoteRequestsPerMonth = 3 } }
      case #Pro { { tier = #Pro; priceUSD = 59; periodDays = 365; propertyLimit = 20; photosPerJob = 30; quoteRequestsPerMonth = 0 } }
      case #ContractorFree { { tier = #ContractorFree; priceUSD = 0; periodDays = 0; propertyLimit = 0; photosPerJob = 5; quoteRequestsPerMonth = 0 } }
      case #ContractorPro { { tier = #ContractorPro; priceUSD = 40; periodDays = 30; propertyLimit = 0; photosPerJob = 50; quoteRequestsPerMonth = 0 } }
    }
  };

  public query func getAllPricing() : async [PricingInfo] {
    [
      { tier = #Pro; priceUSD = 59; periodDays = 365; propertyLimit = 20; photosPerJob = 30; quoteRequestsPerMonth = 0 },
      { tier = #ContractorFree; priceUSD = 0; periodDays = 0; propertyLimit = 0; photosPerJob = 5; quoteRequestsPerMonth = 0 },
      { tier = #ContractorPro; priceUSD = 40; periodDays = 30; propertyLimit = 0; photosPerJob = 50; quoteRequestsPerMonth = 0 },
    ]
  };

  // ─── Stats ───────────────────────────────────────────────────────────────────

  public query func getSubscriptionStats() : async SubscriptionStats {
    let now = Time.now();
    var free = 0;
    var pro = 0;
    var contractorFree = 0;
    var contractorPro = 0;
    var paidPro = 0;
    var paidContractorPro = 0;
    var trialing = 0;
    var granted = 0;

    for (owner, sub) in subscriptions.entries() {
      switch sub.tier {
        case #Free { free += 1 }
        case #Pro { pro += 1 }
        case #ContractorFree { contractorFree += 1 }
        case #ContractorPro { contractorPro += 1 }
      };
      if isPaidAndRunning(sub, now) {
        switch (freePlans.get(owner), sub.tier) {
          case (?#Trial, _) { trialing += 1 }
          case (?#Grant, _) or (?#Handoff, _) { granted += 1 }
          case (null, #Pro) { paidPro += 1 }
          case (null, #ContractorPro) { paidContractorPro += 1 }
          case (null, #Free) or (null, #ContractorFree) {}
        }
      }
    };

    {
      total = subscriptions.size();
      free;
      pro;
      contractorFree;
      contractorPro;
      activePaid = paidPro + paidContractorPro;
      // Pro is billed yearly, ContractorPro monthly.
      estimatedMrrUsd = paidPro * priceUsd(#Pro) / 12 + paidContractorPro * priceUsd(#ContractorPro);
      trialing;
      granted
    }
  };

  public query func getMetrics() : async Metrics {
    let now = Time.now();
    var activePaid = 0;
    for (owner, sub) in subscriptions.entries() {
      if isPaidAndRunning(sub, now) and not freePlans.containsKey(owner) { activePaid += 1 }
    };
    {
      totalSubscriptions = subscriptions.size();
      activePaid;
      errorsByMethod = errsByMethod.entries().toArray()
    }
  };

  /// Inter-canister helper: returns the effective tier for a principal.
  /// Returns #Free if no subscription exists or if the subscription has expired.
  public query func getTierForPrincipal(p : Principal) : async Tier {
    switch subscriptions.get(p) {
      case null { #Free }
      case ?s {
        if s.expiresAt > 0 and s.expiresAt <= Time.now() { #Free }
        else { s.tier }
      }
    }
  };

  // ─── Agent Credit Top-Ups (#89) ──────────────────────────────────────────────

  /// Returns the caller's remaining agent credit balance.
  /// Returns 0 if no credits exist or all credits have expired.
  public query (msg) func getMyAgentCredits() : async Nat {
    let now = Time.now();
    switch agentCreditBalances.get(msg.caller) {
      case null { 0 }
      case ?b {
        if b.expiresAt > 0 and b.expiresAt <= now { 0 }
        else { b.balance }
      }
    }
  };

  /// Admin: grant agent credits to a principal after a verified Stripe payment.
  /// If the principal already has an active balance the new amount is added;
  /// expiry is extended to 12 months from now if that is later than the current expiry.
  public shared (msg) func adminGrantAgentCredits(
    user : Principal,
    amount : Nat,
  ) : async Result.Result<Nat, Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    if amount == 0 { return #err(#InvalidInput("amount must be > 0")) };
    let now = Time.now();
    let twelveMonths : Int = 365 * 24 * 60 * 60 * 1_000_000_000;
    let newExpiry = now + twelveMonths;
    let existing = switch agentCreditBalances.get(user) {
      case null { { balance = 0; expiresAt = 0 } }
      case ?b {
        if b.expiresAt > 0 and b.expiresAt <= now { { balance = 0; expiresAt = 0 } }
        else { b }
      }
    };
    let updated : AgentCreditBalance = {
      balance = existing.balance + amount;
      expiresAt = if existing.expiresAt > newExpiry { existing.expiresAt } else { newExpiry }
    };
    agentCreditBalances.add(user, updated);
    #ok(updated.balance)
  };

  /// P-2 / F-2: grant a credit pack once per Stripe reference
  /// ("credits:<checkout session id>"). A replay returns
  /// #err(#InvalidInput("already_consumed")) and grants nothing.
  /// Admin or Stripe relay only.
  public shared (msg) func stripeGrantAgentCredits(
    user : Principal,
    amount : Nat,
    stripeRef : Text,
  ) : async Result.Result<Nat, Error> {
    if not isAdminOrRelay(msg.caller) { return #err(#NotAuthorized) };
    if amount == 0 or amount > 1000 { return #err(#InvalidInput("amount out of range")) };
    if stripeRef.size() == 0 or stripeRef.size() > 200 { return #err(#InvalidInput("invalid stripeRef")) };
    if Option.isSome(consumedStripeRefs.get(stripeRef)) {
      return #err(#InvalidInput("already_consumed"))
    };
    let now = Time.now();
    let twelveMonths : Int = 365 * 24 * 60 * 60 * 1_000_000_000;
    let newExpiry = now + twelveMonths;
    let existing = switch agentCreditBalances.get(user) {
      case null { { balance = 0; expiresAt = 0 } }
      case ?b {
        if b.expiresAt > 0 and b.expiresAt <= now { { balance = 0; expiresAt = 0 } }
        else { b }
      }
    };
    let updated : AgentCreditBalance = {
      balance = existing.balance + amount;
      expiresAt = if existing.expiresAt > newExpiry { existing.expiresAt } else { newExpiry }
    };
    consumedStripeRefs.add(stripeRef, user);
    agentCreditBalances.add(user, updated);
    #ok(updated.balance)
  };

  /// SA-11: the payment for a credit pack was refunded or charged back. Takes
  /// the pack's `amount` off the balance once per reference, never below zero,
  /// and returns what is left. The pack can't be granted afterwards, also when
  /// the reversal arrives before the grant. Admin or Stripe relay only.
  public shared (msg) func stripeRevokeAgentCredits(
    user : Principal,
    amount : Nat,
    stripeRef : Text,
  ) : async Result.Result<Nat, Error> {
    if not isAdminOrRelay(msg.caller) { return #err(#NotAuthorized) };
    if amount == 0 or amount > 1000 { return #err(#InvalidInput("amount out of range")) };
    if stripeRef.size() == 0 or stripeRef.size() > 200 { return #err(#InvalidInput("invalid stripeRef")) };
    let current = agentCreditBalances.get(user);
    let balance = switch current { case ?b { b.balance } case null { 0 } };
    let revokedRef = "revoked:" # stripeRef;
    if consumedStripeRefs.containsKey(revokedRef) { return #ok(balance) };
    switch consumedStripeRefs.get(stripeRef) {
      case ?buyer { if buyer != user { return #err(#InvalidInput("Another account bought this pack")) } }
      case null {
        consumedStripeRefs.add(stripeRef, user);
        consumedStripeRefs.add(revokedRef, user);
        return #ok(balance)
      }
    };
    consumedStripeRefs.add(revokedRef, user);
    let left = Nat.max(balance, amount) - amount : Nat;
    switch current {
      case ?b { agentCreditBalances.add(user, { b with balance = left }) }
      case null {}
    };
    #ok(left)
  };

  /// Admin: atomically decrement 1 agent credit for a user.
  /// Called by the voice server when the tier quota is exhausted but the user has
  /// purchased top-up credits.  Returns the remaining balance after decrement.
  /// Returns #err(#NotFound) when the user has no credits or all credits have expired.
  public shared (msg) func consumeAgentCredit(user : Principal) : async Result.Result<Nat, Error> {
    if not isAdminOrRelay(msg.caller) { return #err(#NotAuthorized) };
    let now = Time.now();
    switch agentCreditBalances.get(user) {
      case null {
        Debug.print("payment.consumeAgentCredit: no credits for " # user.toText());
        countError("consumeAgentCredit");
        #err(#NotFound)
      }
      case ?b {
        if b.expiresAt > 0 and b.expiresAt <= now {
          Debug.print("payment.consumeAgentCredit: credits expired for " # user.toText());
          countError("consumeAgentCredit");
          return #err(#NotFound)
        };
        if b.balance == 0 {
          Debug.print("payment.consumeAgentCredit: balance zero for " # user.toText());
          countError("consumeAgentCredit");
          return #err(#NotFound)
        };
        let updated : AgentCreditBalance = { balance = b.balance - 1; expiresAt = b.expiresAt };
        agentCreditBalances.add(user, updated);
        #ok(updated.balance)
      }
    }
  };

  // ─── Sibling canister IDs (M-5) ─────────────────────────────────────────────

  /// Re-read sibling IDs from icp-cli's PUBLIC_CANISTER_ID:<name> variables;
  /// see Canisters.envId. Runs on install and on every upgrade.
  func syncCanisterIds<system>() {
    auditCanisterId := Canisters.envPrincipal<system>("audit", auditCanisterId)
  };
  syncCanisterIds<system>()
}
