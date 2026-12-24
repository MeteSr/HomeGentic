import Char "mo:core/Char";
import Array "mo:core/Array";
import Blob "mo:core/Blob";
import Debug "mo:core/Debug";
import Int "mo:core/Int";
import Map "mo:core/Map";
import Iter "mo:core/Iter";
import Set "mo:core/Set";
import List "mo:core/List";
import Nat "mo:core/Nat";
import Nat8 "mo:core/Nat8";
import Nat32 "mo:core/Nat32";
import Option "mo:core/Option";
import Principal "mo:core/Principal";
import Random "mo:core/Random";
import Result "mo:core/Result";
import Text "mo:core/Text";
import Time "mo:core/Time";
import Runtime "mo:core/Runtime";
import ServiceTypes "../../shared/ServiceType";
import Notify "../../shared/Notify";
import Index "../../shared/Index";
import Uuid "../../shared/Uuid";
import RateLimit "../../shared/RateLimit";
import Admin "../../shared/Admin";
import Score "../../shared/Score";
import Canisters "../../shared/Canisters";
import Inspect "../../shared/Inspect";
import Errors "../../shared/Errors";
import ApiDoc "../ApiDoc";
import Oql "../../shared/Oql";
import LocalCosts "../LocalCosts";
import JobOql "../JobOql";
import OqlMixin "../mixins/Oql";
import PermitCloseoutMixin "../mixins/PermitCloseout";
import SensorJobsMixin "../mixins/SensorJobs";
import AdminMixin "../mixins/Admin";
import SubcontractorImportMixin "../mixins/SubcontractorImport";
import InvitesMixin "../mixins/Invites";
import Types "../Types";

mixin (
  pendingProposalCounts : (Text, Principal) -> (Nat, Nat),
  jobsByHomeowner : Index.Index,
  jobs : Map.Map<Text, Types.Job>,
  newJobId : () -> async Text,
  requireActive : Principal -> Result.Result<(), Types.Error>,
  authorize : (Text, Principal, Principal, Bool) -> async* Result.Result<(), Types.Error>,
  putJob : Types.Job -> (),
  jobIndexes : [Index.Keyed<Types.Job>],
  contractorAttest : Map.Map<Text, Bool>,
  costCategories : Map.Map<Text, Types.CostCategory>,
  dropCloseout : Text -> (),
  MAX_JOB_AMOUNT_CENTS : Nat,
  optTooLong : (?Text, Nat) -> Bool,
  MAX_PENDING_PROPOSALS_PER_CONTRACTOR : Nat,
  isAdmin : Principal -> Bool,
  readPropCanisterId : () -> Text,
  isPropertyParty : (Text, Principal) -> async* Result.Result<Bool, Types.Error>,
  jobsByProperty : Index.Index,
  readNotifyLatestSeq : () -> Nat,
  writeNotifyLatestSeq : Nat -> (),
  MAX_PERMIT_CHARS : Nat,
  MAX_PENDING_PROPOSALS_PER_PROPERTY : Nat,
  contractorStatus : Principal -> async ?(Bool, Bool),
  MAX_JOBS_PER_PROPERTY : Nat,
  notifyLog : Map.Map<Nat, Notify.Event>,
  serviceTypeText : Types.ServiceType -> Text
) {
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
  public shared (msg) func createJobProposal(
    propertyId : Text,
    title : Text,
    serviceType : Types.ServiceType,
    description : Text,
    contractorName : ?Text,
    amount : Nat,
    completedDate : Time.Time,
    permitNumber : ?Text,
    warrantyMonths : ?Nat
  ) : async Result.Result<Types.Job, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };

    if Text.size(propertyId) == 0 { return #err(#InvalidInput("propertyId cannot be empty")) };
    if Text.size(title) == 0 { return #err(#InvalidInput("title cannot be empty")) };
    if Text.size(title) > 200 { return #err(#InvalidInput("title exceeds 200 characters")) };
    if Text.size(description) == 0 { return #err(#InvalidInput("description cannot be empty")) };
    if Text.size(description) > 5000 { return #err(#InvalidInput("description exceeds 5000 characters")) };
    if amount == 0 { return #err(#InvalidInput("amount must be greater than 0")) };
    if amount > MAX_JOB_AMOUNT_CENTS { return #err(#InvalidInput("amount exceeds maximum of 100,000,000 cents ($1,000,000)")) };

    switch contractorName {
      case null { return #err(#InvalidInput("contractorName is required for proposals")) }
      case ?name {
        if Text.size(name) == 0 { return #err(#InvalidInput("contractorName cannot be empty")) };
        if Text.size(name) > 200 { return #err(#InvalidInput("contractorName exceeds 200 characters")) }
      }
    };
    if optTooLong(permitNumber, MAX_PERMIT_CHARS) { return #err(#InvalidInput("permitNumber exceeds 100 characters")) };
    if completedDate > Time.now() { return #err(#InvalidInput("completedDate cannot be in the future")) };

    // M-9: cheap local caps first — no more than a few open proposals per
    // contractor per property, and a bounded number per property overall.
    let (pendingTotal0, pendingMine0) = pendingProposalCounts(propertyId, msg.caller);
    if pendingMine0 >= MAX_PENDING_PROPOSALS_PER_CONTRACTOR or pendingTotal0 >= MAX_PENDING_PROPOSALS_PER_PROPERTY {
      return #err(#TierLimitReached("Too many pending proposals for this property"))
    };

    // M-9: only registered contractors (a ContractorProfile exists for the
    // caller) may propose jobs. Fails closed if the contractor canister errors.
    // R2: also record whether that profile is admin-verified.
    let attest : ?Bool = if isAdmin(msg.caller) { null } else {
      switch (await contractorStatus(msg.caller)) {
        case null { null }
        case ?(false, _) { return #err(#NotAuthorized) }
        case ?(true, isVer) { ?isVer }
      }
    };

    // Look up the property owner via cross-canister call (if property canister is wired).
    // Falls back to anonymous when not wired — useful in tests without a full deploy.
    let homeowner : Principal = if Text.size(readPropCanisterId()) > 0 {
      switch (await* Canisters.ownerOf(readPropCanisterId(), propertyId)) {
        case #err(e) { return #err(e) }
        case #ok(null) { return #err(#InvalidInput("Property not found")) }
        case #ok(?owner) { owner }
      }
    } else {
      // Property canister not wired — for testability only.
      // In production readPropCanisterId() must always be set before this is called.
      Principal.fromText("2vxsx-fae") // anonymous principal as sentinel
    };

    // Contractor may not propose on their own property (nor on one they manage)
    if homeowner == msg.caller {
      return #err(#InvalidInput("You cannot propose a job on a property you own"))
    };
    switch (await* isPropertyParty(propertyId, msg.caller)) {
      case #err(e) { return #err(e) }
      case #ok(true) { return #err(#InvalidInput("You cannot propose a job on a property you own")) }
      case #ok(false) {}
    };

    let id = await newJobId();
    let now = Time.now();

    // Re-check the caps after the awaits above (TOCTOU).
    let (pendingTotal, pendingMine) = pendingProposalCounts(propertyId, msg.caller);
    if pendingMine >= MAX_PENDING_PROPOSALS_PER_CONTRACTOR or pendingTotal >= MAX_PENDING_PROPOSALS_PER_PROPERTY {
      return #err(#TierLimitReached("Too many pending proposals for this property"))
    };
    if Index.count(jobsByProperty, propertyId) >= MAX_JOBS_PER_PROPERTY {
      return #err(#TierLimitReached("This property has reached the maximum number of job records"))
    };
    if jobs.get(id) != null { return #err(#InvalidInput("ID collision, retry")) };

    let job : Types.Job = {
      id;
      propertyId;
      homeowner;
      contractor = ?msg.caller;
      title;
      serviceType;
      description;
      contractorName;
      amount;
      completedDate;
      permitNumber;
      warrantyMonths;
      isDiy = false;
      status = #PendingHomeownerApproval;
      verified = false;
      homeownerSigned = false;
      contractorSigned = true;
      createdAt = now;
      sourceQuoteId = null
    };

    putJob(job);
    switch attest {
      case ?ok { contractorAttest.add(id, ok) }
      case null {}
    };
    // M-9: the push text is fixed, not the contractor-supplied title, so a
    // proposal can't carry phishing text into the homeowner's notifications.
    writeNotifyLatestSeq(Notify.record(
      notifyLog,
      readNotifyLatestSeq(),
      "job_awaiting_signature",
      ?job.homeowner,
      job.id,
      "New " # serviceTypeText(job.serviceType) # " job proposal awaiting your review"
    ));
    #ok(job)
  };

  /// Return all proposals awaiting the caller's (homeowner's) approval.
  /// Only the property owner sees their own pending proposals.
  public query (msg) func getPendingProposals() : async [Types.Job] {
    Iter.toArray(Index.records(jobsByHomeowner, msg.caller.toText(), jobs).filter(func(j : Types.Job) : Bool {
      j.status == #PendingHomeownerApproval
    }))
  };

  /// Homeowner approves a pending contractor proposal.
  /// Sets homeownerSigned = true and advances status to #Pending so the
  /// normal job lifecycle (verification, photos, etc.) can proceed.
  public shared (msg) func approveJobProposal(jobId : Text) : async Result.Result<Types.Job, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };

    let existing = switch jobs.get(jobId) {
      case null { return #err(#NotFound) }
      case ?j { j }
    };

    switch (await* authorize(existing.propertyId, existing.homeowner, msg.caller, true)) { case #err(e) { return #err(e) } case #ok(_) {} };
    // Re-read after the await (TOCTOU): the proposal may have been rejected meanwhile.
    let existing2 = switch jobs.get(jobId) {
      case null { return #err(#NotFound) }
      case ?j { j }
    };
    if existing2.status != #PendingHomeownerApproval { return #err(#InvalidInput("Job is not pending approval")) };

    let updated : Types.Job = {
      id = existing2.id;
      propertyId = existing2.propertyId;
      homeowner = existing2.homeowner;
      contractor = existing2.contractor;
      title = existing2.title;
      serviceType = existing2.serviceType;
      description = existing2.description;
      contractorName = existing2.contractorName;
      amount = existing2.amount;
      completedDate = existing2.completedDate;
      permitNumber = existing2.permitNumber;
      warrantyMonths = existing2.warrantyMonths;
      isDiy = existing2.isDiy;
      status = #Pending;
      verified = false;
      homeownerSigned = true;
      contractorSigned = true;
      createdAt = existing2.createdAt;
      sourceQuoteId = existing2.sourceQuoteId
    };
    putJob(updated);
    #ok(updated)
  };

  /// Homeowner rejects a pending contractor proposal.
  /// The proposal record is removed entirely — no need to retain rejected proposals.
  public shared (msg) func rejectJobProposal(jobId : Text) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };

    let existing = switch jobs.get(jobId) {
      case null { return #err(#NotFound) }
      case ?j { j }
    };

    switch (await* authorize(existing.propertyId, existing.homeowner, msg.caller, true)) { case #err(e) { return #err(e) } case #ok(_) {} };
    switch jobs.get(jobId) {
      case null { return #err(#NotFound) }
      case ?j { if j.status != #PendingHomeownerApproval { return #err(#InvalidInput("Job is not pending approval")) } }
    };

    Index.delete(jobs, jobIndexes, jobId);
    contractorAttest.remove(jobId);
    costCategories.remove(jobId);
    dropCloseout(jobId);
    #ok(())
  }

  /// Account deletion: removes everything this canister holds for the caller.
  /// Deletes every job whose homeowner is the caller, plus the invite tokens,
  /// contractor attestations and push-outbox events tied to those jobs, and
  /// any queued push addressed to the caller. Jobs where the caller is only
  /// the linked contractor belong to the homeowner's record and are kept.
  /// Returns how many jobs were removed. Synchronous, so nothing interleaves.
}
