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
import Types "../Types";

mixin (
  canisterIds : Types.CanisterIds,
  newJobId : () -> async Text,
  requireActive : Principal -> Result.Result<(), Types.Error>,
  isAdmin : Principal -> Bool,
  MAX_JOB_AMOUNT_CENTS : Nat,
  optTooLong : (?Text, Nat) -> Bool,
  jobsByProperty : Index.Index,
  jobs : Map.Map<Text, Types.Job>,
  putJob : Types.Job -> (),
  MAX_PERMIT_CHARS : Nat,
  propertyOwner : Text -> async* Result.Result<Principal, Types.Error>,
  MAX_JOBS_PER_PROPERTY : Nat
) {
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
  public shared (msg) func builderImportJob(
    propertyId : Text,
    serviceType : Types.ServiceType,
    contractorName : Text,
    amount : Nat,
    completedDate : Time.Time,
    description : Text,
    permitNumber : ?Text,
    warrantyMonths : ?Nat
  ) : async Result.Result<Types.Job, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };

    if Text.size(propertyId) == 0 { return #err(#InvalidInput("propertyId cannot be empty")) };
    if Text.size(contractorName) == 0 { return #err(#InvalidInput("contractorName is required")) };
    if Text.size(contractorName) > 200 { return #err(#InvalidInput("contractorName exceeds 200 characters")) };
    if amount == 0 { return #err(#InvalidInput("amount must be greater than 0")) };
    if amount > MAX_JOB_AMOUNT_CENTS { return #err(#InvalidInput("amount exceeds maximum of 100,000,000 cents ($1,000,000)")) };
    if Text.size(description) == 0 { return #err(#InvalidInput("description cannot be empty")) };
    if Text.size(description) > 5000 { return #err(#InvalidInput("description exceeds 5000 characters")) };
    if optTooLong(permitNumber, MAX_PERMIT_CHARS) { return #err(#InvalidInput("permitNumber exceeds 100 characters")) };
    if completedDate > Time.now() { return #err(#InvalidInput("completedDate cannot be in the future")) };

    // Attribute the job to the property's current owner so they can read it.
    let homeowner : Principal = if Text.size(canisterIds.propCanisterId) > 0 {
      switch (await* propertyOwner(propertyId)) {
        case #err(e) { return #err(e) }
        case #ok(owner) { owner }
      }
    } else { msg.caller };

    let id = await newJobId();
    let now = Time.now();
    if Index.count(jobsByProperty, propertyId) >= MAX_JOBS_PER_PROPERTY {
      return #err(#TierLimitReached("This property has reached the maximum number of job records"))
    };
    if jobs.get(id) != null { return #err(#InvalidInput("ID collision, retry")) };

    let job : Types.Job = {
      id;
      propertyId;
      homeowner;
      contractor = null;
      title = contractorName;
      serviceType;
      description;
      contractorName = ?contractorName;
      amount;
      completedDate;
      permitNumber;
      warrantyMonths;
      isDiy = false;
      status = #Verified;
      verified = true;
      homeownerSigned = true;
      contractorSigned = true;
      createdAt = now;
      sourceQuoteId = null
    };

    putJob(job);
    #ok(job)
  }

}
