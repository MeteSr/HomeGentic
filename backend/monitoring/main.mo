/**
 * HomeGentic Monitoring Canister
 * Cost tracking, metrics aggregation, profitability analysis, and alerting.
 * Aggregates health data pushed by all other canisters.
 */

import Char "mo:core/Char";
import Array     "mo:core/Array";
import Error     "mo:core/Error";
import Float     "mo:core/Float";
import Map       "mo:core/Map";
import Int       "mo:core/Int";
import Iter      "mo:core/Iter";
import Nat       "mo:core/Nat";
import Option    "mo:core/Option";
import Principal "mo:core/Principal";
import Result    "mo:core/Result";
import Text      "mo:core/Text";
import Time      "mo:core/Time";
import Timer     "mo:core/Timer";
import RateLimit "../shared/RateLimit";
import Admin "../shared/Admin";
import Inspect "../shared/Inspect";
import Errors "../shared/Errors";
import Canisters "../shared/Canisters";

persistent actor Monitoring {

  // ─── Management canister interface (for checkCycleLevels) ────────────────────

  type ICActor = actor {
    canister_status : shared { canister_id : Principal } -> async {
      status      : { #running; #stopping; #stopped };
      cycles      : Nat;
      memory_size : Nat;
      settings    : {
        controllers        : [Principal];
        freezing_threshold : Nat;
        memory_allocation  : Nat;
        compute_allocation : Nat;
      };
      module_hash : ?Blob;
    };
  };

  private transient let IC : ICActor = actor("aaaaa-aa");

  // ─── Types ──────────────────────────────────────────────────────────────────

  public type CanisterMetrics = {
    canisterId: Principal;
    cyclesBalance: Nat;      // current balance
    cyclesBurned: Nat;       // consumed since last report
    memoryBytes: Nat;        // current heap usage
    memoryCapacity: Nat;     // max heap (0 = unknown)
    requestCount: Nat;       // cumulative requests
    errorCount: Nat;         // cumulative errors
    avgResponseTimeMs: Nat;  // rolling average
    updatedAt: Time.Time;
  };

  public type CostMetrics = {
    totalCyclesBurned: Nat;
    totalUsdCost: Float;
    storageCostUsd: Float;          // 35 % of total
    computeCostUsd: Float;          // 50 % of total
    networkCostUsd: Float;          // 15 % of total
    projectedMonthlyCostUsd: Float;
    costPerUserUsd: Float;          // 0 if no user count supplied
    calculatedAt: Time.Time;
  };

  public type ProfitabilityMetrics = {
    revenueUsd: Float;
    costUsd: Float;
    profitUsd: Float;
    marginPct: Float;
    arpu: Float;         // average revenue per user
    ltv: Float;          // ARPU × 18 months
    cac: Float;          // customer-acquisition cost (constant $15)
    ltvToCacRatio: Float;
    breakEvenUsers: Nat; // ceil(monthlyCost / ARPU); 0 if ARPU = 0
    calculatedAt: Time.Time;
  };

  public type AlertSeverity = { #Critical; #Warning; #Info };

  public type AlertCategory = {
    #Cycles;
    #ErrorRate;
    #ResponseTime;
    #Memory;
    #Milestone;
    #TopUp;
    #Stale;   // canister has not pushed metrics within the expected window
  };

  public type Alert = {
    id: Text;
    severity: AlertSeverity;
    category: AlertCategory;
    canisterId: ?Principal;
    message: Text;
    resolved: Bool;
    createdAt: Time.Time;
    resolvedAt: ?Time.Time;
  };

  public type BusinessMetrics = {
    totalUsers: Nat;
    activeUsers: Nat;
    newUsersToday: Nat;
    revenueUsd: Float;
    freeUsers: Nat;
    proUsers: Nat;
    premiumUsers: Nat;
    contractorProUsers: Nat;
  };

  /// A registered canister entry for cycle-level polling.
  public type TrackedCanister = {
    id   : Principal;
    name : Text;        // human label, e.g. "auth", "job"
  };

  /// Result of a single canister cycle-level check.
  public type CycleLevelResult = {
    id          : Principal;
    name        : Text;
    cycles      : Nat;          // 0 if canister_status call failed (not a controller)
    status      : Text;         // "ok" | "warning" | "critical" | "unknown"
    fromCache   : Bool;         // true = fell back to last recordCanisterMetrics value
  };

  public type Error = Errors.Common;

  public type ProductMetrics = {
    // Property verification funnel
    totalProperties         : Nat;
    unverifiedProperties    : Nat;
    pendingReviewProperties : Nat;
    verifiedProperties      : Nat;   // Basic + Premium combined
    verificationRate        : Float; // verifiedProperties / totalProperties

    // Job activity
    totalJobs        : Nat;
    completedJobs    : Nat;
    verifiedJobs     : Nat;
    diyJobs          : Nat;
    avgJobsPerProperty : Float;  // totalJobs / totalProperties; 0 if no properties

    // Quote funnel
    totalQuoteRequests  : Nat;
    openQuoteRequests   : Nat;
    acceptedQuotes      : Nat;
    quoteAcceptanceRate : Float; // acceptedQuotes / totalQuoteRequests; 0 if no requests

    // Subscription tier distribution
    totalSubscriptions  : Nat;
    freeUsers           : Nat;
    basicUsers          : Nat;
    proUsers            : Nat;
    premiumUsers        : Nat;
    contractorFreeUsers : Nat;
    contractorProUsers  : Nat;
    activePaidUsers     : Nat;
    estimatedMrrUsd     : Nat;

    snapshotAt : Time.Time;
  };

  /// Per-method cycles summary stored by recordCallCycles().
  /// avgCycles is a rolling average; sampleCount tracks how many observations
  /// went into the average so callers can judge statistical confidence.
  public type MethodCyclesSummary = {
    method:       Text;
    avgCycles:    Nat;
    sampleCount:  Nat;
    lastUpdatedAt: Int;
  };

  public type Metrics = {
    totalCanisters: Nat;
    activeAlerts:   Nat;
    criticalAlerts: Nat;
    isPaused:       Bool;
    cyclesPerCall:  [MethodCyclesSummary];   // 13.1.4 — per-method cost baseline
  };

  // ── Frontend Error Monitoring (#297) ──────────────────────────────────────

  public type ErrorSummary = {
    fingerprint : Text;
    message     : Text;
    errorType   : Text;
    firstSeen   : Time.Time;
    lastSeen    : Time.Time;
    count       : Nat;
    tierCounts  : [(Text, Nat)];
    release     : ?Text;
    resolved    : Bool;
  };

  public type ErrorSummaryInput = {
    fingerprint : Text;
    message     : Text;
    errorType   : Text;
    count       : Nat;
    firstSeen   : Time.Time;
    lastSeen    : Time.Time;
    tierCounts  : [(Text, Nat)];
    release     : ?Text;
  };

  public type FrontendErrorStats = {
    total           : Nat;
    unresolved      : Nat;
    topFingerprints : [ErrorSummary];
  };

  // ─── Constants ───────────────────────────────────────────────────────────────

  // 1 trillion cycles = $1.30 USD
  private transient let cyclesPerTrillion : Float = 1_000_000_000_000.0;
  private transient let usdPerTrillion    : Float = 1.30;

  private transient let storageSharePct   : Float = 0.35;
  private transient let computeSharePct   : Float = 0.50;
  private transient let networkSharePct   : Float = 0.15;

  private transient let cacUsd            : Float = 15.0;
  private transient let ltvMonths         : Float = 18.0;

  // Alert thresholds
  private transient let criticalCyclesT   : Nat   = 5_000_000_000_000;   // 5T
  private transient let warningCyclesT    : Nat   = 10_000_000_000_000;  // 10T
  private transient let criticalErrorPct  : Float = 5.0;
  private transient let warningErrorPct   : Float = 2.0;
  private transient let warningResponseMs : Nat   = 2_000;
  private transient let warningMemoryPct  : Float = 80.0;

  // ─── Cross-canister actor interfaces (for getProductMetrics) ────────────────

  type PropertyActor = actor {
    getMetrics : shared query () -> async {
      totalProperties         : Nat;
      verifiedProperties      : Nat;
      pendingReviewProperties : Nat;
      unverifiedProperties    : Nat;
      isPaused                : Bool;
      errorsByMethod          : [(Text, Nat)];
    };
  };

  type JobActor = actor {
    getMetrics : shared query () -> async {
      totalJobs     : Nat;
      pendingJobs   : Nat;
      completedJobs : Nat;
      verifiedJobs  : Nat;
      diyJobs       : Nat;
      isPaused      : Bool;
      errorsByMethod : [(Text, Nat)];
    };
  };

  type QuoteActor = actor {
    getMetrics : shared query () -> async {
      totalRequests    : Nat;
      openRequests     : Nat;
      acceptedRequests : Nat;
      totalQuotes      : Nat;
      isPaused         : Bool;
    };
  };

  type PaymentActor = actor {
    getSubscriptionStats : shared query () -> async {
      total           : Nat;
      free            : Nat;
      pro             : Nat;
      contractorFree  : Nat;
      contractorPro   : Nat;
      activePaid      : Nat;
      estimatedMrrUsd : Nat;
    };
  };

  // ─── Stable State ────────────────────────────────────────────────────────────

  private var alertCounter : Nat;
  private var isPaused : Bool;
  private var pauseExpiryNs : ?Int;
  private var adminListEntries : [Principal];
  /// H-20: Bootstrap nonce — must be set via setBootstrapNonce() before the
  /// first addAdmin() call. Consumed on first successful use.
  private var bootstrapNonce : ?Text;
  /// Registry of canisters to poll in checkCycleLevels().
  private var trackedCanisterEntries : [TrackedCanister];
  /// Configurable low-cycle threshold — default 1T cycles (issue #55).
  private var lowCycleThresholdT : Nat;
  /// Canister IDs for cross-canister product metrics pull.
  private var propCanisterId : Text;
  private var jobCanisterId : Text;
  private var quoteCanisterId : Text;
  private var paymentCanisterId : Text;
  /// M10: principals (besides admins) allowed to push metrics / frontend
  /// errors and poll cycle levels — e.g. the voice Worker's identity.
  private var reporterEntries : [Principal];
  // ─── Stable State ────────────────────────────────────────────────────────────

  private let canisterMetrics : Map.Map<Principal, CanisterMetrics>;
  private let alerts : Map.Map<Text, Alert>;
  private let cyclesPerCall : Map.Map<Text, MethodCyclesSummary>;

  private transient let MAX_ERROR_SUMMARIES : Nat = 500;
  private let frontendErrors : Map.Map<Text, ErrorSummary>;
  private let serviceErrors : Map.Map<Text, ErrorSummary>;

  // ─── Private Helpers ─────────────────────────────────────────────────────────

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
      #addAdmin : Any;
      #addReporter : Any;
      #calculateCostMetrics : Any;
      #calculateProfitability : Any;
      #checkCycleLevels : Any;
      #createInfoAlert : Any;
      #generateDailyReport : Any;
      #getActiveAlerts : Any;
      #getAllCanisterMetrics : Any;
      #getCriticalCycleAlerts : Any;
      #getFrontendErrorStats : Any;
      #getFrontendErrors : Any;
      #getMetrics : Any;
      #getProductMetrics : Any;
      #getServiceErrors : Any;
      #getTrackedCanisters : Any;
      #pause : Any;
      #recordCallCycles : Any;
      #recordCanisterMetrics : Any;
      #recordFrontendError : Any;
      #recordServiceError : Any;
      #registerCanister : Any;
      #removeAdmin : Any;
      #removeReporter : Any;
      #resolveAlert : Any;
      #resolveFrontendError : Any;
      #resolveServiceError : Any;
      #setBootstrapNonce : Any;
      #setLowCycleThreshold : Any;
      #setProductCanisterIds : Any;
      #setUpdateRateLimit : Any;
      #unpause : Any;
      #unregisterCanister : Any;
    };
  }) : Bool {
    // CD-19 (cycle-drain audit 2026-12-16; every plain query since 2026-12-17):
    // clients call these as queries, which cost us nothing. Sent as an update,
    // one would run on every replica at our expense, so it is refused here.
    switch msg {
      case (#calculateCostMetrics _ or #calculateProfitability _ or #getAllCanisterMetrics _
        or #getActiveAlerts _ or #generateDailyReport _ or #getTrackedCanisters _
        or #getCriticalCycleAlerts _ or #getFrontendErrors _ or #getServiceErrors _
        or #getFrontendErrorStats _ or #getMetrics _) return false;
      case _ {};
    };
    // A caller that has used its per-minute update allowance is refused before
    // the ingress fee is charged. The methods would refuse it anyway.
    if (overUpdateLimit(caller)) return false;
    // CD-26: 64 KiB for methods that take free text, records or lists, 8 KiB
    // for the rest (scripts/ci/inspect-gate.mjs sorts them by parameter type).
    let max = switch msg {
      case (#recordCallCycles _ or #createInfoAlert _ or #recordFrontendError _
        or #recordServiceError _ or #setProductCanisterIds _) Inspect.MAX_ARG_BYTES;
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

  private func isAdmin(p: Principal) : Bool {
    Admin.contains(adminListEntries, p)
  };

  private func isReporter(p: Principal) : Bool {
    Admin.contains(reporterEntries, p)
  };

  /// M10: admin or registered reporter.
  private func isWriter(p: Principal) : Bool {
    not p.isAnonymous() and (isAdmin(p) or isReporter(p))
  };

  private func pausedNow() : Bool {
    Admin.pausedNow(isPaused, pauseExpiryNs, Time.now())
  };

  /// M10: gate for the reporter write endpoints — writer, not paused.
  /// (Reporters are trusted services, so no per-minute rate limit here.)
  private func canWrite(caller: Principal) : Bool {
    isWriter(caller) and not pausedNow()
  };

  /// M10: caps on caller-supplied sizes.
  private transient let MAX_ALERTS          : Nat = 2_000;
  private transient let MAX_METHODS         : Nat = 500;
  private transient let MAX_METHOD_LEN      : Nat = 120;
  private transient let MAX_RELEASE_LEN     : Nat = 64;
  private transient let MAX_TIER_ENTRIES    : Nat = 10;
  private transient let MAX_TIER_NAME_LEN   : Nat = 32;

  private func isTracked(id: Principal) : Bool {
    Option.isSome(trackedCanisterEntries.find(func(c) { c.id == id }))
  };

  private func _requireActive(caller: Principal) : Result.Result<(), Error> {
    if (caller.isAnonymous()) return #err(#NotAuthorized);
    if (Admin.pausedNow(isPaused, pauseExpiryNs, Time.now())) return #err(#Paused);
    if (not tryConsumeUpdateSlot(caller)) {
      return #err(#RateLimited)
    };
    #ok(())
  };

  private func nextAlertId() : Text {
    alertCounter += 1;
    "ALERT_" # alertCounter.toText()
  };

  // Returns true if an unresolved alert of this category already exists for the canister.
  private func alertExists(category: AlertCategory, canisterId: ?Principal) : Bool {
    for (a in alerts.values()) {
      if (not a.resolved and a.category == category) {
        switch (canisterId, a.canisterId) {
          case (?c1, ?c2) { if (c1 == c2) return true };
          case (null, null) { return true };
          case _ {};
        };
      };
    };
    false
  };

  private func createAlert(
    severity: AlertSeverity,
    category: AlertCategory,
    canisterId: ?Principal,
    message: Text
  ) {
    if (alertExists(category, canisterId)) return;
    // M10: bound the alert store. Drop the oldest resolved alert first; if
    // every stored alert is still active, keep only Critical ones coming in.
    if (alerts.size() >= MAX_ALERTS) {
      var oldest : ?Alert = null;
      for (a in alerts.values()) {
        if (a.resolved) {
          switch (oldest) {
            case (?o) { if (a.createdAt < o.createdAt) oldest := ?a };
            case null { oldest := ?a };
          };
        };
      };
      switch (oldest) {
        case (?o) { alerts.remove(o.id) };
        case null { if (severity != #Critical) return };
      };
    };
    let id = nextAlertId();
    let alert: Alert = {
      id;
      severity;
      category;
      canisterId;
      message;
      resolved   = false;
      createdAt  = Time.now();
      resolvedAt = null;
    };
    alerts.add(id, alert);
  };

  private func float2(f: Float) : Text {
    let scaled = Float.nearest(f * 100.0);
    let whole  = scaled.toInt() / 100;
    let frac   = Int.abs(scaled.toInt() % 100);
    let fracStr = if (frac < 10) "0" # Int.toText(frac) else Int.toText(frac);
    whole.toText() # "." # fracStr
  };

  // Evaluate a single CanisterMetrics record and fire alerts as needed.
  private func evaluateAlerts(m: CanisterMetrics) {
    let cid = ?m.canisterId;

    // ── Cycles alerts ────────────────────────────────────────────────────────
    if (m.cyclesBalance < criticalCyclesT) {
      createAlert(#Critical, #Cycles, cid,
        "Cycles critically low: " # Nat.toText(m.cyclesBalance / 1_000_000_000) # "B remaining");
    } else if (m.cyclesBalance < warningCyclesT) {
      createAlert(#Warning, #Cycles, cid,
        "Cycles balance below 10T: " # Nat.toText(m.cyclesBalance / 1_000_000_000) # "B remaining");
    };

    // ── Error-rate alerts ─────────────────────────────────────────────────────
    if (m.requestCount > 0) {
      let errorRate = Int.toFloat(m.errorCount) / Int.toFloat(m.requestCount) * 100.0;
      if (errorRate > criticalErrorPct) {
        createAlert(#Critical, #ErrorRate, cid,
          "Error rate critical: " # float2(errorRate) # "% (>" # float2(criticalErrorPct) # "%)");
      } else if (errorRate > warningErrorPct) {
        createAlert(#Warning, #ErrorRate, cid,
          "Elevated error rate: " # float2(errorRate) # "% (>" # float2(warningErrorPct) # "%)");
      };
    };

    // ── Response-time alert ───────────────────────────────────────────────────
    if (m.avgResponseTimeMs > warningResponseMs) {
      createAlert(#Warning, #ResponseTime, cid,
        "Slow avg response: " # m.avgResponseTimeMs.toText() # "ms (>2000ms)");
    };

    // ── Memory alert ──────────────────────────────────────────────────────────
    if (m.memoryCapacity > 0) {
      let memPct = Int.toFloat(m.memoryBytes) / Int.toFloat(m.memoryCapacity) * 100.0;
      if (memPct > warningMemoryPct) {
        createAlert(#Warning, #Memory, cid,
          "Memory usage high: " # float2(memPct) # "% of capacity");
      };
    };
  };

  // ─── Core Functions ───────────────────────────────────────────────────────────

  /// Push a metrics snapshot for a canister. M10: admins and registered
  /// reporters only, and (for reporters) only for canisters registered via
  /// registerCanister(). Auto-generates alerts when thresholds are breached.
  public shared(msg) func recordCanisterMetrics(
    canisterId: Principal,
    cyclesBalance: Nat,
    cyclesBurned: Nat,
    memoryBytes: Nat,
    memoryCapacity: Nat,
    requestCount: Nat,
    errorCount: Nat,
    avgResponseTimeMs: Nat
  ) : async () {
    if (not canWrite(msg.caller)) return;
    if (not isAdmin(msg.caller) and not isTracked(canisterId)) return;
    let m: CanisterMetrics = {
      canisterId;
      cyclesBalance;
      cyclesBurned;
      memoryBytes;
      memoryCapacity;
      requestCount;
      errorCount;
      avgResponseTimeMs;
      updatedAt = Time.now();
    };
    canisterMetrics.add(canisterId, m);
    evaluateAlerts(m);
  };

  // ─── 13.1.4: Per-method cycles baseline ──────────────────────────────────────

  /// Record the observed cycles cost for a canister method call.
  /// Uses an exponential moving average (α=0.2) so recent samples have more
  /// weight without requiring a sliding window or full history.
  ///
  /// Callers: any canister may call this after a significant operation completes.
  /// The `method` string should be "canister.methodName" (e.g. "report.generateReport").
  public shared(msg) func recordCallCycles(method: Text, cycles: Nat) : async () {
    // M10: admins and registered reporters only; bounded key size and count.
    if (not canWrite(msg.caller)) return;
    if (Text.size(method) == 0 or Text.size(method) > MAX_METHOD_LEN) return;
    if (cyclesPerCall.get(method) == null and cyclesPerCall.size() >= MAX_METHODS) return;
    let now = Time.now();
    let updated : MethodCyclesSummary = switch (cyclesPerCall.get(method)) {
      case null {
        // First observation
        { method; avgCycles = cycles; sampleCount = 1; lastUpdatedAt = now }
      };
      case (?existing) {
        // Exponential moving average: new_avg = 0.8 × old_avg + 0.2 × sample
        let alpha = 20;   // 20% weight to new sample (integer arithmetic: ×100)
        let newAvg = (existing.avgCycles * 80 + cycles * alpha) / 100;
        {
          method;
          avgCycles     = newAvg;
          sampleCount   = existing.sampleCount + 1;
          lastUpdatedAt = now;
        }
      };
    };
    cyclesPerCall.add(method, updated);
  };

  /// Aggregate cost breakdown across all reported canisters.
  /// Pass `userCount` > 0 to get a per-user cost figure.
  /// Appendix D #9: cost data is admin-only; other callers see zero burn.
  public query(msg) func calculateCostMetrics(userCount: Nat) : async CostMetrics {
    var totalBurned : Nat = 0;
    if (isAdmin(msg.caller)) {
      for (m in canisterMetrics.values()) { totalBurned += m.cyclesBurned };
    };

    let totalUsd = Int.toFloat(totalBurned) / cyclesPerTrillion * usdPerTrillion;

    // Approximate monthly projection from current snapshot window (assume ~1 day of data)
    let projectedMonthly = totalUsd * 30.0;

    let perUser = if (userCount > 0) totalUsd / Int.toFloat(userCount) else 0.0;

    {
      totalCyclesBurned       = totalBurned;
      totalUsdCost            = totalUsd;
      storageCostUsd          = totalUsd * storageSharePct;
      computeCostUsd          = totalUsd * computeSharePct;
      networkCostUsd          = totalUsd * networkSharePct;
      projectedMonthlyCostUsd = projectedMonthly;
      costPerUserUsd          = perUser;
      calculatedAt            = Time.now();
    }
  };

  /// Compute profitability, LTV, CAC, and break-even for a billing period.
  /// `revenue` is the period's USD revenue; `users` is total users; `activeUsers` is MAU.
  public query(msg) func calculateProfitability(
    revenue: Float,
    users: Nat,
    _activeUsers: Nat
  ) : async ProfitabilityMetrics {
    // Derive cost from stored metrics (same logic as calculateCostMetrics).
    // Appendix D #9: admin-only; other callers see zero burn.
    var totalBurned : Nat = 0;
    if (isAdmin(msg.caller)) {
      for (m in canisterMetrics.values()) { totalBurned += m.cyclesBurned };
    };
    let costUsd = Int.toFloat(totalBurned) / cyclesPerTrillion * usdPerTrillion;

    let profit = revenue - costUsd;
    let margin = if (revenue > 0.0) profit / revenue * 100.0 else 0.0;

    let arpu = if (users > 0) revenue / Int.toFloat(users) else 0.0;
    let ltv  = arpu * ltvMonths;
    let ltvCacRatio = if (cacUsd > 0.0) ltv / cacUsd else 0.0;

    let projectedMonthly = Int.toFloat(totalBurned) / cyclesPerTrillion * usdPerTrillion * 30.0;
    let breakEven : Nat = if (arpu > 0.0) {
      let raw = projectedMonthly / arpu;
      Int.abs(Float.ceil(raw).toInt())
    } else { 0 };

    {
      revenueUsd      = revenue;
      costUsd;
      profitUsd       = profit;
      marginPct       = margin;
      arpu;
      ltv;
      cac             = cacUsd;
      ltvToCacRatio   = ltvCacRatio;
      breakEvenUsers  = breakEven;
      calculatedAt    = Time.now();
    }
  };

  /// Return all stored canister metrics snapshots. Admin-only (Appendix D #9).
  public query(msg) func getAllCanisterMetrics() : async [CanisterMetrics] {
    if (not isAdmin(msg.caller)) return [];
    canisterMetrics.values().toArray()
  };

  /// Return all unresolved alerts, sorted Critical → Warning → Info.
  /// Admin-only (Appendix D #9).
  public query(msg) func getActiveAlerts() : async [Alert] {
    if (not isAdmin(msg.caller)) return [];
    let active = alerts.values().filter(func(a: Alert) : Bool { not a.resolved }).toArray(
      
    );
    // Sort: Critical = 0, Warning = 1, Info = 2
    let rank = func(s: AlertSeverity) : Nat {
      switch s { case (#Critical) 0; case (#Warning) 1; case (#Info) 2 }
    };
    active.sort(func(a: Alert, b: Alert) : { #less; #equal; #greater } {
      let ra = rank(a.severity);
      let rb = rank(b.severity);
      if      (ra < rb) #less
      else if (ra > rb) #greater
      else              #equal
    })
  };

  /// Mark an alert as resolved. Returns true if the alert was found and updated.
  public shared(msg) func resolveAlert(alertId: Text) : async Bool {
    switch (alerts.get(alertId)) {
      case null { false };
      case (?existing) {
        if (existing.resolved) return false;
        if (not isAdmin(msg.caller)) return false;
        let resolved: Alert = {
          id         = existing.id;
          severity   = existing.severity;
          category   = existing.category;
          canisterId = existing.canisterId;
          message    = existing.message;
          resolved   = true;
          createdAt  = existing.createdAt;
          resolvedAt = ?Time.now();
        };
        alerts.add(alertId, resolved);
        true
      };
    }
  };

  /// Fire an info-level milestone or top-up alert manually (admin only).
  public shared(msg) func createInfoAlert(
    category: AlertCategory,
    canisterId: ?Principal,
    message: Text
  ) : async Result.Result<Alert, Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    if (Text.size(message) == 0)   return #err(#InvalidInput("message cannot be empty"));
    if (Text.size(message) > 2000) return #err(#InvalidInput("message exceeds 2000 characters"));
    let id = nextAlertId();
    let alert: Alert = {
      id;
      severity   = #Info;
      category;
      canisterId;
      message;
      resolved   = false;
      createdAt  = Time.now();
      resolvedAt = null;
    };
    alerts.add(id, alert);
    #ok(alert)
  };

  /// Generate a human-readable daily summary report.
  public query(msg) func generateDailyReport(bm: BusinessMetrics) : async Text {
    if (not isAdmin(msg.caller)) return "";  // Appendix D #9
    // Aggregate cycles burned
    var totalBurned : Nat = 0;
    var totalRequests : Nat = 0;
    var totalErrors : Nat = 0;
    var canisterCount : Nat = 0;
    for (m in canisterMetrics.values()) {
      totalBurned   += m.cyclesBurned;
      totalRequests += m.requestCount;
      totalErrors   += m.errorCount;
      canisterCount += 1;
    };

    let totalUsd       = Int.toFloat(totalBurned) / cyclesPerTrillion * usdPerTrillion;
    let monthlyUsd     = totalUsd * 30.0;
    let arpu           = if (bm.totalUsers > 0) bm.revenueUsd / Int.toFloat(bm.totalUsers) else 0.0;
    let profit         = bm.revenueUsd - totalUsd;
    let margin         = if (bm.revenueUsd > 0.0) profit / bm.revenueUsd * 100.0 else 0.0;
    let ltv            = arpu * ltvMonths;
    let overallErrRate = if (totalRequests > 0)
      Int.toFloat(totalErrors) / Int.toFloat(totalRequests) * 100.0 else 0.0;

    var activeAlertCount : Nat = 0;
    var critCount : Nat = 0;
    for (a in alerts.values()) {
      if (not a.resolved) {
        activeAlertCount += 1;
        switch (a.severity) { case (#Critical) { critCount += 1 }; case _ {} };
      };
    };

    "═══════════════════════════════════════════\n" #
    "  HomeGentic Daily Report — " # Int.toText(Time.now() / 1_000_000_000) # "s\n" #
    "═══════════════════════════════════════════\n" #
    "\n── USERS ──────────────────────────────────\n" #
    "  Total users      : " # bm.totalUsers.toText() # "\n" #
    "  Active (MAU)     : " # bm.activeUsers.toText() # "\n" #
    "  New today        : " # bm.newUsersToday.toText() # "\n" #
    "  Free             : " # bm.freeUsers.toText() # "\n" #
    "  Pro              : " # bm.proUsers.toText() # "\n" #
    "  Premium          : " # bm.premiumUsers.toText() # "\n" #
    "  ContractorPro    : " # bm.contractorProUsers.toText() # "\n" #
    "\n── FINANCIALS ─────────────────────────────\n" #
    "  Revenue (period) : $" # float2(bm.revenueUsd) # "\n" #
    "  ICP cost (period): $" # float2(totalUsd) # "\n" #
    "  Profit           : $" # float2(profit) # "\n" #
    "  Margin           : " # float2(margin) # "%\n" #
    "  ARPU             : $" # float2(arpu) # "\n" #
    "  LTV (18mo)       : $" # float2(ltv) # "\n" #
    "  CAC              : $" # float2(cacUsd) # "\n" #
    "  LTV/CAC          : " # float2(if (cacUsd > 0.0) ltv / cacUsd else 0.0) # "x\n" #
    "\n── INFRASTRUCTURE ─────────────────────────\n" #
    "  Canisters tracked: " # canisterCount.toText() # "\n" #
    "  Cycles burned    : " # Nat.toText(totalBurned / 1_000_000_000) # "B\n" #
    "  Cost (today)     : $" # float2(totalUsd) # "\n" #
    "  Cost breakdown   : storage $" # float2(totalUsd * storageSharePct) #
                         ", compute $" # float2(totalUsd * computeSharePct) #
                         ", network $" # float2(totalUsd * networkSharePct) # "\n" #
    "  Projected/month  : $" # float2(monthlyUsd) # "\n" #
    "\n── REQUESTS ───────────────────────────────\n" #
    "  Total requests   : " # totalRequests.toText() # "\n" #
    "  Total errors     : " # totalErrors.toText() # "\n" #
    "  Error rate       : " # float2(overallErrRate) # "%\n" #
    "\n── ALERTS ─────────────────────────────────\n" #
    "  Active alerts    : " # activeAlertCount.toText() # "\n" #
    "  Critical         : " # critCount.toText() # "\n" #
    "═══════════════════════════════════════════\n"
  };

  // ─── Cycle Level Polling (issue #55) ─────────────────────────────────────────

  /// Register a canister for cycle-level polling via checkCycleLevels().
  /// Admin-only. Safe to call multiple times — updates name if already registered.
  public shared(msg) func registerCanister(id: Principal, name: Text) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    if (Text.size(name) == 0)   return #err(#InvalidInput("name cannot be empty"));
    // Remove existing entry for this id if present, then append.
    let filtered = trackedCanisterEntries.filter(
      func(c) { c.id != id }
    );
    trackedCanisterEntries := filtered.concat([{ id; name }]);
    #ok(())
  };

  /// Remove a canister from the polling registry. Admin-only.
  public shared(msg) func unregisterCanister(id: Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    trackedCanisterEntries := trackedCanisterEntries.filter(
      func(c) { c.id != id }
    );
    #ok(())
  };

  /// Return the current registry of tracked canisters. Admin or reporter only.
  public query(msg) func getTrackedCanisters() : async [TrackedCanister] {
    if (not isWriter(msg.caller)) return [];
    trackedCanisterEntries
  };

  /// Update the low-cycle alert threshold. Default: 1T cycles. Admin-only.
  public shared(msg) func setLowCycleThreshold(threshold: Nat) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    lowCycleThresholdT := threshold;
    #ok(())
  };

  /// Query cycle balances for all registered canisters via the IC management
  /// canister. Requires this canister to be a controller of each target.
  ///
  /// When canister_status is unavailable (not a controller, or local dev),
  /// falls back to the last balance recorded via recordCanisterMetrics().
  /// Results include a `fromCache` flag and a `status` label:
  ///   "ok"       — balance >= 2× lowCycleThresholdT
  ///   "warning"  — balance between lowCycleThresholdT and 2×
  ///   "critical" — balance below lowCycleThresholdT
  ///   "unknown"  — no data available
  public shared(msg) func checkCycleLevels() : async [CycleLevelResult] {
    // M10: fans out a management call per tracked canister — admins and
    // registered reporters only, honours pause, rate-limited for reporters.
    if (not isWriter(msg.caller)) return [];
    switch (_requireActive(msg.caller)) { case (#err _) return []; case _ {} };
    var results : [CycleLevelResult] = [];
    for (tracked in trackedCanisterEntries.values()) {
      let result : CycleLevelResult = try {
        let s = await IC.canister_status({ canister_id = tracked.id });
        let bal = s.cycles;
        let st  = if (bal < lowCycleThresholdT)      { "critical" }
                  else if (bal < lowCycleThresholdT * 2) { "warning" }
                  else                               { "ok" };
        // Auto-fire alerts for critical balances found via poll.
        if (bal < criticalCyclesT) {
          createAlert(#Critical, #Cycles, ?tracked.id,
            "Cycles critically low (" # tracked.name # "): " #
            Nat.toText(bal / 1_000_000_000) # "B remaining");
        } else if (bal < warningCyclesT) {
          createAlert(#Warning, #Cycles, ?tracked.id,
            "Cycles below 10T (" # tracked.name # "): " #
            Nat.toText(bal / 1_000_000_000) # "B remaining");
        };
        { id = tracked.id; name = tracked.name; cycles = bal; status = st; fromCache = false }
      } catch (_) {
        // Not a controller or canister unreachable — fall back to stored metrics.
        switch (canisterMetrics.get(tracked.id)) {
          case (?m) {
            let bal = m.cyclesBalance;
            let st  = if (bal < lowCycleThresholdT)          { "critical" }
                      else if (bal < lowCycleThresholdT * 2) { "warning" }
                      else                                    { "ok" };
            { id = tracked.id; name = tracked.name; cycles = bal; status = st; fromCache = true }
          };
          case null {
            { id = tracked.id; name = tracked.name; cycles = 0; status = "unknown"; fromCache = true }
          };
        }
      };
      results := results.concat([result]);
    };
    results
  };

  /// Return all unresolved Critical and Warning cycle alerts.
  /// M10: admins and registered reporters (the voice Worker's watchdog and
  /// /admin/cycle-status endpoint call it with their identity).
  public query(msg) func getCriticalCycleAlerts() : async [Alert] {
    if (not isWriter(msg.caller)) return [];
    var out : [Alert] = [];
    for (a in alerts.values()) {
      if (not a.resolved and a.category == #Cycles) {
        out := out.concat([a]);
      };
    };
    out
  };

  // ─── Frontend Error Monitoring (#297) ────────────────────────────────────────

  private func strTrunc(text: Text, maxLen: Nat) : Text {
    if (Text.size(text) <= maxLen) return text;
    var result = "";
    var index = 0;
    for (char in text.chars()) {
      if (index < maxLen) { result #= char.toText(); index += 1 } else return result;
    };
    result
  };

  private func mergeTierCounts(existing: [(Text, Nat)], incoming: [(Text, Nat)]) : [(Text, Nat)] {
    let merged = Map.empty<Text, Nat>();
    for ((tier, count) in existing.values()) { merged.add(tier, count) };
    for ((tier, count) in incoming.values()) {
      // M10: bounded tier names and number of distinct tiers.
      let t = strTrunc(tier, MAX_TIER_NAME_LEN);
      switch (merged.get(t)) {
        case (?prev) { merged.add(t, prev + count) };
        case null {
          if (merged.size() < MAX_TIER_ENTRIES) merged.add(t, count);
        };
      };
    };
    merged.entries().toArray()
  };

  private func truncRelease(r: ?Text) : ?Text {
    switch (r) { case (?t) ?strTrunc(t, MAX_RELEASE_LEN); case null null }
  };

  private func evictOldestError(errors: Map.Map<Text, ErrorSummary>) {
    var oldestKey : ?Text = null;
    var oldestTs  : Int   = 0;
    var first             = true;
    for (summary in errors.values()) {
      if (first or summary.lastSeen < oldestTs) {
        oldestKey := ?summary.fingerprint;
        oldestTs  := summary.lastSeen;
        first     := false;
      };
    };
    switch (oldestKey) {
      case (?oldestFingerprint) { errors.remove(oldestFingerprint) };
      case null  {};
    };
  };

  /// The Privacy Policy keeps service logs at most 90 days, and an error
  /// message can carry whatever the page was showing.
  private transient let ERROR_RETENTION_NS : Int = 90 * 24 * 60 * 60 * 1_000_000_000;

  private func pruneOldErrors(errors: Map.Map<Text, ErrorSummary>) {
    let cutoff = Time.now() - ERROR_RETENTION_NS;
    let old = errors.entries().filter(func((_, e) : (Text, ErrorSummary)) : Bool { e.lastSeen < cutoff }).toArray();
    for ((fp, _) in old.values()) { errors.remove(fp) };
  };

  /// Merge one error summary into `errors`. An error seen again after it was
  /// resolved is reopened (a regression), so the ops watchdog alerts on it.
  private func upsertError(errors: Map.Map<Text, ErrorSummary>, input: ErrorSummaryInput) {
    pruneOldErrors(errors);
    let normalizedFingerprint = strTrunc(input.fingerprint, 64);
    if (Text.size(normalizedFingerprint) == 0) return;
    switch (errors.get(normalizedFingerprint)) {
      case (?existing) {
        let updated : ErrorSummary = {
          fingerprint = existing.fingerprint;
          message     = existing.message;
          errorType   = existing.errorType;
          firstSeen   = if (input.firstSeen < existing.firstSeen) input.firstSeen else existing.firstSeen;
          lastSeen    = if (input.lastSeen  > existing.lastSeen)  input.lastSeen  else existing.lastSeen;
          count       = existing.count + input.count;
          tierCounts  = mergeTierCounts(existing.tierCounts, input.tierCounts);
          release     = switch (existing.release) { case null { truncRelease(input.release) }; case r { truncRelease(r) } };
          resolved    = existing.resolved and input.lastSeen <= existing.lastSeen;
        };
        errors.add(normalizedFingerprint, updated);
      };
      case null {
        if (errors.size() >= MAX_ERROR_SUMMARIES) { evictOldestError(errors) };
        let summary : ErrorSummary = {
          fingerprint = normalizedFingerprint;
          message     = strTrunc(input.message,   120);
          errorType   = strTrunc(input.errorType,  80);
          firstSeen   = input.firstSeen;
          lastSeen    = input.lastSeen;
          count       = input.count;
          tierCounts  = mergeTierCounts([], input.tierCounts);
          release     = truncRelease(input.release);
          resolved    = false;
        };
        errors.add(normalizedFingerprint, summary);
      };
    };
  };

  /// Newest first (by lastSeen).
  private func pageErrors(errors: Map.Map<Text, ErrorSummary>, from: Nat, limit: Nat) : [ErrorSummary] {
    let all = errors.values().toArray().sort(
      func(lhs: ErrorSummary, rhs: ErrorSummary) : { #less; #equal; #greater } {
        if      (lhs.lastSeen > rhs.lastSeen) #less
        else if (lhs.lastSeen < rhs.lastSeen) #greater
        else                                  #equal
      }
    );
    all.values().drop(from).take(limit).toArray()
  };

  private func resolveError(errors: Map.Map<Text, ErrorSummary>, fingerprint: Text) : Result.Result<(), Error> {
    switch (errors.get(fingerprint)) {
      case null { #err(#NotFound) };
      case (?existing) {
        errors.add(fingerprint, {
          fingerprint = existing.fingerprint;
          message     = existing.message;
          errorType   = existing.errorType;
          firstSeen   = existing.firstSeen;
          lastSeen    = existing.lastSeen;
          count       = existing.count;
          tierCounts  = existing.tierCounts;
          release     = existing.release;
          resolved    = true;
        });
        #ok(())
      };
    }
  };

  /// Record or merge a frontend error summary from the voice server.
  /// M10: admins and registered reporters only (the voice Worker identity).
  /// Cap: 500 entries with LRU eviction; release and tierCounts are bounded.
  public shared(msg) func recordFrontendError(input: ErrorSummaryInput) : async () {
    if (not canWrite(msg.caller)) return;
    upsertError(frontendErrors, input);
  };

  public query(msg) func getFrontendErrors(from: Nat, limit: Nat) : async [ErrorSummary] {
    if (not isAdmin(msg.caller)) return [];
    pageErrors(frontendErrors, from, limit)
  };

  public shared(msg) func resolveFrontendError(fingerprint: Text) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    resolveError(frontendErrors, fingerprint)
  };

  // ─── Service errors ──────────────────────────────────────────────────────────
  // Server-side failures the user may never see: a Stripe webhook the Worker
  // could not apply, a transactional email Resend refused, a relay that could
  // not deliver. Reported by the Worker and relays (reporters), read hourly by
  // scripts/ops/check-ops-alerts.mjs from the Cycle Watchdog, which emails on any
  // unresolved one seen since its last run. errorType is the source
  // ("stripe-webhook", "email", "notifications-relay", ...).

  public shared(msg) func recordServiceError(input: ErrorSummaryInput) : async () {
    if (not canWrite(msg.caller)) return;
    upsertError(serviceErrors, input);
  };

  public query(msg) func getServiceErrors(from: Nat, limit: Nat) : async [ErrorSummary] {
    if (not isAdmin(msg.caller)) return [];
    pageErrors(serviceErrors, from, limit)
  };

  public shared(msg) func resolveServiceError(fingerprint: Text) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    resolveError(serviceErrors, fingerprint)
  };

  public query(msg) func getFrontendErrorStats() : async FrontendErrorStats {
    if (not isAdmin(msg.caller)) return { total = 0; unresolved = 0; topFingerprints = [] };
    var unresolved : Nat = 0;
    for (summary in frontendErrors.values()) {
      if (not summary.resolved) { unresolved += 1 };
    };
    let sorted = frontendErrors.values().toArray().sort(
      func(lhs: ErrorSummary, rhs: ErrorSummary) : { #less; #equal; #greater } {
        if (lhs.count > rhs.count) #less else if (lhs.count < rhs.count) #greater else #equal
      }
    );
    var top : [ErrorSummary] = [];
    var index = 0;
    for (item in sorted.values()) {
      if (index < 10) { top := top.concat([item]); index += 1 };
    };
    { total = frontendErrors.size(); unresolved; topFingerprints = top }
  };

  // ─── Product Metrics (cross-canister pull) ───────────────────────────────────

  /// Set the canister IDs used by getProductMetrics(). Admin-only.
  public shared(msg) func setProductCanisterIds(
    prop    : Text,
    job     : Text,
    quote   : Text,
    payment : Text,
  ) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    propCanisterId    := prop;
    jobCanisterId     := job;
    quoteCanisterId   := quote;
    paymentCanisterId := payment;
    #ok(())
  };

  /// Pull live product metrics from property, job, quote, and payment canisters.
  /// Returns #err if any canister ID has not been configured or a call fails.
  public shared(msg) func getProductMetrics() : async Result.Result<ProductMetrics, Text> {
    // M10 / Appendix D #9: business metrics, four inter-canister calls — admin only.
    if (not isAdmin(msg.caller)) return #err("Not authorized");
    switch (_requireActive(msg.caller)) { case (#err _) return #err("Canister is paused"); case _ {} };
    if (propCanisterId == "" or jobCanisterId == "" or quoteCanisterId == "" or paymentCanisterId == "") {
      return #err("Product canister IDs not configured. Call setProductCanisterIds() first.");
    };

    let propActor    : PropertyActor = actor(propCanisterId);
    let jobActor     : JobActor      = actor(jobCanisterId);
    let quoteActor   : QuoteActor    = actor(quoteCanisterId);
    let paymentActor : PaymentActor  = actor(paymentCanisterId);

    try {
      // Fork all 4 calls before awaiting any — parallel cross-canister execution.
      let fProp    = propActor.getMetrics();
      let fJob     = jobActor.getMetrics();
      let fQuote   = quoteActor.getMetrics();
      let fPayment = paymentActor.getSubscriptionStats();
      let pm = await fProp;
      let jm = await fJob;
      let qm = await fQuote;
      let sm = await fPayment;

      let verificationRate = if (pm.totalProperties > 0)
        Int.toFloat(pm.verifiedProperties) / Int.toFloat(pm.totalProperties)
        else 0.0;

      let avgJobsPerProperty = if (pm.totalProperties > 0)
        Int.toFloat(jm.totalJobs) / Int.toFloat(pm.totalProperties)
        else 0.0;

      let quoteAcceptanceRate = if (qm.totalRequests > 0)
        Int.toFloat(qm.acceptedRequests) / Int.toFloat(qm.totalRequests)
        else 0.0;

      #ok({
        totalProperties         = pm.totalProperties;
        unverifiedProperties    = pm.unverifiedProperties;
        pendingReviewProperties = pm.pendingReviewProperties;
        verifiedProperties      = pm.verifiedProperties;
        verificationRate;

        totalJobs          = jm.totalJobs;
        completedJobs      = jm.completedJobs;
        verifiedJobs       = jm.verifiedJobs;
        diyJobs            = jm.diyJobs;
        avgJobsPerProperty;

        totalQuoteRequests  = qm.totalRequests;
        openQuoteRequests   = qm.openRequests;
        acceptedQuotes      = qm.acceptedRequests;
        quoteAcceptanceRate;

        totalSubscriptions  = sm.total;
        freeUsers           = sm.free;
        basicUsers          = 0;   // Basic and Premium tiers were retired; payment no longer counts them
        proUsers            = sm.pro;
        premiumUsers        = 0;
        contractorFreeUsers = sm.contractorFree;
        contractorProUsers  = sm.contractorPro;
        activePaidUsers     = sm.activePaid;
        estimatedMrrUsd     = sm.estimatedMrrUsd;

        snapshotAt = Time.now();
      })
    } catch (e) {
      #err("Cross-canister call failed: " # e.message())
    }
  };

  // ─── Admin Functions ──────────────────────────────────────────────────────────

  /// M10: register a reporter principal (e.g. the voice Worker identity)
  /// that may push metrics / frontend errors and poll cycle levels. Admin only.
  public shared(msg) func addReporter(p: Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    if (p.isAnonymous()) return #err(#InvalidInput("anonymous principal"));
    if (not isReporter(p)) {
      if (reporterEntries.size() >= 50) return #err(#InvalidInput("too many reporters"));
      reporterEntries := reporterEntries.concat([p]);
    };
    #ok(())
  };

  /// M10: revoke a reporter principal. Admin only.
  public shared(msg) func removeReporter(p: Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    reporterEntries := Admin.remove(reporterEntries, p);
    #ok(())
  };

  /// Set the update-call rate limit (admin only). Pass 0 to disable enforcement.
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

  public query(msg) func getMetrics() : async Metrics {
    var active : Nat = 0;
    var critical : Nat = 0;
    for (a in alerts.values()) {
      if (not a.resolved) {
        active += 1;
        switch (a.severity) { case (#Critical) { critical += 1 }; case _ {} };
      };
    };
    {
      totalCanisters = canisterMetrics.size();
      activeAlerts   = active;
      criticalAlerts = critical;
      isPaused;
      // 13.1.4 — per-method cycle costs are admin-only (Appendix D #9).
      cyclesPerCall  = if (isAdmin(msg.caller)) cyclesPerCall.values().toArray() else [];
    }
  };

  // ─── Staleness detection timer ───────────────────────────────────────────────
  //
  // Each canister is expected to push metrics via recordCanisterMetrics() at least
  // once per hour.  A canister approaching freeze will stop executing and therefore
  // stop pushing — meaning the push-based model goes blind at the worst moment.
  //
  // Fires every 5 minutes (300 s) via recurringTimer instead of heartbeat so the
  // canister is NOT woken on every consensus round (~1 s).  Heartbeat would cost
  // ~200 M cycles/tick × 300 ticks/interval ≈ 60 B wasted cycles per check cycle.
  //
  // NOTE: This does NOT require the monitoring canister to be a controller of the
  // monitored canisters — it only reads already-stored metric timestamps.

  private transient let STALE_THRESHOLD_NS : Int = 3_600_000_000_000; // 1 hour in nanoseconds
  private transient let STALE_CHECK_NS     : Nat = 300_000_000_000;   // 5 minutes in nanoseconds

  private func checkStaleMetrics() : async () {
    let now = Time.now();
    for (m in canisterMetrics.values()) {
      if (now - m.updatedAt > STALE_THRESHOLD_NS) {
        createAlert(
          #Warning,
          #Stale,
          ?m.canisterId,
          "Stale metrics: canister has not reported in >1 h — may be frozen or unresponsive"
        );
      };
    };
  };

  ignore Timer.recurringTimer<system>(#nanoseconds STALE_CHECK_NS, checkStaleMetrics);

  // ─── Sibling canister IDs (M-5) ─────────────────────────────────────────────

  /// Re-read sibling IDs from icp-cli's PUBLIC_CANISTER_ID:<name> variables;
  /// see Canisters.envId. Runs on install and on every upgrade.
  func syncCanisterIds<system>() {
    propCanisterId := Canisters.envId<system>("property", propCanisterId);
    jobCanisterId := Canisters.envId<system>("job", jobCanisterId);
    quoteCanisterId := Canisters.envId<system>("quote", quoteCanisterId);
    paymentCanisterId := Canisters.envId<system>("payment", paymentCanisterId);
  };
  syncCanisterIds<system>();
}
