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
import AdminMixin "../mixins/Admin";
import AccountDeletionMixin "../mixins/AccountDeletion";
import Types "../Types";

mixin (
  settings : Types.Settings,
  isAdmin : Principal -> Bool,
  addressKey : (Text, Text, Text, Text) -> Text,
  addressIdx : Map.Map<Text, Text>,
  nextPropertyId : () -> async Text,
  properties : Map.Map<Text, Types.Property>,
  putProperty : Types.Property -> ()
) {
  // ─── Builder: bulk property import ────────────────────────────────────────

  /// Batch-create properties on behalf of a Builder.
  ///
  /// • Caller must have registered with role #Builder (checked via the auth
  ///   canister in a real deployment; mocked here as a trust boundary note).
  /// • Builder-owned properties bypass the per-owner tier limit — a
  ///   development may have hundreds of units.
  /// • Each unit starts at #Unverified; verification flows normally once
  ///   the first buyer accepts the transfer.
  /// • Rows that fail duplicate-address checks are collected in `failed`;
  ///   the rest proceed — this is NOT all-or-nothing.
  public shared (msg) func bulkRegisterProperties(
    rows : [Types.RegisterPropertyArgs]
  ) : async Types.BulkImportResult {
    if settings.isPaused { return { succeeded = []; failed = [] } };
    if not isAdmin(msg.caller) { return { succeeded = []; failed = [] } };

    let succeeded = List.empty<Text>();
    let failed = List.empty<Types.BulkImportError>();

    var i = 0;
    for args in rows.values() {
      // Duplicate address check against the same index registerProperty uses
      // (an active property at this address, or an earlier row in this batch).
      let key = addressKey(args.address, args.city, args.state, args.zipCode);
      let addressTaken = func() : Bool {
        switch addressIdx.get(key) {
          case ?existingId {
            switch properties.get(existingId) {
              case ?existing { existing.isActive }
              case null { false }
            }
          }
          case null { false }
        }
      };

      if addressTaken() {
        failed.add({ index = i; reason = "DuplicateAddress" })
      } else {
        let newId = await nextPropertyId();
        // Checked again after the await: a registerProperty for the same
        // address can finish while we wait, and must not be duplicated.
        if addressTaken() {
          failed.add({ index = i; reason = "DuplicateAddress" })
        } else {
          let now = Time.now();
          let prop : Types.Property = {
            id = newId;
            owner = msg.caller;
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
            tier = #ContractorPro; // builders get unlimited tier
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
          putProperty(prop);
          addressIdx.add(key, newId);
          succeeded.add(newId)
        }
      };
      i += 1
    };

    { succeeded = succeeded.toArray(); failed = failed.toArray() }
  }

}
