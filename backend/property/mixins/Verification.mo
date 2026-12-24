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
import Types "../Types";

mixin (
  requireActive : Principal -> Result.Result<(), Types.Error>,
  properties : Map.Map<Text, Types.Property>,
  isAdmin : Principal -> Bool,
  isVerified : Types.VerificationLevel -> Bool,
  SEVEN_DAYS_NS : Int,
  putProperty : Types.Property -> (),
  countError : Text -> (),
  addressKey : (Text, Text, Text, Text) -> Text,
  addressIdx : Map.Map<Text, Text>,
  notify : (Text, Principal, Text, Text) -> (),
  auditLog : (Text, ?Principal, Text) -> async ()
) {
  // ─── Self-Service Verification ────────────────────────────────────────────

  /// Homeowner submits a verification document.
  ///
  /// Transitions the property from #Unverified → #PendingReview.
  /// An admin must then call verifyProperty() to approve or reject.
  ///
  /// method     : "UtilityBill" | "DeedRecord" | "TaxRecord"
  /// documentHash: SHA-256 hex digest of the uploaded document (computed
  ///               client-side before upload to off-chain storage).
  public shared (msg) func submitVerification(
    propertyId : Text,
    method : Text,
    documentHash : Text,
    nameOnDoc : ?Text
  ) : async Result.Result<Types.Property, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err e } case _ {} };

    if Text.size(method) == 0 { return #err(#InvalidInput("method required")) };
    if Text.size(documentHash) == 0 { return #err(#InvalidInput("documentHash required")) };

    switch properties.get(propertyId) {
      case null { #err(#NotFound) }
      case ?existing {
        if existing.owner != msg.caller { return #err(#NotAuthorized) };

        // Already verified — no need to re-submit.
        if isVerified(existing.verificationLevel) {
          return #err(#InvalidInput("Property is already verified"))
        };

        let updated : Types.Property = {
          existing with
          verificationLevel = #PendingReview;
          verificationMethod = ?method;
          verificationDocHash = ?documentHash;
          updatedAt = Time.now();
          nameOnDocument = nameOnDoc;
          conflictWindowEndsAt = ?(Time.now() + SEVEN_DAYS_NS);
          identityVerified = existing.identityVerified;
          identityVerifiedAt = existing.identityVerifiedAt;
          identitySessionId = existing.identitySessionId;
          nameOnId = existing.nameOnId;
          contestedWithId = existing.contestedWithId
        };
        putProperty(updated);
        #ok(updated)
      }
    }
  };

  // ─── Admin Verification ───────────────────────────────────────────────────

  /// Admin approves a pending verification request, setting the level to
  /// #Basic or #Premium.  Pass level = #Unverified to reject (rolls back to
  /// unverified without clearing the submitted document hash).
  ///
  /// method is optional — supply it to override the method the homeowner
  /// declared, or leave null to keep whatever they submitted.
  public shared (msg) func verifyProperty(
    id : Text,
    level : Types.VerificationLevel,
    method : ?Text
  ) : async Result.Result<Types.Property, Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };

    switch properties.get(id) {
      case null {
        Debug.print("property.verifyProperty: not found: " # id);
        countError("verifyProperty");
        #err(#NotFound)
      }
      case ?existing {
        // M-8: only one verified owner per address. If another active
        // property at the same address is already verified, refuse; else the
        // newly verified property takes the address index.
        let key = addressKey(existing.address, existing.city, existing.state, existing.zipCode);
        if isVerified(level) {
          switch addressIdx.get(key) {
            case ?otherId {
              if otherId != id {
                switch properties.get(otherId) {
                  case ?other {
                    if other.isActive and isVerified(other.verificationLevel) {
                      countError("verifyProperty");
                      return #err(#DuplicateAddress)
                    }
                  }
                  case null {}
                }
              }
            }
            case null {}
          }
        };
        let now = Time.now();
        let updated : Types.Property = {
          existing with
          verificationLevel = level;
          verificationDate = if isVerified(level) { ?now } else { existing.verificationDate };
          verificationMethod = switch method {
            case ?m { ?m }
            case null { existing.verificationMethod }
          };
          updatedAt = now
        };
        putProperty(updated);
        if isVerified(level) { addressIdx.add(key, id) };
        // Tell the owner how the review went: approved, or a submitted
        // document sent back to Unverified.
        if isVerified(level) and not isVerified(existing.verificationLevel) {
          notify("verification_approved", existing.owner, id, existing.address)
        } else if level == #Unverified and existing.verificationLevel == #PendingReview {
          notify("verification_rejected", existing.owner, id, existing.address)
        };
        try { await auditLog("PropertyVerified", ?existing.owner, "propertyId=" # id # " caller=" # msg.caller.toText()) } catch _ { Debug.print("[property] fire-and-forget call failed") };
        #ok(updated)
      }
    }
  }

}
