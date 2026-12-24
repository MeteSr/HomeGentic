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
import ProposalsMixin "../mixins/Proposals";
import EmailInboxMixin "../mixins/EmailInbox";
import LocalCostsMixin "../mixins/LocalCosts";
import Types "../Types";

mixin (
  canisterIds : Types.CanisterIds,
  newJobId : () -> async Text,
  jobs : Map.Map<Text, Types.Job>,
  jobsByProperty : Index.Index,
  MAX_PROPERTY_BATCH : Nat,
  isAdmin : Principal -> Bool,
  requireActive : Principal -> Result.Result<(), Types.Error>,
  MAX_JOB_AMOUNT_CENTS : Nat,
  optTooLong : (?Text, Nat) -> Bool,
  jobsCreatedToday : (Text, Int) -> Nat,
  authorize : (Text, Principal, Principal, Bool) -> async* Result.Result<(), Types.Error>,
  MAX_JOBS_PER_PROPERTY : Nat,
  putJob : Types.Job -> (),
  canViewJob : (Types.Job, Principal) -> Bool,
  isTrustedCanister : Principal -> Bool,
  loggedByCurrent : (Types.Job, Principal) -> Bool,
  costCategories : Map.Map<Text, Types.CostCategory>,
  ownsJob : (Text, Principal) -> Bool,
  MAX_PERMIT_CHARS : Nat,
  MAX_NEW_JOBS_PER_DAY : Nat,
  tryConsumeReadSlot : Principal -> Bool,
  dailyJobCapError : () -> Types.Error
) {
  // ─── Core Functions ───────────────────────────────────────────────────────────

  /// Create a new job for a property. Caller becomes the homeowner.
  /// Pass contractorName = null and isDiy = true for self-performed work.
  public shared (msg) func createJob(
    propertyId : Text,
    title : Text,
    serviceType : Types.ServiceType,
    description : Text,
    contractorName : ?Text,
    amount : Nat,
    completedDate : Time.Time,
    permitNumber : ?Text,
    warrantyMonths : ?Nat,
    isDiy : Bool,
    sourceQuoteId : ?Text
  ) : async Result.Result<Types.Job, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };

    if Text.size(propertyId) == 0 { return #err(#InvalidInput("propertyId cannot be empty")) };
    if Text.size(title) == 0 { return #err(#InvalidInput("title cannot be empty")) };
    if Text.size(title) > 200 { return #err(#InvalidInput("title exceeds 200 characters")) };
    if Text.size(description) == 0 { return #err(#InvalidInput("description cannot be empty")) };
    if Text.size(description) > 5000 { return #err(#InvalidInput("description exceeds 5000 characters")) };
    if amount == 0 and not isDiy { return #err(#InvalidInput("amount must be greater than 0 for contractor jobs")) };
    if amount > MAX_JOB_AMOUNT_CENTS { return #err(#InvalidInput("amount exceeds maximum of 100,000,000 cents ($1,000,000)")) };
    if completedDate > Time.now() { return #err(#InvalidInput("completedDate cannot be in the future")) };

    // Contractor name is required for non-DIY jobs
    if not isDiy {
      switch contractorName {
        case null { return #err(#InvalidInput("contractorName is required for non-DIY jobs")) }
        case ?name {
          if Text.size(name) == 0 { return #err(#InvalidInput("contractorName cannot be empty")) };
          if Text.size(name) > 200 { return #err(#InvalidInput("contractorName exceeds 200 characters")) }
        }
      }
    };
    if optTooLong(contractorName, 200) { return #err(#InvalidInput("contractorName exceeds 200 characters")) };
    if optTooLong(permitNumber, MAX_PERMIT_CHARS) { return #err(#InvalidInput("permitNumber exceeds 100 characters")) };
    if optTooLong(sourceQuoteId, 100) { return #err(#InvalidInput("sourceQuoteId exceeds 100 characters")) };

    // CD-20: a cheap local check before the calls below; checked again after them.
    if not isAdmin(msg.caller) and jobsCreatedToday(propertyId, Time.now()) >= MAX_NEW_JOBS_PER_DAY {
      return #err(dailyJobCapError())
    };

    // M-1: caller must have write access (owner / co-owner / manager) to the
    // property. authorize falls back to "allowed" only when the
    // property canister is not wired (local dev / isolated tests).
    if not isAdmin(msg.caller) {
      switch (await* authorize(propertyId, msg.caller, msg.caller, true)) { case #err(e) { return #err(e) } case #ok(_) {} }
    };

    let id = await newJobId();
    let now = Time.now();

    // State checks after the awaits above (TOCTOU).
    if Index.count(jobsByProperty, propertyId) >= MAX_JOBS_PER_PROPERTY {
      return #err(#TierLimitReached("This property has reached the maximum number of job records"))
    };
    if not isAdmin(msg.caller) and jobsCreatedToday(propertyId, now) >= MAX_NEW_JOBS_PER_DAY {
      return #err(dailyJobCapError())
    };
    if jobs.get(id) != null { return #err(#InvalidInput("ID collision, retry")) };

    let job : Types.Job = {
      id;
      propertyId;
      homeowner = msg.caller;
      contractor = null;
      title;
      serviceType;
      description;
      contractorName;
      amount;
      completedDate;
      permitNumber;
      warrantyMonths;
      isDiy;
      status = #Pending;
      verified = false;
      homeownerSigned = false;
      // DIY jobs pre-sign the contractor slot — no contractor to co-sign
      contractorSigned = isDiy;
      createdAt = now;
      sourceQuoteId
    };

    putJob(job);
    #ok(job)
  };

  /// Correct an unsigned record. Only while nobody has signed it (the DIY
  /// contractor slot is pre-signed and doesn't count), it isn't verified and
  /// no contractor is linked to it: once someone has signed, the record is
  /// what they signed and stays as it is. Same validation and access rule as
  /// createJob; id, property, homeowner, quote link and status are unchanged.
  public shared (msg) func updateJob(
    jobId : Text,
    title : Text,
    serviceType : Types.ServiceType,
    description : Text,
    contractorName : ?Text,
    amount : Nat,
    completedDate : Time.Time,
    permitNumber : ?Text,
    warrantyMonths : ?Nat,
    isDiy : Bool
  ) : async Result.Result<Types.Job, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };

    if Text.size(title) == 0 { return #err(#InvalidInput("title cannot be empty")) };
    if Text.size(title) > 200 { return #err(#InvalidInput("title exceeds 200 characters")) };
    if Text.size(description) == 0 { return #err(#InvalidInput("description cannot be empty")) };
    if Text.size(description) > 5000 { return #err(#InvalidInput("description exceeds 5000 characters")) };
    if amount == 0 and not isDiy { return #err(#InvalidInput("amount must be greater than 0 for contractor jobs")) };
    if amount > MAX_JOB_AMOUNT_CENTS { return #err(#InvalidInput("amount exceeds maximum of 100,000,000 cents ($1,000,000)")) };
    if completedDate > Time.now() { return #err(#InvalidInput("completedDate cannot be in the future")) };
    if not isDiy {
      switch contractorName {
        case null { return #err(#InvalidInput("contractorName is required for non-DIY jobs")) }
        case ?name { if Text.size(name) == 0 { return #err(#InvalidInput("contractorName cannot be empty")) } }
      }
    };
    if optTooLong(contractorName, 200) { return #err(#InvalidInput("contractorName exceeds 200 characters")) };
    if optTooLong(permitNumber, MAX_PERMIT_CHARS) { return #err(#InvalidInput("permitNumber exceeds 100 characters")) };

    let before = switch jobs.get(jobId) { case null { return #err(#NotFound) } case ?j { j } };
    if not isAdmin(msg.caller) {
      switch (await* authorize(before.propertyId, before.homeowner, msg.caller, true)) { case #err(e) { return #err(e) } case #ok(_) {} }
    };

    // State checks after the await (TOCTOU): the record may have been signed meanwhile.
    let j = switch jobs.get(jobId) { case null { return #err(#NotFound) } case ?j { j } };
    if j.verified { return #err(#AlreadyVerified) };
    if j.homeownerSigned or (j.contractorSigned and not j.isDiy) or j.contractor != null {
      return #err(#InvalidInput("This record has been signed and can't be edited"))
    };

    let updated : Types.Job = {
      j with
      title;
      serviceType;
      description;
      contractorName = if isDiy { null } else { contractorName };
      amount;
      completedDate;
      permitNumber;
      warrantyMonths;
      isDiy;
      // DIY jobs pre-sign the contractor slot (as in createJob)
      contractorSigned = isDiy
    };
    putJob(updated);
    #ok(updated)
  };

  /// Fetch a single job by ID.
  /// D-1/H-5: only the job's homeowner, its linked contractor, admins and
  /// trusted canisters get the record; everyone else gets #NotFound (so the
  /// call does not reveal whether the ID exists).
  public query (msg) func getJob(jobId : Text) : async Result.Result<Types.Job, Types.Error> {
    switch jobs.get(jobId) {
      case null { #err(#NotFound) }
      case ?j { if canViewJob(j, msg.caller) { #ok(j) } else { #err(#NotFound) } }
    }
  };

  /// Fetch all jobs for a given property.
  /// Caller must be the property owner, an admin, or a trusted canister.
  public shared (msg) func getJobsForProperty(propertyId : Text) : async Result.Result<[Types.Job], Types.Error> {
    if not isAdmin(msg.caller) and not isTrustedCanister(msg.caller) {
      if not tryConsumeReadSlot(msg.caller) { return #err(#RateLimited) };
      switch (await* authorize(propertyId, msg.caller, msg.caller, false)) {
        case #err(#Unavailable(m)) { return #err(#Unavailable(m)) }
        case #err(_) { return #ok([]) } // return empty rather than error for UX
        case #ok(_) {}
      }
    };
    let matches = Index.records(jobsByProperty, propertyId, jobs).toArray(

    );
    #ok(matches)
  };

  /// Jobs for several properties in one call (the dashboard's job summary and
  /// activity feed), with the same access rule as getJobsForProperty: ids the
  /// caller has no role on are skipped. A composite query, so the roles come
  /// from one property call instead of one update per property.
  public composite query (msg) func getJobsForProperties(propertyIds : [Text]) : async [Types.Job] {
    if msg.caller.isAnonymous() { return [] };
    let ids = propertyIds.sliceToArray(0, Nat.min(propertyIds.size(), MAX_PROPERTY_BATCH));
    // X-5: with no property canister wired, a caller sees only jobs they
    // recorded themselves, never everyone's (as bills does).
    let open = isAdmin(msg.caller) or isTrustedCanister(msg.caller);
    let unwired = not open and Text.size(canisterIds.propCanisterId) == 0;
    let roles : [?Canisters.AccessRole] =
      if open or unwired { [] } else { await Canisters.property(canisterIds.propCanisterId).getAccessRoles(ids, msg.caller) };
    let out = List.empty<Types.Job>();
    for i in ids.keys() {
      if unwired {
        for j in Index.records(jobsByProperty, ids[i], jobs) { if loggedByCurrent(j, msg.caller) { out.add(j) } }
      } else if open or (i < roles.size() and Canisters.hasRole(roles[i])) {
        for j in Index.records(jobsByProperty, ids[i], jobs) { out.add(j) }
      }
    };
    out.toArray()
  };

  /// #713: mark a job as an improvement or a repair for the owner's
  /// improvements record, or clear the mark with null. Anyone with write
  /// access to the property (owner, co-owner, manager) may set it. A signed or
  /// verified job can still be marked: the mark is the owner's own note and
  /// not part of what the contractor signed. Open or rejected contractor
  /// proposals aren't part of the record yet, so they can't be marked.
  public shared (msg) func setJobCostCategory(jobId : Text, category : ?Types.CostCategory) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let before = switch jobs.get(jobId) { case null { return #err(#NotFound) } case ?j { j } };
    switch (await* authorize(before.propertyId, before.homeowner, msg.caller, true)) { case #err(e) { return #err(e) } case #ok(_) {} };

    // Re-read after the await: the job may have been deleted meanwhile.
    let j = switch jobs.get(jobId) { case null { return #err(#NotFound) } case ?j { j } };
    if j.status == #PendingHomeownerApproval or j.status == #RejectedByHomeowner {
      return #err(#InvalidInput("Accept this proposed job before marking it"))
    };
    switch category {
      case null { costCategories.remove(jobId) }
      case ?c { costCategories.add(jobId, c) }
    };
    #ok(())
  };

  /// #713: the improvement/repair marks on the jobs of several properties, as
  /// (jobId, category) pairs. Same access rule as getJobsForProperties: ids
  /// the caller has no role on are skipped. Unmarked jobs are left out.
  public composite query (msg) func getJobCostCategories(propertyIds : [Text]) : async [(Text, Types.CostCategory)] {
    if msg.caller.isAnonymous() { return [] };
    let ids = propertyIds.sliceToArray(0, Nat.min(propertyIds.size(), MAX_PROPERTY_BATCH));
    // X-5: with no property canister wired, a caller sees only jobs they
    // recorded themselves, never everyone's (as bills does).
    let open = isAdmin(msg.caller) or isTrustedCanister(msg.caller);
    let unwired = not open and Text.size(canisterIds.propCanisterId) == 0;
    let roles : [?Canisters.AccessRole] =
      if open or unwired { [] } else { await Canisters.property(canisterIds.propCanisterId).getAccessRoles(ids, msg.caller) };
    let out = List.empty<(Text, Types.CostCategory)>();
    for i in ids.keys() {
      if open or unwired or (i < roles.size() and Canisters.hasRole(roles[i])) {
        for jobId in Index.ids(jobsByProperty, ids[i]) {
          if not unwired or ownsJob(jobId, msg.caller) { switch costCategories.get(jobId) {
            case ?c { out.add((jobId, c)) }
            case null {}
          } }
        }
      }
    };
    out.toArray()
  }

}
