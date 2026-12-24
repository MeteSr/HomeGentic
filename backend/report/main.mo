/**
 * HomeGentic Report Canister
 *
 * Generates certified property history snapshots and manages share links.
 *
 * Flow:
 *   1. Homeowner calls generateReport(propertyData, jobs, options)
 *   2. Canister stores the snapshot, issues a share token, and signs what the
 *      link shows with a threshold Ed25519 key (see "Signed attestations")
 *   3. Anyone with the token calls getReport(token) to read the snapshot
 *   4. Homeowner can revoke links or set expiry
 *
 * Snapshots are immutable once created — buyers see the property state
 * exactly as it was when the homeowner generated the report.
 */

import Array "mo:core/Array";
import Blob "mo:core/Blob";
import Char "mo:core/Char";
import Cycles "mo:core/Cycles";
import Debug "mo:core/Debug";
import Error "mo:core/Error";
import Map "mo:core/Map";
import Int "mo:core/Int";
import Nat "mo:core/Nat";
import Nat8 "mo:core/Nat8";
import Option "mo:core/Option";
import Principal "mo:core/Principal";
import Random "mo:core/Random";
import Result "mo:core/Result";
import Text "mo:core/Text";
import Time "mo:core/Time";
import ServiceTypes "../shared/ServiceType";
import ServiceSubtypes "../shared/ServiceSubtype";
import Index "../shared/Index";
import Uuid "../shared/Uuid";
import RateLimit "../shared/RateLimit";
import Admin "../shared/Admin";
import Canisters "../shared/Canisters";
import ThresholdCost "../shared/ThresholdCost";
import Inspect "../shared/Inspect";

import Types "Types";
import GenerateMixin "mixins/Generate";
import ViewMixin "mixins/View";
import ShareLinksMixin "mixins/ShareLinks";
import AccountDeletionMixin "mixins/AccountDeletion";
import AdminMixin "mixins/Admin";
import RiskProfileMixin "mixins/RiskProfile";
import ScoreCertificateMixin "mixins/ScoreCertificate";
import AttestationMixin "mixins/Attestation";

actor Report {

  // ─── Input Types ──────────────────────────────────────────────────────────────
  // generateReport ignores the caller-supplied PropertyInput and JobInput list
  // (J-2/H-3) and rebuilds both on-chain; the types stay for Candid and for the
  // stored snapshot. Rooms and recurring services are still owner-supplied.

  public type JobInput = Types.JobInput;

  public type RecurringServiceInput = Types.RecurringServiceInput;

  public type RoomInput = Types.RoomInput;

  public type PropertyInput = Types.PropertyInput;

  // ─── Cert Types ───────────────────────────────────────────────────────────────

  public type CertRecord = Types.CertRecord;

  // ─── Stored Types ─────────────────────────────────────────────────────────────

  public type VisibilityLevel = Types.VisibilityLevel;

  public type BillsCategory = Types.BillsCategory;

  public type BillsBasis = Types.BillsBasis;

  public type BillsSummaryLine = Types.BillsSummaryLine;

  public type BillsSummary = Types.BillsSummary;

  public type PermitCounts = Types.PermitCounts;
  public type CloseoutSummary = Types.CloseoutSummary;
  public type CloseoutView = Types.CloseoutView;

  public type ReportSnapshot = Types.ReportSnapshot;

  public type ShareLink = Types.ShareLink;

  public type Error = Types.Error;

  public type Metrics = Types.Metrics;

  // ─── Stable State ─────────────────────────────────────────────────────────────

  private var isPaused : Bool;
  private var pauseExpiryNs : ?Int;
  private var adminListEntries : [Principal];
  private var adminInitialized : Bool;
  /// H-20: Bootstrap nonce — must be set via setBootstrapNonce() before the
  /// first addAdmin() call. Consumed on first successful use.
  private var bootstrapNonce : ?Text;
  private var trustedCanisterEntries : [Principal];
  private var auditCanisterId : ?Principal;
  /// 14.4.3 — bump when the snapshot schema changes.
  /// 3 = property facts and the job list are read on-chain from the property
  ///     and job canisters (J-2/H-3); rooms and recurring services are still
  ///     owner-supplied (self-reported).
  private transient let SNAPSHOT_SCHEMA_VERSION : Nat = 3;
  private var propCanisterId : Text;

  // Cert state — new; starts empty so no migration needed.

  /// M-4/M-5: per-property daily windows (count, windowStart) for
  /// generateRiskProfile and issueCert.
  private let riskWindowByProperty : Map.Map<Text, (Nat, Int)>;
  private let certWindowByProperty : Map.Map<Text, (Nat, Int)>;

  // ─── Stable State ────────────────────────────────────────────────────────────

  private let snapshots : Map.Map<Text, ReportSnapshot>;
  private let links : Map.Map<Text, ShareLink>;

  // Secondary indexes over `links` (transient, rebuilt on every upgrade).
  // Writes go through Index.put / Index.delete so they stay in step.
  private transient let linksByProperty = Index.empty();
  /// CD-6: deleteMyData finds the caller's snapshots and links by index.
  private transient let linksByCreator = Index.empty();
  private transient let linksBySnapshot = Index.empty();
  private transient let linksIndexes : [Index.Keyed<ShareLink>] = Index.indexed(links, [
    (linksByProperty, func(r : ShareLink) : ?Text { ?r.propertyId }),
    (linksByCreator, func(r : ShareLink) : ?Text { ?r.createdBy.toText() }),
    (linksBySnapshot, func(r : ShareLink) : ?Text { ?r.snapshotId }),
  ]);
  private transient let snapshotsByCreator = Index.build(snapshots, func(r : ReportSnapshot) : ?Text { ?r.generatedBy.toText() });
  private let certs : Map.Map<Text, CertRecord>;
  /// Keyed by snapshotId. Kept out of ReportSnapshot, which lives in a Map
  /// (invariant), so adding a field there would need an explicit migration.
  private let billsSummaries : Map.Map<Text, BillsSummary>;
  /// #716: snapshotId → close-out summary (same reason as billsSummaries).
  private let closeoutSummaries : Map.Map<Text, CloseoutSummary>;
  /// #716: contractor jobs above this amount are counted for lien waivers.
  /// Florida generally requires a Notice of Commencement on direct contracts
  /// over $2,500; HomeGentic uses the same line for "larger jobs".
  private transient let LARGE_JOB_CENTS : Nat = 250_000;

  /// Owners who turned off "Public HomeGentic Report" in Settings → Privacy.
  /// While they're in here every #Public link they created behaves as
  /// #BuyerOnly (viewers must sign in); turning it back on restores them.
  private let publicReportsOff : Map.Map<Principal, ()>;

  // ─── Signed attestations ─────────────────────────────────────────────────────
  public type Attestation = Types.Attestation;
  /// "test_key_1" until deploy.sh sets "key_1" on mainnet (like quote/market's vetKD key).
  private var attestKeyName : Text;
  /// "report:<snapshotId>" / "cert:<certId>" → attestation.
  private let attestations : Map.Map<Text, Attestation>;
  /// keyName → this canister's derived public key (cached; it never changes).
  private let attestPublicKeys : Map.Map<Text, Blob>;
  /// snapshotId → the on-chain score (market.computePropertyScore) when the report was made.
  private let reportScores : Map.Map<Text, Nat>;

  // ─── Private Helpers ──────────────────────────────────────────────────────────

  // ─── Rate Limit (cycle-drain protection) ────────────────────────────────────

  private let updateCallLimits : Map.Map<Text, (Nat, Int)>;
  /// Admin-adjustable rate limit — default 30/min.
  private var maxUpdatesPerMin : Nat;
  // ── Ingress inspection ────────────────────────────────────────────────────
  /// Refuse anonymous, empty and oversized ingress before it is charged
  /// (shared/Inspect.mo, cycle-drain CD-5). Only `generateReport` may send up to
  /// MAX_UPLOAD_ARG_BYTES; everything else is capped at MAX_ARG_BYTES. Every
  /// public method is listed: the compiler rejects an inspect that misses one,
  /// so a new method has to be added here. Each method keeps its own checks.
  system func inspect({
    caller : Principal;
    arg : Blob;
    msg : {
      #addAdmin : Any;
      #addTrustedCanister : Any;
      #deleteMyData : Any;
      #findPublicReport : Any;
      #generateReport : Any;
      #generateRiskProfile : Any;
      #getAllowPublicReports : Any;
      #getApiDoc : Any;
      #getAttestationKey : Any;
      #getBillsSummary : Any;
      #getCertAttestation : Any;
      #getMetrics : Any;
      #getMyReports : Any;
      #getReport : Any;
      #getReportAttestation : Any;
      #getReportCloseout : Any;
      #getReportScore : Any;
      #getRiskProfile : Any;
      #getTrustedCanisters : Any;
      #hasActivePublicShareLink : Any;
      #issueCert : Any;
      #listShareLinks : Any;
      #pause : Any;
      #propertyTransferred : Any;
      #refreshAttestationKey : Any;
      #removeAdmin : Any;
      #removeTrustedCanister : Any;
      #revokeShareLink : Any;
      #setAllowPublicReports : Any;
      #setAttestationKeyName : Any;
      #setAuditCanisterId : Any;
      #setBootstrapNonce : Any;
      #setMarketCanisterId : Any;
      #setPropertyCanisterId : Any;
      #setRiskJobCanisterId : Any;
      #setSensorCanisterId : Any;
      #setUpdateRateLimit : Any;
      #unpause : Any;
      #verifyCert : Any
    }
  }) : Bool {
    // CD-19 (cycle-drain audit 2026-12-16; every plain query since 2026-12-17):
    // clients call these as queries, which cost us nothing. Sent as an update,
    // one would run on every replica at our expense, so it is refused here.
    switch msg {
      case (#getBillsSummary _ or #getReportCloseout _ or #hasActivePublicShareLink _
        or #findPublicReport _ or #getAllowPublicReports _ or #getMyReports _
        or #getTrustedCanisters _ or #getRiskProfile _ or #verifyCert _
        or #getReportAttestation _ or #getReportScore _ or #getCertAttestation _
        or #getAttestationKey _ or #getMetrics _ or #getApiDoc _) { return false }
      case _ {}
    };
    // A caller that has used its per-minute update allowance is refused before
    // the ingress fee is charged. The methods would refuse it anyway.
    if overUpdateLimit(caller) { return false };
    // CD-26: 64 KiB for methods that take free text, records or lists, 8 KiB
    // for the rest (scripts/ci/inspect-gate.mjs sorts them by parameter type).
    let max = switch msg {
      case #generateReport(_) { Inspect.MAX_UPLOAD_ARG_BYTES }
      // Buyers open shared links signed out, and getReport is an update (it
      // counts the view), so it is the one method an anonymous caller may
      // reach. Its argument is a share token: a short cap keeps junk cheap.
      // The method itself refuses sign-in-only links to anonymous callers.
      case #getReport(_) { return arg.size() > 0 and arg.size() <= Inspect.MAX_TOKEN_ARG_BYTES }
      case #generateRiskProfile(_) or #issueCert(_) { Inspect.MAX_ARG_BYTES }
      case _ { Inspect.MAX_SMALL_ARG_BYTES }
    };
    Inspect.accept(caller, arg, max)
  };

  private func tryConsumeUpdateSlot(caller : Principal) : Bool {
    if isAdmin(caller) or isTrustedCanister(caller) { return true };
    RateLimit.tryConsume(updateCallLimits, caller.toText(), Time.now(), maxUpdatesPerMin)
  };

  /// Read-only twin of tryConsumeUpdateSlot for `system func inspect`: true
  /// when the caller has already used this minute's update allowance.
  private func overUpdateLimit(caller : Principal) : Bool {
    if isAdmin(caller) or isTrustedCanister(caller) { return false };
    RateLimit.isOver(updateCallLimits, caller.toText(), Time.now(), maxUpdatesPerMin)
  };

  private func isAdmin(p : Principal) : Bool {
    Admin.contains(adminListEntries, p)
  };

  private func isTrustedCanister(p : Principal) : Bool {
    Admin.contains(trustedCanisterEntries, p)
  };

  private func requireActive(caller : Principal) : Result.Result<(), Error> {
    if caller.isAnonymous() { return #err(#NotAuthorized) };
    if Admin.pausedNow(isPaused, pauseExpiryNs, Time.now()) { return #err(#Paused) };
    if not tryConsumeUpdateSlot(caller) {
      return #err(#RateLimited)
    };
    #ok(())
  };

  /// Convert a Blob to a lowercase hex string.
  private func blobToHex(b : Blob) : Text {
    let hex = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'a', 'b', 'c', 'd', 'e', 'f'];
    let bytes = b.toArray();
    var result = "";
    for byte in bytes.values() {
      let n = byte.toNat();
      result #= hex[n / 16].toText();
      result #= hex[n % 16].toText()
    };
    result
  };

  /// Generate a random snapshot ID (UUID v4) and share token.
  /// L-2: the two come from disjoint halves of the 32-byte random blob, so a
  /// snapshotId reveals nothing about the bearer token.
  private func nextIds() : async (Text, Text) {
    let bytes = Blob.toArray(await Random.blob());
    let sid = Uuid.fromBlob(bytes.sliceToArray(0, 16).toBlob());
    let tok = "RPT_" # blobToHex(bytes.sliceToArray(16, 32).toBlob());
    (sid, tok)
  };

  // ─── On-chain sources (J-2/H-3/H-4/M-4) ─────────────────────────────────────

  private transient let DAY_NS : Int = 24 * 3600 * 1_000_000_000;

  /// M-5: caps on share links / snapshots per property.
  private transient let MAX_LINKS_PER_PROPERTY : Nat = 200;
  private transient let MAX_LINKS_PER_PROPERTY_DAY : Nat = 10;
  private transient let MAX_RISK_PER_PROPERTY_DAY : Nat = 20;
  private transient let MAX_CERTS_PER_PROPERTY_DAY : Nat = 5;
  private transient let MAX_ROOMS : Nat = 100;
  private transient let MAX_RECURRING : Nat = 50;
  private transient let MAX_FIELD_CHARS : Nat = 200;
  private transient let MAX_CERT_PAYLOAD_CHARS : Nat = 8_192;

  type PropFacts = Types.PropFacts;

  type JobRec = Types.JobRec;

  private func levelText(l : { #Unverified; #PendingReview; #Basic; #Premium }) : Text {
    switch l { case #Unverified { "Unverified" } case #PendingReview { "PendingReview" } case #Basic { "Basic" } case #Premium { "Premium" } }
  };

  private func propertyTypeText(t : { #SingleFamily; #Condo; #Townhouse; #MultiFamily }) : Text {
    switch t { case #SingleFamily { "SingleFamily" } case #Condo { "Condo" } case #Townhouse { "Townhouse" } case #MultiFamily { "MultiFamily" } }
  };

  /// Fetch the property record from the property canister (report is a
  /// trusted canister there). #missing = not wired or not found;
  /// #unavailable = the property canister didn't answer (M-4), which callers
  /// report as #Unavailable rather than as a permission denial.
  private func fetchProperty(propertyId : Text) : async { #ok : PropFacts; #missing; #unavailable } {
    if Text.size(propCanisterId) == 0 { return #missing };
    let propActor = actor (propCanisterId) : actor {
      getProperty : query (Text) -> async { #ok : PropFacts; #err : Any }
    };
    try {
      switch (await propActor.getProperty(propertyId)) { case #ok(p) { #ok(p) } case #err(_) { #missing } }
    } catch _ { #unavailable }
  };

  /// Fetch every job for the property from the job canister (report must be a
  /// trusted canister there). null = not wired or call failed.
  ///
  /// R2: jobs whose contractor signature came from an unverified contractor
  /// profile (job.getUnattestedJobIds) come back with verified = false, so
  /// they don't count as verified in snapshots or risk profiles.
  private func fetchJobs(propertyId : Text) : async ?[JobRec] {
    if Text.size(riskJobCanisterId) == 0 { return null };
    let jobActor = actor (riskJobCanisterId) : actor {
      getJobsForProperty : (Text) -> async { #ok : [JobRec]; #err : Any };
      getUnattestedJobIds : query (Text) -> async [Text]
    };
    try {
      let js = switch (await jobActor.getJobsForProperty(propertyId)) { case #ok(js) { js } case #err(_) { return null } };
      let unattested = await jobActor.getUnattestedJobIds(propertyId);
      if unattested.size() == 0 { return ?js };
      ?js.map(func(j) {
        if not j.verified or Option.isNull(unattested.find(func(id) { id == j.id })) { j }
        else { { j with verified = false } }
      })
    } catch _ { null }
  };

  type PaperRec = Types.PaperRec;
  type CloseoutRec = Types.CloseoutRec;

  /// #716: the job canister's close-outs for a property. Null when it isn't
  /// wired or doesn't answer (the report is still made, without a summary).
  private func fetchCloseouts(propertyId : Text) : async ?[CloseoutRec] {
    if Text.size(riskJobCanisterId) == 0 { return null };
    let jobActor = actor (riskJobCanisterId) : actor {
      getCloseoutsForProperty : query (Text) -> async [CloseoutRec]
    };
    try { ?(await jobActor.getCloseoutsForProperty(propertyId)) } catch _ { null }
  };

  /// #716: count permits by status and larger contractor jobs with a waiver.
  /// Open or rejected proposals aren't part of the record.
  private func closeoutSummary(js : [JobRec], cs : [CloseoutRec]) : CloseoutSummary {
    var open = 0;
    var closed = 0;
    var expired = 0;
    var unrecorded = 0;
    var large = 0;
    var withWaiver = 0;
    for j in js.values() {
      if j.status != #PendingHomeownerApproval and j.status != #RejectedByHomeowner {
        let c = cs.find(func(c : CloseoutRec) : Bool { c.jobId == j.id });
        let status = switch c { case ?c { c.permitStatus } case null { null } };
        switch status {
          case ?#Open { open += 1 }
          case ?#Closed { closed += 1 }
          case ?#Expired { expired += 1 }
          case null { if j.permitNumber != null { unrecorded += 1 } }
        };
        if not j.isDiy and j.amount > LARGE_JOB_CENTS {
          large += 1;
          let hasWaiver = switch c {
            case ?c { c.papers.any(func(p : PaperRec) : Bool { p.kind == #FinalLienWaiver }) }
            case null { false }
          };
          if hasWaiver { withWaiver += 1 }
        }
      }
    };
    {
      permits = { open; closed; expired; unrecorded };
      largeJobs = large;
      largeJobsWithWaiver = withWaiver;
      thresholdCents = LARGE_JOB_CENTS
    }
  };

  /// Frontend display label for a service type (matches serviceTypes.ts).
  private func serviceLabel(s : ServiceTypes.ServiceType) : Text {
    switch s {
      case #GeneralHandyman { "General Handyman" }
      case #Pest { "Pest Control" }
      case #KitchenRemodel { "Kitchen Remodel" }
      case #BathroomRemodel { "Bathroom Remodel" }
      case _ { ServiceTypes.toText(s) }
    }
  };

  /// #721: an #Other job titled with a subtype ("Septic") shows under it, as
  /// the web app shows it (jobServiceLabel in serviceTypes.ts).
  private func jobServiceLabel(j : JobRec) : Text {
    switch j.serviceType {
      case #Other { switch ServiceSubtypes.labelOf(j.title) { case ?l { l } case null { "Other" } } }
      case s { serviceLabel(s) }
    }
  };

  private func pad2(n : Nat) : Text { if n < 10 { "0" # n.toText() } else { n.toText() } };

  /// Nanosecond timestamp → "YYYY-MM-DD" (UTC; Hinnant's civil_from_days).
  private func isoDate(ns : Int) : Text {
    let days : Int = if ns >= 0 { ns / DAY_NS } else { (ns - DAY_NS + 1) / DAY_NS };
    let z : Int = days + 719_468;
    let era : Int = (if z >= 0 { z } else { z - 146_096 }) / 146_097;
    let doe : Int = z - era * 146_097;
    let yoe : Int = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy : Int = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp : Int = (5 * doy + 2) / 153;
    let d : Int = doy - (153 * mp + 2) / 5 + 1;
    let m : Int = if mp < 10 { mp + 3 } else { mp - 9 };
    let y : Int = yoe + era * 400 + (if m <= 2 { 1 } else { 0 });
    y.toText() # "-" # pad2(Int.abs(m)) # "-" # pad2(Int.abs(d))
  };

  private func statusText(j : JobRec) : Text {
    switch j.status {
      case #Pending { "pending" }
      case #InProgress { "in_progress" }
      case #Completed { "completed" }
      case #Verified { "verified" }
      case #PendingHomeownerApproval { "pending_homeowner_approval" }
      case #RejectedByHomeowner { "rejected_by_homeowner" }
    }
  };

  /// Job record (on-chain) → snapshot JobInput. Proposals the homeowner has not
  /// approved (or rejected) are left out.
  private func jobsToInputs(js : [JobRec]) : [JobInput] {
    let kept = js.filter(func(j) {
      j.status != #PendingHomeownerApproval and j.status != #RejectedByHomeowner
    });
    kept.map(func(j) {
      {
        serviceType = jobServiceLabel(j);
        description = j.description;
        contractorName = j.contractorName;
        amountCents = j.amount;
        date = isoDate(j.completedDate);
        isDiy = j.isDiy;
        permitNumber = j.permitNumber;
        warrantyMonths = j.warrantyMonths;
        isVerified = j.verified;
        status = statusText(j)
      }
    })
  };

  /// Sliding one-day per-property counter. Returns false when over `max`.
  private func consumePropertySlot(m : Map.Map<Text, (Nat, Int)>, propertyId : Text, max : Nat) : Bool {
    let now = Time.now();
    switch m.get(propertyId) {
      case null { m.add(propertyId, (1, now)); true }
      case ?(count, start) {
        if now - start >= DAY_NS { m.add(propertyId, (1, now)); true }
        else if count >= max { false }
        else { m.add(propertyId, (count + 1, start)); true }
      }
    }
  };

  /// Whether consumePropertySlot would refuse, without using a slot. Lets a
  /// method refuse before its inter-canister calls (CD-13).
  private func propertySlotFull(m : Map.Map<Text, (Nat, Int)>, propertyId : Text, max : Nat) : Bool {
    switch m.get(propertyId) {
      case ?(count, start) { Time.now() - start < DAY_NS and count >= max }
      case null { false }
    }
  };

  /// M-5: (total links, links created in the last 24h) for a property.
  private func linkCounts(propertyId : Text) : (Nat, Nat) {
    let now = Time.now();
    var total = 0;
    var recent = 0;
    for l in Index.records(linksByProperty, propertyId, links) {
      total += 1;
      if now - l.createdAt < DAY_NS { recent += 1 }
    };
    (total, recent)
  };

  private func validateSelfReported(rooms : ?[RoomInput], recurring : [RecurringServiceInput]) : ?Text {
    if recurring.size() > MAX_RECURRING { return ?"too many recurring services" };
    for r in recurring.values() {
      if (Text.size(r.serviceType) > MAX_FIELD_CHARS or Text.size(r.providerName) > MAX_FIELD_CHARS
        or Text.size(r.frequency) > MAX_FIELD_CHARS or Text.size(r.status) > MAX_FIELD_CHARS
        or Text.size(r.startDate) > 10) { return ?"recurring service field too long" };
      switch r.lastVisitDate { case ?d { if Text.size(d) > 10 { return ?"recurring service field too long" } } case null {} }
    };
    switch rooms {
      case null {}
      case ?rs {
        if rs.size() > MAX_ROOMS { return ?"too many rooms" };
        for r in rs.values() {
          if (Text.size(r.name) > MAX_FIELD_CHARS or Text.size(r.floorType) > MAX_FIELD_CHARS
            or Text.size(r.paintColor) > MAX_FIELD_CHARS or Text.size(r.paintBrand) > MAX_FIELD_CHARS
            or Text.size(r.paintCode) > MAX_FIELD_CHARS) { return ?"room field too long" }
        }
      }
    };
    null
  };

  /// JSON string literal (with quotes) for arbitrary text.
  private func jsonStr(t : Text) : Text {
    var out = "\"";
    for c in t.chars() {
      if c == '\"' { out #= "\\\"" }
      else if c == '\\' { out #= "\\\\" }
      else if c == '\n' { out #= "\\n" }
      else if c == '\r' { out #= "\\r" }
      else if c == '\t' { out #= "\\t" }
      else if c.toNat32() < 0x20 { out #= " " }
      else { out #= c.toText() }
    };
    out # "\""
  };

  // ─── Attestation helpers ─────────────────────────────────────────────────────

  type SchnorrAlgorithm = Types.SchnorrAlgorithm;
  type SchnorrKeyId = Types.SchnorrKeyId;

  transient let thresholdSigner : actor {
    schnorr_public_key : ({ canister_id : ?Principal; derivation_path : [Blob]; key_id : SchnorrKeyId })
      -> async { public_key : Blob; chain_code : Blob };
    sign_with_schnorr : ({ message : Blob; derivation_path : [Blob]; key_id : SchnorrKeyId })
      -> async { signature : Blob }
  } = actor "aaaaa-aa";

  /// Domain separator: keys derived on this path sign nothing but attestations.
  private transient let ATTEST_PATH : [Blob] = ["hg-attest-v1".encodeUtf8()];

  /// sign_with_schnorr fee, as the IC prices it for this key. Unused cycles are refunded.
  private func attestSignCycles(name : Text) : Nat { ThresholdCost.schnorrEd25519(name) };

  private func attestPublicKey(name : Text) : async* Blob {
    switch attestPublicKeys.get(name) {
      case ?k { k }
      case null {
        let r = await thresholdSigner.schnorr_public_key({
          canister_id = null;
          derivation_path = ATTEST_PATH;
          key_id = { algorithm = #ed25519; name }
        });
        attestPublicKeys.add(name, r.public_key);
        r.public_key
      }
    }
  };

  /// Sign `message` and store it under `ref`. Never fails the caller: if
  /// signing is unavailable (no key on a local replica, out of cycles) the
  /// record is kept unsigned and the pages say so.
  /// M-3 (2026-10-28 audit): canister-wide cap on threshold signatures per
  /// day (~26B cycles each on key_1), so a crowd of throwaway accounts can't
  /// drain cycles. Past it, records are kept unsigned, as when signing is down.
  /// Transient: a counter that resets on upgrade (reviewing-motoko S2).
  /// CD-18 (cycle-drain audit 2026-12-16): 500 (~$17.6/day at most) is now
  /// 100, so the three threshold-key budgets (quote 100, market 50, report
  /// 100) together stay under ~$9/day.
  private transient let MAX_ATTESTS_PER_DAY : Nat = 100;
  private transient var attestDay : Int = 0;
  private transient var attestsToday : Nat = 0;

  private func takeAttestSlot() : Bool {
    let day = Time.now() / 86_400_000_000_000;
    if day != attestDay { attestDay := day; attestsToday := 0 };
    if attestsToday >= MAX_ATTESTS_PER_DAY { return false };
    attestsToday += 1;
    true
  };

  private func attest(ref : Text, message : Text) : async* () {
    let name = attestKeyName;
    if not takeAttestSlot() {
      Debug.print("attest " # ref # " skipped: daily signing budget used");
      return
    };
    // Attaching more cycles than the canister holds would trap after the
    // record is saved; skip signing instead and leave it unsigned.
    if Cycles.balance() < 2 * attestSignCycles(name) {
      Debug.print("attest " # ref # " skipped: low cycles");
      return
    };
    try {
      let publicKey = await* attestPublicKey(name);
      let r = await (with cycles = attestSignCycles(name)) thresholdSigner.sign_with_schnorr({
        message = message.encodeUtf8();
        derivation_path = ATTEST_PATH;
        key_id = { algorithm = #ed25519; name }
      });
      attestations.add(ref, { message; signature = r.signature; publicKey; keyName = name; signedAt = Time.now() })
    } catch e {
      Debug.print("attest " # ref # " failed: " # e.message())
    }
  };

  private func jsonBool(b : Bool) : Text { if b { "true" } else { "false" } };
  private func jsonOptText(t : ?Text) : Text { switch t { case ?v { jsonStr(v) } case null { "null" } } };
  private func jsonOptNat(n : ?Nat) : Text { switch n { case ?v { v.toText() } case null { "null" } } };

  /// The signed statement for one share link: the snapshot exactly as that
  /// link shows it. Fields the owner hid are left out (not zeroed), so the
  /// statement can't be read as "this job cost $0". Rooms and recurring
  /// services are owner-supplied and sit under "selfReported".
  private func reportMessage(snap : ReportSnapshot, link : ShareLink, score : ?Nat) : Text {
    let hideAmounts = link.hideAmounts.get(false);
    let hideContractors = link.hideContractors.get(false);
    let hidePermits = link.hidePermits.get(false);
    let hideDescriptions = link.hideDescriptions.get(false);
    var jobs = "";
    for j in snap.jobs.values() {
      var o = "{\"serviceType\":" # jsonStr(j.serviceType) # ",\"date\":" # jsonStr(j.date);
      if not hideDescriptions { o #= ",\"description\":" # jsonStr(j.description) };
      if not hideContractors { o #= ",\"contractorName\":" # jsonOptText(j.contractorName) };
      if not hideAmounts { o #= ",\"amountCents\":" # j.amountCents.toText() };
      if not hidePermits { o #= ",\"permitNumber\":" # jsonOptText(j.permitNumber) };
      o #= ",\"warrantyMonths\":" # jsonOptNat(j.warrantyMonths)
        # ",\"isDiy\":" # jsonBool(j.isDiy)
        # ",\"verified\":" # jsonBool(j.isVerified)
        # ",\"status\":" # jsonStr(j.status) # "}";
      jobs #= (if jobs == "" { "" } else { "," }) # o
    };
    var recurring = "";
    for r in snap.recurringServices.values() {
      recurring #= (if recurring == "" { "" } else { "," })
        # "{\"serviceType\":" # jsonStr(r.serviceType)
        # ",\"providerName\":" # jsonStr(r.providerName)
        # ",\"frequency\":" # jsonStr(r.frequency)
        # ",\"status\":" # jsonStr(r.status)
        # ",\"startDate\":" # jsonStr(r.startDate)
        # ",\"lastVisitDate\":" # jsonOptText(r.lastVisitDate)
        # ",\"totalVisits\":" # r.totalVisits.toText() # "}"
    };
    var rooms = "";
    for r in (snap.rooms.get([])).values() {
      rooms #= (if rooms == "" { "" } else { "," })
        # "{\"name\":" # jsonStr(r.name) # ",\"floorType\":" # jsonStr(r.floorType)
        # ",\"fixtureCount\":" # r.fixtureCount.toText() # "}"
    };
    "{\"type\":\"homegentic.report\",\"v\":1"
      # ",\"issuer\":" # jsonStr(selfPrincipal().toText())
      # ",\"snapshotId\":" # jsonStr(snap.snapshotId)
      # ",\"propertyId\":" # jsonStr(snap.propertyId)
      # ",\"generatedAtMs\":" # Int.toText(snap.generatedAt / 1_000_000)
      # ",\"property\":{\"address\":" # jsonStr(snap.address)
        # ",\"city\":" # jsonStr(snap.city)
        # ",\"state\":" # jsonStr(snap.state)
        # ",\"zipCode\":" # jsonStr(snap.zipCode)
        # ",\"propertyType\":" # jsonStr(snap.propertyType)
        # ",\"yearBuilt\":" # snap.yearBuilt.toText()
        # ",\"squareFeet\":" # snap.squareFeet.toText()
        # ",\"verificationLevel\":" # jsonStr(snap.verificationLevel) # "}"
      # ",\"score\":" # jsonOptNat(score)
      # ",\"hidden\":{\"amounts\":" # jsonBool(hideAmounts)
        # ",\"contractors\":" # jsonBool(hideContractors)
        # ",\"permits\":" # jsonBool(hidePermits)
        # ",\"descriptions\":" # jsonBool(hideDescriptions) # "}"
      # ",\"totals\":{\"jobs\":" # snap.jobs.size().toText()
        # ",\"verifiedJobs\":" # snap.verifiedJobCount.toText()
        # ",\"diyJobs\":" # snap.diyJobCount.toText()
        # ",\"permits\":" # snap.permitCount.toText()
        # (if hideAmounts { "" } else { ",\"amountCents\":" # snap.totalAmountCents.toText() }) # "}"
      # ",\"jobs\":[" # jobs # "]"
      # ",\"selfReported\":{\"recurringServices\":[" # recurring # "],\"rooms\":[" # rooms # "]}"
      # "}"
  };

  private transient let MAX_MONTHLY_CENTS : Nat = 100_000_000; // $1M/month — far beyond any household cost

  private func billsCategoryKey(c : BillsCategory) : Nat {
    switch c {
      case #Electric { 0 } case #Gas { 1 } case #Water { 2 } case #Internet { 3 } case #Telecom { 4 }
      case #OtherUtility { 5 } case #PropertyTax { 6 } case #HOA { 7 } case #HomeInsurance { 8 }
    }
  };

  private func validateBillsSummary(s : BillsSummary) : ?Text {
    if Text.size(s.asOf) != 10 { return ?"billsSummary.asOf must be YYYY-MM-DD" };
    if s.lines.size() > 9 { return ?"billsSummary has too many lines" };
    var seen : [Nat] = [];
    for l in s.lines.values() {
      let k = billsCategoryKey(l.category);
      if Option.isSome(seen.find(func(x) { x == k })) { return ?"billsSummary has a duplicate category" };
      seen := seen.concat([k]);
      if l.avgMonthlyCents > MAX_MONTHLY_CENTS { return ?"billsSummary amount out of range" };
      switch l.basis {
        case #Statements(n) { if n == 0 or n > 12 { return ?"billsSummary months must be 1-12" } }
        case #Scheduled {}
      }
    };
    null
  };

  private func isExpired(link : ShareLink) : Bool {
    switch link.expiresAt {
      case null { false }
      case ?expiry { Time.now() > expiry }
    }
  };

  private func totalAmount(jobs : [JobInput]) : Nat {
    var sum = 0;
    for j in jobs.values() { sum += j.amountCents };
    sum
  };

  private func countVerified(jobs : [JobInput]) : Nat {
    var n = 0;
    for j in jobs.values() { if j.isVerified { n += 1 } };
    n
  };

  private func countDiy(jobs : [JobInput]) : Nat {
    var n = 0;
    for j in jobs.values() { if j.isDiy { n += 1 } };
    n
  };

  private func countPermits(jobs : [JobInput]) : Nat {
    var n = 0;
    for j in jobs.values() {
      switch j.permitNumber {
        case ?_ { n += 1 }
        case null {}
      }
    };
    n
  };

  /// 14.2.3 — Apply disclosure flags stored on the ShareLink to the snapshot.
  /// Fields set to hide are replaced with empty/zero values before returning
  /// to the caller, ensuring disclosure is enforced on-chain rather than
  /// relying on the frontend to filter URL params.
  private func applyDisclosure(snap : ReportSnapshot, link : ShareLink) : ReportSnapshot {
    let doHideAmounts = link.hideAmounts.get(false);
    let doHideContractors = link.hideContractors.get(false);
    let doHidePermits = link.hidePermits.get(false);
    let doHideDescriptions = link.hideDescriptions.get(false);

    if (not doHideAmounts and not doHideContractors
      and not doHidePermits and not doHideDescriptions) {
      return snap // fast-path: nothing to hide
    };

    let filteredJobs : [JobInput] = snap.jobs.map(func(j) {
      {
        serviceType = j.serviceType;
        description = if doHideDescriptions { "" } else { j.description };
        contractorName = if doHideContractors { null } else { j.contractorName };
        amountCents = if doHideAmounts { 0 } else { j.amountCents };
        date = j.date;
        isDiy = j.isDiy;
        permitNumber = if doHidePermits { null } else { j.permitNumber };
        warrantyMonths = j.warrantyMonths;
        isVerified = j.isVerified;
        status = j.status
      }
    });

    {
      snapshotId = snap.snapshotId;
      propertyId = snap.propertyId;
      generatedBy = snap.generatedBy;
      address = snap.address;
      city = snap.city;
      state = snap.state;
      zipCode = snap.zipCode;
      propertyType = snap.propertyType;
      yearBuilt = snap.yearBuilt;
      squareFeet = snap.squareFeet;
      verificationLevel = snap.verificationLevel;
      jobs = filteredJobs;
      recurringServices = snap.recurringServices;
      rooms = snap.rooms;
      totalAmountCents = if doHideAmounts { 0 } else { snap.totalAmountCents };
      verifiedJobCount = snap.verifiedJobCount;
      diyJobCount = snap.diyJobCount;
      permitCount = if doHidePermits { 0 } else { snap.permitCount };
      generatedAt = snap.generatedAt;
      schemaVersion = snap.schemaVersion
    }
  };

  /// The visibility a link has right now: #Public links of an owner who
  /// turned public reports off need a signed-in viewer.
  private func effectiveVisibility(link : ShareLink) : VisibilityLevel {
    if link.visibility == #Public and publicReportsOff.containsKey(link.createdBy) { #BuyerOnly }
    else { link.visibility }
  };

  public type PublicReportMatch = Types.PublicReportMatch;
  private func auditLog(action : Text, subject : ?Principal, detail : Text) : async () {
    await* Canisters.auditLog(auditCanisterId, "report", action, subject, detail)
  };

  // ─── Risk Profile API (#278) ──────────────────────────────────────────────────

  public type SensorSummary = Types.SensorSummary;

  public type AlertSummary = Types.AlertSummary;

  public type RiskProfile = Types.RiskProfile;

  public type RiskProfileError = Types.RiskProfileError;

  // ─── Risk Profile Stable State ───────────────────────────────────────────────

  private var sensorCanisterId : Text;
  private var riskJobCanisterId : Text;
  /// R2: market canister — issueCert reads the on-chain score from
  /// market.computePropertyScore (report must be wired there with
  /// market.setReportCanisterId).
  private var marketCanisterId : Text;

  private let riskProfiles : Map.Map<Text, RiskProfile>;

  /// This canister's own principal, for the mixins.
  func selfPrincipal() : Principal { Principal.fromActor(Report) };

  // ─── Sibling canister IDs (M-5) ─────────────────────────────────────────────

  /// Re-read sibling IDs from icp-cli's PUBLIC_CANISTER_ID:<name> variables;
  /// see Canisters.envId. Runs on install and on every upgrade.
  func syncCanisterIds<system>() {
    auditCanisterId := Canisters.envPrincipal<system>("audit", auditCanisterId);
    propCanisterId := Canisters.envId<system>("property", propCanisterId);
    sensorCanisterId := Canisters.envId<system>("sensor", sensorCanisterId);
    riskJobCanisterId := Canisters.envId<system>("job", riskJobCanisterId);
    marketCanisterId := Canisters.envId<system>("market", marketCanisterId)
  };
  func readMarketCanisterId() : Text { marketCanisterId };
  include GenerateMixin(
    fetchProperty,
    levelText,
    nextIds,
    requireActive,
    validateBillsSummary,
    validateSelfReported,
    linkCounts,
    isAdmin,
    fetchJobs,
    jobsToInputs,
    fetchCloseouts,
    links,
    propertyTypeText,
    snapshots,
    snapshotsByCreator,
    billsSummaries,
    closeoutSummaries,
    readMarketCanisterId,
    reportScores,
    attest,
    MAX_LINKS_PER_PROPERTY,
    closeoutSummary,
    totalAmount,
    linksIndexes,
    reportMessage,
    MAX_LINKS_PER_PROPERTY_DAY,
    countVerified,
    applyDisclosure,
    countDiy,
    countPermits,
    SNAPSHOT_SCHEMA_VERSION
  );
  include ViewMixin(
    links,
    effectiveVisibility,
    isExpired,
    billsSummaries,
    closeoutSummaries,
    snapshots,
    linksIndexes,
    applyDisclosure
  );
  func readPropCanisterId() : Text { propCanisterId };
  include ShareLinksMixin(
    linksByProperty,
    links,
    requireActive,
    publicReportsOff,
    snapshotsByCreator,
    effectiveVisibility,
    isExpired,
    snapshots,
    isAdmin,
    linksIndexes,
    auditLog,
    riskProfiles,
    readPropCanisterId
  );
  include AccountDeletionMixin(
    requireActive,
    snapshotsByCreator,
    linksByCreator,
    linksBySnapshot,
    links,
    snapshots,
    billsSummaries,
    closeoutSummaries,
    reportScores,
    attestations,
    publicReportsOff,
    linksIndexes
  );
  func writePropCanisterId(v : Text) { propCanisterId := v };
  func readMaxUpdatesPerMin() : Nat { maxUpdatesPerMin };
  func writeMaxUpdatesPerMin(v : Nat) { maxUpdatesPerMin := v };
  func readAdminInitialized() : Bool { adminInitialized };
  func writeAdminInitialized(v : Bool) { adminInitialized := v };
  func readAdminListEntries() : [Principal] { adminListEntries };
  func writeAdminListEntries(v : [Principal]) { adminListEntries := v };
  func readAuditCanisterId() : ?Principal { auditCanisterId };
  func writeAuditCanisterId(v : ?Principal) { auditCanisterId := v };
  func readTrustedCanisterEntries() : [Principal] { trustedCanisterEntries };
  func writeTrustedCanisterEntries(v : [Principal]) { trustedCanisterEntries := v };
  func readIsPaused() : Bool { isPaused };
  func writeIsPaused(v : Bool) { isPaused := v };
  func readPauseExpiryNs() : ?Int { pauseExpiryNs };
  func writePauseExpiryNs(v : ?Int) { pauseExpiryNs := v };
  func readBootstrapNonce() : ?Text { bootstrapNonce };
  func writeBootstrapNonce(v : ?Text) { bootstrapNonce := v };
  include AdminMixin(
    isAdmin,
    readPropCanisterId,
    writePropCanisterId,
    readMaxUpdatesPerMin,
    writeMaxUpdatesPerMin,
    readAdminInitialized,
    writeAdminInitialized,
    readAdminListEntries,
    writeAdminListEntries,
    auditLog,
    readAuditCanisterId,
    writeAuditCanisterId,
    readTrustedCanisterEntries,
    writeTrustedCanisterEntries,
    readIsPaused,
    writeIsPaused,
    readPauseExpiryNs,
    writePauseExpiryNs,
    readBootstrapNonce,
    writeBootstrapNonce
  );
  func readSensorCanisterId() : Text { sensorCanisterId };
  func writeSensorCanisterId(v : Text) { sensorCanisterId := v };
  func writeMarketCanisterId(v : Text) { marketCanisterId := v };
  func readRiskJobCanisterId() : Text { riskJobCanisterId };
  func writeRiskJobCanisterId(v : Text) { riskJobCanisterId := v };
  include RiskProfileMixin(
    blobToHex,
    riskProfiles,
    isAdmin,
    readSensorCanisterId,
    writeSensorCanisterId,
    readMarketCanisterId,
    writeMarketCanisterId,
    readRiskJobCanisterId,
    writeRiskJobCanisterId,
    requireActive,
    readPropCanisterId,
    fetchJobs,
    consumePropertySlot,
    riskWindowByProperty,
    MAX_RISK_PER_PROPERTY_DAY
  );
  include ScoreCertificateMixin(
    fetchProperty,
    certs,
    jsonStr,
    requireActive,
    MAX_CERT_PAYLOAD_CHARS,
    isAdmin,
    readRiskJobCanisterId,
    readMarketCanisterId,
    levelText,
    attest,
    propertySlotFull,
    consumePropertySlot,
    selfPrincipal,
    certWindowByProperty,
    MAX_CERTS_PER_PROPERTY_DAY
  );
  func readAttestKeyName() : Text { attestKeyName };
  func writeAttestKeyName(v : Text) { attestKeyName := v };
  include AttestationMixin(
    links,
    attestations,
    attestPublicKeys,
    isAdmin,
    attestPublicKey,
    readAttestKeyName,
    writeAttestKeyName,
    snapshots,
    isExpired,
    effectiveVisibility,
    reportScores,
    readIsPaused
  );
  syncCanisterIds<system>()
}
