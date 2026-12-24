import Array "mo:core/Array";
import Blob "mo:core/Blob";
import Char "mo:core/Char";
import Debug "mo:core/Debug";
import Map "mo:core/Map";
import Int "mo:core/Int";
import Iter "mo:core/Iter";
import List "mo:core/List";
import Nat "mo:core/Nat";
import Nat8 "mo:core/Nat8";
import Option "mo:core/Option";
import Order "mo:core/Order";
import Principal "mo:core/Principal";
import Random "mo:core/Random";
import Result "mo:core/Result";
import Set "mo:core/Set";
import Text "mo:core/Text";
import Time "mo:core/Time";
import Timer "mo:core/Timer";
import Index "../../shared/Index";
import Uuid "../../shared/Uuid";
import RateLimit "../../shared/RateLimit";
import Admin "../../shared/Admin";
import Canisters "../../shared/Canisters";
import Inspect "../../shared/Inspect";
import ApiDoc "../ApiDoc";
import Insurance "../Insurance";
import HouseGuide "../HouseGuide";
import Hoa "../Hoa";
import HomeFinance "../HomeFinance";
import FloodZone "../FloodZone";
import Handover "../Handover";
import MoveIn "../MoveIn";
import SystemYears "../SystemYears";
import PropertyTax "../PropertyTax";
import Succession "../Succession";
import Notify "../../shared/Notify";
import Runtime "mo:core/Runtime";
import Oql "../../shared/Oql";
import Dates "../../shared/Dates";
import PropertyOql "../PropertyOql";
import RoomsMixin "../mixins/Rooms";
import TransferMixin "../mixins/Transfer";
import ManagersMixin "../mixins/Managers";
import OqlMixin "../mixins/Oql";
import InsuranceRecordsMixin "../mixins/InsuranceRecords";
import HomeDocsMixin "../mixins/HomeDocs";
import SuccessorMixin "../mixins/Successor";
import MoveInMixin "../mixins/MoveIn";
import Types "../Types";

mixin (
  canisterIds : Types.CanisterIds,
  addressKey : (Text, Text, Text, Text) -> Text,
  nextPropertyId : () -> async Text,
  requireActive : Principal -> Result.Result<(), Types.Error>,
  validateStateCode : Text -> Bool,
  validateZipCode : Text -> Bool,
  ownedAt : (Principal, Text) -> ?Types.Property,
  addressConflict : (Text, Principal) -> ?Types.Error,
  inFlightRegistrations : Map.Map<Text, Bool>,
  claimStart : (Text, Int) -> Int,
  countError : Text -> (),
  addressIdx : Map.Map<Text, Text>,
  properties : Map.Map<Text, Types.Property>,
  countOwnerProperties : Principal -> Nat,
  putProperty : Types.Property -> (),
  addressClaimSince : Map.Map<Text, Int>,
  isVerified : Types.VerificationLevel -> Bool,
  notify : (Text, Principal, Text, Text) -> ()
) {
  // ─── Registration ─────────────────────────────────────────────────────────

  /// Register a new property for the calling principal.
  ///
  /// Duplicate-address rules (Safeguard 1):
  ///  1. If the existing record is Basic/Premium: reject — address is taken.
  ///  2. If the existing record is Unverified/PendingReview and within the
  ///     7-day window: reject with #AddressConflict (carries expiry time).
  ///  3. If the window has expired: allow — the new registration displaces the
  ///     old one in the address index but does NOT get a fresh 7-day window
  ///     (M-8: the window runs from the first unverified claim on the address,
  ///     so it can't be renewed forever by rotating principals). Whoever an
  ///     admin verifies first wins; verifyProperty rejects a second one.
  public shared (msg) func registerProperty(
    args : Types.RegisterPropertyArgs
  ) : async Result.Result<Types.Property, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err e } case _ {} };

    if Text.size(args.address) == 0 {
      return #err(#InvalidInput("address cannot be empty"))
    };
    if Text.size(args.address) > 500 { return #err(#InvalidInput("address exceeds 500 characters")) };
    if Text.size(args.city) == 0 { return #err(#InvalidInput("city cannot be empty")) };
    if Text.size(args.city) > 100 { return #err(#InvalidInput("city exceeds 100 characters")) };
    if not validateStateCode(args.state) {
      return #err(#InvalidInput("state must be a 2-letter uppercase US state code (e.g. TX)"))
    };
    if not validateZipCode(args.zipCode) {
      return #err(#InvalidInput("zipCode must be 5 digits or ZIP+4 format (e.g. 12345 or 12345-6789)"))
    };
    if args.squareFeet == 0 or args.squareFeet > 100_000 {
      return #err(#InvalidInput("squareFeet must be between 1 and 100,000"))
    };
    let currentYear = Dates.yearOf(Time.now());
    if args.yearBuilt < 1600 or args.yearBuilt > currentYear {
      return #err(#InvalidInput("yearBuilt must be between 1600 and " # currentYear.toText()))
    };

    let caller = msg.caller;
    let key = addressKey(args.address, args.city, args.state, args.zipCode);

    // ── Re-registering a home the caller already owns ────────────────────────
    // Returns that home unchanged (Mete, 2026-11-03), before the tier limit,
    // so a retry or a second tap never makes a duplicate.
    switch ownedAt(caller, key) {
      case ?existing { return #ok(existing) }
      case null {}
    };

    // ── Duplicate address check ──────────────────────────────────────────────
    // Checked here and again after the last await below (M-8): two principals
    // registering the same address concurrently would otherwise both pass.
    switch addressConflict(key, caller) {
      case ?e {
        Debug.print("property.registerProperty: address conflict: " # key);
        countError("registerProperty");
        return #err(e)
      }
      case null {}
    };

    // ── Per-caller in-flight guard ───────────────────────────────────────────
    // Prevents concurrent calls from the same principal all passing the tier
    // limit check before any property is written (tier-limit bypass race).
    let callerKey = caller.toText();
    switch inFlightRegistrations.get(callerKey) {
      case ?_ { return #err(#InvalidInput("A property registration is already in progress for this account")) }
      case null {}
    };
    inFlightRegistrations.add(callerKey, true);
    // Released in `finally`, which runs on every return, on a rejected
    // payment or randomness call, and when a callback traps
    // (canister-security skill, CallerGuard).
    try {
      await* registerLocked(caller, args, key)
    } catch _ {
      #err(#Unavailable("Registration is briefly unavailable. Please try again."))
    } finally {
      inFlightRegistrations.remove(callerKey)
    }
  };

  /// registerProperty's body, run while the caller's in-flight lock is held.
  private func registerLocked(caller : Principal, args : Types.RegisterPropertyArgs, key : Text) : async* Result.Result<Types.Property, Types.Error> {

    // ── Tier limit check ────────────────────────────────────────────────────
    // When payment canister is wired, tier comes from getTierForPrincipal();
    // otherwise falls back to the local admin-grant map.
    let callerTier : Types.SubscriptionTier = if canisterIds.payCanisterId != "" {
      let payActor = Canisters.payment(canisterIds.payCanisterId);
      await payActor.getTierForPrincipal(caller)
    } else {
      #Free // payment canister not wired: no tier source, fail closed
    };
    let limit = switch callerTier {
      case #Free { 1 }
      case #Pro { 20 }
      case #ContractorFree { 0 } // contractors don't own properties
      case #ContractorPro { 0 } // 0 = unlimited (ContractorPro)
    };
    if callerTier == #ContractorFree or (limit > 0 and countOwnerProperties(caller) >= limit) {
      let tierName = switch callerTier {
        case #Free { "Free" }
        case #Pro { "Pro" }
        case #ContractorFree { "ContractorFree" }
        case #ContractorPro { "ContractorPro" }
      };
      // Pro is the top homeowner tier, so only Free has somewhere to go.
      let upgradeMsg = switch callerTier {
        case #Free { " Subscribe to Pro ($59/year) for 20 properties." }
        case _ { "" }
      };
      return #err(#InvalidInput(
        tierName # " plan limit of " # limit.toText() # " propert" #
        (if limit == 1 { "y" } else { "ies" }) # " reached." # upgradeMsg
      ))
    };

    let id = await nextPropertyId();
    let now = Time.now();

    // M-8: re-check after the awaits — another registration of this address
    // may have landed while this call was suspended.
    switch addressConflict(key, caller) {
      case ?e {
        countError("registerProperty");
        return #err(e)
      }
      case null {}
    };

    let prop : Types.Property = {
      id;
      owner = caller;
      address = args.address;
      city = args.city;
      state = args.state;
      zipCode = args.zipCode;
      propertyType = args.propertyType;
      yearBuilt = args.yearBuilt;
      squareFeet = args.squareFeet;
      verificationLevel = #Unverified;
      verificationDate = null;
      verificationMethod = null;
      verificationDocHash = null;
      tier = callerTier; // authoritative from admin grants, not caller's args
      createdAt = now;
      updatedAt = now;
      isActive = true;
      identityVerified = null;
      identityVerifiedAt = null;
      identitySessionId = null;
      nameOnId = null;
      nameOnDocument = null;
      contestedWithId = null;
      conflictWindowEndsAt = null
    };

    let since = claimStart(key, now);
    putProperty(prop);
    // A verified property keeps the address index (only its own owner gets
    // here past addressConflict), so verifyProperty can still see it.
    let indexedVerified = switch addressIdx.get(key) {
      case ?otherId {
        switch properties.get(otherId) {
          case ?other { isVerified(other.verificationLevel) }
          case null { false }
        }
      }
      case null { false }
    };
    if not indexedVerified { addressIdx.add(key, id) };
    addressClaimSince.add(key, since);
    // First-week emails (welcome, setup tips) start from an owner's first home.
    if countOwnerProperties(caller) == 1 { notify("first_home_added", caller, id, prop.address) };
    #ok(prop)
  }

}
