/**
 * HomeGentic Maintenance Prediction Canister
 *
 * Deterministic prediction engine for home system health and maintenance scheduling.
 *
 * - `predictMaintenance` is a stateless query — no cycles, instant response.
 * - Schedule entries are stored on-chain so homeowners track planned work.
 * - Embedded cost tables use 2024 national averages (Angi / HomeAdvisor data).
 */

import Array    "mo:core/Array";
import Map      "mo:core/Map";
import Int      "mo:core/Int";
import Iter     "mo:core/Iter";
import List     "mo:core/List";
import Nat      "mo:core/Nat";
import Principal "mo:core/Principal";
import Result   "mo:core/Result";
import Text     "mo:core/Text";
import Time     "mo:core/Time";
import Index     "../shared/Index";
import RateLimit "../shared/RateLimit";
import Admin "../shared/Admin";
import Canisters "../shared/Canisters";
import Inspect "../shared/Inspect";
import Errors "../shared/Errors";
import Runtime "mo:core/Runtime";
import Oql "../shared/Oql";
import MaintenanceOql "MaintenanceOql";
import ApiDoc "ApiDoc";

persistent actor Maintenance {

  // ─── Input Types ──────────────────────────────────────────────────────────────

  /// Minimal job summary the frontend passes in.
  public type JobInput = {
    serviceType:   Text;
    completedYear: Nat;
  };

  // ─── Output Types ─────────────────────────────────────────────────────────────

  public type UrgencyLevel = { #Critical; #Soon; #Watch; #Good };

  public type SystemPrediction = {
    systemName:             Text;
    lastServiceYear:        Nat;      // 0 = never serviced (using original install)
    percentLifeUsed:        Nat;      // 0–100+; can exceed 100 if overdue
    yearsRemaining:         Int;      // negative = overdue
    urgency:                UrgencyLevel;
    estimatedCostLowCents:  Nat;
    estimatedCostHighCents: Nat;
    recommendation:         Text;
    diyViable:              Bool;     // true if typical homeowner can DIY
  };

  public type AnnualTask = {
    task:          Text;
    frequency:     Text;   // "Monthly" | "Quarterly" | "Semi-annually" | "Annually"
    season:        ?Text;  // "Spring" | "Fall" | null = any time
    estimatedCost: Text;   // "$0 (DIY)" or "$X–$Y"
    diyViable:     Bool;
  };

  public type MaintenanceReport = {
    systemPredictions: [SystemPrediction];
    annualTasks:       [AnnualTask];
    totalBudgetLowCents:  Nat;    // sum of all Critical + Soon low estimates
    totalBudgetHighCents: Nat;
    generatedAt:       Time.Time;
  };

  /// A scheduled maintenance entry the homeowner commits to.
  public type ScheduleEntry = {
    id:                Text;
    propertyId:        Text;
    systemName:        Text;
    taskDescription:   Text;
    plannedYear:       Nat;
    plannedMonth:      ?Nat;
    estimatedCostCents: ?Nat;
    isCompleted:       Bool;
    createdBy:         Principal;
    createdAt:         Time.Time;
  };

  public type Error = Errors.Common;

  public type Metrics = {
    scheduleEntries: Nat;
    completedEntries: Nat;
    isPaused: Bool;
  };

  // ─── Embedded System Tables ───────────────────────────────────────────────────

  private type SystemSpec = {
    name:            Text;
    lifespanYears:   Nat;
    costLowCents:    Nat;
    costHighCents:   Nat;
    diyViable:       Bool;
  };

  private transient let SYSTEMS : [SystemSpec] = [
    { name = "HVAC";         lifespanYears = 18; costLowCents = 800_000;   costHighCents = 1_500_000; diyViable = false },
    { name = "Roofing";      lifespanYears = 25; costLowCents = 1_500_000; costHighCents = 3_500_000; diyViable = false },
    { name = "Water Heater"; lifespanYears = 12; costLowCents = 120_000;   costHighCents = 350_000;   diyViable = false },
    { name = "Windows";      lifespanYears = 22; costLowCents = 800_000;   costHighCents = 2_400_000; diyViable = false },
    { name = "Electrical";   lifespanYears = 35; costLowCents = 200_000;   costHighCents = 600_000;   diyViable = false },
    { name = "Plumbing";     lifespanYears = 50; costLowCents = 400_000;   costHighCents = 1_500_000; diyViable = false },
    { name = "Flooring";     lifespanYears = 25; costLowCents = 300_000;   costHighCents = 2_000_000; diyViable = true  },
    { name = "Insulation";   lifespanYears = 30; costLowCents = 150_000;   costHighCents = 500_000;   diyViable = true  },
  ];

  private transient let ANNUAL_TASKS : [AnnualTask] = [
    { task = "Replace HVAC air filter";          frequency = "Quarterly";     season = null;       estimatedCost = "$10–$30 (DIY)";     diyViable = true  },
    { task = "Clean gutters";                    frequency = "Semi-annually"; season = ?"Fall";    estimatedCost = "$100–$250";          diyViable = true  },
    { task = "Clean dryer vent";                 frequency = "Annually";      season = null;       estimatedCost = "$0–$150";            diyViable = true  },
    { task = "Flush water heater";               frequency = "Annually";      season = null;       estimatedCost = "$0 (DIY)";           diyViable = true  },
    { task = "Test smoke & CO detectors";        frequency = "Annually";      season = null;       estimatedCost = "$0 (DIY)";           diyViable = true  },
    { task = "Inspect roof for damage";          frequency = "Annually";      season = ?"Spring";  estimatedCost = "$0–$300";            diyViable = true  },
    { task = "Check weatherstripping & caulk";   frequency = "Annually";      season = ?"Fall";    estimatedCost = "$20–$80 (DIY)";     diyViable = true  },
    { task = "Service garage door springs/tracks"; frequency = "Annually";    season = null;       estimatedCost = "$0–$200";            diyViable = true  },
    { task = "HVAC professional tune-up";        frequency = "Annually";      season = ?"Spring";  estimatedCost = "$80–$150";           diyViable = false },
    { task = "Chimney inspection & cleaning";    frequency = "Annually";      season = ?"Fall";    estimatedCost = "$150–$350";          diyViable = false },
  ];

  // ─── Stable State ─────────────────────────────────────────────────────────────

  private var scheduleCounter : Nat;
  private var isPaused : Bool;
  private var pauseExpiryNs : ?Int;
  private var adminListEntries : [Principal];
  /// H-20: Bootstrap nonce — must be set via setBootstrapNonce() before the
  /// first addAdmin() call. Consumed on first successful use.
  private var bootstrapNonce : ?Text;
  /// Property canister ID — set post-deploy via setPropertyCanisterId().
  private var propCanisterId : Text;
  // ─── Stable State ────────────────────────────────────────────────────────────

  private let schedule : Map.Map<Text, ScheduleEntry>;

  // Secondary indexes over `schedule` (transient, rebuilt on every upgrade).
  // Writes go through Index.put / Index.delete so they stay in step.
  private transient let scheduleByProperty = Index.empty();
  /// CD-6: deleteMyData looks up the caller's entries instead of scanning.
  private transient let scheduleByCreator = Index.empty();
  private transient let scheduleIndexes : [Index.Keyed<ScheduleEntry>] = Index.indexed(schedule, [
    (scheduleByProperty, func(r : ScheduleEntry) : ?Text { ?r.propertyId }),
    (scheduleByCreator, func(r : ScheduleEntry) : ?Text { ?r.createdBy.toText() }),
  ]);

  // ─── Private Helpers ──────────────────────────────────────────────────────────

  // ─── Rate Limit (cycle-drain protection) ────────────────────────────────────

  private let updateCallLimits : Map.Map<Text, (Nat, Int)>;
  /// Admin-adjustable rate limit — default 30/min.
  private var maxUpdatesPerMin : Nat;

  /// Per-caller limit on the access-checked reads that are update calls (each
  /// one calls `property`), counted apart from writes. These reads are
  /// reachable through the ChatGPT/Claude connector (docs/AI_CONNECTORS.md).
  /// Admin-adjustable; 0 disables it. Changing this default only affects a
  /// fresh install.
  private let readCallLimits : RateLimit.Limits;
  private var maxReadsPerMin : Nat;

  private func tryConsumeReadSlot(caller: Principal) : Bool {
    if (isAdmin(caller)) return true;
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
      #createScheduleEntry : Any;
      #deleteMyData : Any;
      #execute : Any;
      #getApiDoc : Any;
      #getMetrics : Any;
      #getScheduleByProperty : Any;
      #getScheduleForProperties : Any;
      #markCompleted : Any;
      #pause : Any;
      #predictMaintenance : Any;
      #removeAdmin : Any;
      #schema : Any;
      #setBootstrapNonce : Any;
      #setPropertyCanisterId : Any;
      #setReadRateLimit : Any;
      #setUpdateRateLimit : Any;
      #unpause : Any;
    };
  }) : Bool {
    // CD-19 (cycle-drain audit 2026-12-16; every plain query since 2026-12-17):
    // clients call these as queries, which cost us nothing. Sent as an update,
    // one would run on every replica at our expense, so it is refused here.
    switch msg {
      case (#predictMaintenance _ or #schema _ or #getMetrics _ or #getApiDoc _) return false;
      case _ {};
    };
    // A caller that has used its per-minute update allowance is refused before
    // the ingress fee is charged. The methods would refuse it anyway.
    if (overUpdateLimit(caller)) return false;
    // CD-26: 64 KiB for methods that take free text, records or lists, 8 KiB
    // for the rest (scripts/ci/inspect-gate.mjs sorts them by parameter type).
    let max = switch msg {
      case (#createScheduleEntry _) Inspect.MAX_ARG_BYTES;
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

  private func requireActive(caller: Principal) : Result.Result<(), Error> {
    if (caller.isAnonymous()) return #err(#NotAuthorized);
    if (Admin.pausedNow(isPaused, pauseExpiryNs, Time.now())) return #err(#Paused);
    if (not tryConsumeUpdateSlot(caller)) {
      return #err(#RateLimited)
    };
    #ok(())
  };

  /// Delegate property-ownership check to the property canister.
  /// Falls back to direct principal comparison when propCanisterId is unset (local dev).
  private func checkPropertyAuth(propertyId: Text, owner: Principal, caller: Principal, requireWrite: Bool) : async Bool {
    if (Text.size(propCanisterId) > 0) {
      let propActor = Canisters.property(propCanisterId);
      try { await propActor.isAuthorized(propertyId, caller, requireWrite) } catch (_) { false }
    } else {
      caller == owner
    }
  };

  /// checkPropertyAuth as a result, for methods that return one: a property
  /// canister that didn't answer is #Unavailable, not an opaque reject (M-4).
  private func authorize(propertyId: Text, owner: Principal, caller: Principal, requireWrite: Bool) : async* Result.Result<(), Error> {
    if (propCanisterId == "") return if (caller == owner) #ok(()) else #err(#NotAuthorized);
    await* Canisters.authorize(propCanisterId, propertyId, caller, requireWrite)
  };

  private func currentYear() : Nat {
    let secsPerYear : Nat = 31_536_000;
    let secsSinceEpoch = Int.abs(Time.now()) / 1_000_000_000;
    1970 + secsSinceEpoch / secsPerYear
  };

  private func urgencyFor(pctUsed: Nat) : UrgencyLevel {
    if      (pctUsed >= 100) #Critical
    else if (pctUsed >= 75)  #Soon
    else if (pctUsed >= 50)  #Watch
    else                     #Good
  };

  private func recommendationFor(sys: SystemSpec, urgency: UrgencyLevel, yearsRemaining: Int) : Text {
    switch (urgency) {
      case (#Critical) {
        "⚠️ " # sys.name # " is past expected lifespan. " #
        "Budget $" # Nat.toText(sys.costLowCents / 100) # "–$" # Nat.toText(sys.costHighCents / 100) #
        " and plan replacement immediately."
      };
      case (#Soon) {
        "📅 " # sys.name # " has roughly " # yearsRemaining.toText() # " year(s) remaining. " #
        "Start saving now — typical cost $" # Nat.toText(sys.costLowCents / 100) #
        "–$" # Nat.toText(sys.costHighCents / 100) # "."
      };
      case (#Watch) {
        "👁 " # sys.name # " is in good shape but worth monitoring. " #
        "Schedule routine inspection every 2–3 years."
      };
      case (#Good) {
        "✅ " # sys.name # " is well within expected lifespan. No action needed."
      };
    }
  };

  // ─── Core: Predict Maintenance ────────────────────────────────────────────────

  /// Stateless query — no state change, no cycles cost.
  /// Pass all job history so the engine can determine last service year per system.
  public query func predictMaintenance(
    yearBuilt: Nat,
    jobs:      [JobInput]
  ) : async MaintenanceReport {
    let year = currentYear();

    var predictions : [SystemPrediction] = [];
    var budgetLow  : Nat = 0;
    var budgetHigh : Nat = 0;

    for (sys in SYSTEMS.values()) {
      // Find the most recent job year for this system
      var lastYear : Nat = yearBuilt;
      for (job in jobs.values()) {
        if (job.serviceType == sys.name and job.completedYear > lastYear) {
          lastYear := job.completedYear;
        };
      };

      let age        : Nat = if (year > lastYear) year - lastYear else 0;
      let pctUsed    : Nat = age * 100 / sys.lifespanYears;
      let remaining  : Int = (sys.lifespanYears : Int) - (age : Int);
      let urgency                = urgencyFor(pctUsed);

      let pred : SystemPrediction = {
        systemName             = sys.name;
        lastServiceYear        = lastYear;
        percentLifeUsed        = pctUsed;
        yearsRemaining         = remaining;
        urgency;
        estimatedCostLowCents  = sys.costLowCents;
        estimatedCostHighCents = sys.costHighCents;
        recommendation         = recommendationFor(sys, urgency, remaining);
        diyViable              = sys.diyViable;
      };
      predictions := predictions.concat([pred]);

      // Accumulate budget for Critical and Soon items only
      switch (urgency) {
        case (#Critical) { budgetLow += sys.costLowCents; budgetHigh += sys.costHighCents };
        case (#Soon)     { budgetLow += sys.costLowCents; budgetHigh += sys.costHighCents };
        case _           {};
      };
    };

    // Sort predictions: Critical first, then Soon, Watch, Good
    let sorted = predictions.sort(
      func(a, b) {
        let rankA = switch (a.urgency) { case (#Critical) 0; case (#Soon) 1; case (#Watch) 2; case (#Good) 3 };
        let rankB = switch (b.urgency) { case (#Critical) 0; case (#Soon) 1; case (#Watch) 2; case (#Good) 3 };
        if      (rankA < rankB) #less
        else if (rankA > rankB) #greater
        else                    #equal
      }
    );

    {
      systemPredictions    = sorted;
      annualTasks          = ANNUAL_TASKS;
      totalBudgetLowCents  = budgetLow;
      totalBudgetHighCents = budgetHigh;
      generatedAt          = Time.now();
    }
  };

  // ─── Schedule Management ─────────────────────────────────────────────────────

  public shared(msg) func createScheduleEntry(
    propertyId:         Text,
    systemName:         Text,
    taskDescription:    Text,
    plannedYear:        Nat,
    plannedMonth:       ?Nat,
    estimatedCostCents: ?Nat
  ) : async Result.Result<ScheduleEntry, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    if (Text.size(propertyId)    == 0)   return #err(#InvalidInput("propertyId cannot be empty"));
    if (Text.size(propertyId)    > 200)  return #err(#InvalidInput("propertyId exceeds 200 characters"));
    if (Text.size(systemName)    == 0)   return #err(#InvalidInput("systemName cannot be empty"));
    if (Text.size(systemName)    > 100)  return #err(#InvalidInput("systemName exceeds 100 characters"));
    if (Text.size(taskDescription) > 2000) return #err(#InvalidInput("taskDescription exceeds 2000 characters"));

    // M8: only the property's owner or a write-capable manager (or an admin)
    // may add schedule entries to a property.
    if (not isAdmin(msg.caller)) {
      switch (await* authorize(propertyId, msg.caller, msg.caller, true)) { case (#err(e)) return #err(e); case (#ok(_)) {} };
    };

    scheduleCounter += 1;
    let id = "SCH_" # scheduleCounter.toText();

    let entry : ScheduleEntry = {
      id;
      propertyId;
      systemName;
      taskDescription;
      plannedYear;
      plannedMonth;
      estimatedCostCents;
      isCompleted = false;
      createdBy   = msg.caller;
      createdAt   = Time.now();
    };
    Index.put(schedule, scheduleIndexes, id, entry);
    #ok(entry)
  };

  /// M8: schedules are private to the property's owner/managers (and admins).
  /// An update call (not a query) so the property canister can be asked live;
  /// unauthorized callers get an empty list.
  public shared(msg) func getScheduleByProperty(propertyId: Text) : async [ScheduleEntry] {
    if (msg.caller.isAnonymous()) return [];
    // Over the read limit: empty, like a caller with no access (the result has no error case).
    if (not tryConsumeReadSlot(msg.caller)) return [];
    if (not isAdmin(msg.caller)) {
      if (Text.size(propCanisterId) > 0) {
        if (not (await checkPropertyAuth(propertyId, msg.caller, msg.caller, false))) return [];
      } else {
        // Local dev (property canister not wired): only the caller's own entries.
        return Iter.toArray(Index.records(scheduleByProperty, propertyId, schedule).filter(
          func(e) { e.createdBy == msg.caller }
        ));
      };
    };
    Index.records(scheduleByProperty, propertyId, schedule).toArray()
  };

  /// Most properties one getScheduleForProperties call reads (property answers up to 100).
  private transient let MAX_PROPERTY_BATCH : Nat = 100;

  /// Schedules for several properties in one call, with the same rule as
  /// getScheduleByProperty: homes the caller has no role on are skipped. A
  /// composite query, so it works in read-only ("Questions only") assistant
  /// sessions and costs one property query instead of an update per home.
  public composite query(msg) func getScheduleForProperties(propertyIds: [Text]) : async [ScheduleEntry] {
    if (msg.caller.isAnonymous()) return [];
    let ids = propertyIds.sliceToArray(0, Nat.min(propertyIds.size(), MAX_PROPERTY_BATCH));
    let admin = isAdmin(msg.caller);
    let localDev = Text.size(propCanisterId) == 0 and not admin;
    let roles : [?Canisters.AccessRole] =
      if (admin or localDev) [] else await Canisters.property(propCanisterId).getAccessRoles(ids, msg.caller);
    let out = List.empty<ScheduleEntry>();
    for (i in ids.keys()) {
      if (admin or localDev or (i < roles.size() and Canisters.hasRole(roles[i]))) {
        for (e in Index.records(scheduleByProperty, ids[i], schedule)) {
          // Local dev (property not wired): only the caller's own, as getScheduleByProperty.
          if (not localDev or e.createdBy == msg.caller) out.add(e);
        };
      };
    };
    out.toArray()
  };

  // ─── OQL (schema + execute) for AI assistants ─────────────────────────────
  // ICP MCP's query convention (shared/Oql.mo, service-discoverability skill
  // Layer 4), and what the in-app assistant's query_home_records tool calls.
  // Read-only. Rows follow getScheduleForProperties' rule: homes the caller
  // has a role on; unwired (local dev), only entries the caller created.

  /// The OQL catalogue: one entity, "planned_tasks".
  public query func schema() : async Text { Oql.schemaJson(MaintenanceOql.ENTITIES) };

  /// A schedule entry as a row of MaintenanceOql.PLANNED, in its field order.
  private func plannedRow(e : ScheduleEntry) : Oql.Row {
    let year = e.plannedYear.toText();
    [
      #text(e.id),
      #text(e.propertyId),
      #text(e.systemName),
      #text(e.taskDescription),
      #int(e.plannedYear),
      switch (e.plannedMonth) { case (?m) #int(m); case null #null_ },
      #text(switch (e.plannedMonth) {
        case (?m) year # "-" # (if (m < 10) "0" else "") # m.toText();
        case null year;
      }),
      switch (e.estimatedCostCents) { case (?c) #int(c); case null #null_ },
      #bool(e.isCompleted),
      #text(Oql.isoDate(e.createdAt)),
    ]
  };

  /// Runs one OQL query (a JSON object, see `schema()`) over the planned
  /// tasks of the caller's homes. Homes come from a propertyId eq/in
  /// condition when the query has one, otherwise from the tasks the caller
  /// planned; at most 20. A malformed query traps with a message starting
  /// "OQL:", as the convention expects.
  public composite query(msg) func execute(oql : Text) : async Oql.Result {
    if (msg.caller.isAnonymous()) return { hasMore = false; rows = [] };
    let q = switch (Oql.parse(oql, MaintenanceOql.ENTITIES)) {
      case (#ok(q)) q;
      case (#err(m)) Runtime.trap("OQL: " # m);
    };
    let named = Oql.textHints(q, "propertyId");
    let homes = List.empty<Text>();
    func addHome(id : Text) { if (homes.find(func h = h == id) == null) homes.add(id) };
    if (named.size() > 0) {
      for (id in named.values()) addHome(id);
    } else {
      for (e in Index.records(scheduleByCreator, msg.caller.toText(), schedule)) addHome(e.propertyId);
    };
    if (homes.size() > MaintenanceOql.MAX_HOMES)
      Runtime.trap("OQL: at most " # MaintenanceOql.MAX_HOMES.toText() # " homes per query; this covers " # homes.size().toText() # ", so pin fewer with a propertyId condition");
    let ids = homes.toArray();
    let wired = propCanisterId != "";
    let roles : [?Canisters.AccessRole] =
      if (not wired or ids.size() == 0) [] else {
        try { await Canisters.property(propCanisterId).getAccessRoles(ids, msg.caller) }
        catch (_) { Runtime.trap("OQL: the property canister didn't answer, so access can't be checked; try again later") }
      };
    let rows = List.empty<Oql.Row>();
    for (i in ids.keys()) {
      let sees = wired and i < roles.size() and Canisters.hasRole(roles[i]);
      for (e in Index.records(scheduleByProperty, ids[i], schedule)) {
        if (sees or (not wired and e.createdBy == msg.caller)) rows.add(plannedRow(e));
      };
    };
    Oql.run(q, rows.values())
  };

  public shared(msg) func markCompleted(entryId: Text) : async Result.Result<ScheduleEntry, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    switch (schedule.get(entryId)) {
      case null { #err(#NotFound) };
      case (?first) {
        if (not isAdmin(msg.caller)) {
          switch (await* authorize(first.propertyId, first.createdBy, msg.caller, true)) { case (#err(e)) return #err(e); case (#ok(_)) {} };
        };
        // Re-read after the await (TOCTOU).
        let entry = switch (schedule.get(entryId)) {
          case null { return #err(#NotFound) };
          case (?e) { e };
        };
        let updated : ScheduleEntry = {
          id                 = entry.id;
          propertyId         = entry.propertyId;
          systemName         = entry.systemName;
          taskDescription    = entry.taskDescription;
          plannedYear        = entry.plannedYear;
          plannedMonth       = entry.plannedMonth;
          estimatedCostCents = entry.estimatedCostCents;
          isCompleted        = true;
          createdBy          = entry.createdBy;
          createdAt          = entry.createdAt;
        };
        Index.put(schedule, scheduleIndexes, entryId, updated);
        #ok(updated)
      };
    }
  };

  // ─── Account deletion ─────────────────────────────────────────────────────────

  /// Account deletion: removes everything this canister holds for the caller.
  /// Deletes every schedule entry the caller created. Returns how many were removed.
  public shared(msg) func deleteMyData() : async Result.Result<Nat, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    if (msg.caller.isAnonymous()) return #err(#NotAuthorized);

    let ids = Index.ids(scheduleByCreator, msg.caller.toText()).toArray();
    for (id in ids.values()) { Index.delete(schedule, scheduleIndexes, id) };
    #ok(ids.size())
  };

  // ─── Admin Functions ──────────────────────────────────────────────────────────

  /// Wire the property canister for centralized ownership checks.
  /// Must be called once after deploy by an admin.
  public shared(msg) func setPropertyCanisterId(id: Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    propCanisterId := id.toText();
    #ok(())
  };

  /// Set the update-call rate limit (admin only). Pass 0 to disable enforcement.
  public shared(msg) func setUpdateRateLimit(n: Nat) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    maxUpdatesPerMin := n;
    #ok(())
  };

  /// Set the per-minute limit on access-checked update reads (admin only). Pass 0 to disable it.
  public shared(msg) func setReadRateLimit(n: Nat) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    maxReadsPerMin := n;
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

  public query func getMetrics() : async Metrics {
    var completed = 0;
    for (e in schedule.values()) { if (e.isCompleted) { completed += 1 } };
    { scheduleEntries = schedule.size(); completedEntries = completed; isPaused }
  };

  /// A guide for AI assistants and other integrators to how this canister
  /// behaves: units, auth, what can't be undone, fees (service-discoverability
  /// skill, Layer 3; read through ICP MCP). Text in ./ApiDoc.mo.
  public query func getApiDoc() : async Text { ApiDoc.text() };

  // ─── Sibling canister IDs (M-5) ─────────────────────────────────────────────

  /// Re-read sibling IDs from icp-cli's PUBLIC_CANISTER_ID:<name> variables;
  /// see Canisters.envId. Runs on install and on every upgrade.
  func syncCanisterIds<system>() {
    propCanisterId := Canisters.envId<system>("property", propCanisterId);
  };
  syncCanisterIds<system>();
}
