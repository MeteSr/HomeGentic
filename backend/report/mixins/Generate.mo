import Array "mo:core/Array";
import Blob "mo:core/Blob";
import Char "mo:core/Char";
import Cycles "mo:core/Cycles";
import Debug "mo:core/Debug";
import Error "mo:core/Error";
import Map "mo:core/Map";
import Int "mo:core/Int";
import Iter "mo:core/Iter";
import Nat "mo:core/Nat";
import Nat8 "mo:core/Nat8";
import Option "mo:core/Option";
import Principal "mo:core/Principal";
import Random "mo:core/Random";
import Result "mo:core/Result";
import Text "mo:core/Text";
import Time "mo:core/Time";
import ServiceTypes "../../shared/ServiceType";
import ServiceSubtypes "../../shared/ServiceSubtype";
import Index "../../shared/Index";
import Uuid "../../shared/Uuid";
import RateLimit "../../shared/RateLimit";
import Admin "../../shared/Admin";
import Canisters "../../shared/Canisters";
import ThresholdCost "../../shared/ThresholdCost";
import Inspect "../../shared/Inspect";
import ApiDoc "../ApiDoc";
import Types "../Types";

mixin (
  canisterIds : Types.CanisterIds,
  fetchProperty : Text -> async { #ok : Types.PropFacts; #missing; #unavailable },
  levelText : { #Unverified; #PendingReview; #Basic; #Premium } -> Text,
  nextIds : () -> async (Text, Text),
  requireActive : Principal -> Result.Result<(), Types.Error>,
  validateBillsSummary : Types.BillsSummary -> ?Text,
  validateSelfReported : (?[Types.RoomInput], [Types.RecurringServiceInput]) -> ?Text,
  linkCounts : Text -> (Nat, Nat),
  isAdmin : Principal -> Bool,
  fetchJobs : Text -> async ?[Types.JobRec],
  jobsToInputs : [Types.JobRec] -> [Types.JobInput],
  fetchCloseouts : Text -> async ?[Types.CloseoutRec],
  links : Map.Map<Text, Types.ShareLink>,
  propertyTypeText : { #SingleFamily; #Condo; #Townhouse; #MultiFamily } -> Text,
  snapshots : Map.Map<Text, Types.ReportSnapshot>,
  snapshotsByCreator : Index.Index,
  billsSummaries : Map.Map<Text, Types.BillsSummary>,
  closeoutSummaries : Map.Map<Text, Types.CloseoutSummary>,
  reportScores : Map.Map<Text, Nat>,
  attest : (Text, Text) -> async* (),
  MAX_LINKS_PER_PROPERTY : Nat,
  closeoutSummary : ([Types.JobRec], [Types.CloseoutRec]) -> Types.CloseoutSummary,
  totalAmount : [Types.JobInput] -> Nat,
  linksIndexes : [Index.Keyed<Types.ShareLink>],
  reportMessage : (Types.ReportSnapshot, Types.ShareLink, ?Nat) -> Text,
  MAX_LINKS_PER_PROPERTY_DAY : Nat,
  countVerified : [Types.JobInput] -> Nat,
  applyDisclosure : (Types.ReportSnapshot, Types.ShareLink) -> Types.ReportSnapshot,
  countDiy : [Types.JobInput] -> Nat,
  countPermits : [Types.JobInput] -> Nat,
  SNAPSHOT_SCHEMA_VERSION : Nat
) {
  // ─── Core: Generate Report ────────────────────────────────────────────────────

  /// Create an immutable snapshot and issue a share link.
  ///
  /// Rejects with #UnverifiedProperty if the property canister is configured
  /// and the property has not reached #Basic or #Premium verification.
  /// This prevents unverified homeowners from sharing "official" HomeGentic
  /// reports with buyers or insurers.
  ///
  /// Pass expiryDays = null for a link that never expires.
  /// Generate a certified property history snapshot and issue a share link.
  ///
  /// Candid evolution note: params 1-6 match the original signature exactly.
  /// Params 7-11 are NEW and placed at the END as opt types so that callers
  /// built against the previous 6-param interface continue to work — Candid
  /// fills missing trailing opt args with null on the receiving end.
  ///
  ///   7. rooms            — room digital-twin data (null → no room section)
  ///   8. hideAmounts      — redact job costs in getReport response
  ///   9. hideContractors  — redact contractor names
  ///  10. hidePermits      — redact permit numbers
  ///  11. hideDescriptions — redact job description text
  ///  12. billsSummary     — owner-chosen monthly cost averages (see getBillsSummary)
  public shared (msg) func generateReport(
    propertyId : Text,
    property : Types.PropertyInput,
    jobs : [Types.JobInput],
    recurringServices : [Types.RecurringServiceInput],
    expiryDays : ?Nat,
    visibility : Types.VisibilityLevel,
    rooms : ?[Types.RoomInput], // opt — null for pre-1.4.7 callers
    hideAmounts : ?Bool, // opt — null treated as false
    hideContractors : ?Bool,
    hidePermits : ?Bool,
    hideDescriptions : ?Bool,
    billsSummary : ?Types.BillsSummary // opt — null / omitted = no cost summary
  ) : async Result.Result<Types.ShareLink, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if Text.size(propertyId) == 0 { return #err(#InvalidInput("propertyId cannot be empty")) };
    if Text.size(propertyId) > 100 { return #err(#InvalidInput("propertyId too long")) };
    switch billsSummary {
      case ?b { switch validateBillsSummary(b) { case ?m { return #err(#InvalidInput(m)) } case null {} } }
      case null {}
    };
    switch validateSelfReported(rooms, recurringServices) { case ?m { return #err(#InvalidInput(m)) } case null {} };
    // J-2/H-3: `property` and `jobs` are accepted for Candid compatibility but
    // IGNORED — property facts, the verification level and the job list
    // (amounts, permits, verified flags) are read from the property and job
    // canisters below. Only redaction choices, rooms and recurring services
    // come from the caller (schemaVersion 3 marks this).
    ignore property;
    ignore jobs;

    // M-5: cheap early cap check (re-checked after the awaits).
    do {
      let (total0, recent0) = linkCounts(propertyId);
      if total0 >= MAX_LINKS_PER_PROPERTY or recent0 >= MAX_LINKS_PER_PROPERTY_DAY {
        return #err(#InvalidInput("Report limit reached for this property; try again later"))
      }
    };

    // ── Authoritative property record + owner-only gate ─────────────────────
    let prop = switch (await fetchProperty(propertyId)) {
      case #missing { return #err(if isAdmin(msg.caller) { #NotFound } else { #NotAuthorized }) }
      case #unavailable { return #err(#Unavailable(Canisters.unavailable("property"))) }
      case #ok(p) { p }
    };
    if prop.owner != msg.caller and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let level = levelText(prop.verificationLevel);
    // Allow-list the verified levels (reviewing-motoko T1): a level added
    // later stays unsigned until it is listed here.
    switch prop.verificationLevel { case #Basic or #Premium {} case _ { return #err(#UnverifiedProperty) } };

    // ── Authoritative job list ──────────────────────────────────────────────
    let jobRecs : [Types.JobRec] = switch (await fetchJobs(propertyId)) {
      case null { return #err(#Unavailable("Could not load job history; try again later")) }
      case ?js { js }
    };
    let onChainJobs : [Types.JobInput] = jobsToInputs(jobRecs);
    let closeout : ?Types.CloseoutSummary = switch (await fetchCloseouts(propertyId)) {
      case ?cs { ?closeoutSummary(jobRecs, cs) }
      case null { null }
    };

    let (snapshotId, token) = await nextIds();
    let now = Time.now();

    // Re-check state after the awaits (TOCTOU).
    do {
      let (total1, recent1) = linkCounts(propertyId);
      if total1 >= MAX_LINKS_PER_PROPERTY or recent1 >= MAX_LINKS_PER_PROPERTY_DAY {
        return #err(#InvalidInput("Report limit reached for this property; try again later"))
      }
    };
    if links.get(token) != null or snapshots.get(snapshotId) != null {
      return #err(#InvalidInput("ID collision, retry"))
    };

    let snapshot : Types.ReportSnapshot = {
      snapshotId;
      propertyId;
      generatedBy = msg.caller;
      address = prop.address;
      city = prop.city;
      state = prop.state;
      zipCode = prop.zipCode;
      propertyType = propertyTypeText(prop.propertyType);
      yearBuilt = prop.yearBuilt;
      squareFeet = prop.squareFeet;
      verificationLevel = level;
      jobs = onChainJobs;
      recurringServices;
      rooms; // owner-supplied (self-reported) — null for old callers
      totalAmountCents = totalAmount(onChainJobs);
      verifiedJobCount = countVerified(onChainJobs);
      diyJobCount = countDiy(onChainJobs);
      permitCount = countPermits(onChainJobs);
      generatedAt = now;
      schemaVersion = ?SNAPSHOT_SCHEMA_VERSION
    };
    snapshots.add(snapshotId, snapshot);
    Index.add(snapshotsByCreator, snapshot.generatedBy.toText(), snapshotId);
    switch billsSummary {
      case ?b { if b.lines.size() > 0 { billsSummaries.add(snapshotId, b) } }
      case null {}
    };
    switch closeout { case ?c { closeoutSummaries.add(snapshotId, c) } case null {} };

    let expiresAt : ?Time.Time = switch expiryDays {
      case null { null }
      case ?days { ?(now + (days * 24 * 3600 * 1_000_000_000)) }
    };

    let link : Types.ShareLink = {
      token;
      snapshotId;
      propertyId;
      createdBy = msg.caller;
      expiresAt;
      visibility;
      viewCount = 0;
      isActive = true;
      createdAt = now;
      hideAmounts; // already ?Bool — passed through as-is
      hideContractors;
      hidePermits;
      hideDescriptions
    };
    Index.put(links, linksIndexes, token, link);

    // The on-chain score at this moment, then a signature over what this
    // link shows. Both are best-effort: the report is already saved.
    let score : ?Nat = if Text.size(canisterIds.marketCanisterId) == 0 { null } else {
      let marketActor = actor (canisterIds.marketCanisterId) : actor { computePropertyScore : (Text) -> async ?Nat };
      try { await marketActor.computePropertyScore(propertyId) } catch _ { null }
    };
    switch score { case ?n { reportScores.add(snapshotId, n) } case null {} };
    await* attest("report:" # snapshotId, reportMessage(applyDisclosure(snapshot, link), link, score));
    #ok(link)
  }

}
