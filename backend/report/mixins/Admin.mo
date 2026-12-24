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
import GenerateMixin "../mixins/Generate";
import ViewMixin "../mixins/View";
import ShareLinksMixin "../mixins/ShareLinks";
import AccountDeletionMixin "../mixins/AccountDeletion";
import Types "../Types";

mixin (
  isAdmin : Principal -> Bool,
  readPropCanisterId : () -> Text,
  writePropCanisterId : Text -> (),
  readMaxUpdatesPerMin : () -> Nat,
  writeMaxUpdatesPerMin : Nat -> (),
  readAdminInitialized : () -> Bool,
  writeAdminInitialized : Bool -> (),
  readAdminListEntries : () -> [Principal],
  writeAdminListEntries : [Principal] -> (),
  auditLog : (Text, ?Principal, Text) -> async (),
  readAuditCanisterId : () -> ?Principal,
  writeAuditCanisterId : ?Principal -> (),
  readTrustedCanisterEntries : () -> [Principal],
  writeTrustedCanisterEntries : [Principal] -> (),
  readIsPaused : () -> Bool,
  writeIsPaused : Bool -> (),
  readPauseExpiryNs : () -> ?Int,
  writePauseExpiryNs : ?Int -> (),
  readBootstrapNonce : () -> ?Text,
  writeBootstrapNonce : ?Text -> ()
) {
  // ─── Admin Functions ──────────────────────────────────────────────────────────

  /// Wire the report canister to the property canister.
  /// Must be called once after both canisters are deployed.
  /// Once set, generateReport() enforces the verification gate.
  public shared (msg) func setPropertyCanisterId(id : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writePropCanisterId(id);
    #ok(())
  };

  /// Set the update-call rate limit (admin only). Pass 0 to disable enforcement.
  public shared (msg) func setUpdateRateLimit(n : Nat) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeMaxUpdatesPerMin(n);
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
    try { await auditLog("AdminAdded", ?newAdmin, "caller=" # msg.caller.toText()) } catch _ { Debug.print("[report] fire-and-forget call failed") };
    #ok(())
  };

  /// Remove an existing admin principal (existing admin only).
  public shared (msg) func removeAdmin(target : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeAdminListEntries(Admin.remove(readAdminListEntries(), target));
    #ok(())
  };

  public shared (msg) func setAuditCanisterId(id : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    try { await auditLog("AuditCanisterSet", ?id, "caller=" # msg.caller.toText()) } catch _ { Debug.print("[report] fire-and-forget call failed") };
    writeAuditCanisterId(?id);
    #ok(())
  };

  /// Register a canister principal as trusted for inter-canister calls.
  /// Trusted canisters bypass per-principal rate limiting. Admin only.
  public shared (msg) func addTrustedCanister(p : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeTrustedCanisterEntries(Admin.add(readTrustedCanisterEntries(), p));
    try { await auditLog("TrustedCanisterAdded", ?p, "caller=" # msg.caller.toText()) } catch _ { Debug.print("[report] fire-and-forget call failed") };
    #ok(())
  };

  public shared (msg) func removeTrustedCanister(p : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeTrustedCanisterEntries(Admin.remove(readTrustedCanisterEntries(), p));
    #ok(())
  };

  public query func getTrustedCanisters() : async [Principal] {
    readTrustedCanisterEntries()
  };

  /// Pause the canister. Pass durationSeconds = null for an indefinite pause.
  /// 14.4.4 — timed pauses auto-expire without requiring admin action.
  public shared (msg) func pause(durationSeconds : ?Nat) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeIsPaused(true);
    writePauseExpiryNs(Admin.pauseExpiry(durationSeconds, Time.now()));
    try { await auditLog("CanisterPaused", null, "caller=" # msg.caller.toText()) } catch _ { Debug.print("[report] fire-and-forget call failed") };
    #ok(())
  };

  public shared (msg) func unpause() : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeIsPaused(false);
    writePauseExpiryNs(null);
    try { await auditLog("CanisterUnpaused", null, "caller=" # msg.caller.toText()) } catch _ { Debug.print("[report] fire-and-forget call failed") };
    #ok(())
  }

}
