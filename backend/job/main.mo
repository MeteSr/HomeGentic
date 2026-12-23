/**
 * HomeGentic Job Canister
 * Tracks home maintenance jobs with dual-signature verification.
 *
 * DIY jobs (contractor = null) are verified by homeowner signature alone.
 * Contractor jobs require both homeowner AND contractor signatures.
 */

import Char "mo:core/Char";
import Array     "mo:core/Array";
import Blob      "mo:core/Blob";
import Debug     "mo:core/Debug";
import Int       "mo:core/Int";
import Map       "mo:core/Map";
import Iter      "mo:core/Iter";
import Set       "mo:core/Set";
import List      "mo:core/List";
import Nat       "mo:core/Nat";
import Nat8      "mo:core/Nat8";
import Nat32     "mo:core/Nat32";
import Option    "mo:core/Option";
import Principal "mo:core/Principal";
import Random    "mo:core/Random";
import Result    "mo:core/Result";
import Text      "mo:core/Text";
import Time      "mo:core/Time";
import Runtime   "mo:core/Runtime";
import ServiceTypes "../shared/ServiceType";
import Notify       "../shared/Notify";
import Index        "../shared/Index";
import Uuid         "../shared/Uuid";
import RateLimit "../shared/RateLimit";
import Admin "../shared/Admin";
import Score "../shared/Score";
import Canisters "../shared/Canisters";
import Inspect "../shared/Inspect";
import Errors "../shared/Errors";
import ApiDoc "ApiDoc";
import Oql "../shared/Oql";
import LocalCosts "LocalCosts";
import JobOql "JobOql";

persistent actor Job {

  // ─── Types ──────────────────────────────────────────────────────────────────

  public type ServiceType = ServiceTypes.ServiceType;

  public type JobStatus = {
    #Pending;
    #InProgress;
    #Completed;
    #Verified;
    #PendingHomeownerApproval;   // contractor proposed, awaiting homeowner sign-off
    #RejectedByHomeowner;        // homeowner declined — kept briefly for audit, then pruned
  };

  /// Lightweight job summary consumed by the market canister's computePropertyScore.
  /// serviceType is serialised to Text so the market canister avoids importing the
  /// ServiceType variant; completedDate is converted to a calendar year.
  public type JobSnapshot = {
    serviceType:   Text;
    completedYear: Nat;
    amountCents:   Nat;
    isDiy:         Bool;
    isVerified:    Bool;
  };

  public type Job = {
    id: Text;
    propertyId: Text;
    homeowner: Principal;
    contractor: ?Principal;
    title: Text;
    serviceType: ServiceType;
    description: Text;
    contractorName: ?Text;    // null = DIY
    amount: Nat;              // cents
    completedDate: Time.Time;
    permitNumber: ?Text;      // null = no permit / not applicable
    warrantyMonths: ?Nat;     // null = no warranty
    isDiy: Bool;
    status: JobStatus;
    verified: Bool;
    homeownerSigned: Bool;
    contractorSigned: Bool;
    createdAt: Time.Time;
    sourceQuoteId: ?Text;     // null = not sourced via a HomeGentic quote request; set = referral fee applies on verification
  };

  /// #713: the owner's own mark on a job for their improvements record. An
  /// improvement can add to the home's cost basis; a repair keeps it as it
  /// was. HomeGentic doesn't decide which applies: the owner's tax preparer does.
  public type CostCategory = { #Improvement; #Repair };

  /// #716: where a job's building permit stands, as the household records it
  /// (or as a permit import found it). HomeGentic doesn't check it with the
  /// permit office: the record says what the owner filed.
  public type PermitStatus = { #Open; #Closed; #Expired };
  /// #716: close-out papers filed on a job. The file itself is a document in
  /// the home's vault (photo canister); `photoId` points at it.
  public type PaperKind = { #FinalLienWaiver; #NoticeOfCommencement };
  public type JobPaper = {
    kind    : PaperKind;
    photoId : Text;
    addedBy : Principal;
    addedAt : Int;
  };
  public type JobCloseout = {
    jobId        : Text;
    permitStatus : ?PermitStatus;
    papers       : [JobPaper];
  };

  public type Error = Errors.Common or {
    #AlreadyVerified;
    #TierLimitReached: Text;
  };

  public type Metrics = {
    totalJobs: Nat;
    pendingJobs: Nat;
    completedJobs: Nat;
    verifiedJobs: Nat;
    diyJobs: Nat;
    isPaused: Bool;
    errorsByMethod : [(Text, Nat)];
  };

  /// Short-lived token that lets a contractor sign a job without having an account.
  public type InviteToken = {
    token:               Text;     // "INV_<32 hex chars>" — unguessable
    jobId:               Text;
    propertyAddress:     Text;     // denormalised at creation — avoids cross-canister call on verify page
    createdAt:           Int;
    expiresAt:           Int;      // createdAt + 48 hours
    usedAt:              ?Int;     // null until redeemed
    contractorPrincipal: ?Principal; // M-12: optional lock to one redeemer; null = bearer link (the guest-contractor flow — createInviteToken always issues these)
  };

  /// Subset of job data returned to the public verify page (no auth required).
  public type InvitePreview = {
    jobId:           Text;
    title:           Text;
    serviceType:     ServiceType;
    description:     Text;
    amount:          Nat;
    completedDate:   Int;
    propertyAddress: Text;
    contractorName:  ?Text;
    expiresAt:       Int;
    alreadySigned:   Bool;
  };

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
      (jobsByProperty,   func(j : Job) : ?Text { ?j.propertyId }),
      (jobsByHomeowner,  func(j : Job) : ?Text { ?j.homeowner.toText() }),
      (jobsByContractor, func(j : Job) : ?Text { j.contractor.map(Principal.toText) }),
    ];
    if (not jobIndexesFilled) { ignore Index.indexed(jobs, ixs); jobIndexesFilled := true };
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
    errsByMethod.add(method, prev + 1);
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
    for (j in Index.records(jobsByProperty, propertyId, jobs)) {
      if (now - j.createdAt < NEW_JOB_WINDOW_NS) { n += 1 };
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
  private transient let MAX_PENDING_PROPOSALS_PER_CONTRACTOR : Nat = 3;   // per property
  private transient let MAX_PENDING_PROPOSALS_PER_PROPERTY   : Nat = 10;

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

  private func tryConsumeReadSlot(caller: Principal) : Bool {
    if (isAdmin(caller) or isTrustedCanister(caller)) return true;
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
      #waiverUploadTarget : Any;
    };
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
        or #getMetrics _ or #getApiDoc _) return false;
      case _ {};
    };
    // A caller that has used its per-minute update allowance is refused before
    // the ingress fee is charged. The methods would refuse it anyway.
    if (overUpdateLimit(caller)) return false;
    // CD-26: 64 KiB for methods that take free text, records or lists, 8 KiB
    // for the rest (scripts/ci/inspect-gate.mjs sorts them by parameter type).
    let max = switch msg {
      case (#createJob _ or #updateJob _ or #createSensorJob _ or #builderImportJob _
        or #createInviteToken _ or #redeemInviteToken _ or #createJobProposal _
        or #relayAddEmailDraft _ or #publishMyCalendarEvents _) Inspect.MAX_ARG_BYTES;
      case _ Inspect.MAX_SMALL_ARG_BYTES;
    };
    Inspect.accept(caller, arg, max)
  };


  private func tryConsumeUpdateSlot(caller: Principal) : Bool {
    if (isAdmin(caller) or isTrustedCanister(caller)) return true;
    RateLimit.tryConsume(updateCallLimits, caller.toText(), Time.now(), maxUpdatesPerMin)
  };

  /// Read-only twin of tryConsumeUpdateSlot for `system func inspect`: true
  /// when the caller has already used this minute's update allowance.
  private func overUpdateLimit(caller: Principal) : Bool {
    if (isAdmin(caller) or isTrustedCanister(caller)) return false;
    RateLimit.isOver(updateCallLimits, caller.toText(), Time.now(), maxUpdatesPerMin)
  };

  private func isAdmin(caller: Principal) : Bool {
    Admin.contains(adminListEntries, caller)
  };

  private func isSensor(caller: Principal) : Bool {
    Admin.contains(authorizedSensors, caller)
  };

  private func isTrustedCanister(p: Principal) : Bool {
    Admin.contains(trustedCanisterEntries, p)
  };

  private func isNotifier(p: Principal) : Bool {
    Admin.contains(notifierEntries, p)
  };

  /// Tell the homeowner a job is waiting for their signature.
  private func notifyAwaitingSignature(job: Job) {
    notifyLatestSeq := Notify.record(
      notifyLog, notifyLatestSeq, "job_awaiting_signature", ?job.homeowner, job.id, job.title
    );
  };

  /// Tell the homeowner their job is now fully verified, when the other
  /// party's signature completed it (they already know when they sign last).
  private func notifyJobVerified(job: Job) {
    notifyLatestSeq := Notify.record(
      notifyLog, notifyLatestSeq, "job_verified", ?job.homeowner, job.id, job.title
    );
  };

  /// Ask the homeowner to review the contractor on a newly co-signed job. The
  /// relay only sends it when the contractor has ContractorPro. summary holds
  /// the contractor's principal (Notify.mo).
  private func notifyReviewRequest(job: Job, contractor: Principal) {
    notifyLatestSeq := Notify.record(
      notifyLog, notifyLatestSeq, "review_request", ?job.homeowner, job.id, contractor.toText()
    );
  };

  /// Tell the homeowner a critical sensor reading opened a job for them.
  private func notifySensorAlert(job: Job) {
    notifyLatestSeq := Notify.record(
      notifyLog, notifyLatestSeq, "sensor_alert", ?job.homeowner, job.id, job.title
    );
  };

  /// CD-16 (cycle-drain audit 2026-12-16): the relay texts and emails this
  /// notice, and any homeowner can link any contractor to a job, so one
  /// homeowner's jobs notify one contractor at most this many times a rolling
  /// day. Later jobs still wait for the contractor in the app. Transient: a
  /// count that resets on upgrade (reviewing-motoko S2).
  private transient let MAX_CONTRACTOR_NOTICES_PER_DAY : Nat = 3;
  private transient let CONTRACTOR_NOTICE_WINDOW_NS : Int = 86_400_000_000_000;
  private transient let contractorNotices = Map.empty<Text, (Nat, Int)>();

  private func takeContractorNotice(homeowner: Principal, contractor: Principal, now: Int) : Bool {
    let key = homeowner.toText() # "|" # contractor.toText();
    let next : (Nat, Int) = switch (contractorNotices.get(key)) {
      case (?(n, start)) {
        if (now - start < CONTRACTOR_NOTICE_WINDOW_NS) {
          if (n >= MAX_CONTRACTOR_NOTICES_PER_DAY) return false;
          (n + 1, start)
        } else { (1, now) }
      };
      case null { (1, now) };
    };
    if (contractorNotices.size() >= 10_000 and contractorNotices.get(key) == null) {
      for ((k, (_, start)) in contractorNotices.entries().toArray().values()) {
        if (now - start >= CONTRACTOR_NOTICE_WINDOW_NS) contractorNotices.remove(k);
      };
    };
    contractorNotices.add(key, next);
    true
  };

  /// Tell the linked contractor the homeowner has signed and is waiting on them.
  private func notifyAwaitingContractorSignature(job: Job, contractor: Principal) {
    if (not takeContractorNotice(job.homeowner, contractor, Time.now())) return;
    notifyLatestSeq := Notify.record(
      notifyLog, notifyLatestSeq, "job_awaiting_contractor_signature", ?contractor, job.id, job.title
    );
  };

  private func requireActive(caller: Principal) : Result.Result<(), Error> {
    if (caller.isAnonymous()) return #err(#NotAuthorized);
    if (Admin.pausedNow(isPaused, pauseExpiryNs, Time.now())) return #err(#Paused);
    if (not tryConsumeUpdateSlot(caller)) {
      return #err(#RateLimited)
    };
    #ok(())
  };

  /// Property-ownership check against the property canister (caller == owner
  /// when it is not wired, local dev). A property canister
  /// that didn't answer is #Unavailable, not an opaque reject (M-4).
  private func authorize(propertyId: Text, owner: Principal, caller: Principal, requireWrite: Bool) : async* Result.Result<(), Error> {
    if (propCanisterId == "") return if (caller == owner) #ok(()) else #err(#NotAuthorized);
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
  private func isPropertyParty(propertyId: Text, p: Principal) : async* Result.Result<Bool, Error> {
    if (propCanisterId == "") return #ok(false);
    try { #ok(await Canisters.property(propCanisterId).isAuthorized(propertyId, p, false)) }
    catch (_) { #err(#Unavailable(Canisters.unavailable("property"))) }
  };

  /// The property's current owner, or #NotFound / #Unavailable (M-4).
  private func propertyOwner(propertyId: Text) : async* Result.Result<Principal, Error> {
    switch (await* Canisters.ownerOf(propCanisterId, propertyId)) {
      case (#ok(?owner)) #ok(owner);
      case (#ok(null))   #err(#NotFound);
      case (#err(e))     #err(e);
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
    switch (formerOwners.get(propertyId)) {
      case (?list) list.find(func(x : Principal) : Bool { x == p }) != null;
      case null false;
    }
  };

  /// Whether `caller` logged this job and still has the home (or a role on it).
  private func loggedByCurrent(j: Job, caller: Principal) : Bool {
    j.homeowner == caller and not soldHome(j.propertyId, caller)
  };

  private func canViewJob(j: Job, caller: Principal) : Bool {
    if (caller.isAnonymous()) return false;
    if (loggedByCurrent(j, caller)) return true;
    switch (j.contractor) { case (?c) { if (c == caller) return true }; case null {} };
    isAdmin(caller) or isTrustedCanister(caller)
  };

  private func optTooLong(t: ?Text, max: Nat) : Bool {
    switch (t) { case (?v) { Text.size(v) > max }; case null { false } }
  };

  /// Pending (#PendingHomeownerApproval) proposals on a property: (total, by `contractor`).
  private func pendingProposalCounts(propertyId: Text, contractor: Principal) : (Nat, Nat) {
    var total = 0;
    var mine  = 0;
    for (j in Index.records(jobsByProperty, propertyId, jobs)) {
      if (j.status == #PendingHomeownerApproval) {
        total += 1;
        if (j.contractor == ?contractor) mine += 1;
      };
    };
    (total, mine)
  };

  /// Text label for a ServiceType, used where it crosses a canister boundary
  /// as Text (the contractor canister, job snapshots).
  private func serviceTypeText(s: ServiceType) : Text { ServiceTypes.toText(s) };

  /// Reports a job both parties verified to `fee`, which decides whether a
  /// referral fee is now due. Failures are printed: the job stays verified.
  private func reportReferralJob(job: Job, contractor: Principal) : async* () {
    if (feeCanisterId == "") return;
    try {
      switch (await Canisters.fee(feeCanisterId).recordReferralJobVerified(job.id, contractor, job.propertyId, serviceTypeText(job.serviceType))) {
        case (#err(_)) { Debug.print("job: fee.recordReferralJobVerified rejected " # job.id) };
        case (#ok(_)) {};
      };
    } catch (_) { Debug.print("job: fee.recordReferralJobVerified failed " # job.id) };
  };

  /// R2: a verified job counts toward scores / certificates / reports only when
  /// it is DIY (homeowner-only), or its contractor signature came from a
  /// verified contractor profile. Absent entries (pre-R2 history, admin
  /// imports) keep counting so no historical record silently changes.
  private func countsAsVerified(j: Job) : Bool {
    if (not j.verified) return false;
    if (j.isDiy) return true;
    switch (contractorAttest.get(j.id)) {
      case null   { true };
      case (?ok)  { ok };
    }
  };

  /// R2: look up `p` in the contractor canister.
  /// null = contractor canister not wired (local dev / isolated tests);
  /// ?(hasProfile, isVerified) otherwise. Fails closed: a failed call reads
  /// as "no profile, not verified".
  private func contractorStatus(p: Principal) : async ?(Bool, Bool) {
    if (Text.size(contrCanisterId) == 0) return null;
    let contrActor = actor(contrCanisterId) : actor {
      getContractorStats : query (Principal) -> async ?{ isVerified : Bool };
    };
    try {
      switch (await contrActor.getContractorStats(p)) {
        case null    { ?(false, false) };
        case (?st)   { ?(true, st.isVerified) };
      }
    } catch (_) { ?(false, false) }
  };

  // ─── Core Functions ───────────────────────────────────────────────────────────

  /// Create a new job for a property. Caller becomes the homeowner.
  /// Pass contractorName = null and isDiy = true for self-performed work.
  public shared(msg) func createJob(
    propertyId: Text,
    title: Text,
    serviceType: ServiceType,
    description: Text,
    contractorName: ?Text,
    amount: Nat,
    completedDate: Time.Time,
    permitNumber: ?Text,
    warrantyMonths: ?Nat,
    isDiy: Bool,
    sourceQuoteId: ?Text
  ) : async Result.Result<Job, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };

    if (Text.size(propertyId)   == 0) return #err(#InvalidInput("propertyId cannot be empty"));
    if (Text.size(title)        == 0) return #err(#InvalidInput("title cannot be empty"));
    if (Text.size(title)        > 200)  return #err(#InvalidInput("title exceeds 200 characters"));
    if (Text.size(description)  == 0) return #err(#InvalidInput("description cannot be empty"));
    if (Text.size(description)  > 5000) return #err(#InvalidInput("description exceeds 5000 characters"));
    if (amount == 0 and not isDiy)        return #err(#InvalidInput("amount must be greater than 0 for contractor jobs"));
    if (amount > MAX_JOB_AMOUNT_CENTS)    return #err(#InvalidInput("amount exceeds maximum of 100,000,000 cents ($1,000,000)"));
    if (completedDate > Time.now())       return #err(#InvalidInput("completedDate cannot be in the future"));

    // Contractor name is required for non-DIY jobs
    if (not isDiy) {
      switch (contractorName) {
        case null    { return #err(#InvalidInput("contractorName is required for non-DIY jobs")) };
        case (?name) {
          if (Text.size(name) == 0)   return #err(#InvalidInput("contractorName cannot be empty"));
          if (Text.size(name) > 200)  return #err(#InvalidInput("contractorName exceeds 200 characters"));
        };
      };
    };
    if (optTooLong(contractorName, 200))           return #err(#InvalidInput("contractorName exceeds 200 characters"));
    if (optTooLong(permitNumber, MAX_PERMIT_CHARS)) return #err(#InvalidInput("permitNumber exceeds 100 characters"));
    if (optTooLong(sourceQuoteId, 100))            return #err(#InvalidInput("sourceQuoteId exceeds 100 characters"));

    // CD-20: a cheap local check before the calls below; checked again after them.
    if (not isAdmin(msg.caller) and jobsCreatedToday(propertyId, Time.now()) >= MAX_NEW_JOBS_PER_DAY)
      return #err(dailyJobCapError());

    // M-1: caller must have write access (owner / co-owner / manager) to the
    // property. authorize falls back to "allowed" only when the
    // property canister is not wired (local dev / isolated tests).
    if (not isAdmin(msg.caller)) {
      switch (await* authorize(propertyId, msg.caller, msg.caller, true)) { case (#err(e)) return #err(e); case (#ok(_)) {} };
    };

    let id  = await newJobId();
    let now = Time.now();

    // State checks after the awaits above (TOCTOU).
    if (Index.count(jobsByProperty, propertyId) >= MAX_JOBS_PER_PROPERTY)
      return #err(#TierLimitReached("This property has reached the maximum number of job records"));
    if (not isAdmin(msg.caller) and jobsCreatedToday(propertyId, now) >= MAX_NEW_JOBS_PER_DAY)
      return #err(dailyJobCapError());
    if (jobs.get(id) != null) return #err(#InvalidInput("ID collision, retry"));

    let job: Job = {
      id;
      propertyId;
      homeowner        = msg.caller;
      contractor       = null;
      title;
      serviceType;
      description;
      contractorName;
      amount;
      completedDate;
      permitNumber;
      warrantyMonths;
      isDiy;
      status           = #Pending;
      verified         = false;
      homeownerSigned  = false;
      // DIY jobs pre-sign the contractor slot — no contractor to co-sign
      contractorSigned = isDiy;
      createdAt        = now;
      sourceQuoteId;
    };

    putJob(job);
    #ok(job)
  };

  /// Correct an unsigned record. Only while nobody has signed it (the DIY
  /// contractor slot is pre-signed and doesn't count), it isn't verified and
  /// no contractor is linked to it: once someone has signed, the record is
  /// what they signed and stays as it is. Same validation and access rule as
  /// createJob; id, property, homeowner, quote link and status are unchanged.
  public shared(msg) func updateJob(
    jobId: Text,
    title: Text,
    serviceType: ServiceType,
    description: Text,
    contractorName: ?Text,
    amount: Nat,
    completedDate: Time.Time,
    permitNumber: ?Text,
    warrantyMonths: ?Nat,
    isDiy: Bool
  ) : async Result.Result<Job, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };

    if (Text.size(title)        == 0) return #err(#InvalidInput("title cannot be empty"));
    if (Text.size(title)        > 200)  return #err(#InvalidInput("title exceeds 200 characters"));
    if (Text.size(description)  == 0) return #err(#InvalidInput("description cannot be empty"));
    if (Text.size(description)  > 5000) return #err(#InvalidInput("description exceeds 5000 characters"));
    if (amount == 0 and not isDiy)        return #err(#InvalidInput("amount must be greater than 0 for contractor jobs"));
    if (amount > MAX_JOB_AMOUNT_CENTS)    return #err(#InvalidInput("amount exceeds maximum of 100,000,000 cents ($1,000,000)"));
    if (completedDate > Time.now())       return #err(#InvalidInput("completedDate cannot be in the future"));
    if (not isDiy) {
      switch (contractorName) {
        case null    { return #err(#InvalidInput("contractorName is required for non-DIY jobs")) };
        case (?name) { if (Text.size(name) == 0) return #err(#InvalidInput("contractorName cannot be empty")) };
      };
    };
    if (optTooLong(contractorName, 200))           return #err(#InvalidInput("contractorName exceeds 200 characters"));
    if (optTooLong(permitNumber, MAX_PERMIT_CHARS)) return #err(#InvalidInput("permitNumber exceeds 100 characters"));

    let before = switch (jobs.get(jobId)) { case null { return #err(#NotFound) }; case (?j) j };
    if (not isAdmin(msg.caller)) {
      switch (await* authorize(before.propertyId, before.homeowner, msg.caller, true)) { case (#err(e)) return #err(e); case (#ok(_)) {} };
    };

    // State checks after the await (TOCTOU): the record may have been signed meanwhile.
    let j = switch (jobs.get(jobId)) { case null { return #err(#NotFound) }; case (?j) j };
    if (j.verified) return #err(#AlreadyVerified);
    if (j.homeownerSigned or (j.contractorSigned and not j.isDiy) or j.contractor != null)
      return #err(#InvalidInput("This record has been signed and can't be edited"));

    let updated : Job = {
      j with
      title;
      serviceType;
      description;
      contractorName   = if (isDiy) null else contractorName;
      amount;
      completedDate;
      permitNumber;
      warrantyMonths;
      isDiy;
      // DIY jobs pre-sign the contractor slot (as in createJob)
      contractorSigned = isDiy;
    };
    putJob(updated);
    #ok(updated)
  };

  /// Fetch a single job by ID.
  /// D-1/H-5: only the job's homeowner, its linked contractor, admins and
  /// trusted canisters get the record; everyone else gets #NotFound (so the
  /// call does not reveal whether the ID exists).
  public query(msg) func getJob(jobId: Text) : async Result.Result<Job, Error> {
    switch (jobs.get(jobId)) {
      case null { #err(#NotFound) };
      case (?j) { if (canViewJob(j, msg.caller)) #ok(j) else #err(#NotFound) };
    }
  };

  /// Fetch all jobs for a given property.
  /// Caller must be the property owner, an admin, or a trusted canister.
  public shared(msg) func getJobsForProperty(propertyId: Text) : async Result.Result<[Job], Error> {
    if (not isAdmin(msg.caller) and not isTrustedCanister(msg.caller)) {
      if (not tryConsumeReadSlot(msg.caller)) return #err(#RateLimited);
      switch (await* authorize(propertyId, msg.caller, msg.caller, false)) {
        case (#err(#Unavailable(m))) return #err(#Unavailable(m));
        case (#err(_)) return #ok([]);  // return empty rather than error for UX
        case (#ok(_)) {};
      };
    };
    let matches = Index.records(jobsByProperty, propertyId, jobs).toArray(
      
    );
    #ok(matches)
  };

  private func ownsJob(jobId : Text, caller : Principal) : Bool {
    switch (jobs.get(jobId)) { case (?j) loggedByCurrent(j, caller); case null false }
  };

  /// Jobs for several properties in one call (the dashboard's job summary and
  /// activity feed), with the same access rule as getJobsForProperty: ids the
  /// caller has no role on are skipped. A composite query, so the roles come
  /// from one property call instead of one update per property.
  public composite query(msg) func getJobsForProperties(propertyIds: [Text]) : async [Job] {
    if (msg.caller.isAnonymous()) return [];
    let ids = propertyIds.sliceToArray(0, Nat.min(propertyIds.size(), MAX_PROPERTY_BATCH));
    // X-5: with no property canister wired, a caller sees only jobs they
    // recorded themselves, never everyone's (as bills does).
    let open = isAdmin(msg.caller) or isTrustedCanister(msg.caller);
    let unwired = not open and Text.size(propCanisterId) == 0;
    let roles : [?Canisters.AccessRole] =
      if (open or unwired) [] else await Canisters.property(propCanisterId).getAccessRoles(ids, msg.caller);
    let out = List.empty<Job>();
    for (i in ids.keys()) {
      if (unwired) {
        for (j in Index.records(jobsByProperty, ids[i], jobs)) { if (loggedByCurrent(j, msg.caller)) out.add(j) };
      } else if (open or (i < roles.size() and Canisters.hasRole(roles[i]))) {
        for (j in Index.records(jobsByProperty, ids[i], jobs)) out.add(j);
      };
    };
    out.toArray()
  };

  /// #713: mark a job as an improvement or a repair for the owner's
  /// improvements record, or clear the mark with null. Anyone with write
  /// access to the property (owner, co-owner, manager) may set it. A signed or
  /// verified job can still be marked: the mark is the owner's own note and
  /// not part of what the contractor signed. Open or rejected contractor
  /// proposals aren't part of the record yet, so they can't be marked.
  public shared(msg) func setJobCostCategory(jobId: Text, category: ?CostCategory) : async Result.Result<(), Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    let before = switch (jobs.get(jobId)) { case null { return #err(#NotFound) }; case (?j) j };
    switch (await* authorize(before.propertyId, before.homeowner, msg.caller, true)) { case (#err(e)) return #err(e); case (#ok(_)) {} };

    // Re-read after the await: the job may have been deleted meanwhile.
    let j = switch (jobs.get(jobId)) { case null { return #err(#NotFound) }; case (?j) j };
    if (j.status == #PendingHomeownerApproval or j.status == #RejectedByHomeowner)
      return #err(#InvalidInput("Accept this proposed job before marking it"));
    switch (category) {
      case null   { costCategories.remove(jobId) };
      case (?c)   { costCategories.add(jobId, c) };
    };
    #ok(())
  };

  /// #713: the improvement/repair marks on the jobs of several properties, as
  /// (jobId, category) pairs. Same access rule as getJobsForProperties: ids
  /// the caller has no role on are skipped. Unmarked jobs are left out.
  public composite query(msg) func getJobCostCategories(propertyIds: [Text]) : async [(Text, CostCategory)] {
    if (msg.caller.isAnonymous()) return [];
    let ids = propertyIds.sliceToArray(0, Nat.min(propertyIds.size(), MAX_PROPERTY_BATCH));
    // X-5: with no property canister wired, a caller sees only jobs they
    // recorded themselves, never everyone's (as bills does).
    let open = isAdmin(msg.caller) or isTrustedCanister(msg.caller);
    let unwired = not open and Text.size(propCanisterId) == 0;
    let roles : [?Canisters.AccessRole] =
      if (open or unwired) [] else await Canisters.property(propCanisterId).getAccessRoles(ids, msg.caller);
    let out = List.empty<(Text, CostCategory)>();
    for (i in ids.keys()) {
      if (open or unwired or (i < roles.size() and Canisters.hasRole(roles[i]))) {
        for (jobId in Index.ids(jobsByProperty, ids[i])) {
          if (not unwired or ownsJob(jobId, msg.caller)) switch (costCategories.get(jobId)) {
            case (?c) out.add((jobId, c));
            case null {};
          };
        };
      };
    };
    out.toArray()
  };

  // ─── OQL (schema + execute) for AI assistants ─────────────────────────────
  // ICP MCP's query convention (shared/Oql.mo, service-discoverability skill
  // Layer 4): an assistant asks open-ended questions about the household's
  // record ("what did I spend on HVAC since 2023?") in one call that filters
  // and adds up here. Read-only. Rows come only from homes the caller has a
  // role on (property.getAccessRoles), as getJobsForProperties allows.

  /// The OQL catalogue: entity "jobs", its fields and their types.
  public query func schema() : async Text { Oql.schemaJson(JobOql.ENTITIES) };

  private func jobStatusText(s : JobStatus) : Text {
    switch s {
      case (#Pending) "Pending";
      case (#InProgress) "InProgress";
      case (#Completed) "Completed";
      case (#Verified) "Verified";
      case (#PendingHomeownerApproval) "PendingHomeownerApproval";
      case (#RejectedByHomeowner) "RejectedByHomeowner";
    }
  };

  private func optText(t : ?Text) : Oql.CellValue = switch t { case (?x) #text(x); case null #null_ };

  /// A job as a row of JobOql.JOBS, in its field order.
  private func jobRow(j : Job) : Oql.Row {
    [
      #text(j.id),
      #text(j.propertyId),
      #text(j.title),
      #text(ServiceTypes.toText(j.serviceType)),
      #text(j.description),
      optText(j.contractorName),
      #int(j.amount),
      #text(Oql.isoDate(j.completedDate)),
      #int(Oql.yearOfNs(j.completedDate)),
      optText(j.permitNumber),
      switch (permitStatuses.get(j.id)) {
        case (?#Open) #text("Open"); case (?#Closed) #text("Closed"); case (?#Expired) #text("Expired"); case null #null_;
      },
      switch (j.warrantyMonths) { case (?m) #int(m); case null #null_ },
      #bool(j.isDiy),
      #text(jobStatusText(j.status)),
      #bool(j.verified),
      #bool(j.homeownerSigned),
      #bool(j.contractorSigned),
      switch (costCategories.get(j.id)) {
        case (?#Improvement) #text("Improvement"); case (?#Repair) #text("Repair"); case null #null_;
      },
    ]
  };

  /// Runs one OQL query (a JSON object, see `schema()`) over the jobs of the
  /// caller's homes. Homes come from a propertyId eq/in condition when the
  /// query has one, otherwise from the jobs the caller recorded as homeowner;
  /// either way only homes the caller has a role on are read. A malformed
  /// query traps with a message starting "OQL:", as the convention expects.
  public composite query(msg) func execute(oql : Text) : async Oql.Result {
    let empty : Oql.Result = { hasMore = false; rows = [] };
    if (msg.caller.isAnonymous()) return empty;
    let q = switch (Oql.parse(oql, JobOql.ENTITIES)) {
      case (#ok(q)) q;
      case (#err(m)) Runtime.trap("OQL: " # m);
    };
    let named = Oql.textHints(q, "propertyId");
    let homes = List.empty<Text>();
    func addHome(id : Text) { if (homes.find(func h = h == id) == null) homes.add(id) };
    if (named.size() > 0) {
      for (id in named.values()) addHome(id);
    } else {
      for (j in Index.records(jobsByHomeowner, msg.caller.toText(), jobs)) addHome(j.propertyId);
    };
    if (homes.size() > JobOql.MAX_HOMES)
      Runtime.trap("OQL: this covers " # homes.size().toText() # " homes; pin at most " # JobOql.MAX_HOMES.toText() # " with a propertyId condition");
    let ids = homes.toArray();
    // X-5: with no property canister wired, a caller sees only jobs they
    // recorded themselves, never everyone's (as bills does).
    let open = isAdmin(msg.caller) or isTrustedCanister(msg.caller);
    let unwired = not open and Text.size(propCanisterId) == 0;
    let roles : [?Canisters.AccessRole] =
      if (open or unwired or ids.size() == 0) [] else {
        try { await Canisters.property(propCanisterId).getAccessRoles(ids, msg.caller) }
        catch (_) { Runtime.trap("OQL: the property canister didn't answer, so access can't be checked; try again later") }
      };
    let rows = List.empty<Oql.Row>();
    for (i in ids.keys()) {
      if (unwired) {
        for (j in Index.records(jobsByProperty, ids[i], jobs)) { if (loggedByCurrent(j, msg.caller)) rows.add(jobRow(j)) };
      } else if (open or (i < roles.size() and Canisters.hasRole(roles[i]))) {
        for (j in Index.records(jobsByProperty, ids[i], jobs)) rows.add(jobRow(j));
      };
    };
    Oql.run(q, rows.values())
  };

  // ─── #716: permit close-out and lien waivers ──────────────────────────────

  private transient let MAX_PAPERS_PER_JOB : Nat = 10;

  private func isProposal(j : Job) : Bool {
    j.status == #PendingHomeownerApproval or j.status == #RejectedByHomeowner
  };

  private func dropCloseout(jobId : Text) {
    permitStatuses.remove(jobId);
    jobPapers.remove(jobId);
  };

  private func closeoutOf(jobId : Text) : ?JobCloseout {
    let permitStatus = permitStatuses.get(jobId);
    let papers = jobPapers.get(jobId) ?? [];
    if (permitStatus == null and papers.size() == 0) null
    else ?{ jobId; permitStatus; papers }
  };

  /// #716: record where a job's permit stands, or clear it with null. Write
  /// access to the home (owner, co-owner, manager). Works on verified jobs:
  /// a permit usually closes after the work is signed.
  public shared(msg) func setPermitStatus(jobId: Text, status: ?PermitStatus) : async Result.Result<(), Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    let before = switch (jobs.get(jobId)) { case null { return #err(#NotFound) }; case (?j) j };
    switch (await* authorize(before.propertyId, before.homeowner, msg.caller, true)) { case (#err(e)) return #err(e); case (#ok(_)) {} };
    let j = switch (jobs.get(jobId)) { case null { return #err(#NotFound) }; case (?j) j };
    if (isProposal(j)) return #err(#InvalidInput("Accept this proposed job before recording its permit"));
    switch (status) {
      case null  { permitStatuses.remove(jobId) };
      case (?s)  { permitStatuses.add(jobId, s) };
    };
    #ok(())
  };

  /// #716: file a close-out paper (a vault document id) on a job. The
  /// household's writers may file either kind; the contractor who signed the
  /// job may file its final lien waiver. Filing the same document again
  /// replaces the entry. A DIY job has no contractor, so no lien waiver.
  public shared(msg) func addJobPaper(jobId: Text, kind: PaperKind, photoId: Text) : async Result.Result<(), Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    if (Text.size(photoId) == 0 or Text.size(photoId) > 100) return #err(#InvalidInput("Choose a document to file"));
    let before = switch (jobs.get(jobId)) { case null { return #err(#NotFound) }; case (?j) j };
    let byContractor = before.contractor == ?msg.caller and before.contractorSigned and kind == #FinalLienWaiver;
    // M-2 (security audit 2026-11-10): the paper must be a vault document of
    // the matching type on this job's home, so a report's "lien waiver on
    // file" count can't be made up. Asked first; reported only to callers who
    // pass the access check below, which stays the last await.
    let docProblem = await* paperDocProblem(photoId, kind, before.propertyId);
    if (not byContractor) {
      switch (await* authorize(before.propertyId, before.homeowner, msg.caller, true)) { case (#err(e)) return #err(e); case (#ok(_)) {} };
    };
    switch (docProblem) { case (?e) return #err(e); case null {} };
    let j = switch (jobs.get(jobId)) { case null { return #err(#NotFound) }; case (?j) j };
    if (j.propertyId != before.propertyId) return #err(#NotFound);
    if (isProposal(j)) return #err(#InvalidInput("Accept this proposed job before filing papers on it"));
    if (j.isDiy and kind == #FinalLienWaiver) return #err(#InvalidInput("A DIY job has no contractor to sign a lien waiver"));
    let kept = (jobPapers.get(jobId) ?? []).filter(func p = p.photoId != photoId);
    if (kept.size() >= MAX_PAPERS_PER_JOB) return #err(#InvalidInput("A job can hold up to " # MAX_PAPERS_PER_JOB.toText() # " close-out papers"));
    let paper : JobPaper = { kind; photoId; addedBy = msg.caller; addedAt = Time.now() };
    jobPapers.add(jobId, kept.concat([paper]));
    #ok(())
  };

  /// M-2: why `photoId` can't be filed as a `kind` paper on a job of
  /// `propertyId`, or null when it can. #Unavailable when the photo canister
  /// isn't wired or didn't answer (fail closed).
  private func paperDocProblem(photoId : Text, kind : PaperKind, propertyId : Text) : async* ?Error {
    if (Text.size(photoCanisterId) == 0)
      return ?#Unavailable("Filing close-out papers is unavailable right now. Please try again later.");
    let photo = actor (photoCanisterId) : actor {
      getPaperDocument : shared query Text -> async ?{ propertyId : Text; docType : Text };
    };
    let found = try { await photo.getPaperDocument(photoId) } catch _ {
      return ?#Unavailable(Canisters.unavailable("photo"))
    };
    let (wantType, label_) = switch kind {
      case (#FinalLienWaiver) ("LienWaiver", "a final lien waiver");
      case (#NoticeOfCommencement) ("NOC", "a Notice of Commencement");
    };
    switch (found) {
      case (?d) { if (d.propertyId == propertyId and d.docType == wantType) return null };
      case null {};
    };
    ?#InvalidInput("Choose " # label_ # " from this home's documents")
  };

  /// M-2: the photo canister says a vault document was deleted; it comes off
  /// every job on `propertyId` it was filed on. Returns how many papers went.
  /// The photo canister and admins only.
  public shared(msg) func paperDocumentDeleted(photoId: Text, propertyId: Text) : async Result.Result<Nat, Error> {
    if (msg.caller.toText() != photoCanisterId and not isAdmin(msg.caller)) return #err(#NotAuthorized);
    var removed = 0;
    for (jobId in Index.ids(jobsByProperty, propertyId)) {
      switch (jobPapers.get(jobId)) {
        case (?papers) {
          let kept = papers.filter(func p = p.photoId != photoId);
          if (kept.size() != papers.size()) {
            removed += papers.size() - kept.size();
            if (kept.size() == 0) jobPapers.remove(jobId) else jobPapers.add(jobId, kept);
          };
        };
        case null {};
      };
    };
    #ok(removed)
  };

  /// #716: take a paper off a job (the vault document itself stays). The
  /// household's writers, or whoever filed it.
  public shared(msg) func removeJobPaper(jobId: Text, photoId: Text) : async Result.Result<(), Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    let before = switch (jobs.get(jobId)) { case null { return #err(#NotFound) }; case (?j) j };
    let filedByCaller = (jobPapers.get(jobId) ?? []).any(func p = p.photoId == photoId and p.addedBy == msg.caller);
    if (not filedByCaller) {
      switch (await* authorize(before.propertyId, before.homeowner, msg.caller, true)) { case (#err(e)) return #err(e); case (#ok(_)) {} };
    };
    let papers = jobPapers.get(jobId) ?? [];
    let kept = papers.filter(func p = p.photoId != photoId);
    if (kept.size() == papers.size()) return #err(#NotFound);
    if (kept.size() == 0) jobPapers.remove(jobId) else jobPapers.add(jobId, kept);
    #ok(())
  };

  /// #716: permit statuses and close-out papers for the jobs of several
  /// properties. Same access rule as getJobsForProperties. Jobs with neither
  /// are left out.
  public composite query(msg) func getJobCloseouts(propertyIds: [Text]) : async [JobCloseout] {
    if (msg.caller.isAnonymous()) return [];
    let ids = propertyIds.sliceToArray(0, Nat.min(propertyIds.size(), MAX_PROPERTY_BATCH));
    // X-5: with no property canister wired, a caller sees only jobs they
    // recorded themselves, never everyone's (as bills does).
    let open = isAdmin(msg.caller) or isTrustedCanister(msg.caller);
    let unwired = not open and Text.size(propCanisterId) == 0;
    let roles : [?Canisters.AccessRole] =
      if (open or unwired) [] else await Canisters.property(propCanisterId).getAccessRoles(ids, msg.caller);
    let out = List.empty<JobCloseout>();
    for (i in ids.keys()) {
      if (open or unwired or (i < roles.size() and Canisters.hasRole(roles[i]))) {
        for (jobId in Index.ids(jobsByProperty, ids[i])) {
          if (not unwired or ownsJob(jobId, msg.caller)) switch (closeoutOf(jobId)) { case (?c) out.add(c); case null {} };
        };
      };
    };
    out.toArray()
  };

  /// #716: the same for one property, for the report canister (a plain
  /// query, so an update call can make it). Trusted canisters and admins only.
  public query(msg) func getCloseoutsForProperty(propertyId: Text) : async [JobCloseout] {
    if (not isAdmin(msg.caller) and not isTrustedCanister(msg.caller)) return [];
    let out = List.empty<JobCloseout>();
    for (jobId in Index.ids(jobsByProperty, propertyId)) {
      switch (closeoutOf(jobId)) { case (?c) out.add(c); case null {} };
    };
    out.toArray()
  };

  /// #716: for the photo canister. The property id when `uploader` is the
  /// contractor who signed this (non-DIY) job, so their final lien waiver can
  /// go straight into the home's document vault. Trusted canisters and
  /// admins only; null for everyone else.
  public query(msg) func waiverUploadTarget(jobId: Text, uploader: Principal) : async ?Text {
    if (not isAdmin(msg.caller) and not isTrustedCanister(msg.caller)) return null;
    switch (jobs.get(jobId)) {
      case (?j) {
        if (not j.isDiy and j.contractorSigned and j.contractor == ?uploader and not isProposal(j)) ?j.propertyId else null
      };
      case null null;
    }
  };

  /// Returns a lightweight snapshot of all jobs for a property, suitable for
  /// cross-canister consumption by the market canister's computePropertyScore.
  /// What a home owner paid is private: admins, trusted canisters (market) and
  /// notifiers (the Home Pulse relay) get every job; anyone else gets only the
  /// jobs they are the homeowner on, so a stranger gets [].
  public query(msg) func getJobSnapshotsForProperty(propertyId: Text) : async [JobSnapshot] {
    if (msg.caller.isAnonymous()) return [];
    let all = isAdmin(msg.caller) or isTrustedCanister(msg.caller) or isNotifier(msg.caller);
    Iter.toArray(Index.records(jobsByProperty, propertyId, jobs).filter(
      func(j: Job) : Bool { all or loggedByCurrent(j, msg.caller) }
    ).map(
      func(j: Job) : JobSnapshot {
        {
          serviceType   = serviceTypeText(j.serviceType);
          completedYear = Score.yearOf(j.completedDate);
          amountCents   = j.amount;
          isDiy         = j.isDiy;
          isVerified    = countsAsVerified(j);
        }
      }
    ))
  };

  /// R2: ids of this property's dual-signed jobs whose contractor signature
  /// came from an UNVERIFIED contractor profile. Those jobs are excluded from
  /// scores, certificates and report verified-job counts. Read by the report
  /// canister and by the frontend (to label them).
  public query func getUnattestedJobIds(propertyId: Text) : async [Text] {
    Iter.toArray(Iter.map(
      Index.records(jobsByProperty, propertyId, jobs).filter(func(j: Job) : Bool {
        j.verified and not countsAsVerified(j)
      }),
      func(j: Job) : Text { j.id }
    ))
  };

  /// Returns all jobs whose homeowner field matches the given principal.
  /// D-1/H-5: caller-scoped — only that principal itself, admins and trusted
  /// canisters get the list; anyone else gets [].
  public query(msg) func getJobsByOwner(owner: Principal) : async [Job] {
    if (msg.caller.isAnonymous()) return [];
    // Notifiers: the relay builds the weekly Home Pulse email from these.
    if (msg.caller != owner and not isAdmin(msg.caller) and not isTrustedCanister(msg.caller) and not isNotifier(msg.caller)) return [];
    Index.records(jobsByHomeowner, owner.toText(), jobs)
      .filter(func(j : Job) : Bool { not soldHome(j.propertyId, owner) }).toArray()
  };

  /// X-8: the property canister reports that `from` sold `propertyId` to
  /// `to`. `from` stops reading the jobs they recorded on it (getJob,
  /// getJobsByOwner); `to` loses any earlier mark, so buying a home back
  /// restores the view. The property canister and admins only.
  public shared(msg) func propertyTransferred(propertyId : Text, from : Principal, to : Principal) : async Result.Result<(), Error> {
    if (msg.caller.toText() != propCanisterId and not isAdmin(msg.caller)) return #err(#NotAuthorized);
    if (propertyId.size() == 0 or propertyId.size() > 100) return #err(#InvalidInput("invalid propertyId"));
    markFormer(propertyId, from, false);
    markFormer(propertyId, to, true);
    // The new owner hasn't chosen to share this home's costs.
    Index.delete(costShares, shareIndexes, propertyId);
    #ok(())
  };

  /// SA-8 (security audit 2026-12-23): the property canister reports that
  /// `who` lost their role on `propertyId` (allowed = false), or has one again.
  /// Without a role they stop reading the jobs they logged there. The property
  /// canister and admins only.
  public shared(msg) func accessChanged(propertyId : Text, who : Principal, allowed : Bool) : async Result.Result<(), Error> {
    if (msg.caller.toText() != propCanisterId and not isAdmin(msg.caller)) return #err(#NotAuthorized);
    if (propertyId.size() == 0 or propertyId.size() > 100) return #err(#InvalidInput("invalid propertyId"));
    markFormer(propertyId, who, allowed);
    #ok(())
  };

  /// Records whether `who` may still read the jobs they logged on a home.
  private func markFormer(propertyId : Text, who : Principal, allowed : Bool) {
    let others = (formerOwners.get(propertyId) ?? []).filter(func(x : Principal) : Bool { x != who });
    let grown = if (allowed) others else others.concat([who]);
    // Keep the 100 most recent for one home.
    let next = if (grown.size() > 100) grown.sliceToArray(grown.size() - 100 : Int, grown.size()) else grown;
    if (next.size() == 0) formerOwners.remove(propertyId) else formerOwners.add(propertyId, next);
  };

  /// Fetch jobs where the caller is the linked contractor and has not yet signed.
  public query(msg) func getJobsPendingMySignature() : async [Job] {
    Iter.toArray(Index.records(jobsByContractor, msg.caller.toText(), jobs).filter(func(j: Job) : Bool {
      not j.contractorSigned and not j.verified
    }))
  };

  /// Fetch the caller's own jobs sourced via a HomeGentic quote request — the
  /// bids they won. Contractor-scoped counterpart to getReferralJobs (which is
  /// admin-only and returns every contractor's jobs). Backs the Contractor Plan
  /// & Billing fee ledger.
  public query(msg) func getMyReferralJobs() : async [Job] {
    Iter.toArray(Index.records(jobsByContractor, msg.caller.toText(), jobs).filter(func(j: Job) : Bool {
      switch (j.sourceQuoteId) {
        case (?qid) { Text.size(qid) > 0 };
        case null   { false };
      }
    }))
  };

  /// Update a job's status. Only the homeowner (or admin) can do this on unverified jobs.
  public shared(msg) func updateJobStatus(jobId: Text, status: JobStatus) : async Result.Result<Job, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };

    switch (jobs.get(jobId)) {
      case null { #err(#NotFound) };
      case (?existing) {
        if (existing.verified) return #err(#AlreadyVerified);
        if (not isAdmin(msg.caller)) {
          switch (await* authorize(existing.propertyId, existing.homeowner, msg.caller, true)) { case (#err(e)) return #err(e); case (#ok(_)) {} };
        };

        // Re-read fresh after the await above — a concurrent call (verifyJob,
        // linkContractor, another updateJobStatus) could have already mutated
        // this job while this call was suspended waiting on authorize.
        switch (jobs.get(jobId)) {
          case null { return #err(#NotFound) };
          case (?fresh) {
            if (fresh.verified) return #err(#AlreadyVerified);

            let updated: Job = {
              id               = fresh.id;
              propertyId       = fresh.propertyId;
              homeowner        = fresh.homeowner;
              contractor       = fresh.contractor;
              title            = fresh.title;
              serviceType      = fresh.serviceType;
              description      = fresh.description;
              contractorName   = fresh.contractorName;
              amount           = fresh.amount;
              completedDate    = fresh.completedDate;
              permitNumber     = fresh.permitNumber;
              warrantyMonths   = fresh.warrantyMonths;
              isDiy            = fresh.isDiy;
              status;
              verified         = fresh.verified;
              homeownerSigned  = fresh.homeownerSigned;
              contractorSigned = fresh.contractorSigned;
              createdAt        = fresh.createdAt;
              sourceQuoteId    = fresh.sourceQuoteId;
            };
            putJob(updated);
            #ok(updated)
          };
        }
      };
    }
  };

  /// Link a contractor Principal to a job. Only the homeowner can do this.
  /// Not applicable to DIY jobs.
  public shared(msg) func linkContractor(jobId: Text, contractorPrincipal: Principal) : async Result.Result<Job, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };

    switch (jobs.get(jobId)) {
      case null { #err(#NotFound) };
      case (?existing) {
        if (existing.verified) return #err(#AlreadyVerified);
        // M-2: the contractor must be a different party — not the caller, the
        // job's homeowner, or anyone with a role on the property — otherwise
        // the homeowner could complete the "dual" signature alone.
        if (contractorPrincipal.isAnonymous() or contractorPrincipal == msg.caller
            or contractorPrincipal == existing.homeowner)
          return #err(#InvalidInput("The contractor must be a different person from the homeowner"));
        switch (await* authorize(existing.propertyId, existing.homeowner, msg.caller, true)) { case (#err(e)) return #err(e); case (#ok(_)) {} };
        switch (await* isPropertyParty(existing.propertyId, contractorPrincipal)) {
          case (#err(e))    return #err(e);
          case (#ok(true))  return #err(#InvalidInput("The contractor must be a different person from the homeowner"));
          case (#ok(false)) {};
        };
        // R2: only principals with a contractor profile can be linked (fails
        // closed if the contractor canister errors; skipped only when it is
        // not wired, i.e. local dev).
        switch (await contractorStatus(contractorPrincipal)) {
          case (?(false, _)) { return #err(#InvalidInput("That principal has no contractor profile")) };
          case _ {};
        };

        // Re-read fresh after the await above — a concurrent call could have
        // already verified or otherwise mutated this job while this call was
        // suspended waiting on authorize.
        switch (jobs.get(jobId)) {
          case null { return #err(#NotFound) };
          case (?fresh) {
            if (fresh.verified) return #err(#AlreadyVerified);
            if (fresh.isDiy) return #err(#InvalidInput("Cannot link contractor to a DIY job"));

            let updated: Job = {
              id               = fresh.id;
              propertyId       = fresh.propertyId;
              homeowner        = fresh.homeowner;
              contractor       = ?contractorPrincipal;
              title            = fresh.title;
              serviceType      = fresh.serviceType;
              description      = fresh.description;
              contractorName   = fresh.contractorName;
              amount           = fresh.amount;
              completedDate    = fresh.completedDate;
              permitNumber     = fresh.permitNumber;
              warrantyMonths   = fresh.warrantyMonths;
              isDiy            = fresh.isDiy;
              status           = fresh.status;
              verified         = fresh.verified;
              homeownerSigned  = fresh.homeownerSigned;
              contractorSigned = fresh.contractorSigned;
              createdAt        = fresh.createdAt;
              sourceQuoteId    = fresh.sourceQuoteId;
            };
            putJob(updated);
            if (fresh.homeownerSigned and not fresh.contractorSigned) {
              notifyAwaitingContractorSignature(updated, contractorPrincipal);
            };
            #ok(updated)
          };
        }
      };
    }
  };

  /// Sign off on a completed job.
  ///
  /// Verification rules:
  ///   DIY job        — homeowner signature alone is sufficient.
  ///   Contractor job — both homeowner AND contractor must sign.
  public shared(msg) func verifyJob(jobId: Text) : async Result.Result<Job, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };

    switch (jobs.get(jobId)) {
      case null {
        Debug.print("job.verifyJob: not found: " # jobId);
        countError("verifyJob");
        #err(#NotFound)
      };
      case (?existing) {
        if (existing.verified) return #err(#AlreadyVerified);

        let caller       = msg.caller;
        let isContractor = switch (existing.contractor) {
          case null    { false };
          case (?con)  { caller == con };
        };
        let isHomeowner = if (isContractor) false else {
          switch (await* authorize(existing.propertyId, existing.homeowner, caller, true)) {
            case (#ok(_)) true;
            case (#err(#Unavailable(m))) return #err(#Unavailable(m));
            case (#err(_)) false;
          }
        };

        if (not isHomeowner and not isContractor) {
          Debug.print("job.verifyJob: unauthorized: " # caller.toText() # " job=" # jobId);
          countError("verifyJob");
          return #err(#NotAuthorized);
        };

        // R2: record whether the contractor signature comes from a verified
        // contractor profile — when the contractor signs now, or when the
        // homeowner completes a job whose contractor signed before R2.
        let attestNow : ?Bool = if (existing.isDiy) null else {
          let needed = isContractor
            or contractorAttest.get(jobId) == null;
          switch (existing.contractor) {
            case (?con) {
              if (not needed) null else switch (await contractorStatus(con)) {
                case null          { null };
                case (?(_, isVer)) { ?isVer };
              }
            };
            case null { null };
          }
        };

        // Re-read fresh after the (conditional) await above — a concurrent
        // verifyJob call from the other party could have already recorded
        // its signature while this call was suspended waiting on
        // checkPropertyAuth. Building newHomeownerSigned/newContractorSigned
        // from the stale pre-await snapshot would let this write clobber the
        // other party's signature instead of combining with it.
        let existing2 = switch (jobs.get(jobId)) {
          case null   { return #err(#NotFound) };
          case (?job) { job };
        };
        if (existing2.verified) return #err(#AlreadyVerified);
        // The linked contractor may have changed while this call awaited.
        if (existing2.contractor != existing.contractor) return #err(#InvalidInput("Job changed, retry"));

        let newHomeownerSigned  = existing2.homeownerSigned  or isHomeowner;
        let newContractorSigned = existing2.contractorSigned or isContractor;

        // DIY: only homeowner signature needed.
        // Contractor: both signatures needed.
        let fullyVerified = if (existing2.isDiy) {
          newHomeownerSigned
        } else {
          newHomeownerSigned and newContractorSigned
        };

        let updated: Job = {
          id               = existing2.id;
          propertyId       = existing2.propertyId;
          homeowner        = existing2.homeowner;
          contractor       = existing2.contractor;
          title            = existing2.title;
          serviceType      = existing2.serviceType;
          description      = existing2.description;
          contractorName   = existing2.contractorName;
          amount           = existing2.amount;
          completedDate    = existing2.completedDate;
          permitNumber     = existing2.permitNumber;
          warrantyMonths   = existing2.warrantyMonths;
          isDiy            = existing2.isDiy;
          status           = if (fullyVerified) #Verified else existing2.status;
          verified         = fullyVerified;
          homeownerSigned  = newHomeownerSigned;
          contractorSigned = newContractorSigned;
          createdAt        = existing2.createdAt;
          sourceQuoteId    = existing2.sourceQuoteId;
        };
        putJob(updated);
        switch (attestNow) {
          case (?ok) {
            if (isContractor or (fullyVerified and contractorAttest.get(jobId) == null))
              contractorAttest.add(jobId, ok);
          };
          case null {};
        };

        if (isContractor and not existing2.contractorSigned and not newHomeownerSigned) {
          notifyAwaitingSignature(updated);
        };
        if (fullyVerified and isContractor) {
          notifyJobVerified(updated);
        };
        if (isHomeowner and not existing2.homeownerSigned and not newContractorSigned) {
          switch (existing2.contractor) {
            case (?con) { notifyAwaitingContractorSignature(updated, con) };
            case null {};  // DIY, or no contractor linked yet — linkContractor notifies later
          };
        };

        if (fullyVerified and not existing2.verified) {
          switch (existing2.contractor) {
            case (?con) { notifyReviewRequest(updated, con) };
            case null {};
          };
        };
        if (fullyVerified and not existing2.isDiy) {
          switch (existing2.contractor) {
            case (?con) { await* reportReferralJob(updated, con) };
            case null {};
          };
        };

        // Notify contractor canister when job becomes fully verified
        if (fullyVerified and Text.size(contrCanisterId) > 0) {
          switch (existing2.contractor) {
            case (?con) {
              let svcText = serviceTypeText(existing2.serviceType);
              // The error is discarded, so its type is left open: a tag the
              // contractor canister adds can't make the reply undecodable.
              let contrActor = actor(contrCanisterId) : actor {
                recordJobVerified : (Principal, Text, Text, Principal) -> async { #ok : (); #err : Any };
              };
              // Await with try/catch so canister traps or network errors don't
              // propagate. #err results (e.g. #NotAuthorized) are valid values
              // and are simply discarded — job verification is already committed.
              try {
                ignore await contrActor.recordJobVerified(con, jobId, svcText, existing2.homeowner);
              } catch (_e) {};
            };
            case null {};
          };
        };

        #ok(updated)
      };
    }
  };

  // ─── Sensor-Triggered Job Creation ───────────────────────────────────────────

  /// Called exclusively by the Sensor canister to open a pending job on behalf
  /// of a property owner when a critical IoT alert fires.
  ///
  /// contractorName is left null — the homeowner assigns one later.
  /// Returns the new job ID as Text, or an error message as Text.
  public shared(msg) func createSensorJob(
    propertyId  : Text,
    homeowner   : Principal,
    title       : Text,
    serviceType : ServiceType,
    description : Text
  ) : async Result.Result<Text, Text> {
    if (isPaused) return #err("Canister is paused");
    if (not isSensor(msg.caller) and not isAdmin(msg.caller) and not isTrustedCanister(msg.caller))
      return #err("Unauthorized");
    if (Text.size(propertyId) == 0) return #err("propertyId required");
    if (Text.size(title)      == 0) return #err("title required");

    // 14.2.1 — verify that the sensor device's stored homeowner actually owns
    // the property before creating a job on their behalf.
    if (Text.size(propCanisterId) > 0) {
      switch (await* Canisters.ownerOf(propCanisterId, propertyId)) {
        case (#err(_))    { return #err("The property service didn't answer. Please try again in a minute.") };
        case (#ok(null))  { return #err("Property not found") };
        case (#ok(?owner)) {
          if (owner != homeowner)
            return #err("Sensor homeowner does not match property owner");
        };
      };
    };

    let id  = await newJobId();
    let now = Time.now();
    if (Index.count(jobsByProperty, propertyId) >= MAX_JOBS_PER_PROPERTY) return #err("Job limit reached for property");
    if (jobs.get(id) != null) return #err("ID collision, retry");

    let job : Job = {
      id;
      propertyId;
      homeowner;
      contractor       = null;
      title;
      serviceType;
      description;
      contractorName   = null;
      amount           = 0;
      completedDate    = now;
      permitNumber     = null;
      warrantyMonths   = null;
      isDiy            = false;
      status           = #Pending;
      verified         = false;
      homeownerSigned  = false;
      contractorSigned = false;
      createdAt        = now;
      sourceQuoteId    = null;
    };

    putJob(job);
    notifySensorAlert(job);
    #ok(id)
  };

  // ─── Admin Functions ──────────────────────────────────────────────────────────

  /// Wire the job canister to the contractor canister so trust scores
  /// auto-increment on job verification. Must be called once post-deploy.
  public shared(msg) func setContractorCanisterId(id: Text) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    contrCanisterId := id;
    #ok(())
  };

  /// Wire the job canister to the fee canister for the Contractor Free
  /// referral fee. fee.setJobCanisterId must name this canister too.
  public shared(msg) func setFeeCanisterId(id: Text) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    feeCanisterId := id;
    #ok(())
  };

  /// Wire the job canister to the photo canister, which vouches for the
  /// vault documents filed as close-out papers (addJobPaper).
  public shared(msg) func setPhotoCanisterId(id: Text) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    photoCanisterId := id;
    #ok(())
  };

  /// Wire the job canister to the property canister for ownership verification.
  /// Must be called once after both canisters are deployed.
  public shared(msg) func setPropertyCanisterId(id: Text) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    propCanisterId := id;
    #ok(())
  };

  /// Wire the job canister to the payment canister for tier-based cap enforcement.
  /// Must be called once after both canisters are deployed.
  public shared(msg) func setPaymentCanisterId(id: Text) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    payCanisterId := id;
    #ok(())
  };

  /// Authorize a Sensor canister principal to call createSensorJob().
  public shared(msg) func addSensorCanister(sensor: Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    authorizedSensors := Admin.add(authorizedSensors, sensor);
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

  /// Register a canister principal as trusted for inter-canister calls.
  /// Trusted canisters bypass per-principal rate limiting and may call
  /// restricted functions (e.g. createSensorJob). Admin only.
  public shared(msg) func addTrustedCanister(p: Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    trustedCanisterEntries := Admin.add(trustedCanisterEntries, p);
    #ok(())
  };

  public shared(msg) func removeTrustedCanister(p: Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    trustedCanisterEntries := Admin.remove(trustedCanisterEntries, p);
    #ok(())
  };

  public query func getTrustedCanisters() : async [Principal] {
    trustedCanisterEntries
  };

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

  /// R2: called by the contractor canister when an admin verifies (or
  /// un-verifies) a contractor, so that contractor's recorded signatures start
  /// (or stop) counting. Only touches jobs that already have an attestation
  /// entry. Contractor canister or admin only. Returns the entries changed.
  public shared(msg) func refreshContractorAttestation(contractor: Principal, isVerified: Bool) : async Result.Result<Nat, Error> {
    let fromContr = Text.size(contrCanisterId) > 0 and msg.caller.toText() == contrCanisterId;
    if (not fromContr and not isAdmin(msg.caller)) return #err(#NotAuthorized);
    var changed : Nat = 0;
    for (j in Index.records(jobsByContractor, contractor.toText(), jobs)) {
      switch (contractorAttest.get(j.id)) {
        case (?cur) {
          if (cur != isVerified) {
            contractorAttest.add(j.id, isVerified);
            changed += 1;
          };
        };
        case null {};
      };
    };
    #ok(changed)
  };

  /// Certification data for a property.
  /// Returns how many jobs are verified, how many distinct key systems are verified,
  /// and which key systems (HVAC / Roofing / Plumbing / Electrical) have at least
  /// one verified job.  Callers apply their own score threshold (≥ 88) on top.
  public query func getCertificationData(propertyId: Text) : async {
    verifiedJobCount   : Nat;
    verifiedKeySystems : [Text];
    meetsStructural    : Bool;   // verifiedJobCount >= 3 AND verifiedKeySystems.size() >= 2
  } {
    let _KEY_SYSTEMS : [Text] = ["HVAC", "Roofing", "Plumbing", "Electrical"];
    var verifiedCount : Nat = 0;
    var foundSystems : [Text] = [];

    for (j in Index.records(jobsByProperty, propertyId, jobs)) {
      if (countsAsVerified(j)) {
        verifiedCount += 1;
        let svcText = switch (j.serviceType) {
          case (#HVAC)       "HVAC";
          case (#Roofing)    "Roofing";
          case (#Plumbing)   "Plumbing";
          case (#Electrical) "Electrical";
          case _             "";
        };
        if (svcText != "" and Option.isNull(foundSystems.find(func(s) { s == svcText }))) {
          foundSystems := foundSystems.concat([svcText]);
        };
      };
    };

    {
      verifiedJobCount   = verifiedCount;
      verifiedKeySystems = foundSystems;
      meetsStructural    = verifiedCount >= 3 and foundSystems.size() >= 2;
    }
  };

  // ─── Builder: subcontractor record import ────────────────────────────────────

  /// Batch-import job records on behalf of a Builder.
  ///
  /// • Designed for the construction phase before first-buyer transfer.
  /// • Jobs are pre-verified — the importer attests to the work.
  /// • Both homeownerSigned and contractorSigned are set to true.
  /// • The `homeowner` field is set to the property's current owner (or the
  ///   caller when the property canister is not wired).
  ///
  /// J-1/H-2: because these jobs skip the dual signature, only admins may
  /// call this. The auth canister has no cross-canister role lookup (hasRole
  /// only answers for msg.caller), so a self-declared Builder role cannot be
  /// checked here; builder imports go through an admin / back-office
  /// identity. Trusted canisters (sensor, report, contractor, property) are
  /// trusted to read jobs, not to mint pre-signed ones, and none calls this.
  public shared(msg) func builderImportJob(
    propertyId:     Text,
    serviceType:    ServiceType,
    contractorName: Text,
    amount:         Nat,
    completedDate:  Time.Time,
    description:    Text,
    permitNumber:   ?Text,
    warrantyMonths: ?Nat
  ) : async Result.Result<Job, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);

    if (Text.size(propertyId)    == 0) return #err(#InvalidInput("propertyId cannot be empty"));
    if (Text.size(contractorName) == 0) return #err(#InvalidInput("contractorName is required"));
    if (Text.size(contractorName) > 200) return #err(#InvalidInput("contractorName exceeds 200 characters"));
    if (amount == 0)                   return #err(#InvalidInput("amount must be greater than 0"));
    if (amount > MAX_JOB_AMOUNT_CENTS) return #err(#InvalidInput("amount exceeds maximum of 100,000,000 cents ($1,000,000)"));
    if (Text.size(description)   == 0) return #err(#InvalidInput("description cannot be empty"));
    if (Text.size(description)   > 5000) return #err(#InvalidInput("description exceeds 5000 characters"));
    if (optTooLong(permitNumber, MAX_PERMIT_CHARS)) return #err(#InvalidInput("permitNumber exceeds 100 characters"));
    if (completedDate > Time.now())    return #err(#InvalidInput("completedDate cannot be in the future"));

    // Attribute the job to the property's current owner so they can read it.
    let homeowner : Principal = if (Text.size(propCanisterId) > 0) {
      switch (await* propertyOwner(propertyId)) {
        case (#err(e))    { return #err(e) };
        case (#ok(owner)) { owner };
      };
    } else { msg.caller };

    let id  = await newJobId();
    let now = Time.now();
    if (Index.count(jobsByProperty, propertyId) >= MAX_JOBS_PER_PROPERTY)
      return #err(#TierLimitReached("This property has reached the maximum number of job records"));
    if (jobs.get(id) != null) return #err(#InvalidInput("ID collision, retry"));

    let job: Job = {
      id;
      propertyId;
      homeowner;
      contractor       = null;
      title            = contractorName;
      serviceType;
      description;
      contractorName   = ?contractorName;
      amount;
      completedDate;
      permitNumber;
      warrantyMonths;
      isDiy            = false;
      status           = #Verified;
      verified         = true;
      homeownerSigned  = true;
      contractorSigned = true;
      createdAt        = now;
      sourceQuoteId    = null;
    };

    putJob(job);
    #ok(job)
  };

  // ─── Contractor Invite Tokens ─────────────────────────────────────────────────

  private func blobToHex(b : Blob) : Text {
    let hex   = ['0','1','2','3','4','5','6','7','8','9','a','b','c','d','e','f'];
    let bytes = b.toArray();
    var result = "";
    for (byte in bytes.values()) {
      let n = byte.toNat();
      result #= hex[n / 16].toText();
      result #= hex[n % 16].toText();
    };
    result
  };

  /// Create a single-use invite token for a job so a contractor can sign
  /// without needing a HomeGentic account.  Caller must be the job's homeowner.
  /// The address shown to the contractor is read from the property canister;
  /// `typedAddress` is used only when property isn't wired (local dev).
  /// Token expires after 48 hours.
  public shared(msg) func createInviteToken(
    jobId:        Text,
    typedAddress: Text
  ) : async Result.Result<Text, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };

    let job = switch (jobs.get(jobId)) {
      case null    { return #err(#NotFound) };
      case (?j)    { j };
    };

    switch (await* authorize(job.propertyId, job.homeowner, msg.caller, true)) { case (#err(e)) return #err(e); case (#ok(_)) {} };
    if (job.isDiy)                   return #err(#InvalidInput("DIY jobs do not require contractor signature"));
    if (job.contractorSigned)        return #err(#InvalidInput("Contractor has already signed this job"));

    let propertyAddress : Text = if (Text.size(propCanisterId) > 0) {
      let propActor : actor { getPropertyAddress : shared query Text -> async ?Text } = actor (propCanisterId);
      let found = try { await propActor.getPropertyAddress(job.propertyId) }
                  catch (_) { return #err(#Unavailable(Canisters.unavailable("property"))) };
      switch (found) {
        case (?a) { a };
        case null { return #err(#NotFound) };
      }
    } else { typedAddress };

    let randBytes = await Random.blob();
    let token     = "INV_" # blobToHex(randBytes);
    let now       = Time.now();
    let entry : InviteToken = {
      token;
      jobId;
      propertyAddress;
      createdAt           = now;
      expiresAt           = now + 48 * 60 * 60 * 1_000_000_000;
      usedAt              = null;
      // R2: when a contractor is already linked to the job the invite is
      // bound to that profile; otherwise it is a bearer link (guest flow).
      contractorPrincipal = job.contractor;
    };
    inviteTokens.add(token, entry);
    #ok(token)
  };

  /// Return a safe preview of the job for the public verify page.
  /// No authentication required — the token is the credential.
  public query func getJobByInviteToken(token: Text) : async Result.Result<InvitePreview, Error> {
    let invite = switch (inviteTokens.get(token)) {
      case null    { return #err(#NotFound) };
      case (?i)    { i };
    };
    // SA-13: the link shows the home's address, so it stops with its 48 hours.
    // A used one still opens until then: the contractor adds a lien waiver there.
    if (Time.now() > invite.expiresAt) return #err(#InvalidInput("This invite link has expired"));
    let job = switch (jobs.get(invite.jobId)) {
      case null    { return #err(#NotFound) };
      case (?j)    { j };
    };
    #ok({
      jobId           = job.id;
      title           = job.title;
      serviceType     = job.serviceType;
      description     = job.description;
      amount          = job.amount;
      completedDate   = job.completedDate;
      propertyAddress = invite.propertyAddress;
      contractorName  = job.contractorName;
      expiresAt       = invite.expiresAt;
      alreadySigned   = job.contractorSigned;
    })
  };

  /// Redeem an invite token: mark the contractor's signature on the job.
  /// M-12: Caller is captured; if the token was locked to a specific contractor
  /// principal, only that principal may redeem it. Tokens without one are bearer links —
  /// the guest-contractor flow, where the homeowner can't know the signer's principal.
  /// Sets contractorSigned = true; if homeownerSigned is also true, auto-verifies.
  ///
  /// #518 — the redeemer now supplies identity fields (name/phone/email,
  /// optional license number). These are cross-called to the contractor
  /// canister to create-or-link a ContractorProfile for the redeeming
  /// principal (admin-approval-gated, isVerified defaults false — same
  /// unverified-tier weight every new contractor starts at; NOT a live
  /// license-registry check, see #518's non-goals) before the job is
  /// mutated, so a rejected identity never burns the single-use token.
  public shared(msg) func redeemInviteToken(
    token:          Text,
    contractorName: Text,
    phone:          Text,
    email:          Text,
    licenseNumber:  ?Text,
  ) : async Result.Result<Job, Error> {
    // M-2: anonymous / pause / rate-limit checks (inspect is not a boundary).
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    if (Text.size(token) > 100) return #err(#NotFound);
    let invite = switch (inviteTokens.get(token)) {
      case null    { return #err(#NotFound) };
      case (?i)    { i };
    };

    if (invite.usedAt != null)            return #err(#InvalidInput("This invite link has already been used"));
    if (Time.now() > invite.expiresAt)    return #err(#InvalidInput("This invite link has expired"));

    // M-12: Validate caller against intended contractor principal (when set).
    switch (invite.contractorPrincipal) {
      case (?intended) {
        if (msg.caller != intended) return #err(#NotAuthorized);
      };
      case null {}; // bearer link (guest contractor) — the link itself is the credential
    };

    let job = switch (jobs.get(invite.jobId)) {
      case null    { return #err(#NotFound) };
      case (?j)    { j };
    };

    if (job.contractorSigned)             return #err(#AlreadyVerified);

    if (Text.size(contractorName) == 0) return #err(#InvalidInput("contractorName cannot be empty"));
    if (Text.size(phone) == 0)          return #err(#InvalidInput("phone cannot be empty"));
    if (Text.size(email) == 0)          return #err(#InvalidInput("email cannot be empty"));
    if (Text.size(contractorName) > 200 or Text.size(phone) > 50 or Text.size(email) > 254
        or optTooLong(licenseNumber, 100))
      return #err(#InvalidInput("contractor details are too long"));

    // M-2: the signer must be a different party from the homeowner side.
    // A job already linked to a contractor can only be signed by that contractor.
    if (msg.caller == job.homeowner) return #err(#NotAuthorized);
    switch (job.contractor) {
      case (?linked) { if (msg.caller != linked) return #err(#NotAuthorized) };
      case null {};
    };
    switch (await* isPropertyParty(job.propertyId, msg.caller)) {
      case (#err(e))    return #err(e);
      case (#ok(true))  return #err(#NotAuthorized);
      case (#ok(false)) {};
    };

    let svcText = serviceTypeText(job.serviceType);

    // Identity capture happens BEFORE any job/token mutation — a rejected
    // identity (bad format, contractor canister down) must not burn the
    // single-use invite token.
    if (Text.size(contrCanisterId) > 0) {
      type ContrError = Errors.Common or { #AlreadyExists };
      let contrActor = actor(contrCanisterId) : actor {
        createOrLinkGuestProfile : (Principal, Text, Text, Text, ?Text, Text, Text) -> async { #ok : (); #err : ContrError };
      };
      let linked = try { await contrActor.createOrLinkGuestProfile(msg.caller, contractorName, phone, email, licenseNumber, svcText, job.id) }
                   catch (_) { return #err(#Unavailable(Canisters.unavailable("contractor"))) };
      switch (linked) {
        case (#err(#Paused))         { return #err(#Paused) };
        case (#err(#RateLimited))    { return #err(#RateLimited) };
        case (#err(#Unavailable(m))) { return #err(#Unavailable(m)) };
        case (#err(_)) { return #err(#InvalidInput("Could not verify contractor identity — check name/phone/email/license format")) };
        case (#ok(())) {};
      };
    };

    // R2: the redeemer must hold a contractor profile (the guest flow above
    // creates one, unverified). Record whether it is admin-verified: only a
    // verified profile's signature counts toward scores and certificates.
    let attest : ?Bool = switch (await contractorStatus(msg.caller)) {
      case null              { null };   // contractor canister not wired (local dev)
      case (?(false, _))     { return #err(#InvalidInput("A contractor profile is required to sign this job")) };
      case (?(true, isVer))  { ?isVer };
    };

    // Re-read fresh after the await above — a concurrent call could have
    // already redeemed this same token (or otherwise mutated the job) while
    // this call was suspended waiting on the contractor canister.
    let freshInvite = switch (inviteTokens.get(token)) {
      case null    { return #err(#NotFound) };
      case (?i)    { i };
    };
    if (freshInvite.usedAt != null)         return #err(#InvalidInput("This invite link has already been used"));
    let freshJob = switch (jobs.get(freshInvite.jobId)) {
      case null    { return #err(#NotFound) };
      case (?j)    { j };
    };
    if (freshJob.contractorSigned)          return #err(#AlreadyVerified);
    if (freshJob.verified)                  return #err(#AlreadyVerified);
    if (msg.caller == freshJob.homeowner)   return #err(#NotAuthorized);
    switch (freshJob.contractor) {
      case (?linked) { if (msg.caller != linked) return #err(#NotAuthorized) };
      case null {};
    };
    switch (freshInvite.contractorPrincipal) {
      case (?intended) { if (msg.caller != intended) return #err(#NotAuthorized) };
      case null {};
    };

    let bothSigned = freshJob.homeownerSigned;
    let updated : Job = {
      id               = freshJob.id;
      propertyId       = freshJob.propertyId;
      homeowner        = freshJob.homeowner;
      // Only fill contractor if unset — never clobber a prior linkContractor() call.
      contractor       = switch (freshJob.contractor) { case null { ?msg.caller }; case (?c) { ?c } };
      title            = freshJob.title;
      serviceType      = freshJob.serviceType;
      description      = freshJob.description;
      contractorName   = freshJob.contractorName;
      amount           = freshJob.amount;
      completedDate    = freshJob.completedDate;
      permitNumber     = freshJob.permitNumber;
      warrantyMonths   = freshJob.warrantyMonths;
      isDiy            = freshJob.isDiy;
      status           = if (bothSigned) #Verified else freshJob.status;
      verified         = bothSigned;
      homeownerSigned  = freshJob.homeownerSigned;
      contractorSigned = true;
      createdAt        = freshJob.createdAt;
      sourceQuoteId    = freshJob.sourceQuoteId;
    };
    putJob(updated);
    switch (attest) {
      case (?ok) { contractorAttest.add(updated.id, ok) };
      case null {};
    };

    // Mark token as used
    let usedInvite : InviteToken = {
      token               = freshInvite.token;
      jobId               = freshInvite.jobId;
      propertyAddress     = freshInvite.propertyAddress;
      createdAt           = freshInvite.createdAt;
      expiresAt           = freshInvite.expiresAt;
      usedAt              = ?Time.now();
      contractorPrincipal = freshInvite.contractorPrincipal;
    };
    inviteTokens.add(token, usedInvite);

    if (bothSigned) {
      notifyJobVerified(updated);
      notifyReviewRequest(updated, msg.caller);
    } else notifyAwaitingSignature(updated);

    // Notify contractor canister when the job becomes fully verified —
    // mirrors verifyJob()'s cross-call exactly, same try/catch so a trap or
    // network error doesn't roll back the already-committed signature.
    if (bothSigned and Text.size(contrCanisterId) > 0) {
      type ContrError2 = Errors.Common or { #AlreadyExists };
      let contrActor2 = actor(contrCanisterId) : actor {
        recordJobVerified : (Principal, Text, Text, Principal) -> async { #ok : (); #err : ContrError2 };
      };
      try {
        ignore await contrActor2.recordJobVerified(msg.caller, updated.id, svcText, updated.homeowner);
      } catch (_e) {};
    };
    if (bothSigned) {
      switch (updated.contractor) {
        case (?con) { await* reportReferralJob(updated, con) };
        case null {};
      };
    };

    #ok(updated)
  };

  // ─── Contractor-initiated Job Proposals ──────────────────────────────────────

  /// Called by a contractor to propose a completed job for homeowner approval.
  ///
  /// The contractor provides the propertyId (resolved client-side via address
  /// search).  This function cross-calls the property canister to confirm the
  /// true homeowner so the job record is attributed correctly.
  ///
  /// Rules:
  ///   - Caller must NOT be the property owner (no self-proposals).
  ///   - Job is created with contractorSigned=true, homeownerSigned=false.
  ///   - Status is set to #PendingHomeownerApproval.
  ///   - contractorName is required (non-DIY by definition).
  public shared(msg) func createJobProposal(
    propertyId:     Text,
    title:          Text,
    serviceType:    ServiceType,
    description:    Text,
    contractorName: ?Text,
    amount:         Nat,
    completedDate:  Time.Time,
    permitNumber:   ?Text,
    warrantyMonths: ?Nat
  ) : async Result.Result<Job, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };

    if (Text.size(propertyId)  == 0) return #err(#InvalidInput("propertyId cannot be empty"));
    if (Text.size(title)       == 0) return #err(#InvalidInput("title cannot be empty"));
    if (Text.size(title)       > 200) return #err(#InvalidInput("title exceeds 200 characters"));
    if (Text.size(description) == 0) return #err(#InvalidInput("description cannot be empty"));
    if (Text.size(description) > 5000) return #err(#InvalidInput("description exceeds 5000 characters"));
    if (amount == 0)                    return #err(#InvalidInput("amount must be greater than 0"));
    if (amount > MAX_JOB_AMOUNT_CENTS)  return #err(#InvalidInput("amount exceeds maximum of 100,000,000 cents ($1,000,000)"));

    switch (contractorName) {
      case null    { return #err(#InvalidInput("contractorName is required for proposals")) };
      case (?name) {
        if (Text.size(name) == 0)  return #err(#InvalidInput("contractorName cannot be empty"));
        if (Text.size(name) > 200) return #err(#InvalidInput("contractorName exceeds 200 characters"));
      };
    };
    if (optTooLong(permitNumber, MAX_PERMIT_CHARS)) return #err(#InvalidInput("permitNumber exceeds 100 characters"));
    if (completedDate > Time.now())                 return #err(#InvalidInput("completedDate cannot be in the future"));

    // M-9: cheap local caps first — no more than a few open proposals per
    // contractor per property, and a bounded number per property overall.
    let (pendingTotal0, pendingMine0) = pendingProposalCounts(propertyId, msg.caller);
    if (pendingMine0 >= MAX_PENDING_PROPOSALS_PER_CONTRACTOR or pendingTotal0 >= MAX_PENDING_PROPOSALS_PER_PROPERTY)
      return #err(#TierLimitReached("Too many pending proposals for this property"));

    // M-9: only registered contractors (a ContractorProfile exists for the
    // caller) may propose jobs. Fails closed if the contractor canister errors.
    // R2: also record whether that profile is admin-verified.
    let attest : ?Bool = if (isAdmin(msg.caller)) null else {
      switch (await contractorStatus(msg.caller)) {
        case null             { null };
        case (?(false, _))    { return #err(#NotAuthorized) };
        case (?(true, isVer)) { ?isVer };
      }
    };

    // Look up the property owner via cross-canister call (if property canister is wired).
    // Falls back to anonymous when not wired — useful in tests without a full deploy.
    let homeowner : Principal = if (Text.size(propCanisterId) > 0) {
      switch (await* Canisters.ownerOf(propCanisterId, propertyId)) {
        case (#err(e))     { return #err(e) };
        case (#ok(null))   { return #err(#InvalidInput("Property not found")) };
        case (#ok(?owner)) { owner };
      };
    } else {
      // Property canister not wired — for testability only.
      // In production propCanisterId must always be set before this is called.
      Principal.fromText("2vxsx-fae")   // anonymous principal as sentinel
    };

    // Contractor may not propose on their own property (nor on one they manage)
    if (homeowner == msg.caller) {
      return #err(#InvalidInput("You cannot propose a job on a property you own"))
    };
    switch (await* isPropertyParty(propertyId, msg.caller)) {
      case (#err(e))    return #err(e);
      case (#ok(true))  return #err(#InvalidInput("You cannot propose a job on a property you own"));
      case (#ok(false)) {};
    };

    let id  = await newJobId();
    let now = Time.now();

    // Re-check the caps after the awaits above (TOCTOU).
    let (pendingTotal, pendingMine) = pendingProposalCounts(propertyId, msg.caller);
    if (pendingMine >= MAX_PENDING_PROPOSALS_PER_CONTRACTOR or pendingTotal >= MAX_PENDING_PROPOSALS_PER_PROPERTY)
      return #err(#TierLimitReached("Too many pending proposals for this property"));
    if (Index.count(jobsByProperty, propertyId) >= MAX_JOBS_PER_PROPERTY)
      return #err(#TierLimitReached("This property has reached the maximum number of job records"));
    if (jobs.get(id) != null) return #err(#InvalidInput("ID collision, retry"));

    let job : Job = {
      id;
      propertyId;
      homeowner;
      contractor       = ?msg.caller;
      title;
      serviceType;
      description;
      contractorName;
      amount;
      completedDate;
      permitNumber;
      warrantyMonths;
      isDiy            = false;
      status           = #PendingHomeownerApproval;
      verified         = false;
      homeownerSigned  = false;
      contractorSigned = true;
      createdAt        = now;
      sourceQuoteId    = null;
    };

    putJob(job);
    switch (attest) {
      case (?ok) { contractorAttest.add(id, ok) };
      case null {};
    };
    // M-9: the push text is fixed, not the contractor-supplied title, so a
    // proposal can't carry phishing text into the homeowner's notifications.
    notifyLatestSeq := Notify.record(
      notifyLog, notifyLatestSeq, "job_awaiting_signature", ?job.homeowner, job.id,
      "New " # serviceTypeText(job.serviceType) # " job proposal awaiting your review"
    );
    #ok(job)
  };

  /// Return all proposals awaiting the caller's (homeowner's) approval.
  /// Only the property owner sees their own pending proposals.
  public query(msg) func getPendingProposals() : async [Job] {
    Iter.toArray(Index.records(jobsByHomeowner, msg.caller.toText(), jobs).filter(func(j: Job) : Bool {
      j.status == #PendingHomeownerApproval
    }))
  };

  /// Homeowner approves a pending contractor proposal.
  /// Sets homeownerSigned = true and advances status to #Pending so the
  /// normal job lifecycle (verification, photos, etc.) can proceed.
  public shared(msg) func approveJobProposal(jobId: Text) : async Result.Result<Job, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };

    let existing = switch (jobs.get(jobId)) {
      case null    { return #err(#NotFound) };
      case (?j)    { j };
    };

    switch (await* authorize(existing.propertyId, existing.homeowner, msg.caller, true)) { case (#err(e)) return #err(e); case (#ok(_)) {} };
    // Re-read after the await (TOCTOU): the proposal may have been rejected meanwhile.
    let existing2 = switch (jobs.get(jobId)) {
      case null    { return #err(#NotFound) };
      case (?j)    { j };
    };
    if (existing2.status != #PendingHomeownerApproval) return #err(#InvalidInput("Job is not pending approval"));

    let updated : Job = {
      id               = existing2.id;
      propertyId       = existing2.propertyId;
      homeowner        = existing2.homeowner;
      contractor       = existing2.contractor;
      title            = existing2.title;
      serviceType      = existing2.serviceType;
      description      = existing2.description;
      contractorName   = existing2.contractorName;
      amount           = existing2.amount;
      completedDate    = existing2.completedDate;
      permitNumber     = existing2.permitNumber;
      warrantyMonths   = existing2.warrantyMonths;
      isDiy            = existing2.isDiy;
      status           = #Pending;
      verified         = false;
      homeownerSigned  = true;
      contractorSigned = true;
      createdAt        = existing2.createdAt;
      sourceQuoteId    = existing2.sourceQuoteId;
    };
    putJob(updated);
    #ok(updated)
  };

  /// Homeowner rejects a pending contractor proposal.
  /// The proposal record is removed entirely — no need to retain rejected proposals.
  public shared(msg) func rejectJobProposal(jobId: Text) : async Result.Result<(), Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };

    let existing = switch (jobs.get(jobId)) {
      case null    { return #err(#NotFound) };
      case (?j)    { j };
    };

    switch (await* authorize(existing.propertyId, existing.homeowner, msg.caller, true)) { case (#err(e)) return #err(e); case (#ok(_)) {} };
    switch (jobs.get(jobId)) {
      case null    { return #err(#NotFound) };
      case (?j)    { if (j.status != #PendingHomeownerApproval) return #err(#InvalidInput("Job is not pending approval")) };
    };

    Index.delete(jobs, jobIndexes, jobId);
    contractorAttest.remove(jobId);
    costCategories.remove(jobId);
    dropCloseout(jobId);
    #ok(())
  };

  /// Account deletion: removes everything this canister holds for the caller.
  /// Deletes every job whose homeowner is the caller, plus the invite tokens,
  /// contractor attestations and push-outbox events tied to those jobs, and
  /// any queued push addressed to the caller. Jobs where the caller is only
  /// the linked contractor belong to the homeowner's record and are kept.
  /// Returns how many jobs were removed. Synchronous, so nothing interleaves.
  // ─── Email inbox: forwarded invoices become draft jobs ─────────────────────
  //
  // Each homeowner can get a private forwarding address (h-<token>@<inbox
  // domain>). Mail sent there reaches the voice Worker's email handler, which
  // reads the invoice and calls relayAddEmailDraft. A draft is not a job: it
  // sits in getMyEmailDrafts until the homeowner logs it (createJob, then
  // dismissEmailDraft) or dismisses it. New stable vars only (no change to
  // stored record types).

  public type EmailDraft = {
    id            : Text;
    owner         : Principal;
    receivedAt    : Int;
    fromAddress   : Text;
    subject       : Text;
    title         : Text;
    serviceType   : Text;    // display label, "" when unknown
    contractorName: Text;
    amountCents   : Nat;
    completedDate : Text;    // YYYY-MM-DD, "" when unknown
    warrantyMonths: Nat;     // 0 when none
    description   : Text;
  };

  public type EmailDraftInput = {
    fromAddress   : Text;
    subject       : Text;
    title         : Text;
    serviceType   : Text;
    contractorName: Text;
    amountCents   : Nat;
    completedDate : Text;
    warrantyMonths: Nat;
    description   : Text;
  };

  private let inboxTokens : Map.Map<Text, Principal>;   // token → owner
  private let inboxByOwner : Map.Map<Text, Text>;        // owner → token
  private let emailDrafts : Map.Map<Text, EmailDraft>;  // id → draft
  private let inboxDayCounts : Map.Map<Text, (Int, Nat)>;  // owner → (day, drafts that day)
  private var inboxRelayEntries : [Principal];
  private transient let draftsByOwner = Index.empty();
  private transient let draftIndexes : [Index.Keyed<EmailDraft>] = Index.indexed(emailDrafts, [
    (draftsByOwner, func(d : EmailDraft) : ?Text { ?d.owner.toText() }),
  ]);

  private transient let MAX_OPEN_DRAFTS     : Nat = 50;
  private transient let MAX_DRAFTS_PER_DAY  : Nat = 30;

  private func newInboxToken() : async Text {
    let b = (await Random.blob()).toArray();
    let HEX = "0123456789abcdef".chars().toArray();
    var out = "";
    var i = 0;
    while (i < 10 and i < b.size()) {
      let n = b[i].toNat();
      out #= HEX[n / 16].toText() # HEX[n % 16].toText();
      i += 1;
    };
    out
  };

  private func clip(t : Text, n : Nat) : Text {
    if (t.size() <= n) t else Text.fromIter(t.chars().take(n))
  };

  private func draftsOf(owner : Principal) : [EmailDraft] {
    Index.records(draftsByOwner, owner.toText(), emailDrafts).toArray()
  };

  /// The caller's forwarding token, created on first call. The address is
  /// "h-" # token # "@" # the inbox domain (the frontend knows the domain).
  public shared(msg) func getMyInboxToken() : async Result.Result<Text, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    switch (inboxByOwner.get(msg.caller.toText())) {
      case (?t) return #ok(t);
      case null {};
    };
    let t = await newInboxToken();
    // Re-check after the await: a concurrent call may have created one.
    switch (inboxByOwner.get(msg.caller.toText())) {
      case (?existing) return #ok(existing);
      case null {};
    };
    inboxTokens.add(t, msg.caller);
    inboxByOwner.add(msg.caller.toText(), t);
    #ok(t)
  };

  /// Replace the caller's forwarding address; mail to the old one is dropped.
  public shared(msg) func resetMyInboxToken() : async Result.Result<Text, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    let t = await newInboxToken();
    switch (inboxByOwner.get(msg.caller.toText())) {
      case (?old) inboxTokens.remove(old);
      case null {};
    };
    inboxTokens.add(t, msg.caller);
    inboxByOwner.add(msg.caller.toText(), t);
    #ok(t)
  };

  public type InboxCheck = { #accepting; #unknown; #full };

  /// Inbox relay only: would relayAddEmailDraft accept mail for `token` now?
  /// The Worker asks before it spends a model call on a message (H-2,
  /// 2026-10-28 audit), so mail to made-up or full inboxes costs nothing.
  public query(msg) func relayCheckInboxToken(token : Text) : async InboxCheck {
    if (not Admin.contains(inboxRelayEntries, msg.caller)) return #unknown;
    let owner = switch (inboxTokens.get(token)) { case (?o) o; case null return #unknown };
    if (Index.count(draftsByOwner, owner.toText()) >= MAX_OPEN_DRAFTS) return #full;
    let day = Time.now() / 86_400_000_000_000;
    switch (inboxDayCounts.get(owner.toText())) {
      case (?(d, n)) { if (d == day and n >= MAX_DRAFTS_PER_DAY) return #full };
      case null {};
    };
    #accepting
  };

  /// Inbox relay (the voice Worker) only: file a draft for the owner of
  /// `token`. #NotFound for an unknown token; #InvalidInput when the owner
  /// has too many open drafts or hit today's cap.
  public shared(msg) func relayAddEmailDraft(token : Text, input : EmailDraftInput) : async Result.Result<Text, Error> {
    if (not Admin.contains(inboxRelayEntries, msg.caller)) return #err(#NotAuthorized);
    if (Admin.pausedNow(isPaused, pauseExpiryNs, Time.now())) return #err(#Paused);
    let owner = switch (inboxTokens.get(token)) { case (?o) o; case null return #err(#NotFound) };
    if (Index.count(draftsByOwner, owner.toText()) >= MAX_OPEN_DRAFTS) return #err(#InvalidInput("too many open drafts"));
    let day = Time.now() / 86_400_000_000_000;
    let (d, n) = inboxDayCounts.get(owner.toText()).get((day, 0));
    let today = if (d == day) n else 0;
    if (today >= MAX_DRAFTS_PER_DAY) return #err(#InvalidInput("daily draft limit reached"));
    if (input.amountCents > MAX_JOB_AMOUNT_CENTS) return #err(#InvalidInput("amount too large"));
    let id = await newJobId();
    // State may have changed during the await (token reset, account deleted).
    switch (inboxTokens.get(token)) { case (?o) { if (o != owner) return #err(#NotFound) }; case null return #err(#NotFound) };
    if (Index.count(draftsByOwner, owner.toText()) >= MAX_OPEN_DRAFTS) return #err(#InvalidInput("too many open drafts"));
    let todayNow = switch (inboxDayCounts.get(owner.toText())) { case (?(d2, n2)) { if (d2 == day) n2 else 0 }; case null 0 };
    if (todayNow >= MAX_DRAFTS_PER_DAY) return #err(#InvalidInput("daily draft limit reached"));
    Index.put(emailDrafts, draftIndexes, id, {
      id;
      owner;
      receivedAt     = Time.now();
      fromAddress    = clip(input.fromAddress, 200);
      subject        = clip(input.subject, 200);
      title          = clip(input.title, 120);
      serviceType    = clip(input.serviceType, 40);
      contractorName = clip(input.contractorName, 120);
      amountCents    = input.amountCents;
      completedDate  = clip(input.completedDate, 10);
      warrantyMonths = Nat.min(input.warrantyMonths, 600);
      description    = clip(input.description, 1000);
    });
    inboxDayCounts.add(owner.toText(), (day, todayNow + 1));
    #ok(id)
  };

  /// The caller's open drafts, newest first.
  public query(msg) func getMyEmailDrafts() : async [EmailDraft] {
    draftsOf(msg.caller).sort(func(a : EmailDraft, b : EmailDraft) : { #less; #equal; #greater } {
      Int.compare(b.receivedAt, a.receivedAt)
    })
  };

  public type InboxActivity = { forwarded : Bool; openDrafts : Nat };

  /// Notifiers (the first-week tips) and admins: has `owner` ever had an
  /// invoice filed from their forwarding address, and how many drafts are
  /// open. "Ever" survives logging or dismissing the draft; deleteMyData
  /// forgets it.
  public query(msg) func getInboxActivity(owner : Principal) : async Result.Result<InboxActivity, Error> {
    if (not isNotifier(msg.caller) and not isAdmin(msg.caller)) return #err(#NotAuthorized);
    #ok({
      forwarded = inboxDayCounts.get(owner.toText()) != null;
      openDrafts = Index.count(draftsByOwner, owner.toText());
    })
  };

  /// Remove one of the caller's drafts (after logging it as a job, or to discard it).
  public shared(msg) func dismissEmailDraft(id : Text) : async Result.Result<(), Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    switch (emailDrafts.get(id)) {
      case (?d) { if (d.owner != msg.caller) return #err(#NotFound) };
      case null return #err(#NotFound);
    };
    Index.delete(emailDrafts, draftIndexes, id);
    #ok(())
  };

  public shared(msg) func addInboxRelay(p : Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    inboxRelayEntries := Admin.add(inboxRelayEntries, p);
    #ok(())
  };

  public shared(msg) func removeInboxRelay(p : Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    inboxRelayEntries := Admin.remove(inboxRelayEntries, p);
    #ok(())
  };

  private func forgetInbox(owner : Principal) {
    switch (inboxByOwner.get(owner.toText())) {
      case (?t) { inboxTokens.remove(t); inboxByOwner.remove(owner.toText()) };
      case null {};
    };
    for (d in draftsOf(owner).values()) { Index.delete(emailDrafts, draftIndexes, d.id) };
    inboxDayCounts.remove(owner.toText());
  };

  // ── Calendar feed (#717) ─────────────────────────────────────────────────
  //
  // A private subscribe link per owner. The app publishes the owner's dated
  // events (maintenance tasks, warranty ends, recurring visits) here, and the
  // voice Worker serves them as an .ics file at /calendar/<token>.ics after
  // reading them with getCalendarFeed. The token is the credential, like
  // getJobByInviteToken: anyone with the link can read the feed, and the app
  // says so. New stable maps with inline initializers; no stored type changes.

  public type CalendarEvent = {
    uid         : Text;   // stable id within HomeGentic, e.g. "warranty-<jobId>"
    date        : Text;   // YYYY-MM-DD, an all-day event
    title       : Text;
    description : Text;
    rrule       : Text;   // "" or e.g. "FREQ=MONTHLY;INTERVAL=3"
  };

  public type CalendarFeed = {
    token     : Text;
    version   : Text;     // the app's fingerprint of the published events
    events    : [CalendarEvent];
    updatedAt : Int;      // ns; 0 until first published
  };

  public type CalendarFeedStatus = {
    token      : Text;
    version    : Text;
    eventCount : Nat;
    updatedAt  : Int;
  };

  public type CalendarFeedView = {
    events    : [CalendarEvent];
    updatedAt : Int;
  };

  private let calendarFeedTokens : Map.Map<Text, Principal>;      // token → owner
  private let calendarFeeds : Map.Map<Text, CalendarFeed>;   // owner → feed

  private transient let MAX_CALENDAR_EVENTS : Nat = 100;

  private func newCalendarToken() : async Text {
    let b = (await Random.blob()).toArray();
    let HEX = "0123456789abcdef".chars().toArray();
    var out = "";
    var i = 0;
    while (i < 16 and i < b.size()) {
      let n = b[i].toNat();
      out #= HEX[n / 16].toText() # HEX[n % 16].toText();
      i += 1;
    };
    out
  };

  private func digitsAt(cs : [Char], from : Nat, len : Nat) : ?Nat {
    var n = 0;
    var i = from;
    while (i < from + len) {
      let c = cs[i];
      if (c < '0' or c > '9') return null;
      n := n * 10 + (c.toNat32() - '0'.toNat32()).toNat();
      i += 1;
    };
    ?n
  };

  /// YYYY-MM-DD with a month 1-12 and a day 1-31 (the writer drops impossible days).
  private func isCalendarDate(t : Text) : Bool {
    let cs = t.chars().toArray();
    if (cs.size() != 10 or cs[4] != '-' or cs[7] != '-') return false;
    switch (digitsAt(cs, 0, 4), digitsAt(cs, 5, 2), digitsAt(cs, 8, 2)) {
      case (?_, ?m, ?d) { m >= 1 and m <= 12 and d >= 1 and d <= 31 };
      case _ false;
    }
  };

  /// "" or FREQ=… followed by ;KEY=VALUE parts, upper-case letters, digits, = ; , only.
  private func isCalendarRrule(t : Text) : Bool {
    if (t == "") return true;
    if (t.size() > 100 or not t.startsWith(#text "FREQ=")) return false;
    for (c in t.chars()) {
      let ok = (c >= 'A' and c <= 'Z') or (c >= '0' and c <= '9') or c == '=' or c == ';' or c == ',';
      if (not ok) return false;
    };
    true
  };

  private func feedStatus(f : CalendarFeed) : CalendarFeedStatus {
    { token = f.token; version = f.version; eventCount = f.events.size(); updatedAt = f.updatedAt }
  };

  /// The caller's calendar link, or null when it's off.
  public query(msg) func getMyCalendarFeed() : async ?CalendarFeedStatus {
    switch (calendarFeeds.get(msg.caller.toText())) {
      case (?f) ?feedStatus(f);
      case null null;
    }
  };

  /// Turns the caller's calendar link on (or returns the one they have).
  public shared(msg) func enableMyCalendarFeed() : async Result.Result<Text, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    switch (calendarFeeds.get(msg.caller.toText())) { case (?f) return #ok(f.token); case null {} };
    let t = await newCalendarToken();
    // Re-check after the await: a concurrent call may have turned it on.
    switch (calendarFeeds.get(msg.caller.toText())) { case (?f) return #ok(f.token); case null {} };
    calendarFeedTokens.add(t, msg.caller);
    calendarFeeds.add(msg.caller.toText(), { token = t; version = ""; events = []; updatedAt = 0 });
    #ok(t)
  };

  /// A new link for the caller's feed; the old link stops working. Events are kept.
  public shared(msg) func resetMyCalendarFeed() : async Result.Result<Text, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    if (calendarFeeds.get(msg.caller.toText()) == null) return #err(#NotFound);
    let t = await newCalendarToken();
    let f = switch (calendarFeeds.get(msg.caller.toText())) { case (?f) f; case null return #err(#NotFound) };
    calendarFeedTokens.remove(f.token);
    calendarFeedTokens.add(t, msg.caller);
    calendarFeeds.add(msg.caller.toText(), { f with token = t });
    #ok(t)
  };

  /// Turns the caller's calendar link off and deletes the published events.
  public shared(msg) func disableMyCalendarFeed() : async Result.Result<(), Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    if (not forgetCalendarFeed(msg.caller)) return #err(#NotFound);
    #ok(())
  };

  /// Replaces the events behind the caller's link (at most 100). #NotFound when the link is off.
  public shared(msg) func publishMyCalendarEvents(version : Text, events : [CalendarEvent]) : async Result.Result<Nat, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    let f = switch (calendarFeeds.get(msg.caller.toText())) { case (?f) f; case null return #err(#NotFound) };
    if (events.size() > MAX_CALENDAR_EVENTS) return #err(#InvalidInput("A calendar holds at most 100 events"));
    for (e in events.values()) {
      if (e.uid == "") return #err(#InvalidInput("Every calendar event needs an id"));
      if (not isCalendarDate(e.date)) return #err(#InvalidInput("Calendar dates must be written YYYY-MM-DD"));
      if (not isCalendarRrule(e.rrule)) return #err(#InvalidInput("That repeat rule isn't supported"));
    };
    let clipped = events.map(func e = {
      uid         = clip(e.uid, 120);
      date        = e.date;
      title       = clip(e.title, 120);
      description = clip(e.description, 500);
      rrule       = e.rrule;
    });
    calendarFeeds.add(msg.caller.toText(), { f with version = clip(version, 64); events = clipped; updatedAt = Time.now() });
    #ok(clipped.size())
  };

  /// The events behind a calendar link, for the voice Worker's .ics route.
  /// Public: the token is the credential. Null for an unknown token.
  public query func getCalendarFeed(token : Text) : async ?CalendarFeedView {
    if (token.size() != 32) return null;
    let owner = switch (calendarFeedTokens.get(token)) { case (?o) o; case null return null };
    switch (calendarFeeds.get(owner.toText())) {
      case (?f) { if (f.token == token) ?{ events = f.events; updatedAt = f.updatedAt } else null };
      case null null;
    }
  };

  private func forgetCalendarFeed(owner : Principal) : Bool {
    switch (calendarFeeds.get(owner.toText())) {
      case (?f) { calendarFeedTokens.remove(f.token); calendarFeeds.remove(owner.toText()); true };
      case null false;
    }
  };

  // ─── Verified local costs ───────────────────────────────────────────────────
  // Owners choose, home by home, to share their finished job costs. Anyone can
  // then read an anonymous price range for a trade near a ZIP, built from
  // those homes' dual-signed jobs (rules in LocalCosts.mo).

  /// A home whose owner shares its finished job costs. `zip` is read from the
  /// home's record when sharing is turned on, never typed by the owner.
  public type CostShare = { owner : Principal; zip : Text; since : Int };
  public type VerifiedCosts = LocalCosts.Stats;

  /// propertyId → sharing record. A side map (new stable var), so Job is
  /// unchanged. Entries go when sharing is turned off, when the home changes
  /// hands (propertyTransferred) and on the owner's deleteMyData.
  private let costShares : Map.Map<Text, CostShare>;
  private transient let sharesByOwner = Index.empty();
  private transient let sharesByZip   = Index.empty();
  private transient let sharesByZip3  = Index.empty();
  private transient let shareIndexes : [Index.Keyed<CostShare>] = Index.indexed(costShares, [
    (sharesByOwner, func(s : CostShare) : ?Text { ?s.owner.toText() }),
    (sharesByZip,   func(s : CostShare) : ?Text { ?Text.fromIter(s.zip.chars().take(5)) }),
    (sharesByZip3,  func(s : CostShare) : ?Text { ?Text.fromIter(s.zip.chars().take(3)) }),
  ]);

  /// Turn sharing of one home's finished job costs on or off. The home's
  /// owner only (not co-owners or managers).
  public shared(msg) func setCostSharing(propertyId : Text, share : Bool) : async Result.Result<(), Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    if (propertyId.size() == 0 or propertyId.size() > 100) return #err(#InvalidInput("invalid propertyId"));
    if (propCanisterId == "") return #err(#Unavailable(Canisters.unavailable("property")));
    switch (await* propertyOwner(propertyId)) {
      case (#err(e)) return #err(e);
      case (#ok(owner)) { if (owner != msg.caller) return #err(#NotAuthorized) };
    };
    if (not share) {
      Index.delete(costShares, shareIndexes, propertyId);
      return #ok(());
    };
    let propActor : actor { getPropertyAddress : shared query Text -> async ?Text } = actor (propCanisterId);
    let address = try { await propActor.getPropertyAddress(propertyId) }
                  catch (_) { return #err(#Unavailable(Canisters.unavailable("property"))) };
    let zip = switch (address) {
      case null return #err(#NotFound);
      case (?a) switch (LocalCosts.zipOfAddress(a)) {
        case (?z) z;
        case null return #err(#InvalidInput("This home's ZIP code isn't a 5-digit U.S. ZIP, so its costs can't be grouped by area."));
      };
    };
    Index.put(costShares, shareIndexes, propertyId, { owner = msg.caller; zip; since = Time.now() });
    #ok(())
  };

  /// The caller's homes that share their finished job costs.
  public query(msg) func getMyCostSharing() : async [Text] {
    Index.ids(sharesByOwner, msg.caller.toText()).toArray()
  };

  /// One sharing home's newest job of `svc` that counts toward the range:
  /// finished in the window, recorded by the owner who shares it, signed by
  /// the homeowner and by a contractor HomeGentic has verified (attestation
  /// ?true), not DIY. (amount, contractor), or null.
  private func newestSharedJob(propertyId : Text, owner : Principal, svc : ServiceType, cutoff : Int) : ?(Nat, Principal) {
    var best : ?(Int, Nat, Principal) = null;
    for (j in Index.records(jobsByProperty, propertyId, jobs)) {
      switch (j.contractor) {
        case (?c) {
          let counts = j.serviceType == svc and j.homeowner == owner and not j.isDiy
            and j.verified and j.homeownerSigned and j.contractorSigned and j.amount > 0
            and j.completedDate >= cutoff and contractorAttest.get(j.id) == ?true;
          let newer = switch (best) { case (?(t, _, _)) j.completedDate > t; case null true };
          if (counts and newer) best := ?(j.completedDate, j.amount, c);
        };
        case null {};
      };
    };
    switch (best) { case (?(_, amount, c)) ?(amount, c); case null null }
  };

  /// Anonymous price range for `serviceType` near `zip`, from the newest
  /// qualifying job at each sharing home in that ZIP, widening to the ZIP's
  /// first three digits when the ZIP alone has too few homes or contractors.
  /// Null when neither has enough (LocalCosts.MIN_HOMES / MIN_CONTRACTORS).
  public query func getVerifiedLocalCosts(serviceType : Text, zip : Text) : async ?VerifiedCosts {
    let svc = switch (ServiceTypes.fromText(serviceType)) { case (?s) s; case null { return null } };
    let z = switch (LocalCosts.zip5(zip)) { case (?z) z; case null { return null } };
    let cutoff = Time.now() - LocalCosts.WINDOW_NS;
    let tries : [(Index.Index, Text, Text)] = [
      (sharesByZip,  z, z),
      (sharesByZip3, Text.fromIter(z.chars().take(3)), Text.fromIter(z.chars().take(3)) # "xx"),
    ];
    for ((ix, key, area) in tries.values()) {
      let amounts = List.empty<Nat>();
      let contractors = Map.empty<Text, ()>();
      for (propertyId in Index.ids(ix, key)) {
        switch (costShares.get(propertyId)) {
          case (?s) {
            switch (newestSharedJob(propertyId, s.owner, svc, cutoff)) {
              case (?(amount, c)) { amounts.add(amount); contractors.add(c.toText(), ()) };
              case null {};
            };
          };
          case null {};
        };
      };
      switch (LocalCosts.stats(amounts.toArray(), contractors.size(), area)) {
        case (?st) return ?st;
        case null {};
      };
    };
    null
  };

  private func forgetCostSharing(owner : Principal) {
    for (id in Index.ids(sharesByOwner, owner.toText()).toArray().values()) {
      Index.delete(costShares, shareIndexes, id);
    };
  };

  /// Account deletion: removes the jobs the caller logged on homes they own,
  /// and everything else this canister holds for them. Returns how many jobs
  /// were removed.
  ///
  /// SA-2 (security audit 2026-12-23): a job is part of its home's history, so
  /// one on a home the caller sold, or logged as a manager of someone else's,
  /// stays with that home. When the property canister can't say whose a home
  /// is, nothing is removed and the caller tries again.
  public shared(msg) func deleteMyData() : async Result.Result<Nat, Error> {
    switch (requireActive(msg.caller)) { case (#err(e)) return #err(e); case _ {} };
    if (msg.caller.isAnonymous()) return #err(#NotAuthorized);

    let othersHomes = Set.empty<Text>();
    let asked = Set.empty<Text>();
    for (j in Index.records(jobsByHomeowner, msg.caller.toText(), jobs).toArray().values()) {
      if (not asked.contains(j.propertyId)) {
        asked.add(j.propertyId);
        if (propCanisterId == "") {
          if (soldHome(j.propertyId, msg.caller)) othersHomes.add(j.propertyId);
        } else {
          switch (await* Canisters.ownerOf(propCanisterId, j.propertyId)) {
            case (#ok(?owner)) { if (owner != msg.caller) othersHomes.add(j.propertyId) };
            case (#ok(null)) {};   // the home's record is gone, so no one else needs the job
            case (#err(e)) return #err(e);
          };
        };
      };
    };

    // Only homes asked about: a job logged on another one meanwhile stays.
    let ids = Index.records(jobsByHomeowner, msg.caller.toText(), jobs)
      .filter(func(j : Job) : Bool { asked.contains(j.propertyId) and not othersHomes.contains(j.propertyId) })
      .map(func(j : Job) : Text { j.id })
      .toArray();
    let idSet = Map.empty<Text, ()>();
    for (id in ids.values()) {
      Index.delete(jobs, jobIndexes, id);
      contractorAttest.remove(id);
      costCategories.remove(id);
      dropCloseout(id);
      idSet.add(id, ());
    };

    // CD-6: invite tokens only exist for jobs, so a caller with no jobs
    // skips the scan (notifyLog is capped at Notify.MAX_EVENTS).
    if (ids.size() > 0) {
      let tokens = inviteTokens.entries()
        .filter(func((_, t)) = idSet.containsKey(t.jobId))
        .map(func((k, _)) = k)
        .toArray();
      for (k in tokens.values()) { inviteTokens.remove(k) };
    };

    let events = notifyLog.entries()
      .filter(func((_, e)) = idSet.containsKey(e.refId) or e.recipient == ?msg.caller)
      .map(func((seq, _)) = seq)
      .toArray();
    for (seq in events.values()) { notifyLog.remove(seq) };
    forgetInbox(msg.caller);
    ignore forgetCalendarFeed(msg.caller);
    forgetCostSharing(msg.caller);

    #ok(ids.size())
  };

  /// Returns all jobs that were sourced via a HomeGentic quote request.
  /// H-17: Admin-only — this view exposes quote IDs and referral attribution.
  public shared(msg) func getReferralJobs() : async Result.Result<[Job], Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    let result = jobs.values().toArray().filter(
      func(j: Job) : Bool {
        switch (j.sourceQuoteId) {
          case null    { false };
          case (?qid)  { Text.size(qid) > 0 };
        }
      }
    );
    #ok(result)
  };

  /// Whether `homeowner` has a job with `contractor` (logged by either side;
  /// a proposal counts once the homeowner approves it), for the
  /// contractor canister's getContractorEmail. Trusted canisters only, so it
  /// can't be used to probe who hired whom.
  public query(msg) func hasJobWithContractor(homeowner: Principal, contractor: Principal) : async Bool {
    if (not isTrustedCanister(msg.caller) and not isAdmin(msg.caller)) return false;
    Option.isSome(Index.records(jobsByHomeowner, homeowner.toText(), jobs).find(
      // A proposal the homeowner hasn't approved (or turned down) doesn't count.
      func(j : Job) : Bool {
        j.contractor == ?contractor and j.status != #PendingHomeownerApproval and j.status != #RejectedByHomeowner
      }
    ))
  };

  public query func getMetrics() : async Metrics {
    var pending   = 0;
    var completed = 0;
    var verified  = 0;
    var diy       = 0;

    for (j in jobs.values()) {
      if (j.isDiy) { diy += 1 };
      switch (j.status) {
        case (#Pending)                   { pending   += 1 };
        case (#Completed)                 { completed += 1 };
        case (#Verified)                  { verified  += 1 };
        case (#PendingHomeownerApproval)  { pending   += 1 };
        case _                            {};
      };
    };

    {
      totalJobs     = jobs.size();
      pendingJobs   = pending;
      completedJobs = completed;
      verifiedJobs  = verified;
      diyJobs       = diy;
      isPaused;
      errorsByMethod = errsByMethod.entries().toArray();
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
    contrCanisterId := Canisters.envId<system>("contractor", contrCanisterId);
    propCanisterId := Canisters.envId<system>("property", propCanisterId);
    payCanisterId := Canisters.envId<system>("payment", payCanisterId);
    feeCanisterId := Canisters.envId<system>("fee", feeCanisterId);
    photoCanisterId := Canisters.envId<system>("photo", photoCanisterId);
  };
  syncCanisterIds<system>();
}
