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
import Types "../Types";

mixin (
  canisterIds : Types.CanisterIds,
  settings : Types.Settings,
  newJobId : () -> async Text,
  isSensor : Principal -> Bool,
  jobsByProperty : Index.Index,
  jobs : Map.Map<Text, Types.Job>,
  putJob : Types.Job -> (),
  notifySensorAlert : Types.Job -> (),
  isAdmin : Principal -> Bool,
  MAX_JOBS_PER_PROPERTY : Nat,
  isTrustedCanister : Principal -> Bool
) {
  // ─── Sensor-Triggered Job Creation ───────────────────────────────────────────

  /// Called exclusively by the Sensor canister to open a pending job on behalf
  /// of a property owner when a critical IoT alert fires.
  ///
  /// contractorName is left null — the homeowner assigns one later.
  /// Returns the new job ID as Text, or an error message as Text.
  public shared (msg) func createSensorJob(
    propertyId : Text,
    homeowner : Principal,
    title : Text,
    serviceType : Types.ServiceType,
    description : Text
  ) : async Result.Result<Text, Text> {
    if settings.isPaused { return #err("Canister is paused") };
    if not isSensor(msg.caller) and not isAdmin(msg.caller) and not isTrustedCanister(msg.caller) {
      return #err("Unauthorized")
    };
    if Text.size(propertyId) == 0 { return #err("propertyId required") };
    if Text.size(title) == 0 { return #err("title required") };

    // 14.2.1 — verify that the sensor device's stored homeowner actually owns
    // the property before creating a job on their behalf.
    if Text.size(canisterIds.propCanisterId) > 0 {
      switch (await* Canisters.ownerOf(canisterIds.propCanisterId, propertyId)) {
        case #err(_) { return #err("The property service didn't answer. Please try again in a minute.") }
        case #ok(null) { return #err("Property not found") }
        case #ok(?owner) {
          if owner != homeowner {
            return #err("Sensor homeowner does not match property owner")
          }
        }
      }
    };

    let id = await newJobId();
    let now = Time.now();
    if Index.count(jobsByProperty, propertyId) >= MAX_JOBS_PER_PROPERTY { return #err("Job limit reached for property") };
    if jobs.get(id) != null { return #err("ID collision, retry") };

    let job : Types.Job = {
      id;
      propertyId;
      homeowner;
      contractor = null;
      title;
      serviceType;
      description;
      contractorName = null;
      amount = 0;
      completedDate = now;
      permitNumber = null;
      warrantyMonths = null;
      isDiy = false;
      status = #Pending;
      verified = false;
      homeownerSigned = false;
      contractorSigned = false;
      createdAt = now;
      sourceQuoteId = null
    };

    putJob(job);
    notifySensorAlert(job);
    #ok(id)
  }

}
