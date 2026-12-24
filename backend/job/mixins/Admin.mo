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
import Types "../Types";

mixin (
  isAdmin : Principal -> Bool,
  readContrCanisterId : () -> Text,
  writeContrCanisterId : Text -> (),
  readFeeCanisterId : () -> Text,
  writeFeeCanisterId : Text -> (),
  readPhotoCanisterId : () -> Text,
  writePhotoCanisterId : Text -> (),
  readPropCanisterId : () -> Text,
  writePropCanisterId : Text -> (),
  readPayCanisterId : () -> Text,
  writePayCanisterId : Text -> (),
  readAuthorizedSensors : () -> [Principal],
  writeAuthorizedSensors : [Principal] -> (),
  readMaxUpdatesPerMin : () -> Nat,
  writeMaxUpdatesPerMin : Nat -> (),
  readMaxReadsPerMin : () -> Nat,
  writeMaxReadsPerMin : Nat -> (),
  readAdminInitialized : () -> Bool,
  writeAdminInitialized : Bool -> (),
  readAdminListEntries : () -> [Principal],
  writeAdminListEntries : [Principal] -> (),
  readTrustedCanisterEntries : () -> [Principal],
  writeTrustedCanisterEntries : [Principal] -> (),
  readBootstrapNonce : () -> ?Text,
  writeBootstrapNonce : ?Text -> ()
) {
  // ─── Admin Functions ──────────────────────────────────────────────────────────

  /// Wire the job canister to the contractor canister so trust scores
  /// auto-increment on job verification. Must be called once post-deploy.
  public shared (msg) func setContractorCanisterId(id : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeContrCanisterId(id);
    #ok(())
  };

  /// Wire the job canister to the fee canister for the Contractor Free
  /// referral fee. fee.setJobCanisterId must name this canister too.
  public shared (msg) func setFeeCanisterId(id : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeFeeCanisterId(id);
    #ok(())
  };

  /// Wire the job canister to the photo canister, which vouches for the
  /// vault documents filed as close-out papers (addJobPaper).
  public shared (msg) func setPhotoCanisterId(id : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writePhotoCanisterId(id);
    #ok(())
  };

  /// Wire the job canister to the property canister for ownership verification.
  /// Must be called once after both canisters are deployed.
  public shared (msg) func setPropertyCanisterId(id : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writePropCanisterId(id);
    #ok(())
  };

  /// Wire the job canister to the payment canister for tier-based cap enforcement.
  /// Must be called once after both canisters are deployed.
  public shared (msg) func setPaymentCanisterId(id : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writePayCanisterId(id);
    #ok(())
  };

  /// Authorize a Sensor canister principal to call createSensorJob().
  public shared (msg) func addSensorCanister(sensor : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeAuthorizedSensors(Admin.add(readAuthorizedSensors(), sensor));
    #ok(())
  };

  /// Set the update-call rate limit (admin only). Pass 0 to disable enforcement.
  public shared (msg) func setUpdateRateLimit(n : Nat) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeMaxUpdatesPerMin(n);
    #ok(())
  };

  /// Set the per-minute limit on access-checked update reads (admin only). Pass 0 to disable it.
  public shared (msg) func setReadRateLimit(n : Nat) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeMaxReadsPerMin(n);
    #ok(())
  };

  /// H-20: Set the one-time bootstrap nonce before calling addAdmin() the first time.
  /// Ignored once adminInitialized = true, and can only be set once.
  public shared (msg) func setBootstrapNonce(nonce : Text) : async () {
    if Admin.canSetNonce(msg.caller, readAdminInitialized(), readBootstrapNonce()) { writeBootstrapNonce(?nonce) }
  };

  public shared (msg) func addAdmin(newAdmin : Principal, nonce : Text) : async Result.Result<(), Types.Error> {
    switch Admin.authorizeAdd(readAdminInitialized(), isAdmin(msg.caller), readBootstrapNonce(), nonce) {
      case #denied { return #err(#NotAuthorized) }
      case #bootstrap { writeBootstrapNonce(null) } // the nonce is single use
      case #admin {}
    };
    writeAdminListEntries(Admin.add(readAdminListEntries(), newAdmin));
    writeAdminInitialized(true);
    #ok(())
  };

  /// Remove an existing admin principal (existing admin only).
  public shared (msg) func removeAdmin(target : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeAdminListEntries(Admin.remove(readAdminListEntries(), target));
    #ok(())
  };

  /// Register a canister principal as trusted for inter-canister calls.
  /// Trusted canisters bypass per-principal rate limiting and may call
  /// restricted functions (e.g. createSensorJob). Admin only.
  public shared (msg) func addTrustedCanister(p : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeTrustedCanisterEntries(Admin.add(readTrustedCanisterEntries(), p));
    #ok(())
  };

  public shared (msg) func removeTrustedCanister(p : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeTrustedCanisterEntries(Admin.remove(readTrustedCanisterEntries(), p));
    #ok(())
  };

  public query func getTrustedCanisters() : async [Principal] {
    readTrustedCanisterEntries()
  }

}
