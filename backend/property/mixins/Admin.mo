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
import RegistrationMixin "../mixins/Registration";
import VerificationMixin "../mixins/Verification";
import QueriesMixin "../mixins/Queries";
import Types "../Types";

mixin (
  isAdmin : Principal -> Bool,
  readPayCanisterId : () -> Text,
  writePayCanisterId : Text -> (),
  readJobCanisterId : () -> ?Principal,
  writeJobCanisterId : ?Principal -> (),
  readQuoteCanisterId : () -> Text,
  writeQuoteCanisterId : Text -> (),
  readListingCanisterId : () -> Text,
  writeListingCanisterId : Text -> (),
  readPhotoCanisterId : () -> Text,
  writePhotoCanisterId : Text -> (),
  readBillsCanisterId : () -> Text,
  writeBillsCanisterId : Text -> (),
  readReportCanisterId : () -> Text,
  writeReportCanisterId : Text -> (),
  readMaxUpdatesPerMin : () -> Nat,
  writeMaxUpdatesPerMin : Nat -> (),
  readAdminInitialized : () -> Bool,
  writeAdminInitialized : Bool -> (),
  readAdmins : () -> [Principal],
  writeAdmins : [Principal] -> (),
  auditLog : (Text, ?Principal, Text) -> async (),
  readAuditCanisterId : () -> ?Principal,
  writeAuditCanisterId : ?Principal -> (),
  readTrustedCanisterEntries : () -> [Principal],
  writeTrustedCanisterEntries : [Principal] -> (),
  readNotifierEntries : () -> [Principal],
  writeNotifierEntries : [Principal] -> (),
  ownedBy : Principal -> Iter.Iter<Types.Property>,
  readBootstrapNonce : () -> ?Text,
  writeBootstrapNonce : ?Text -> (),
  insurancePolicies : Map.Map<Text, Types.InsurancePolicy>,
  roomsByProperty : Index.Index,
  rooms : Map.Map<Text, Types.RoomRecord>
) {
  // ─── Admin Controls ───────────────────────────────────────────────────────

  /// Wire the property canister to the payment canister for live tier enforcement.
  /// Must be called once after both canisters are deployed.
  public shared (msg) func setPaymentCanisterId(id : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writePayCanisterId(id.toText());
    #ok(())
  };

  /// Wire the property canister to the job canister (admin only). The job
  /// canister must also list this canister as trusted so getJob answers it.
  public shared (msg) func setJobCanisterId(id : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeJobCanisterId(?id);
    #ok(())
  };

  /// Wire the quote canister, which is told of each sale (S-6). Admin only.
  public shared (msg) func setQuoteCanisterId(id : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeQuoteCanisterId(id.toText());
    #ok(())
  };

  public shared (msg) func setListingCanisterId(id : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeListingCanisterId(id.toText());
    #ok(())
  };

  /// Wire the photo canister, which keeps the previous household's personal
  /// papers private when a home changes hands (M-1).
  public shared (msg) func setPhotoCanisterId(id : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writePhotoCanisterId(id.toText());
    #ok(())
  };

  /// Wire the bills canister, which drops the seller's recurring costs on a
  /// sale (SA-3). Admin only.
  public shared (msg) func setBillsCanisterId(id : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeBillsCanisterId(id.toText());
    #ok(())
  };

  /// Wire the report canister, which ends the previous owner's share links
  /// when a home changes hands (SA-9). Admin only.
  public shared (msg) func setReportCanisterId(id : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeReportCanisterId(id.toText());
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
    writeAdmins(Admin.add(readAdmins(), newAdmin));
    writeAdminInitialized(true);
    try { await auditLog("AdminAdded", ?newAdmin, "caller=" # msg.caller.toText()) } catch _ { Debug.print("[property] fire-and-forget call failed") };
    #ok(())
  };

  /// Remove an existing admin principal (existing admin only).
  public shared (msg) func removeAdmin(target : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeAdmins(Admin.remove(readAdmins(), target));
    #ok(())
  };

  public shared (msg) func setAuditCanisterId(id : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    try { await auditLog("AuditCanisterSet", ?id, "caller=" # msg.caller.toText()) } catch _ { Debug.print("[property] fire-and-forget call failed") };
    writeAuditCanisterId(?id);
    #ok(())
  };

  /// Register a canister principal as trusted for inter-canister calls.
  /// Trusted canisters (job, report) bypass per-principal rate limiting. Admin only.
  public shared (msg) func addTrustedCanister(p : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeTrustedCanisterEntries(Admin.add(readTrustedCanisterEntries(), p));
    try { await auditLog("TrustedCanisterAdded", ?p, "caller=" # msg.caller.toText()) } catch _ { Debug.print("[property] fire-and-forget call failed") };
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

  /// Allow the notification relay to read Home Pulse property summaries. Admin only.
  public shared (msg) func addNotifier(p : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeNotifierEntries(Admin.add(readNotifierEntries(), p));
    #ok(())
  };

  public shared (msg) func removeNotifier(p : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeNotifierEntries(Admin.remove(readNotifierEntries(), p));
    #ok(())
  };

  /// What the weekly Home Pulse email needs about `owner`'s active
  /// properties: address, zip (for the climate zone) and year built. No
  /// identity or verification evidence. Notifiers and readAdmins() only.
  public query (msg) func getPulseProperties(owner : Principal) : async Result.Result<[Types.PulseProperty], Types.Error> {
    if not Admin.contains(readNotifierEntries(), msg.caller) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    #ok(ownedBy(owner).filter(func(p : Types.Property) : Bool { p.isActive }).map(func(p : Types.Property) : Types.PulseProperty {
      { id = p.id; address = p.address; city = p.city; state = p.state; zipCode = p.zipCode; yearBuilt = p.yearBuilt }
    }).toArray())
  };

  /// #711: renewal reminders for the weekly Home Pulse email: the carrier
  /// and renewal date of each of `owner`'s active homes that has a policy on
  /// record. No policy number or coverage. Notifiers and readAdmins() only.
  public query (msg) func getPulseInsurance(owner : Principal) : async Result.Result<[Types.PulseInsurance], Types.Error> {
    if not Admin.contains(readNotifierEntries(), msg.caller) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let out = List.empty<Types.PulseInsurance>();
    for p in ownedBy(owner) {
      if p.isActive {
        switch insurancePolicies.get(p.id) {
          case ?pol { out.add({ propertyId = p.id; carrier = pol.carrier; renewalDate = pol.renewalDate }) }
          case null {}
        }
      }
    };
    #ok(out.toArray())
  };

  /// Recall alerts in the weekly Home Pulse email: brand and model of each
  /// appliance (room fixture with both filled in) on `owner`'s active homes,
  /// listed once per home, so the relay can check them against CPSC recalls.
  /// No serial numbers or notes. Notifiers and readAdmins() only.
  public query (msg) func getPulseAppliances(owner : Principal) : async Result.Result<[Types.PulseAppliance], Types.Error> {
    if not Admin.contains(readNotifierEntries(), msg.caller) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let out = List.empty<Types.PulseAppliance>();
    for p in ownedBy(owner) {
      if p.isActive {
        let seen = Set.empty<Text>();
        for r in Index.records(roomsByProperty, p.id, rooms) {
          for f in r.fixtures.values() {
            let brand = f.brand.trim(#char ' ');
            let model = f.model.trim(#char ' ');
            let key = brand.toLower() # "|" # model.toUpper();
            if brand.size() > 0 and model.size() > 0 and not seen.contains(key) {
              seen.add(key);
              out.add({ propertyId = p.id; room = r.name; brand; model })
            }
          }
        }
      }
    };
    #ok(out.toArray())
  }

}
