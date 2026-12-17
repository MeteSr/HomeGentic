/**
 * HomeGentic Recurring Services Canister
 *
 * Tracks ongoing home service contracts (lawn care, pest control, pool
 * maintenance, etc.) with a lightweight visit log per service.
 *
 * Design intent:
 *   - One contract document (photoId from the photo canister) per service
 *   - Visit log entries are date + optional note — no per-visit doc upload
 *   - Buyer-facing summary: provider, contract status, frequency, last visit
 */

import Array     "mo:core/Array";
import Map       "mo:core/Map";
import Int       "mo:core/Int";
import Iter      "mo:core/Iter";
import List      "mo:core/List";
import Nat        "mo:core/Nat";
import Principal "mo:core/Principal";
import Result    "mo:core/Result";
import Text      "mo:core/Text";
import Time      "mo:core/Time";
import Index     "../shared/Index";
import RateLimit "../shared/RateLimit";
import Admin "../shared/Admin";
import Canisters "../shared/Canisters";
import Inspect "../shared/Inspect";
import Errors "../shared/Errors";
import Runtime "mo:core/Runtime";
import Oql "../shared/Oql";
import Dates "../shared/Dates";
import RecurringOql "RecurringOql";
import ApiDoc "ApiDoc";

persistent actor Recurring {

  // ─── Types ──────────────────────────────────────────────────────────────────

  public type RecurringServiceType = {
    #LawnCare;
    #PestControl;
    #PoolMaintenance;
    #GutterCleaning;
    #PressureWashing;
    #Other;
  };

  public type Frequency = {
    #Weekly;
    #BiWeekly;
    #Monthly;
    #Quarterly;
    #SemiAnnually;
    #Annually;
  };

  public type ServiceStatus = {
    #Active;
    #Paused;
    #Cancelled;
  };

  public type RecurringService = {
    id:                 Text;
    propertyId:         Text;
    homeowner:          Principal;
    serviceType:        RecurringServiceType;
    providerName:       Text;
    providerLicense:    ?Text;
    providerPhone:      ?Text;
    frequency:          Frequency;
    startDate:          Text;          // YYYY-MM-DD
    contractEndDate:    ?Text;         // YYYY-MM-DD, null = open-ended
    notes:              ?Text;
    status:             ServiceStatus;
    contractDocPhotoId: ?Text;         // photoId from photo canister, null = no doc yet
    createdAt:          Time.Time;
  };

  public type VisitLog = {
    id:         Text;
    serviceId:  Text;
    propertyId: Text;   // denormalized for O(1) property-level filtering
    visitDate:  Text;   // YYYY-MM-DD
    note:       ?Text;
    createdAt:  Time.Time;
  };

  public type Error = Errors.Common or {
    #AlreadyCancelled;
  };

  public type Metrics = {
    totalServices:   Nat;
    activeServices:  Nat;
    pausedServices:  Nat;
    totalVisitLogs:  Nat;
    isPaused:        Bool;
  };

  // ─── Stable State ────────────────────────────────────────────────────────────

  private var isPaused : Bool;
  private var pauseExpiryNs : ?Int;
  private var adminListEntries : [Principal];
  private var adminInitialized : Bool;
  /// H-20: Bootstrap nonce — must be set via setBootstrapNonce() before the
  /// first addAdmin() call. Consumed on first successful use.
  private var bootstrapNonce : ?Text;
  /// M8: property canister ID for live owner/manager checks — set post-deploy
  /// via setPropertyCanisterId(). Empty = local dev (falls back to homeowner == caller).
  private var propCanisterId : Text;
  // ─── Stable State ────────────────────────────────────────────────────────────

  private let services : Map.Map<Text, RecurringService>;
  private let visits : Map.Map<Text, VisitLog>;

  // Secondary indexes over `visits` (transient, rebuilt on every upgrade).
  // Writes go through Index.put / Index.delete so they stay in step.
  private transient let visitsByService = Index.empty();
  private transient let visitsIndexes : [Index.Keyed<VisitLog>] = Index.indexed(visits, [
    (visitsByService, func(r : VisitLog) : ?Text { ?r.serviceId }),
  ]);

  // Secondary indexes over `services` (transient, rebuilt on every upgrade).
  // Writes go through Index.put / Index.delete so they stay in step.
  private transient let servicesByProperty = Index.empty();
  /// CD-6: deleteMyData looks up the caller's services instead of scanning.
  private transient let servicesByHomeowner = Index.empty();
  private transient let servicesIndexes : [Index.Keyed<RecurringService>] = Index.indexed(services, [
    (servicesByProperty, func(r : RecurringService) : ?Text { ?r.propertyId }),
    (servicesByHomeowner, func(r : RecurringService) : ?Text { ?r.homeowner.toText() }),
  ]);

  // ─── Private Helpers ─────────────────────────────────────────────────────────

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
      #addVisitLog : Any;
      #attachContractDoc : Any;
      #createRecurringService : Any;
      #deleteMyData : Any;
      #execute : Any;
      #getApiDoc : Any;
      #getByProperty : Any;
      #getMetrics : Any;
      #getRecurringService : Any;
      #getScheduleForProperties : Any;
      #getVisitLogs : Any;
      #pause : Any;
      #removeAdmin : Any;
      #schema : Any;
      #setBootstrapNonce : Any;
      #setPropertyCanisterId : Any;
      #setReadRateLimit : Any;
      #setUpdateRateLimit : Any;
      #unpause : Any;
      #updateStatus : Any;
    };
  }) : Bool {
    // CD-19 (cycle-drain audit 2026-12-16; every plain query since 2026-12-17):
    // clients call these as queries, which cost us nothing. Sent as an update,
    // one would run on every replica at our expense, so it is refused here.
    switch msg {
      case (#schema _ or #getMetrics _ or #getApiDoc _) return false;
      case _ {};
    };
    // A caller that has used its per-minute update allowance is refused before
    // the ingress fee is charged. The methods would refuse it anyway.
    if (overUpdateLimit(caller)) return false;
    // CD-26: 64 KiB for methods that take free text, records or lists, 8 KiB
    // for the rest (scripts/ci/inspect-gate.mjs sorts them by parameter type).
    let max = switch msg {
      case (#createRecurringService _ or #addVisitLog _) Inspect.MAX_ARG_BYTES;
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

  private func requireActive(caller: Principal) : Result.Result<(), Error> {
    if (caller.isAnonymous()) return #err(#NotAuthorized);
    if (Admin.pausedNow(isPaused, pauseExpiryNs, Time.now())) return #err(#Paused);
    if (not tryConsumeUpdateSlot(caller)) {
      return #err(#RateLimited)
    };
    #ok(())
  };

  /// M8: is `caller` the property's owner/manager (write = needs write access)?
  /// Asked live from the property canister so a former owner loses access.
  /// When the property canister isn't wired (local dev), only `fallbackOwner` passes.
  private func checkPropertyAuth(propertyId: Text, fallbackOwner: Principal, caller: Principal, requireWrite: Bool) : async Bool {
    if (isAdmin(caller)) return true;
    if (Text.size(propCanisterId) > 0) {
      let propActor = Canisters.property(propCanisterId);
      try { await propActor.isAuthorized(propertyId, caller, requireWrite) } catch (_) { false }
    } else {
      caller == fallbackOwner
    }
  };

  /// checkPropertyAuth as a result, for methods that return one: a property
  /// canister that didn't answer is #Unavailable, not "not authorized" (M-4).
  private func authorize(propertyId: Text, fallbackOwner: Principal, caller: Principal, requireWrite: Bool) : async* Result.Result<(), Error> {
    if (isAdmin(caller)) return #ok(());
    if (propCanisterId == "") return if (caller == fallbackOwner) #ok(()) else #err(#NotAuthorized);
    await* Canisters.authorize(propCanisterId, propertyId, caller, requireWrite)
  };

  /// Bumped for every new service / visit id.
  private var idSeq : Nat;

  /// New service / visit id. The millisecond alone isn't unique: every
  /// message in one round shares it, so two services (or visits) created in
  /// the same round got the same id and the second replaced the first. The
  /// sequence number makes each id unique without an extra call for randomness.
  private func nextId(prefix : Text) : Text {
    idSeq += 1;
    prefix # Int.toText(Int.abs(Time.now()) / 1_000_000) # "_" # idSeq.toText()
  };

  // ─── Core: Recurring Services ────────────────────────────────────────────────

  /// Create a new recurring service record. Caller becomes the homeowner.
  public shared(msg) func createRecurringService(
    propertyId:      Text,
    serviceType:     RecurringServiceType,
    providerName:    Text,
    providerLicense: ?Text,
    providerPhone:   ?Text,
    frequency:       Frequency,
    startDate:       Text,
    contractEndDate: ?Text,
    notes:           ?Text
  ) : async Result.Result<RecurringService, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };

    if (Text.size(propertyId)   == 0)  return #err(#InvalidInput("propertyId cannot be empty"));
    if (Text.size(propertyId)   > 200) return #err(#InvalidInput("propertyId exceeds 200 characters"));
    if (Text.size(providerName) == 0)  return #err(#InvalidInput("providerName cannot be empty"));
    if (Text.size(providerName) > 200) return #err(#InvalidInput("providerName exceeds 200 characters"));
    if (Text.size(startDate)    == 0)  return #err(#InvalidInput("startDate cannot be empty"));
    if (Text.size(startDate)    > 10)  return #err(#InvalidInput("startDate exceeds 10 characters"));
    switch (providerLicense) { case (?v) { if (Text.size(v) > 200) return #err(#InvalidInput("providerLicense exceeds 200 characters")) }; case null {} };
    switch (providerPhone)   { case (?v) { if (Text.size(v) > 30)  return #err(#InvalidInput("providerPhone exceeds 30 characters"))   }; case null {} };
    switch (contractEndDate) { case (?v) { if (Text.size(v) > 10)  return #err(#InvalidInput("contractEndDate exceeds 10 characters"))  }; case null {} };
    switch (notes)           { case (?v) { if (Text.size(v) > 2000) return #err(#InvalidInput("notes exceed 2000 characters"))          }; case null {} };

    // M8: only the property's owner or a write-capable manager may add services.
    switch (await* authorize(propertyId, msg.caller, msg.caller, true)) { case (#err(e)) return #err(e); case (#ok(_)) {} };

    let id  = nextId("REC_");
    let now = Time.now();

    let svc : RecurringService = {
      id;
      propertyId;
      homeowner          = msg.caller;
      serviceType;
      providerName;
      providerLicense;
      providerPhone;
      frequency;
      startDate;
      contractEndDate;
      notes;
      status             = #Active;
      contractDocPhotoId = null;
      createdAt          = now;
    };

    Index.put(services, servicesIndexes, id, svc);
    #ok(svc)
  };

  /// Fetch a single recurring service by ID.
  /// M8: owner/manager of the property (or admin) only.
  public shared(msg) func getRecurringService(serviceId: Text) : async Result.Result<RecurringService, Error> {
    if (msg.caller.isAnonymous()) return #err(#NotAuthorized);
    if (not tryConsumeReadSlot(msg.caller)) return #err(#RateLimited);
    switch (services.get(serviceId)) {
      case null  { #err(#NotFound) };
      case (?s)  {
        switch (await* authorize(s.propertyId, s.homeowner, msg.caller, false)) { case (#err(e)) return #err(e); case (#ok(_)) {} };
        switch (services.get(serviceId)) {
          case null    { #err(#NotFound) };
          case (?cur)  { #ok(cur) };
        }
      };
    }
  };

  /// Fetch all recurring services for a given property.
  /// M8: owner/manager of the property (or admin) only; others get [].
  public shared(msg) func getByProperty(propertyId: Text) : async [RecurringService] {
    if (msg.caller.isAnonymous()) return [];
    // Over the read limit: empty, like a caller with no access (the result has no error case).
    if (not tryConsumeReadSlot(msg.caller)) return [];
    if (Text.size(propCanisterId) == 0 and not isAdmin(msg.caller)) {
      // Local dev: only the caller's own records.
      return Iter.toArray(Index.records(servicesByProperty, propertyId, services).filter(
        func(s) { s.homeowner == msg.caller }
      ));
    };
    if (not (await checkPropertyAuth(propertyId, msg.caller, msg.caller, false))) return [];
    Index.records(servicesByProperty, propertyId, services).toArray(
      
    )
  };

  /// Most properties one batch read covers (property answers up to 100).
  private transient let MAX_PROPERTY_BATCH : Nat = 100;

  /// The dashboard's maintenance schedule in one call: the services on
  /// `propertyIds` the caller may read (same rule as getByProperty) and their
  /// visit logs, newest first. A composite query, so the roles come from one
  /// property call instead of an update per property and per service.
  public composite query(msg) func getScheduleForProperties(propertyIds: [Text]) : async {
    services : [RecurringService];
    visits   : [VisitLog];
  } {
    if (msg.caller.isAnonymous()) return { services = []; visits = [] };
    let ids = propertyIds.sliceToArray(0, Nat.min(propertyIds.size(), MAX_PROPERTY_BATCH));
    let admin = isAdmin(msg.caller);
    let localDev = Text.size(propCanisterId) == 0 and not admin;
    let roles : [?Canisters.AccessRole] =
      if (admin or localDev) [] else await Canisters.property(propCanisterId).getAccessRoles(ids, msg.caller);
    let found = List.empty<RecurringService>();
    let logs  = List.empty<VisitLog>();
    for (i in ids.keys()) {
      if (admin or localDev or (i < roles.size() and Canisters.hasRole(roles[i]))) {
        for (svc in Index.records(servicesByProperty, ids[i], services)) {
          // Local dev (property not wired): only the caller's own, as getByProperty.
          if (not localDev or svc.homeowner == msg.caller) {
            found.add(svc);
            for (v in Index.records(visitsByService, svc.id, visits)) logs.add(v);
          };
        };
      };
    };
    {
      services = found.toArray();
      visits   = logs.toArray().sort(func(x: VisitLog, y: VisitLog) : { #less; #equal; #greater } {
        Text.compare(y.visitDate, x.visitDate)
      });
    }
  };

  // ─── OQL (schema + execute) for AI assistants ─────────────────────────────
  // ICP MCP's query convention (shared/Oql.mo, service-discoverability skill
  // Layer 4), and what the in-app assistant's query_home_records tool calls.
  // Read-only. Rows follow getScheduleForProperties' rule: homes the caller
  // has a role on; unwired (local dev), only services the caller added.

  /// The OQL catalogue: entities "services" and "visits".
  public query func schema() : async Text { Oql.schemaJson(RecurringOql.ENTITIES) };

  private func optTextCell(t : ?Text) : Oql.CellValue = switch t { case (?x) #text(x); case null #null_ };

  private func serviceTypeText(t : RecurringServiceType) : Text {
    switch t {
      case (#LawnCare) "LawnCare"; case (#PestControl) "PestControl"; case (#PoolMaintenance) "PoolMaintenance";
      case (#GutterCleaning) "GutterCleaning"; case (#PressureWashing) "PressureWashing"; case (#Other) "Other";
    }
  };

  /// `from` plus one interval of `f`: an estimate of the next visit.
  private func nextAfter(from : Text, f : Frequency) : ?Text {
    switch f {
      case (#Weekly) Dates.addDays(from, 7);
      case (#BiWeekly) Dates.addDays(from, 14);
      case (#Monthly) Dates.addMonths(from, 1);
      case (#Quarterly) Dates.addMonths(from, 3);
      case (#SemiAnnually) Dates.addMonths(from, 6);
      case (#Annually) Dates.addMonths(from, 12);
    }
  };

  /// A service as a row of RecurringOql.SERVICES, in its field order.
  private func serviceRow(s : RecurringService) : Oql.Row {
    var count = 0;
    var last : ?Text = null;
    for (v in Index.records(visitsByService, s.id, visits)) {
      count += 1;
      switch last {
        case (?d) { if (Text.compare(v.visitDate, d) == #greater) last := ?v.visitDate };
        case null { last := ?v.visitDate };
      };
    };
    let next : ?Text = switch (s.status) {
      case (#Active) nextAfter(switch last { case (?d) d; case null s.startDate }, s.frequency);
      case _ null;
    };
    [
      #text(s.id),
      #text(s.propertyId),
      #text(serviceTypeText(s.serviceType)),
      #text(s.providerName),
      optTextCell(s.providerPhone),
      #text(switch (s.frequency) {
        case (#Weekly) "Weekly"; case (#BiWeekly) "BiWeekly"; case (#Monthly) "Monthly";
        case (#Quarterly) "Quarterly"; case (#SemiAnnually) "SemiAnnually"; case (#Annually) "Annually";
      }),
      #text(s.startDate),
      optTextCell(s.contractEndDate),
      #text(switch (s.status) { case (#Active) "Active"; case (#Paused) "Paused"; case (#Cancelled) "Cancelled" }),
      optTextCell(s.notes),
      #bool(s.contractDocPhotoId != null),
      #int(count),
      optTextCell(last),
      optTextCell(next),
    ]
  };

  /// A visit as a row of RecurringOql.VISITS, in its field order.
  private func visitRow(v : VisitLog, s : RecurringService) : Oql.Row {
    [
      #text(v.id),
      #text(v.serviceId),
      #text(v.propertyId),
      #text(v.visitDate),
      optTextCell(v.note),
      #text(serviceTypeText(s.serviceType)),
      #text(s.providerName),
    ]
  };

  /// Runs one OQL query (a JSON object, see `schema()`) over the recurring
  /// services or visit logs of the caller's homes. Homes come from a
  /// propertyId eq/in condition when the query has one, otherwise from the
  /// services the caller added; at most 20. A malformed query traps with a
  /// message starting "OQL:", as the convention expects.
  public composite query(msg) func execute(oql : Text) : async Oql.Result {
    if (msg.caller.isAnonymous()) return { hasMore = false; rows = [] };
    let q = switch (Oql.parse(oql, RecurringOql.ENTITIES)) {
      case (#ok(q)) q;
      case (#err(m)) Runtime.trap("OQL: " # m);
    };
    let wantServices = Oql.start(q) == RecurringOql.SERVICES.name;
    let named = Oql.textHints(q, "propertyId");
    let homes = List.empty<Text>();
    func addHome(id : Text) { if (homes.find(func h = h == id) == null) homes.add(id) };
    if (named.size() > 0) {
      for (id in named.values()) addHome(id);
    } else {
      for (s in Index.records(servicesByHomeowner, msg.caller.toText(), services)) addHome(s.propertyId);
    };
    if (homes.size() > RecurringOql.MAX_HOMES)
      Runtime.trap("OQL: at most " # RecurringOql.MAX_HOMES.toText() # " homes per query; this covers " # homes.size().toText() # ", so pin fewer with a propertyId condition");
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
      for (s in Index.records(servicesByProperty, ids[i], services)) {
        if (sees or (not wired and s.homeowner == msg.caller)) {
          if (wantServices) rows.add(serviceRow(s))
          else for (v in Index.records(visitsByService, s.id, visits)) rows.add(visitRow(v, s));
        };
      };
    };
    Oql.run(q, rows.values())
  };

  /// Update the status of a recurring service.
  /// Only the homeowner or admin may do this.
  /// Cancelled services are tombstoned — no further status changes allowed.
  public shared(msg) func updateStatus(
    serviceId: Text,
    status:    ServiceStatus
  ) : async Result.Result<RecurringService, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };

    switch (services.get(serviceId)) {
      case null { #err(#NotFound) };
      case (?first) {
        // M8: owner/manager of the property, checked live (former owners lose access).
        switch (await* authorize(first.propertyId, first.homeowner, msg.caller, true)) { case (#err(e)) return #err(e); case (#ok(_)) {} };
        // Re-read after the await (TOCTOU).
        let existing = switch (services.get(serviceId)) {
          case null { return #err(#NotFound) };
          case (?cur) { cur };
        };

        switch (existing.status) {
          case (#Cancelled) { return #err(#AlreadyCancelled) };
          case _ {};
        };

        let updated : RecurringService = {
          id                 = existing.id;
          propertyId         = existing.propertyId;
          homeowner          = existing.homeowner;
          serviceType        = existing.serviceType;
          providerName       = existing.providerName;
          providerLicense    = existing.providerLicense;
          providerPhone      = existing.providerPhone;
          frequency          = existing.frequency;
          startDate          = existing.startDate;
          contractEndDate    = existing.contractEndDate;
          notes              = existing.notes;
          status;
          contractDocPhotoId = existing.contractDocPhotoId;
          createdAt          = existing.createdAt;
        };
        Index.put(services, servicesIndexes, serviceId, updated);
        #ok(updated)
      };
    }
  };

  /// Attach a contract document (photoId from the photo canister).
  /// Only the homeowner may do this.
  public shared(msg) func attachContractDoc(
    serviceId: Text,
    photoId:   Text
  ) : async Result.Result<RecurringService, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    if (Text.size(photoId) == 0) return #err(#InvalidInput("photoId cannot be empty"));

    switch (services.get(serviceId)) {
      case null { #err(#NotFound) };
      case (?first) {
        // M8: owner/manager of the property, checked live (former owners lose access).
        switch (await* authorize(first.propertyId, first.homeowner, msg.caller, true)) { case (#err(e)) return #err(e); case (#ok(_)) {} };
        // Re-read after the await (TOCTOU).
        let existing = switch (services.get(serviceId)) {
          case null { return #err(#NotFound) };
          case (?cur) { cur };
        };

        let updated : RecurringService = {
          id                 = existing.id;
          propertyId         = existing.propertyId;
          homeowner          = existing.homeowner;
          serviceType        = existing.serviceType;
          providerName       = existing.providerName;
          providerLicense    = existing.providerLicense;
          providerPhone      = existing.providerPhone;
          frequency          = existing.frequency;
          startDate          = existing.startDate;
          contractEndDate    = existing.contractEndDate;
          notes              = existing.notes;
          status             = existing.status;
          contractDocPhotoId = ?photoId;
          createdAt          = existing.createdAt;
        };
        Index.put(services, servicesIndexes, serviceId, updated);
        #ok(updated)
      };
    }
  };

  // ─── Core: Visit Log ─────────────────────────────────────────────────────────

  /// Add a visit log entry for a recurring service.
  /// Only the homeowner may log visits. No doc upload required.
  public shared(msg) func addVisitLog(
    serviceId: Text,
    visitDate: Text,
    note:      ?Text
  ) : async Result.Result<VisitLog, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    if (Text.size(visitDate) == 0) return #err(#InvalidInput("visitDate cannot be empty"));
    if (Text.size(visitDate) > 10) return #err(#InvalidInput("visitDate exceeds 10 characters"));
    switch (note) { case (?v) { if (Text.size(v) > 2000) return #err(#InvalidInput("note exceeds 2000 characters")) }; case null {} };

    switch (services.get(serviceId)) {
      case null { #err(#NotFound) };
      case (?first) {
        // M8: owner/manager of the property, checked live (former owners lose access).
        switch (await* authorize(first.propertyId, first.homeowner, msg.caller, true)) { case (#err(e)) return #err(e); case (#ok(_)) {} };
        let id  = nextId("VISIT_");
        // Re-read after the await (TOCTOU).
        let svc = switch (services.get(serviceId)) {
          case null { return #err(#NotFound) };
          case (?cur) { cur };
        };
        let now = Time.now();

        let entry : VisitLog = {
          id;
          serviceId;
          propertyId = svc.propertyId;
          visitDate;
          note;
          createdAt  = now;
        };
        Index.put(visits, visitsIndexes, id, entry);
        #ok(entry)
      };
    }
  };

  /// Fetch all visit log entries for a recurring service, sorted by visitDate descending.
  /// M8: owner/manager of the service's property (or admin) only; others get [].
  public shared(msg) func getVisitLogs(serviceId: Text) : async [VisitLog] {
    if (msg.caller.isAnonymous()) return [];
    if (not tryConsumeReadSlot(msg.caller)) return [];
    switch (services.get(serviceId)) {
      case null { return [] };
      case (?svc) {
        if (not (await checkPropertyAuth(svc.propertyId, svc.homeowner, msg.caller, false))) return [];
      };
    };
    let matches = Index.records(visitsByService, serviceId, visits).toArray(
      
    );
    // Sort descending by visitDate (lexicographic works for YYYY-MM-DD)
    matches.sort(func(a: VisitLog, b: VisitLog) : { #less; #equal; #greater } {
      if      (a.visitDate > b.visitDate) #less
      else if (a.visitDate < b.visitDate) #greater
      else                                #equal
    })
  };

  // ─── Account deletion ─────────────────────────────────────────────────────────

  /// Account deletion: removes everything this canister holds for the caller.
  /// Deletes every recurring service whose homeowner is the caller, plus all
  /// visit logs filed under those services. Returns how many records were removed.
  public shared(msg) func deleteMyData() : async Result.Result<Nat, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    if (msg.caller.isAnonymous()) return #err(#NotAuthorized);

    let serviceIds = Index.ids(servicesByHomeowner, msg.caller.toText()).toArray();
    var removed = 0;
    for (sid in serviceIds.values()) {
      let visitIds = Index.ids(visitsByService, sid).toArray();
      for (vid in visitIds.values()) { Index.delete(visits, visitsIndexes, vid) };
      removed += visitIds.size();
      Index.delete(services, servicesIndexes, sid);
      removed += 1;
    };
    #ok(removed)
  };

  // ─── Admin Functions ──────────────────────────────────────────────────────────

  /// M8: wire the property canister for live owner/manager checks (admin only).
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
  /// Ignored once adminInitialized = true, and can only be set once.
  public shared(msg) func setBootstrapNonce(nonce: Text) : async () {
    if (Admin.canSetNonce(msg.caller, adminInitialized, bootstrapNonce)) bootstrapNonce := ?nonce;
  };

  public shared(msg) func addAdmin(newAdmin: Principal, nonce: Text) : async Result.Result<(), Error> {
    switch (Admin.authorizeAdd(adminInitialized, isAdmin(msg.caller), bootstrapNonce, nonce)) {
      case (#denied)    { return #err(#NotAuthorized) };
      case (#bootstrap) { bootstrapNonce := null };  // the nonce is single use
      case (#admin)     {};
    };
    adminListEntries := Admin.add(adminListEntries, newAdmin);
    adminInitialized := true;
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
    var active  = 0;
    var paused  = 0;

    for (s in services.values()) {
      switch (s.status) {
        case (#Active)    { active  += 1 };
        case (#Paused)    { paused  += 1 };
        case (#Cancelled) {};
      };
    };

    {
      totalServices  = services.size();
      activeServices = active;
      pausedServices = paused;
      totalVisitLogs = visits.size();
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
    propCanisterId := Canisters.envId<system>("property", propCanisterId);
  };
  syncCanisterIds<system>();
}
