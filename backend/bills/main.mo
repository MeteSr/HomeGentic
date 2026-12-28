/**
 * HomeGentic Bills Canister
 *
 * Stores utility bill records per property, enabling anomaly detection and
 * property-aware expense intelligence (Epic #49).
 *
 * Tier-based upload limits (enforced server-side via payment canister):
 *   Free          — blocked (bills need a subscription)
 *   Pro           — unlimited
 *   ContractorFree / ContractorPro — unlimited
 *
 * When payCanisterId is set (post-deploy wiring), the tier is resolved live
 * via getTierForPrincipal(). Without it there is no tier source and every
 * caller is treated as #Free (fail closed).
 *
 * Anomaly detection:
 *   - Rolling 3-month average per (propertyId, billType, homeowner)
 *   - Bills > 20% above baseline are flagged with a natural-language reason
 *
 * Recurring expenses:
 *   - Fixed housing costs (mortgage, property tax, HOA, insurance) entered once
 *     with a frequency and start/end date instead of per-statement uploads
 *
 * Access control: callers may only read/write their own bills.
 */

import Int "mo:core/Int";
import Array "mo:core/Array";
import Char "mo:core/Char";
import Float "mo:core/Float";
import List "mo:core/List";
import Map "mo:core/Map";
import Iter "mo:core/Iter";
import Nat "mo:core/Nat";
import Principal "mo:core/Principal";
import Result "mo:core/Result";
import Text "mo:core/Text";
import Time "mo:core/Time";
import Index "../shared/Index";
import Admin "../shared/Admin";
import Canisters "../shared/Canisters";
import Inspect "../shared/Inspect";
import RateLimit "../shared/RateLimit";
import Errors "../shared/Errors";
import ApiDoc "ApiDoc";
import Runtime "mo:core/Runtime";
import Oql "../shared/Oql";
import BillsOql "BillsOql";

actor Bills {

  // ─── Types ──────────────────────────────────────────────────────────────────

  public type BillType = {
    #Electric;
    #Gas;
    #Water;
    #Internet;
    #Telecom;
    #Other
  };

  /// Kept separate from BillType on purpose: BillRecord lives in a Map (mutable,
  /// hence invariant), so widening BillType would need an explicit migration.
  public type ExpenseCategory = {
    #Mortgage;
    #PropertyTax;
    #HOA;
    #HomeInsurance;
    #Other
  };

  public type ExpenseFrequency = {
    #Monthly;
    #Quarterly;
    #SemiAnnual;
    #Annual
  };

  /// A fixed, scheduled housing cost (mortgage, tax, HOA, insurance) entered
  /// once instead of uploading every statement.
  public type RecurringExpense = {
    id : Text;
    propertyId : Text;
    homeowner : Principal;
    category : ExpenseCategory;
    provider : Text; // lender, county, HOA, insurer
    amountCents : Nat; // per occurrence, not per month
    frequency : ExpenseFrequency;
    startDate : Text; // YYYY-MM-DD
    endDate : ?Text; // YYYY-MM-DD; null = ongoing
    createdAt : Time.Time;
    updatedAt : Time.Time
  };

  public type RecurringExpenseFields = {
    category : ExpenseCategory;
    provider : Text;
    amountCents : Nat;
    frequency : ExpenseFrequency;
    startDate : Text;
    endDate : ?Text
  };

  public type SubscriptionTier = {
    #Free;
    #Pro;
    #ContractorFree;
    #ContractorPro
  };

  public type BillRecord = {
    id : Text;
    propertyId : Text;
    homeowner : Principal;
    billType : BillType;
    provider : Text; // e.g. "FPL", "TECO"
    periodStart : Text; // YYYY-MM-DD
    periodEnd : Text; // YYYY-MM-DD
    amountCents : Nat; // bill total in cents
    usageAmount : ?Float; // kWh / gallons / therms / Mbps
    usageUnit : ?Text; // "kWh" | "gallons" | "therms" | "Mbps"
    uploadedAt : Time.Time;
    anomalyFlag : Bool; // true if > 20% above 3-month baseline
    anomalyReason : ?Text // natural-language explanation
  };

  public type AddBillArgs = {
    propertyId : Text;
    billType : BillType;
    provider : Text;
    periodStart : Text;
    periodEnd : Text;
    amountCents : Nat;
    usageAmount : ?Float;
    usageUnit : ?Text
  };

  public type Error = Errors.Common or {
    #TierLimitReached : Text
  };

  public type UsagePeriod = {
    periodStart : Text;
    usageAmount : Float;
    usageUnit : Text
  };

  public type Metrics = {
    totalBills : Nat;
    isPaused : Bool
  };

  // ─── Stable State ────────────────────────────────────────────────────────────

  private var billCounter : Nat;
  private var isPaused : Bool;
  private var pauseExpiryNs : ?Int;
  private var adminListEntries : [Principal];
  private var adminInitialized : Bool;
  /// H-20: Bootstrap nonce — must be set via setBootstrapNonce() before the
  /// first addAdmin() call. Consumed on first successful use.
  private var bootstrapNonce : ?Text;
  /// Payment canister ID — set post-deploy via setPaymentCanisterId().
  private var payCanisterId : Text;

  private let bills : Map.Map<Text, BillRecord>;

  private var recurringCounter : Nat;
  private let recurringExpenses : Map.Map<Text, RecurringExpense>;

  // Secondary indexes (transient, rebuilt on every upgrade). Writes go through
  // Index.put / Index.delete with the matching index list.
  private transient let billsByProperty = Index.empty();
  private transient let billsByHomeowner = Index.empty();
  private transient let billIndexes : [Index.Keyed<BillRecord>] = Index.indexed(bills, [
    (billsByProperty, func(b : BillRecord) : ?Text { ?b.propertyId }),
    (billsByHomeowner, func(b : BillRecord) : ?Text { ?b.homeowner.toText() }),
  ]);
  private transient let expensesByProperty = Index.empty();
  /// CD-6: deleteMyData looks up the caller's expenses instead of scanning.
  private transient let expensesByHomeowner = Index.empty();
  private transient let expenseIndexes : [Index.Keyed<RecurringExpense>] = Index.indexed(recurringExpenses, [
    (expensesByProperty, func(e : RecurringExpense) : ?Text { ?e.propertyId }),
    (expensesByHomeowner, func(e : RecurringExpense) : ?Text { ?e.homeowner.toText() }),
  ]);
  private transient let MAX_RECURRING_PER_PROPERTY : Nat = 50;
  /// Most properties one getBillsForProperties call reads (property answers up to 100).
  private transient let MAX_PROPERTY_BATCH : Nat = 100;

  /// Property canister ID — set post-deploy via setPropertyCanisterId(). While
  /// unset, every record is visible only to the principal who created it.
  private var propCanisterId : Text;

  // ─── Rate Limit (cycle-drain protection) ────────────────────────────────────
  // Same per-caller limit as the other user-facing canisters. Counts every
  // call that passes requireActive (all writes and deleteMyData).

  private let updateCallLimits : RateLimit.Limits;
  /// Admin-adjustable rate limit — default 30/min. Changing this default only
  /// affects a fresh install; a deployed canister keeps its stored value.
  private var maxUpdatesPerMin : Nat;

  /// Per-caller limit on the access-checked reads that are update calls (each
  /// one calls `property`), counted apart from writes. These reads are
  /// reachable through the ChatGPT/Claude connector (docs/AI_CONNECTORS.md).
  /// Admin-adjustable; 0 disables it. Changing this default only affects a
  /// fresh install.
  private let readCallLimits : RateLimit.Limits;
  private var maxReadsPerMin : Nat;

  private func tryConsumeReadSlot(caller : Principal) : Bool {
    if isAdmin(caller) { return true };
    RateLimit.tryConsume(readCallLimits, caller.toText(), Time.now(), maxReadsPerMin)
  };

  // ── Ingress inspection ────────────────────────────────────────────────────
  /// Reject anonymous callers and zero-byte payloads before execution.
  /// Empty payload cannot be valid Candid for any method that takes a struct
  /// argument — these are probe / garbage calls that waste cycles.
  system func inspect({
    caller : Principal;
    arg : Blob;
    msg : {
      #addAdmin : Any;
      #addBill : Any;
      #addRecurringExpense : Any;
      #deleteBill : Any;
      #deleteMyData : Any;
      #deleteRecurringExpense : Any;
      #execute : Any;
      #getApiDoc : Any;
      #getBillsForProperties : Any;
      #getBillsForProperty : Any;
      #getRecurringExpensesForProperty : Any;
      #getRecurringExpensesForProperties : Any;
      #getUsageTrend : Any;
      #metrics : Any;
      #pause : Any;
      #propertyTransferred : Any;
      #removeAdmin : Any;
      #schema : Any;
      #setBootstrapNonce : Any;
      #setPaymentCanisterId : Any;
      #setPropertyCanisterId : Any;
      #setReadRateLimit : Any;
      #setUpdateRateLimit : Any;
      #unpause : Any;
      #updateRecurringExpense : Any
    }
  }) : Bool {
    // CD-19 (cycle-drain audit 2026-12-16; every plain query since 2026-12-17):
    // clients call these as queries, which cost us nothing. Sent as an update,
    // one would run on every replica at our expense, so it is refused here.
    switch msg {
      case #schema(_) or #metrics(_) or #getApiDoc(_) { return false }
      case _ {}
    };
    // A caller that has used its per-minute update allowance is refused before
    // the ingress fee is charged. The methods would refuse it anyway.
    if overUpdateLimit(caller) { return false };
    // CD-26: 64 KiB for methods that take free text, records or lists, 8 KiB
    // for the rest (scripts/ci/inspect-gate.mjs sorts them by parameter type).
    let max = switch msg {
      case #addBill(_) or #addRecurringExpense(_) or #updateRecurringExpense(_) { Inspect.MAX_ARG_BYTES }
      case _ { Inspect.MAX_SMALL_ARG_BYTES }
    };
    Inspect.accept(caller, arg, max)
  };
  // ─── Private Helpers ─────────────────────────────────────────────────────────

  private func isAdmin(caller : Principal) : Bool {
    Admin.contains(adminListEntries, caller)
  };

  private func requireActive(caller : Principal) : Result.Result<(), Error> {
    if caller.isAnonymous() { return #err(#NotAuthorized) };
    if Admin.pausedNow(isPaused, pauseExpiryNs, Time.now()) { return #err(#Paused) };
    if not tryConsumeUpdateSlot(caller) { return #err(#RateLimited) };
    #ok(())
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

  private func nextBillId() : Text {
    billCounter += 1;
    "BILL_" # billCounter.toText()
  };

  /// Monthly upload limit for a tier. 0 = unlimited. 999 = blocked sentinel.
  private func monthlyUploadLimit(tier : SubscriptionTier) : Nat {
    switch tier {
      case #Free { 999 } // blocked — unsubscribed (checked separately)
      case #Pro { 0 }
      case #ContractorFree { 0 } // unlimited for free contractor tier
      case #ContractorPro { 0 }
    }
  };

  /// Count bills uploaded by this principal in the same calendar month as `nowNs`.
  /// Month boundary is approximate: 1 month ≈ 30.44 days in nanoseconds.
  private transient let ONE_MONTH_NS : Int = 2_629_800_000_000_000; // ~30.44 days

  private func countUploadsThisMonth(caller : Principal, nowNs : Int) : Nat {
    var count : Nat = 0;
    for b in Index.records(billsByHomeowner, caller.toText(), bills) {
      if nowNs - b.uploadedAt <= ONE_MONTH_NS {
        count += 1
      }
    };
    count
  };

  /// Compute 3-month rolling average amountCents for a (propertyId, billType, homeowner).
  /// Uses uploadedAt timestamps — bills uploaded within the last 3 months relative to
  /// `refNs` are included. Returns null if fewer than 2 prior bills exist.
  private func rollingAverage(
    propertyId : Text,
    billType : BillType,
    homeowner : Principal,
    excludeId : Text,
    refNs : Int,
  ) : ?Float {
    var sum : Float = 0.0;
    var count : Nat = 0;
    let threeMonthsNs : Int = 3 * ONE_MONTH_NS;

    for b in Index.records(billsByProperty, propertyId, bills) {
      if (b.id != excludeId
        and Principal.equal(b.homeowner, homeowner)
        and billTypeEq(b.billType, billType)
        and b.uploadedAt < refNs
        and refNs - b.uploadedAt <= threeMonthsNs)
      {
        sum += Int.toFloat(b.amountCents);
        count += 1
      }
    };
    if count < 2 { null }
    else { ?(sum / Int.toFloat(count)) }
  };

  private func billTypeEq(a : BillType, b : BillType) : Bool {
    switch (a, b) {
      case (#Electric, #Electric) { true }
      case (#Gas, #Gas) { true }
      case (#Water, #Water) { true }
      case (#Internet, #Internet) { true }
      case (#Telecom, #Telecom) { true }
      case (#Other, #Other) { true }
      case _ { false }
    }
  };

  /// Resolve the caller's subscription tier — live from the payment canister
  /// when wired, else from the local grant map (dev fallback).
  /// #Unavailable when the payment canister didn't answer (M-4).
  private func resolveTier(caller : Principal) : async* Result.Result<SubscriptionTier, Error> {
    if payCanisterId != "" {
      await* Canisters.tierOf(payCanisterId, caller)
    } else {
      #ok(#Free) // payment canister not wired: no tier source, fail closed
    }
  };

  // ─── Property access ─────────────────────────────────────────────────────────

  type AccessRole = { #Owner; #CoOwner; #Manager; #Viewer; #NoAccess };

  /// The caller's role on a property, from the property canister. null means the
  /// canister isn't wired — records are then visible only to their author, as
  /// before sharing existed. A property the canister doesn't know is #NotFound.
  /// #Unavailable when the property canister didn't answer (M-4): never null,
  /// which would read as "not wired" and let the author write.
  private func accessRole(propertyId : Text, caller : Principal) : async* Result.Result<?AccessRole, Error> {
    if propCanisterId == "" { return #ok(null) };
    let propActor = actor (propCanisterId) : actor {
      getAccessRole : shared query (Text, Principal) -> async ?AccessRole
    };
    let role = try { await propActor.getAccessRole(propertyId, caller) }
      catch _ { return #err(#Unavailable(Canisters.unavailable("property"))) };
    // With property wired, null means no such property: refuse, rather than
    // letting anyone file bills against an id nobody registered (idor sweep).
    if role == null { return #err(#NotFound) };
    #ok(role)
  };

  private func canWrite(role : ?AccessRole) : Bool {
    switch role { case null or ?#Owner or ?#CoOwner or ?#Manager { true } case _ { false } }
  };

  /// Owner and co-owners control every record on the property, and alone see
  /// or write the mortgage.
  private func hasFullControl(role : ?AccessRole) : Bool {
    switch role { case ?#Owner or ?#CoOwner { true } case _ { false } }
  };

  private func seesProperty(role : ?AccessRole) : Bool {
    switch role { case ?#Owner or ?#CoOwner or ?#Manager or ?#Viewer { true } case _ { false } }
  };

  private func mortgageAllowed(role : ?AccessRole) : Bool {
    role == null or hasFullControl(role)
  };

  private func isMortgage(c : ExpenseCategory) : Bool {
    switch c { case #Mortgage { true } case _ { false } }
  };

  private func isIsoDate(t : Text) : Bool {
    let cs = t.toArray();
    if cs.size() != 10 { return false };
    for i in cs.keys() {
      let ok = if i == 4 or i == 7 { cs[i] == '-' } else { cs[i].isDigit() };
      if not ok { return false }
    };
    true
  };

  private func validateRecurringFields(f : RecurringExpenseFields) : ?Text {
    if Text.size(f.provider) == 0 { return ?"provider cannot be empty" };
    if Text.size(f.provider) > 200 { return ?"provider exceeds 200 characters" };
    if f.amountCents == 0 { return ?"amountCents must be greater than 0" };
    if not isIsoDate(f.startDate) { return ?"startDate must be YYYY-MM-DD" };
    switch f.endDate {
      case null {}
      case ?e {
        if not isIsoDate(e) { return ?"endDate must be YYYY-MM-DD" };
        if Text.compare(e, f.startDate) == #less { return ?"endDate cannot be before startDate" }
      }
    };
    null
  };

  // ─── Core: Bill Operations ────────────────────────────────────────────────────

  /// Add a bill record for a property.
  ///
  /// Tier check (server-side, non-bypassable):
  ///   Free tier callers may upload at most 1 bill per calendar month.
  ///   Exceeding the limit returns #TierLimitReached with an upgrade prompt.
  ///
  /// Anomaly detection runs after the tier check against the 3-month rolling
  /// average for (propertyId, billType) and sets anomalyFlag if > 20%.
  public shared (msg) func addBill(args : AddBillArgs) : async Result.Result<BillRecord, Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };

    if Text.size(args.propertyId) == 0 { return #err(#InvalidInput("propertyId cannot be empty")) };
    if Text.size(args.propertyId) > 200 { return #err(#InvalidInput("propertyId exceeds 200 characters")) };
    if Text.size(args.provider) == 0 { return #err(#InvalidInput("provider cannot be empty")) };
    if Text.size(args.provider) > 200 { return #err(#InvalidInput("provider exceeds 200 characters")) };
    if Text.size(args.periodStart) == 0 { return #err(#InvalidInput("periodStart cannot be empty")) };
    if Text.size(args.periodEnd) == 0 { return #err(#InvalidInput("periodEnd cannot be empty")) };

    let role = switch (await* accessRole(args.propertyId, msg.caller)) { case #err(e) { return #err(e) } case #ok(r) { r } };

    if not canWrite(role) { return #err(#NotAuthorized) };

    // ── Tier enforcement ──────────────────────────────────────────────────────
    let callerTier = switch (await* resolveTier(msg.caller)) { case #err(e) { return #err(e) } case #ok(t) { t } };

    if callerTier == #Free {
      return #err(#TierLimitReached(
        "Bill uploads require an active subscription. Subscribe to Pro ($59/year) to get started."
      ))
    };

    let limit = monthlyUploadLimit(callerTier);
    let now = Time.now();

    if limit > 0 and countUploadsThisMonth(msg.caller, now) >= limit {
      return #err(#TierLimitReached(
        "Monthly upload limit reached. Upgrade to Pro ($59/year) for unlimited bill uploads."
      ))
    };

    // ── Anomaly detection ─────────────────────────────────────────────────────
    let id = nextBillId();

    let (anomalyFlag, anomalyReason) = switch (rollingAverage(
      args.propertyId,
      args.billType,
      msg.caller,
      id,
      now
    )) {
      case null { (false, null) }
      case ?avg {
        let amount = Int.toFloat(args.amountCents);
        if avg > 0.0 and amount > avg * 1.2 {
          let pct = Float.nearest((amount / avg - 1.0) * 100.0).toText();
          (true, ?("Bill is " # pct # "% above your 3-month average for " # args.provider))
        } else {
          (false, null)
        }
      }
    };

    let record : BillRecord = {
      id;
      propertyId = args.propertyId;
      homeowner = msg.caller;
      billType = args.billType;
      provider = args.provider;
      periodStart = args.periodStart;
      periodEnd = args.periodEnd;
      amountCents = args.amountCents;
      usageAmount = args.usageAmount;
      usageUnit = args.usageUnit;
      uploadedAt = now;
      anomalyFlag;
      anomalyReason
    };

    Index.put(bills, billIndexes, id, record);
    #ok(record)
  };

  /// Return a property's bills: all of them for anyone with a role on the
  /// property (owner, co-owner, manager, viewer), otherwise only the caller's own.
  public shared (msg) func getBillsForProperty(propertyId : Text) : async Result.Result<[BillRecord], Error> {
    if not tryConsumeReadSlot(msg.caller) { return #err(#RateLimited) };
    let role = switch (await* accessRole(propertyId, msg.caller)) { case #err(e) { return #err(e) } case #ok(r) { r } };
    let shared_ = seesProperty(role);
    let result = Index.records(billsByProperty, propertyId, bills).toArray().filter(
      func(b) {
        shared_ or Principal.equal(b.homeowner, msg.caller)
      }
    );
    #ok(result)
  };

  /// Bills for several properties in one call (the dashboard's activity feed),
  /// with the same rule as getBillsForProperty per property. A composite query,
  /// so the roles come from one property call instead of one update per property.
  public composite query (msg) func getBillsForProperties(propertyIds : [Text]) : async [BillRecord] {
    if msg.caller.isAnonymous() { return [] };
    let ids = propertyIds.sliceToArray(0, Nat.min(propertyIds.size(), MAX_PROPERTY_BATCH));
    let roles : [?AccessRole] =
      if propCanisterId == "" { [] } else { await Canisters.property(propCanisterId).getAccessRoles(ids, msg.caller) };
    let out = List.empty<BillRecord>();
    for i in ids.keys() {
      let shared_ = i < roles.size() and seesProperty(roles[i]);
      for b in Index.records(billsByProperty, ids[i], bills) {
        if shared_ or Principal.equal(b.homeowner, msg.caller) { out.add(b) }
      }
    };
    out.toArray()
  };

  /// Recurring expenses for several properties in one call, with the same
  /// rule as getRecurringExpensesForProperty per property (mortgage only for
  /// owner and co-owners), oldest start first within each property. A
  /// composite query: one property call, no consensus round.
  public composite query (msg) func getRecurringExpensesForProperties(propertyIds : [Text]) : async [RecurringExpense] {
    if msg.caller.isAnonymous() { return [] };
    let ids = propertyIds.sliceToArray(0, Nat.min(propertyIds.size(), MAX_PROPERTY_BATCH));
    let roles : [?AccessRole] =
      if propCanisterId == "" { [] } else { await Canisters.property(propCanisterId).getAccessRoles(ids, msg.caller) };
    let out = List.empty<RecurringExpense>();
    for i in ids.keys() {
      let role = if i < roles.size() { roles[i] } else { null };
      let visible = Index.records(expensesByProperty, ids[i], recurringExpenses).toArray().filter(
        func(e) {
          Principal.equal(e.homeowner, msg.caller) or (seesProperty(role) and (not isMortgage(e.category) or hasFullControl(role)))
        }
      );
      for e in visible.sort(func(a, b) { Text.compare(a.startDate, b.startDate) }).values() { out.add(e) }
    };
    out.toArray()
  };

  // ─── OQL (schema + execute) for AI assistants ─────────────────────────────
  // ICP MCP's query convention (shared/Oql.mo, service-discoverability skill
  // Layer 4), and what the in-app assistant's query_home_records tool calls.
  // Read-only. Rows follow getBillsForProperties' rule: everything on homes
  // the caller has a role on (mortgage entries only for owner and co-owners),
  // otherwise only records the caller entered.

  /// The OQL catalogue: entities "bills" and "recurring_expenses".
  public query func schema() : async Text { Oql.schemaJson(BillsOql.ENTITIES) };

  private func firstChars(t : Text, n : Nat) : Text {
    var out = "";
    var i = 0;
    label scan for c in t.chars() { if i >= n { break scan }; out #= c.toText(); i += 1 };
    out
  };

  private func billTypeText(t : BillType) : Text {
    switch t {
      case #Electric { "Electric" } case #Gas { "Gas" } case #Water { "Water" }
      case #Internet { "Internet" } case #Telecom { "Telecom" } case #Other { "Other" }
    }
  };

  private func optTextCell(t : ?Text) : Oql.CellValue = switch t { case ?x { #text(x) } case null { #null_ } };

  /// A bill as a row of BillsOql.BILLS, in its field order.
  private func billRow(b : BillRecord) : Oql.Row {
    [
      #text(b.id),
      #text(b.propertyId),
      #text(billTypeText(b.billType)),
      #text(b.provider),
      #text(b.periodStart),
      #text(b.periodEnd),
      #text(firstChars(b.periodStart, 7)),
      switch Nat.fromText(firstChars(b.periodStart, 4)) { case ?y { #int(y) } case null { #null_ } },
      #int(b.amountCents),
      switch b.usageAmount { case ?u { #float(u) } case null { #null_ } },
      optTextCell(b.usageUnit),
      #bool(b.anomalyFlag),
      optTextCell(b.anomalyReason),
      #text(Oql.isoDate(b.uploadedAt)),
    ]
  };

  /// A recurring expense as a row of BillsOql.RECURRING, in its field order.
  private func expenseRow(e : RecurringExpense) : Oql.Row {
    let (freq, perYear) : (Text, Nat) = switch e.frequency {
      case #Monthly { ("Monthly", 12) } case #Quarterly { ("Quarterly", 4) }
      case #SemiAnnual { ("SemiAnnual", 2) } case #Annual { ("Annual", 1) }
    };
    [
      #text(e.id),
      #text(e.propertyId),
      #text(switch e.category {
        case #Mortgage { "Mortgage" } case #PropertyTax { "PropertyTax" } case #HOA { "HOA" }
        case #HomeInsurance { "HomeInsurance" } case #Other { "Other" }
      }),
      #text(e.provider),
      #int(e.amountCents),
      #text(freq),
      #int(e.amountCents * perYear),
      #text(e.startDate),
      optTextCell(e.endDate),
    ]
  };

  /// Runs one OQL query (a JSON object, see `schema()`) over the bills or
  /// recurring expenses of the caller's homes. Homes come from a propertyId
  /// eq/in condition when the query has one, otherwise from the records the
  /// caller entered; at most 20. A malformed query traps with a message
  /// starting "OQL:", as the convention expects.
  public composite query (msg) func execute(oql : Text) : async Oql.Result {
    let empty : Oql.Result = { hasMore = false; rows = [] };
    if msg.caller.isAnonymous() { return empty };
    let q = switch Oql.parse(oql, BillsOql.ENTITIES) {
      case #ok(q) { q }
      case #err(m) { Runtime.trap("OQL: " # m) }
    };
    let isBills = Oql.start(q) == BillsOql.BILLS.name;
    let named = Oql.textHints(q, "propertyId");
    let homes = List.empty<Text>();
    func addHome(id : Text) { if homes.find(func h = h == id) == null { homes.add(id) } };
    if named.size() > 0 {
      for id in named.values() { addHome(id) }
    } else if isBills {
      for b in Index.records(billsByHomeowner, msg.caller.toText(), bills) { addHome(b.propertyId) }
    } else {
      for e in Index.records(expensesByHomeowner, msg.caller.toText(), recurringExpenses) { addHome(e.propertyId) }
    };
    if homes.size() > BillsOql.MAX_HOMES {
      Runtime.trap("OQL: at most " # BillsOql.MAX_HOMES.toText() # " homes per query; this covers " # homes.size().toText() # ", so pin fewer with a propertyId condition")
    };
    let ids = homes.toArray();
    // Same rule as getBillsForProperties: unwired, records are their author's only.
    let roles : [?AccessRole] =
      if propCanisterId == "" or ids.size() == 0 { [] } else {
        try { await Canisters.property(propCanisterId).getAccessRoles(ids, msg.caller) }
        catch _ { Runtime.trap("OQL: the property canister didn't answer, so access can't be checked; try again later") }
      };
    let rows = List.empty<Oql.Row>();
    for i in ids.keys() {
      let role : ?AccessRole = if i < roles.size() { roles[i] } else { null };
      if isBills {
        for b in Index.records(billsByProperty, ids[i], bills) {
          if seesProperty(role) or Principal.equal(b.homeowner, msg.caller) { rows.add(billRow(b)) }
        }
      } else {
        for e in Index.records(expensesByProperty, ids[i], recurringExpenses) {
          if (Principal.equal(e.homeowner, msg.caller)
            or (seesProperty(role) and (not isMortgage(e.category) or hasFullControl(role)))) {
            rows.add(expenseRow(e))
          }
        }
      }
    };
    Oql.run(q, rows.values())
  };

  /// Return usage-tracked periods for (propertyId, billType) sorted chronologically,
  /// limited to the last `months` months. Only bills with a usageAmount are included.
  public shared (msg) func getUsageTrend(
    propertyId : Text,
    billType : BillType,
    months : Nat,
  ) : async Result.Result<[UsagePeriod], Error> {
    if not tryConsumeReadSlot(msg.caller) { return #err(#RateLimited) };
    let role = switch (await* accessRole(propertyId, msg.caller)) { case #err(e) { return #err(e) } case #ok(r) { r } };
    let shared_ = seesProperty(role);
    let cutoffNs : Int = Time.now() - (months * 30 * 24 * 3_600_000_000_000 : Nat);
    let periodsBuf = List.empty<UsagePeriod>();

    for b in Index.records(billsByProperty, propertyId, bills) {
      if ((shared_ or Principal.equal(b.homeowner, msg.caller))
        and billTypeEq(b.billType, billType)
        and b.uploadedAt >= cutoffNs)
      {
        switch b.usageAmount {
          case null {}
          case ?amount {
            switch b.usageUnit {
              case null {}
              case ?unit {
                periodsBuf.add({
                  periodStart = b.periodStart;
                  usageAmount = amount;
                  usageUnit = unit
                })
              }
            }
          }
        }
      }
    };

    // Sort chronologically by periodStart (lexicographic on YYYY-MM-DD is correct)
    let sorted = periodsBuf.toArray().sort(func(a, b) {
      Text.compare(a.periodStart, b.periodStart)
    });
    #ok(sorted)
  };

  /// Delete a bill. Allowed for its author, the property's owner or co-owners, or an admin.
  public shared (msg) func deleteBill(id : Text) : async Result.Result<(), Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let propertyId = switch bills.get(id) {
      case null { return #err(#NotFound) }
      case ?b {
        if Principal.equal(b.homeowner, msg.caller) or isAdmin(msg.caller) {
          Index.delete(bills, billIndexes, id);
          return #ok(())
        };
        b.propertyId
      }
    };
    let role = switch (await* accessRole(propertyId, msg.caller)) { case #err(e) { return #err(e) } case #ok(r) { r } };
    if not hasFullControl(role) { return #err(#NotAuthorized) };
    // Re-check after the await: the bill may have been removed meanwhile.
    if bills.get(id) == null { return #err(#NotFound) };
    Index.delete(bills, billIndexes, id);
    #ok(())
  };

  // ─── Core: Recurring Expenses ─────────────────────────────────────────────────

  /// Add a fixed recurring housing cost. Same subscription gate as addBill,
  /// but no monthly upload quota — one entry covers every future occurrence.
  public shared (msg) func addRecurringExpense(
    propertyId : Text,
    fields : RecurringExpenseFields,
  ) : async Result.Result<RecurringExpense, Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if Text.size(propertyId) == 0 { return #err(#InvalidInput("propertyId cannot be empty")) };
    if Text.size(propertyId) > 200 { return #err(#InvalidInput("propertyId exceeds 200 characters")) };
    switch validateRecurringFields(fields) { case ?m { return #err(#InvalidInput(m)) } case null {} };

    let role = switch (await* accessRole(propertyId, msg.caller)) { case #err(e) { return #err(e) } case #ok(r) { r } };
    if not canWrite(role) { return #err(#NotAuthorized) };
    if isMortgage(fields.category) and not mortgageAllowed(role) { return #err(#NotAuthorized) };

    let callerTier = switch (await* resolveTier(msg.caller)) { case #err(e) { return #err(e) } case #ok(t) { t } };

    if callerTier == #Free {
      return #err(#TierLimitReached(
        "Bill tracking requires an active subscription. Subscribe to Pro ($59/year) to get started."
      ))
    };

    let existing = Index.count(expensesByProperty, propertyId);
    if existing >= MAX_RECURRING_PER_PROPERTY {
      return #err(#InvalidInput("Recurring expense limit reached for this property"))
    };

    recurringCounter += 1;
    let now = Time.now();
    let expense : RecurringExpense = {
      id = "REC_" # recurringCounter.toText();
      propertyId;
      homeowner = msg.caller;
      category = fields.category;
      provider = fields.provider;
      amountCents = fields.amountCents;
      frequency = fields.frequency;
      startDate = fields.startDate;
      endDate = fields.endDate;
      createdAt = now;
      updatedAt = now
    };
    Index.put(recurringExpenses, expenseIndexes, expense.id, expense);
    #ok(expense)
  };

  /// Return a property's recurring expenses, oldest start first. Anyone with a
  /// role on the property sees them all except the mortgage, which only the
  /// owner and co-owners see; others see only entries they created.
  public shared (msg) func getRecurringExpensesForProperty(propertyId : Text) : async Result.Result<[RecurringExpense], Error> {
    if not tryConsumeReadSlot(msg.caller) { return #err(#RateLimited) };
    let role = switch (await* accessRole(propertyId, msg.caller)) { case #err(e) { return #err(e) } case #ok(r) { r } };
    let visible = Index.records(expensesByProperty, propertyId, recurringExpenses).toArray().filter(
      func(e) {
        (
          Principal.equal(e.homeowner, msg.caller)
          or (seesProperty(role) and (not isMortgage(e.category) or hasFullControl(role)))
        )
      }
    );
    #ok(visible.sort(func(a, b) { Text.compare(a.startDate, b.startDate) }))
  };

  /// Replace the editable fields of a recurring expense (e.g. a refinance or
  /// an insurance renewal). Allowed for its author or the property's owner or
  /// co-owners; only they may set or change a mortgage entry.
  public shared (msg) func updateRecurringExpense(
    id : Text,
    fields : RecurringExpenseFields,
  ) : async Result.Result<RecurringExpense, Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    switch validateRecurringFields(fields) { case ?m { return #err(#InvalidInput(m)) } case null {} };
    let propertyId = switch recurringExpenses.get(id) {
      case null { return #err(#NotFound) }
      case ?e { e.propertyId }
    };
    let role = switch (await* accessRole(propertyId, msg.caller)) { case #err(e) { return #err(e) } case #ok(r) { r } };
    // Re-read after the await so a concurrent edit or delete isn't clobbered.
    switch recurringExpenses.get(id) {
      case null { #err(#NotFound) }
      case ?e {
        if not Principal.equal(e.homeowner, msg.caller) and not hasFullControl(role) { return #err(#NotAuthorized) };
        if (isMortgage(e.category) or isMortgage(fields.category)) and not mortgageAllowed(role) {
          return #err(#NotAuthorized)
        };
        let updated : RecurringExpense = {
          e with
          category = fields.category;
          provider = fields.provider;
          amountCents = fields.amountCents;
          frequency = fields.frequency;
          startDate = fields.startDate;
          endDate = fields.endDate;
          updatedAt = Time.now()
        };
        Index.put(recurringExpenses, expenseIndexes, id, updated);
        #ok(updated)
      }
    }
  };

  /// Delete a recurring expense. Allowed for its author, the property's owner
  /// or co-owners, or an admin.
  public shared (msg) func deleteRecurringExpense(id : Text) : async Result.Result<(), Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let propertyId = switch recurringExpenses.get(id) {
      case null { return #err(#NotFound) }
      case ?e {
        if Principal.equal(e.homeowner, msg.caller) or isAdmin(msg.caller) {
          Index.delete(recurringExpenses, expenseIndexes, id);
          return #ok(())
        };
        e.propertyId
      }
    };
    let role = switch (await* accessRole(propertyId, msg.caller)) { case #err(e) { return #err(e) } case #ok(r) { r } };
    if not hasFullControl(role) { return #err(#NotAuthorized) };
    if recurringExpenses.get(id) == null { return #err(#NotFound) };
    Index.delete(recurringExpenses, expenseIndexes, id);
    #ok(())
  };

  /// SA-3 (security audit 2026-12-23): the property canister reports that the
  /// home was sold at `at`. The recurring costs entered before then (mortgage,
  /// insurance, property tax and other contracts) are the seller's own and are
  /// removed; HOA dues and utility bills describe the home and stay. An heir
  /// inherits them all, so a succession isn't reported. Returns how many were
  /// removed. The property canister and admins only.
  public shared (msg) func propertyTransferred(propertyId : Text, at : Int) : async Result.Result<Nat, Error> {
    if msg.caller.toText() != propCanisterId and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let sellers = Index.records(expensesByProperty, propertyId, recurringExpenses)
      .filter(func(e : RecurringExpense) : Bool { e.createdAt <= at and isSellersOwn(e.category) })
      .map(func(e : RecurringExpense) : Text { e.id })
      .toArray();
    for id in sellers.values() { Index.delete(recurringExpenses, expenseIndexes, id) };
    #ok(sellers.size())
  };

  /// Whether a recurring cost belongs to the household rather than the home.
  private func isSellersOwn(category : ExpenseCategory) : Bool {
    switch category {
      case #Mortgage or #HomeInsurance or #PropertyTax or #Other { true }
      case #HOA { false }
    }
  };

  // ─── Account deletion ─────────────────────────────────────────────────────────

  /// Account deletion: removes everything this canister holds for the caller.
  /// Deletes every bill and recurring expense whose `homeowner` (the principal
  /// who entered it) is the caller. Returns how many records were removed.
  public shared (msg) func deleteMyData() : async Result.Result<Nat, Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if msg.caller.isAnonymous() { return #err(#NotAuthorized) };

    let billIds = Index.ids(billsByHomeowner, msg.caller.toText()).toArray();
    for id in billIds.values() { Index.delete(bills, billIndexes, id) };

    let expenseIds = Index.ids(expensesByHomeowner, msg.caller.toText()).toArray();
    for id in expenseIds.values() { Index.delete(recurringExpenses, expenseIndexes, id) };

    #ok(billIds.size() + expenseIds.size())
  };

  // ─── Admin ────────────────────────────────────────────────────────────────────

  public shared (msg) func setPropertyCanisterId(id : Text) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    propCanisterId := id;
    #ok(())
  };

  public shared (msg) func setPaymentCanisterId(id : Text) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    payCanisterId := id;
    #ok(())
  };

  /// H-20: Set the one-time bootstrap nonce before calling addAdmin() the first time.
  /// Ignored once adminInitialized = true, and can only be set once.
  /// Set the update-call rate limit (admin only). Pass 0 to disable enforcement.
  public shared (msg) func setUpdateRateLimit(n : Nat) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    maxUpdatesPerMin := n;
    #ok(())
  };

  /// Set the per-minute limit on access-checked update reads (admin only). Pass 0 to disable it.
  public shared (msg) func setReadRateLimit(n : Nat) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    maxReadsPerMin := n;
    #ok(())
  };

  public shared (msg) func setBootstrapNonce(nonce : Text) : async () {
    if Admin.canSetNonce(msg.caller, adminInitialized, bootstrapNonce) { bootstrapNonce := ?nonce }
  };

  public shared (msg) func addAdmin(newAdmin : Principal, nonce : Text) : async Result.Result<(), Error> {
    switch Admin.authorizeAdd(adminInitialized, isAdmin(msg.caller), bootstrapNonce, nonce) {
      case #denied { return #err(#NotAuthorized) }
      case #bootstrap { bootstrapNonce := null } // the nonce is single use
      case #admin {}
    };
    adminListEntries := Admin.add(adminListEntries, newAdmin);
    adminInitialized := true;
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

  public query func metrics() : async Metrics {
    { totalBills = bills.size(); isPaused }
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
    propCanisterId := Canisters.envId<system>("property", propCanisterId)
  };
  syncCanisterIds<system>()
}
