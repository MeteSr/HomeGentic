/**
 * HomeGentic Job Canister
 * Tracks home maintenance jobs with dual-signature verification.
 *
 * DIY jobs (contractor = null) are verified by homeowner signature alone.
 * Contractor jobs require both homeowner AND contractor signatures.
 */

import Array "mo:core/Array";
import Blob "mo:core/Blob";
import Debug "mo:core/Debug";
import Int "mo:core/Int";
import Map "mo:core/Map";
import Iter "mo:core/Iter";
import Nat "mo:core/Nat";
import Option "mo:core/Option";
import Principal "mo:core/Principal";
import Random "mo:core/Random";
import Result "mo:core/Result";
import Text "mo:core/Text";
import Time "mo:core/Time";
import ServiceTypes "../shared/ServiceType";
import Notify "../shared/Notify";
import Index "../shared/Index";
import Uuid "../shared/Uuid";
import RateLimit "../shared/RateLimit";
import Admin "../shared/Admin";
import Canisters "../shared/Canisters";
import Inspect "../shared/Inspect";

import Types "Types";
import OqlMixin "mixins/Oql";
import PermitCloseoutMixin "mixins/PermitCloseout";
import SensorJobsMixin "mixins/SensorJobs";
import AdminMixin "mixins/Admin";
import SubcontractorImportMixin "mixins/SubcontractorImport";
import InvitesMixin "mixins/Invites";
import ProposalsMixin "mixins/Proposals";
import EmailInboxMixin "mixins/EmailInbox";
import LocalCostsMixin "mixins/LocalCosts";
import JobsMixin "mixins/Jobs";

actor Job {

  // ─── Types ──────────────────────────────────────────────────────────────────

  public type ServiceType = Types.ServiceType;

  public type JobStatus = Types.JobStatus;

  public type JobSnapshot = Types.JobSnapshot;

  public type Job = Types.Job;

  public type CostCategory = Types.CostCategory;

  public type PermitStatus = Types.PermitStatus;
  public type PaperKind = Types.PaperKind;
  public type JobPaper = Types.JobPaper;
  public type JobCloseout = Types.JobCloseout;

  public type Error = Types.Error;

  public type Metrics = Types.Metrics;

  public type InviteToken = Types.InviteToken;

  public type InvitePreview = Types.InvitePreview;

  // ─── Stable State ────────────────────────────────────────────────────────────

  private var isPaused : Bool;
  private var pauseExpiryNs : ?Int;
  private var adminListEntries : [Principal];
  private var adminInitialized : Bool;
  private var authorizedSensors : [Principal];
  private var trustedCanisterEntries : [Principal];
  /// H-20: Bootstrap nonce — must be set via setBootstrapNonce() before the
  /// first addAdmin() call. Consumed on first successful use. Prevents any
  /// anonymous caller from claiming admin during initial deployment.
  private var bootstrapNonce : ?Text;
  /// Contractor canister ID — set post-deploy via setContractorCanisterId().
  /// When set, verifyJob() notifies the contractor canister on full verification.
  private var contrCanisterId : Text;
  /// Property canister ID — set post-deploy via setPropertyCanisterId().
  /// When set, createSensorJob() cross-calls getPropertyOwner() to verify
  /// that the sensor device's stored homeowner actually owns the property.
  private var propCanisterId : Text;
  /// Payment canister ID — set post-deploy via setPaymentCanisterId().
  /// Currently unused: the product has no per-tier job cap (see CLAUDE.md
  /// tier table); storage is bounded by MAX_JOBS_PER_PROPERTY instead.
  private var payCanisterId : Text;
  /// Fee canister ID — set post-deploy via setFeeCanisterId(). When set, a
  /// job verified by both parties is reported for the Contractor Free
  /// referral fee.
  private var feeCanisterId : Text;
  /// Photo canister ID (setPhotoCanisterId / PUBLIC_CANISTER_ID:photo). M-2
  /// (security audit 2026-11-10): addJobPaper asks it whether a close-out
  /// paper is a real vault document of the right kind on the job's home.
  /// Empty = filing papers is unavailable (fails closed).
  private var photoCanisterId : Text;

  // ─── Stable State ────────────────────────────────────────────────────────────

  private let jobs : Map.Map<Text, Job>;
  private let inviteTokens : Map.Map<Text, InviteToken>;
  /// R2: jobId → was the contractor who signed a VERIFIED contractor profile
  /// (contractor.isVerified) at signing time? Kept beside `jobs` because a new
  /// field on Job (stored in a Map) is not stable-compatible, even as ?T.
  ///   absent  → no contractor signature recorded since this field existed:
  ///             DIY jobs, admin builder imports, and jobs that were already
  ///             verified before the upgrade. These keep counting as before.
  ///   ?true   → verified contractor signed; counts as a verified job.
  ///   ?false  → unverified contractor signed; the job is still dual-signed
  ///             (#Verified) but does NOT count toward scores, certificates
  ///             or report verified-job counts (see countsAsVerified).
  /// The contractor canister flips entries to true when an admin verifies
  /// the contractor (refreshContractorAttestation).
  private let contractorAttest : Map.Map<Text, Bool>;
  private let errsByMethod : Map.Map<Text, Nat>;
  /// #713: jobId → the owner's improvement/repair mark (setJobCostCategory).
  /// A side map, since a new field on Job (stored in a Map) is not
  /// stable-compatible. Absent = not marked yet; clients show a suggestion.
  /// Entries go when their job is deleted (rejectJobProposal, deleteMyData).
  private let costCategories : Map.Map<Text, CostCategory>;
  /// #716: jobId → permit status (setPermitStatus), and jobId → close-out
  /// papers (addJobPaper). Side maps for the same reason as costCategories;
  /// entries go with their job (rejectJobProposal, deleteMyData).
  private let permitStatuses : Map.Map<Text, PermitStatus>;
  private let jobPapers : Map.Map<Text, [JobPaper]>;

  // Secondary indexes over `jobs`, kept in stable memory so an upgrade
  // doesn't rebuild them (that rebuild was most of the job canister's upgrade
  // cost). Writes go through putJob / Index.delete so they stay in step.
  // `jobIndexesFilled` is false only on the first upgrade from a build that
  // kept them transient; that upgrade files every job once.
  private let jobsByProperty : Index.Index;
  private let jobsByHomeowner : Index.Index;
  private let jobsByContractor : Index.Index;
  private var jobIndexesFilled : Bool;
  private transient let jobIndexes : [Index.Keyed<Job>] = do {
    let ixs : [Index.Keyed<Job>] = [
      (jobsByProperty, func(j : Job) : ?Text { ?j.propertyId }),
      (jobsByHomeowner, func(j : Job) : ?Text { ?j.homeowner.toText() }),
      (jobsByContractor, func(j : Job) : ?Text { j.contractor.map(Principal.toText) }),
    ];
    if not jobIndexesFilled { ignore Index.indexed(jobs, ixs); jobIndexesFilled := true };
    ixs
  };

  private func putJob(j : Job) { Index.put(jobs, jobIndexes, j.id, j) };

  /// Push-notification outbox read by the notification relay (see
  /// shared/Notify.mo). notifierEntries are the principals allowed to read it.
  private let notifyLog : Map.Map<Nat, Notify.Event>;
  private var notifyLatestSeq : Nat;
  private var notifierEntries : [Principal];

  private func countError(method : Text) {
    let prev = errsByMethod.get(method).get(0);
    errsByMethod.add(method, prev + 1)
  };

  // ─── Constants ───────────────────────────────────────────────────────────────

  /// Maximum job amount in cents ($1,000,000). Prevents runaway values in stable storage.
  private transient let MAX_JOB_AMOUNT_CENTS : Nat = 100_000_000;

  /// CD-20 (cycle-drain audit 2026-12-16): new jobs per home per rolling day
  /// through createJob, so a home can't fill its 2,000 records (each with
  /// photos kept for good) in one sitting. Counted from the stored jobs, so
  /// it needs no new state. Admins and createSensorJob aren't held to it.
  private transient let MAX_NEW_JOBS_PER_DAY : Nat = 50;
  private transient let NEW_JOB_WINDOW_NS : Int = 86_400_000_000_000;
  private func jobsCreatedToday(propertyId : Text, now : Int) : Nat {
    var n = 0;
    for j in Index.records(jobsByProperty, propertyId, jobs) {
      if now - j.createdAt < NEW_JOB_WINDOW_NS { n += 1 }
    };
    n
  };
  private func dailyJobCapError() : Error {
    #InvalidInput("A home can take " # MAX_NEW_JOBS_PER_DAY.toText() # " new jobs a day. Please add the rest tomorrow.")
  };

  /// M-1: hard cap on job records per property (storage-exhaustion guard).
  private transient let MAX_JOBS_PER_PROPERTY : Nat = 2_000;
  /// Most properties one getJobsForProperties call reads (property answers up to 100).
  private transient let MAX_PROPERTY_BATCH : Nat = 100;

  /// M-9: caps on open contractor proposals (#PendingHomeownerApproval).
  private transient let MAX_PENDING_PROPOSALS_PER_CONTRACTOR : Nat = 3; // per property
  private transient let MAX_PENDING_PROPOSALS_PER_PROPERTY : Nat = 10;

  private transient let MAX_PERMIT_CHARS : Nat = 100;

  // ─── Private Helpers ─────────────────────────────────────────────────────────

  // ─── Rate Limit (cycle-drain protection, §enterprise/#46) ────────────────────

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

  private func tryConsumeReadSlot(caller : Principal) : Bool {
    if isAdmin(caller) or isTrustedCanister(caller) { return true };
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
      #accessChanged : Any;
      #addAdmin : Any;
      #addInboxRelay : Any;
      #addJobPaper : Any;
      #addNotifier : Any;
      #addSensorCanister : Any;
      #addTrustedCanister : Any;
      #approveJobProposal : Any;
      #builderImportJob : Any;
      #createInviteToken : Any;
      #createJob : Any;
      #createJobProposal : Any;
      #createSensorJob : Any;
      #deleteMyData : Any;
      #disableMyCalendarFeed : Any;
      #dismissEmailDraft : Any;
      #enableMyCalendarFeed : Any;
      #execute : Any;
      #getApiDoc : Any;
      #getCalendarFeed : Any;
      #getCertificationData : Any;
      #getCloseoutsForProperty : Any;
      #getInboxActivity : Any;
      #getJob : Any;
      #getJobByInviteToken : Any;
      #getJobCloseouts : Any;
      #getJobCostCategories : Any;
      #getJobSnapshotsForProperty : Any;
      #getJobsByOwner : Any;
      #getJobsForProperties : Any;
      #getJobsForProperty : Any;
      #getJobsPendingMySignature : Any;
      #getMetrics : Any;
      #getMyCalendarFeed : Any;
      #getMyCostSharing : Any;
      #getMyEmailDrafts : Any;
      #getMyInboxToken : Any;
      #getMyReferralJobs : Any;
      #getNotificationEvents : Any;
      #getPendingProposals : Any;
      #getReferralJobs : Any;
      #getTrustedCanisters : Any;
      #getUnattestedJobIds : Any;
      #getVerifiedLocalCosts : Any;
      #hasJobWithContractor : Any;
      #linkContractor : Any;
      #paperDocumentDeleted : Any;
      #pause : Any;
      #propertyTransferred : Any;
      #publishMyCalendarEvents : Any;
      #redeemInviteToken : Any;
      #refreshContractorAttestation : Any;
      #rejectJobProposal : Any;
      #relayAddEmailDraft : Any;
      #relayCheckInboxToken : Any;
      #removeAdmin : Any;
      #removeInboxRelay : Any;
      #removeJobPaper : Any;
      #removeNotifier : Any;
      #removeTrustedCanister : Any;
      #resetMyCalendarFeed : Any;
      #resetMyInboxToken : Any;
      #schema : Any;
      #setBootstrapNonce : Any;
      #setContractorCanisterId : Any;
      #setCostSharing : Any;
      #setFeeCanisterId : Any;
      #setJobCostCategory : Any;
      #setPaymentCanisterId : Any;
      #setPermitStatus : Any;
      #setPhotoCanisterId : Any;
      #setPropertyCanisterId : Any;
      #setReadRateLimit : Any;
      #setUpdateRateLimit : Any;
      #unpause : Any;
      #updateJob : Any;
      #updateJobStatus : Any;
      #verifyJob : Any;
      #waiverUploadTarget : Any
    }
  }) : Bool {
    // CD-19 (cycle-drain audit 2026-12-16; every plain query since 2026-12-17):
    // clients call these as queries, which cost us nothing. Sent as an update,
    // one would run on every replica at our expense, so it is refused here.
    switch msg {
      case (#getJob _ or #schema _ or #getCloseoutsForProperty _ or #waiverUploadTarget _
        or #getJobSnapshotsForProperty _ or #getUnattestedJobIds _ or #getJobsByOwner _
        or #getJobsPendingMySignature _ or #getMyReferralJobs _ or #getTrustedCanisters _
        or #getNotificationEvents _ or #getCertificationData _ or #getJobByInviteToken _
        or #getPendingProposals _ or #relayCheckInboxToken _ or #getMyEmailDrafts _
        or #getInboxActivity _ or #getMyCalendarFeed _ or #getCalendarFeed _
        or #getMyCostSharing _ or #getVerifiedLocalCosts _ or #hasJobWithContractor _
        or #getMetrics _ or #getApiDoc _) { return false }
      case _ {}
    };
    // A caller that has used its per-minute update allowance is refused before
    // the ingress fee is charged. The methods would refuse it anyway.
    if overUpdateLimit(caller) { return false };
    // CD-26: 64 KiB for methods that take free text, records or lists, 8 KiB
    // for the rest (scripts/ci/inspect-gate.mjs sorts them by parameter type).
    let max = switch msg {
      case (#createJob _ or #updateJob _ or #createSensorJob _ or #builderImportJob _
        or #createInviteToken _ or #redeemInviteToken _ or #createJobProposal _
        or #relayAddEmailDraft _ or #publishMyCalendarEvents _) { Inspect.MAX_ARG_BYTES }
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

  private func isAdmin(caller : Principal) : Bool {
    Admin.contains(adminListEntries, caller)
  };

  private func isSensor(caller : Principal) : Bool {
    Admin.contains(authorizedSensors, caller)
  };

  private func isTrustedCanister(p : Principal) : Bool {
    Admin.contains(trustedCanisterEntries, p)
  };

  private func isNotifier(p : Principal) : Bool {
    Admin.contains(notifierEntries, p)
  };

  /// Tell the homeowner a job is waiting for their signature.
  private func notifyAwaitingSignature(job : Job) {
    notifyLatestSeq := Notify.record(
      notifyLog,
      notifyLatestSeq,
      "job_awaiting_signature",
      ?job.homeowner,
      job.id,
      job.title
    )
  };

  /// Tell the homeowner their job is now fully verified, when the other
  /// party's signature completed it (they already know when they sign last).
  private func notifyJobVerified(job : Job) {
    notifyLatestSeq := Notify.record(
      notifyLog,
      notifyLatestSeq,
      "job_verified",
      ?job.homeowner,
      job.id,
      job.title
    )
  };

  /// Ask the homeowner to review the contractor on a newly co-signed job. The
  /// relay only sends it when the contractor has ContractorPro. summary holds
  /// the contractor's principal (Notify.mo).
  private func notifyReviewRequest(job : Job, contractor : Principal) {
    notifyLatestSeq := Notify.record(
      notifyLog,
      notifyLatestSeq,
      "review_request",
      ?job.homeowner,
      job.id,
      contractor.toText()
    )
  };

  /// Tell the homeowner a critical sensor reading opened a job for them.
  private func notifySensorAlert(job : Job) {
    notifyLatestSeq := Notify.record(
      notifyLog,
      notifyLatestSeq,
      "sensor_alert",
      ?job.homeowner,
      job.id,
      job.title
    )
  };

  /// CD-16 (cycle-drain audit 2026-12-16): the relay texts and emails this
  /// notice, and any homeowner can link any contractor to a job, so one
  /// homeowner's jobs notify one contractor at most this many times a rolling
  /// day. Later jobs still wait for the contractor in the app. Transient: a
  /// count that resets on upgrade (reviewing-motoko S2).
  private transient let MAX_CONTRACTOR_NOTICES_PER_DAY : Nat = 3;
  private transient let CONTRACTOR_NOTICE_WINDOW_NS : Int = 86_400_000_000_000;
  private transient let contractorNotices = Map.empty<Text, (Nat, Int)>();

  private func takeContractorNotice(homeowner : Principal, contractor : Principal, now : Int) : Bool {
    let key = homeowner.toText() # "|" # contractor.toText();
    let next : (Nat, Int) = switch contractorNotices.get(key) {
      case ?(n, start) {
        if now - start < CONTRACTOR_NOTICE_WINDOW_NS {
          if n >= MAX_CONTRACTOR_NOTICES_PER_DAY { return false };
          (n + 1, start)
        } else { (1, now) }
      }
      case null { (1, now) }
    };
    if contractorNotices.size() >= 10_000 and contractorNotices.get(key) == null {
      for (k, (_, start)) in contractorNotices.entries().toArray().values() {
        if now - start >= CONTRACTOR_NOTICE_WINDOW_NS { contractorNotices.remove(k) }
      }
    };
    contractorNotices.add(key, next);
    true
  };

  /// Tell the linked contractor the homeowner has signed and is waiting on them.
  private func notifyAwaitingContractorSignature(job : Job, contractor : Principal) {
    if not takeContractorNotice(job.homeowner, contractor, Time.now()) { return };
    notifyLatestSeq := Notify.record(
      notifyLog,
      notifyLatestSeq,
      "job_awaiting_contractor_signature",
      ?contractor,
      job.id,
      job.title
    )
  };

  private func requireActive(caller : Principal) : Result.Result<(), Error> {
    if caller.isAnonymous() { return #err(#NotAuthorized) };
    if Admin.pausedNow(isPaused, pauseExpiryNs, Time.now()) { return #err(#Paused) };
    if not tryConsumeUpdateSlot(caller) {
      return #err(#RateLimited)
    };
    #ok(())
  };

  /// Property-ownership check against the property canister (caller == owner
  /// when it is not wired, local dev). A property canister
  /// that didn't answer is #Unavailable, not an opaque reject (M-4).
  private func authorize(propertyId : Text, owner : Principal, caller : Principal, requireWrite : Bool) : async* Result.Result<(), Error> {
    if propCanisterId == "" { return if caller == owner { #ok(()) } else { #err(#NotAuthorized) } };
    await* Canisters.authorize(propCanisterId, propertyId, caller, requireWrite)
  };

  /// New job ID: a random RFC 4122 v4 UUID (owner requirement — IDs must not
  /// be sequential or enumerable). Async because it draws IC randomness, so
  /// every caller re-checks any state it relies on after this await.
  private func newJobId() : async Text {
    Uuid.fromBlob(await Random.blob())
  };

  /// True when `p` has any role (owner / co-owner / manager / viewer) on the
  /// property. Used to stop a homeowner from also acting as the contractor
  /// (M-2). Returns false when the property canister is not wired (local dev),
  /// and #Unavailable when it didn't answer (M-4).
  private func isPropertyParty(propertyId : Text, p : Principal) : async* Result.Result<Bool, Error> {
    if propCanisterId == "" { return #ok(false) };
    try { #ok(await Canisters.property(propCanisterId).isAuthorized(propertyId, p, false)) }
    catch _ { #err(#Unavailable(Canisters.unavailable("property"))) }
  };

  /// The property's current owner, or #NotFound / #Unavailable (M-4).
  private func propertyOwner(propertyId : Text) : async* Result.Result<Principal, Error> {
    switch (await* Canisters.ownerOf(propCanisterId, propertyId)) {
      case #ok(?owner) { #ok(owner) }
      case #ok(null) { #err(#NotFound) }
      case #err(e) { #err(e) }
    }
  };

  /// D-1/H-5: who may read a full Job record through the public queries.
  /// The job's homeowner and linked contractor, admins and trusted canisters.
  /// Property managers read jobs through getJobsForProperty, which checks the
  /// property canister (a query cannot make that call).
  /// X-8 (security review 2026-11-11): who sold each home, so the seller
  /// stops reading the jobs they recorded there, and (SA-8, security audit
  /// 2026-12-23) managers who were removed from it. Written by the property
  /// canister (propertyTransferred, accessChanged); buying the home back or
  /// being invited again clears it.
  private let formerOwners : Map.Map<Text, [Principal]>;

  private func soldHome(propertyId : Text, p : Principal) : Bool {
    switch formerOwners.get(propertyId) {
      case ?list { list.find(func(x : Principal) : Bool { x == p }) != null }
      case null { false }
    }
  };

  /// Whether `caller` logged this job and still has the home (or a role on it).
  private func loggedByCurrent(j : Job, caller : Principal) : Bool {
    j.homeowner == caller and not soldHome(j.propertyId, caller)
  };

  private func canViewJob(j : Job, caller : Principal) : Bool {
    if caller.isAnonymous() { return false };
    if loggedByCurrent(j, caller) { return true };
    switch j.contractor { case ?c { if c == caller { return true } } case null {} };
    isAdmin(caller) or isTrustedCanister(caller)
  };

  private func optTooLong(t : ?Text, max : Nat) : Bool {
    switch t { case ?v { Text.size(v) > max } case null { false } }
  };

  /// Pending (#PendingHomeownerApproval) proposals on a property: (total, by `contractor`).
  private func pendingProposalCounts(propertyId : Text, contractor : Principal) : (Nat, Nat) {
    var total = 0;
    var mine = 0;
    for j in Index.records(jobsByProperty, propertyId, jobs) {
      if j.status == #PendingHomeownerApproval {
        total += 1;
        if j.contractor == ?contractor { mine += 1 }
      }
    };
    (total, mine)
  };

  /// Text label for a ServiceType, used where it crosses a canister boundary
  /// as Text (the contractor canister, job snapshots).
  private func serviceTypeText(s : ServiceType) : Text { ServiceTypes.toText(s) };

  /// Reports a job both parties verified to `fee`, which decides whether a
  /// referral fee is now due. Failures are printed: the job stays verified.
  private func reportReferralJob(job : Job, contractor : Principal) : async* () {
    if feeCanisterId == "" { return };
    try {
      switch (await Canisters.fee(feeCanisterId).recordReferralJobVerified(job.id, contractor, job.propertyId, serviceTypeText(job.serviceType))) {
        case #err(_) { Debug.print("job: fee.recordReferralJobVerified rejected " # job.id) }
        case #ok(_) {}
      }
    } catch _ { Debug.print("job: fee.recordReferralJobVerified failed " # job.id) }
  };

  /// R2: a verified job counts toward scores / certificates / reports only when
  /// it is DIY (homeowner-only), or its contractor signature came from a
  /// verified contractor profile. Absent entries (pre-R2 history, admin
  /// imports) keep counting so no historical record silently changes.
  private func countsAsVerified(j : Job) : Bool {
    if not j.verified { return false };
    if j.isDiy { return true };
    switch contractorAttest.get(j.id) {
      case null { true }
      case ?ok { ok }
    }
  };

  /// R2: look up `p` in the contractor canister.
  /// null = contractor canister not wired (local dev / isolated tests);
  /// ?(hasProfile, isVerified) otherwise. Fails closed: a failed call reads
  /// as "no profile, not verified".
  private func contractorStatus(p : Principal) : async ?(Bool, Bool) {
    if Text.size(contrCanisterId) == 0 { return null };
    let contrActor = actor (contrCanisterId) : actor {
      getContractorStats : query (Principal) -> async ?{ isVerified : Bool }
    };
    try {
      switch (await contrActor.getContractorStats(p)) {
        case null { ?(false, false) }
        case ?st { ?(true, st.isVerified) }
      }
    } catch _ { ?(false, false) }
  };

  private func ownsJob(jobId : Text, caller : Principal) : Bool {
    switch jobs.get(jobId) { case ?j { loggedByCurrent(j, caller) } case null { false } }
  };

  private func dropCloseout(jobId : Text) {
    permitStatuses.remove(jobId);
    jobPapers.remove(jobId)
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

  /// R2: called by the contractor canister when an admin verifies (or
  /// un-verifies) a contractor, so that contractor's recorded signatures start
  /// (or stop) counting. Only touches jobs that already have an attestation
  /// entry. Contractor canister or admin only. Returns the entries changed.
  public shared (msg) func refreshContractorAttestation(contractor : Principal, isVerified : Bool) : async Result.Result<Nat, Error> {
    let fromContr = Text.size(contrCanisterId) > 0 and msg.caller.toText() == contrCanisterId;
    if not fromContr and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    var changed : Nat = 0;
    for j in Index.records(jobsByContractor, contractor.toText(), jobs) {
      switch contractorAttest.get(j.id) {
        case ?cur {
          if cur != isVerified {
            contractorAttest.add(j.id, isVerified);
            changed += 1
          }
        }
        case null {}
      }
    };
    #ok(changed)
  };

  /// Certification data for a property.
  /// Returns how many jobs are verified, how many distinct key systems are verified,
  /// and which key systems (HVAC / Roofing / Plumbing / Electrical) have at least
  /// one verified job.  Callers apply their own score threshold (≥ 88) on top.
  public query func getCertificationData(propertyId : Text) : async {
    verifiedJobCount : Nat;
    verifiedKeySystems : [Text];
    meetsStructural : Bool // verifiedJobCount >= 3 AND verifiedKeySystems.size() >= 2
  } {
    let _KEY_SYSTEMS : [Text] = ["HVAC", "Roofing", "Plumbing", "Electrical"];
    var verifiedCount : Nat = 0;
    var foundSystems : [Text] = [];

    for j in Index.records(jobsByProperty, propertyId, jobs) {
      if countsAsVerified(j) {
        verifiedCount += 1;
        let svcText = switch j.serviceType {
          case #HVAC { "HVAC" }
          case #Roofing { "Roofing" }
          case #Plumbing { "Plumbing" }
          case #Electrical { "Electrical" }
          case _ { "" }
        };
        if svcText != "" and Option.isNull(foundSystems.find(func(s) { s == svcText })) {
          foundSystems := foundSystems.concat([svcText])
        }
      }
    };

    {
      verifiedJobCount = verifiedCount;
      verifiedKeySystems = foundSystems;
      meetsStructural = verifiedCount >= 3 and foundSystems.size() >= 2
    }
  };

  public type EmailDraft = Types.EmailDraft;
  public type EmailDraftInput = Types.EmailDraftInput;
  public type InboxCheck = Types.InboxCheck;
  public type InboxActivity = Types.InboxActivity;
  public type CalendarEvent = Types.CalendarEvent;
  public type CalendarFeed = Types.CalendarFeed;
  public type CalendarFeedStatus = Types.CalendarFeedStatus;
  public type CalendarFeedView = Types.CalendarFeedView;
  private let inboxTokens : Map.Map<Text, Principal>; // token → owner

  private let inboxByOwner : Map.Map<Text, Text>; // owner → token

  private let emailDrafts : Map.Map<Text, EmailDraft>; // id → draft

  private let inboxDayCounts : Map.Map<Text, (Int, Nat)>; // owner → (day, drafts that day)

  private var inboxRelayEntries : [Principal];

  private transient let draftsByOwner = Index.empty();

  private transient let draftIndexes : [Index.Keyed<EmailDraft>] = Index.indexed(emailDrafts, [
    (draftsByOwner, func(d : EmailDraft) : ?Text { ?d.owner.toText() }),
  ]);

  private func draftsOf(owner : Principal) : [EmailDraft] {
    Index.records(draftsByOwner, owner.toText(), emailDrafts).toArray()
  };

  private func forgetInbox(owner : Principal) {
    switch inboxByOwner.get(owner.toText()) {
      case ?t { inboxTokens.remove(t); inboxByOwner.remove(owner.toText()) }
      case null {}
    };
    for d in draftsOf(owner).values() { Index.delete(emailDrafts, draftIndexes, d.id) };
    inboxDayCounts.remove(owner.toText())
  };

  private let calendarFeedTokens : Map.Map<Text, Principal>; // token → owner

  private let calendarFeeds : Map.Map<Text, CalendarFeed>; // owner → feed

  private func forgetCalendarFeed(owner : Principal) : Bool {
    switch calendarFeeds.get(owner.toText()) {
      case ?f { calendarFeedTokens.remove(f.token); calendarFeeds.remove(owner.toText()); true }
      case null { false }
    }
  };

  public type CostShare = Types.CostShare;
  public type VerifiedCosts = Types.VerifiedCosts;
  /// propertyId → sharing record. A side map (new stable var), so Job is
  /// unchanged. Entries go when sharing is turned off, when the home changes
  /// hands (propertyTransferred) and on the owner's deleteMyData.
  private let costShares : Map.Map<Text, CostShare>;

  private transient let sharesByOwner = Index.empty();

  private transient let sharesByZip = Index.empty();

  private transient let sharesByZip3 = Index.empty();

  private transient let shareIndexes : [Index.Keyed<CostShare>] = Index.indexed(costShares, [
    (sharesByOwner, func(s : CostShare) : ?Text { ?s.owner.toText() }),
    (sharesByZip, func(s : CostShare) : ?Text { ?Text.fromIter(s.zip.chars().take(5)) }),
    (sharesByZip3, func(s : CostShare) : ?Text { ?Text.fromIter(s.zip.chars().take(3)) }),
  ]);

  // ─── Sibling canister IDs (M-5) ─────────────────────────────────────────────

  /// Re-read sibling IDs from icp-cli's PUBLIC_CANISTER_ID:<name> variables;
  /// see Canisters.envId. Runs on install and on every upgrade.
  func syncCanisterIds<system>() {
    contrCanisterId := Canisters.envId<system>("contractor", contrCanisterId);
    propCanisterId := Canisters.envId<system>("property", propCanisterId);
    payCanisterId := Canisters.envId<system>("payment", payCanisterId);
    feeCanisterId := Canisters.envId<system>("fee", feeCanisterId);
    photoCanisterId := Canisters.envId<system>("photo", photoCanisterId)
  };
  func readPropCanisterId() : Text { propCanisterId };
  include OqlMixin(
    permitStatuses,
    jobsByHomeowner,
    isAdmin,
    readPropCanisterId,
    jobsByProperty,
    costCategories,
    jobs,
    isTrustedCanister,
    loggedByCurrent
  );
  func readPhotoCanisterId() : Text { photoCanisterId };
  func readContrCanisterId() : Text { contrCanisterId };
  include PermitCloseoutMixin(
    permitStatuses,
    jobs,
    readPhotoCanisterId,
    jobsByProperty,
    MAX_PROPERTY_BATCH,
    isAdmin,
    readPropCanisterId,
    jobsByHomeowner,
    costShares,
    formerOwners,
    jobsByContractor,
    requireActive,
    jobPapers,
    authorize,
    isTrustedCanister,
    ownsJob,
    loggedByCurrent,
    countsAsVerified,
    soldHome,
    shareIndexes,
    putJob,
    isPropertyParty,
    contractorStatus,
    notifyAwaitingContractorSignature,
    countError,
    isNotifier,
    serviceTypeText,
    contractorAttest,
    notifyAwaitingSignature,
    notifyJobVerified,
    notifyReviewRequest,
    reportReferralJob,
    readContrCanisterId
  );
  func readIsPaused() : Bool { isPaused };
  include SensorJobsMixin(
    newJobId,
    readIsPaused,
    isSensor,
    readPropCanisterId,
    jobsByProperty,
    jobs,
    putJob,
    notifySensorAlert,
    isAdmin,
    MAX_JOBS_PER_PROPERTY,
    isTrustedCanister
  );
  func writeContrCanisterId(v : Text) { contrCanisterId := v };
  func readFeeCanisterId() : Text { feeCanisterId };
  func writeFeeCanisterId(v : Text) { feeCanisterId := v };
  func writePhotoCanisterId(v : Text) { photoCanisterId := v };
  func writePropCanisterId(v : Text) { propCanisterId := v };
  func readPayCanisterId() : Text { payCanisterId };
  func writePayCanisterId(v : Text) { payCanisterId := v };
  func readAuthorizedSensors() : [Principal] { authorizedSensors };
  func writeAuthorizedSensors(v : [Principal]) { authorizedSensors := v };
  func readMaxUpdatesPerMin() : Nat { maxUpdatesPerMin };
  func writeMaxUpdatesPerMin(v : Nat) { maxUpdatesPerMin := v };
  func readMaxReadsPerMin() : Nat { maxReadsPerMin };
  func writeMaxReadsPerMin(v : Nat) { maxReadsPerMin := v };
  func readAdminInitialized() : Bool { adminInitialized };
  func writeAdminInitialized(v : Bool) { adminInitialized := v };
  func readAdminListEntries() : [Principal] { adminListEntries };
  func writeAdminListEntries(v : [Principal]) { adminListEntries := v };
  func readTrustedCanisterEntries() : [Principal] { trustedCanisterEntries };
  func writeTrustedCanisterEntries(v : [Principal]) { trustedCanisterEntries := v };
  func readBootstrapNonce() : ?Text { bootstrapNonce };
  func writeBootstrapNonce(v : ?Text) { bootstrapNonce := v };
  include AdminMixin(
    isAdmin,
    readContrCanisterId,
    writeContrCanisterId,
    readFeeCanisterId,
    writeFeeCanisterId,
    readPhotoCanisterId,
    writePhotoCanisterId,
    readPropCanisterId,
    writePropCanisterId,
    readPayCanisterId,
    writePayCanisterId,
    readAuthorizedSensors,
    writeAuthorizedSensors,
    readMaxUpdatesPerMin,
    writeMaxUpdatesPerMin,
    readMaxReadsPerMin,
    writeMaxReadsPerMin,
    readAdminInitialized,
    writeAdminInitialized,
    readAdminListEntries,
    writeAdminListEntries,
    readTrustedCanisterEntries,
    writeTrustedCanisterEntries,
    readBootstrapNonce,
    writeBootstrapNonce
  );
  include SubcontractorImportMixin(
    newJobId,
    requireActive,
    isAdmin,
    MAX_JOB_AMOUNT_CENTS,
    optTooLong,
    readPropCanisterId,
    jobsByProperty,
    jobs,
    putJob,
    MAX_PERMIT_CHARS,
    propertyOwner,
    MAX_JOBS_PER_PROPERTY
  );
  include InvitesMixin(
    jobs,
    inviteTokens,
    requireActive,
    authorize,
    readPropCanisterId,
    serviceTypeText,
    optTooLong,
    isPropertyParty,
    readContrCanisterId,
    contractorStatus,
    putJob,
    contractorAttest,
    notifyJobVerified,
    notifyReviewRequest,
    notifyAwaitingSignature,
    reportReferralJob
  );
  func readNotifyLatestSeq() : Nat { notifyLatestSeq };
  func writeNotifyLatestSeq(v : Nat) { notifyLatestSeq := v };
  include ProposalsMixin(
    pendingProposalCounts,
    jobsByHomeowner,
    jobs,
    newJobId,
    requireActive,
    authorize,
    putJob,
    jobIndexes,
    contractorAttest,
    costCategories,
    dropCloseout,
    MAX_JOB_AMOUNT_CENTS,
    optTooLong,
    MAX_PENDING_PROPOSALS_PER_CONTRACTOR,
    isAdmin,
    readPropCanisterId,
    isPropertyParty,
    jobsByProperty,
    readNotifyLatestSeq,
    writeNotifyLatestSeq,
    MAX_PERMIT_CHARS,
    MAX_PENDING_PROPOSALS_PER_PROPERTY,
    contractorStatus,
    MAX_JOBS_PER_PROPERTY,
    notifyLog,
    serviceTypeText
  );
  func readInboxRelayEntries() : [Principal] { inboxRelayEntries };
  func writeInboxRelayEntries(v : [Principal]) { inboxRelayEntries := v };
  func readPauseExpiryNs() : ?Int { pauseExpiryNs };
  include EmailInboxMixin(
    requireActive,
    inboxByOwner,
    inboxTokens,
    draftsOf,
    isNotifier,
    inboxDayCounts,
    emailDrafts,
    isAdmin,
    readInboxRelayEntries,
    writeInboxRelayEntries,
    calendarFeeds,
    calendarFeedTokens,
    forgetCalendarFeed,
    draftsByOwner,
    newJobId,
    draftIndexes,
    readIsPaused,
    MAX_JOB_AMOUNT_CENTS,
    readPauseExpiryNs
  );
  include LocalCostsMixin(
    requireActive,
    readPropCanisterId,
    propertyOwner,
    costShares,
    sharesByOwner,
    jobsByProperty,
    sharesByZip,
    jobsByHomeowner,
    jobs,
    isTrustedCanister,
    shareIndexes,
    contractorAttest,
    sharesByZip3,
    notifyLog,
    isAdmin,
    readIsPaused,
    soldHome,
    jobIndexes,
    costCategories,
    dropCloseout,
    inviteTokens,
    forgetInbox,
    forgetCalendarFeed,
    errsByMethod
  );
  include JobsMixin(
    newJobId,
    jobs,
    jobsByProperty,
    MAX_PROPERTY_BATCH,
    isAdmin,
    readPropCanisterId,
    requireActive,
    MAX_JOB_AMOUNT_CENTS,
    optTooLong,
    jobsCreatedToday,
    authorize,
    MAX_JOBS_PER_PROPERTY,
    putJob,
    canViewJob,
    isTrustedCanister,
    loggedByCurrent,
    costCategories,
    ownsJob,
    MAX_PERMIT_CHARS,
    MAX_NEW_JOBS_PER_DAY,
    tryConsumeReadSlot,
    dailyJobCapError
  );
  syncCanisterIds<system>()
}
