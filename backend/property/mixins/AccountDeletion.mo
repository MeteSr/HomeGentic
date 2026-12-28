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
import Types "../Types";

mixin (
  ownedBy : Principal -> Iter.Iter<Types.Property>,
  managersMap : Map.Map<Text, [Types.PropertyManager]>,
  setManagers : (Text, [Types.PropertyManager]) -> (),
  transfers : Map.Map<Nat, Types.TransferRecord>,
  transfersByProperty : Index.Index,
  requireActive : Principal -> Result.Result<(), Types.Error>,
  inFlightRegistrations : Map.Map<Text, Bool>,
  addressKey : (Text, Text, Text, Text) -> Text,
  dropSuccessionClaims : (Types.SuccessionClaim -> Bool) -> Nat,
  owe : (Text, Int, Handover.Call) -> (),
  scheduleOwed : <system>() -> (),
  updateCallLimits : Map.Map<Text, (Nat, Int)>,
  roomsByProperty : Index.Index,
  rooms : Map.Map<Text, Types.RoomRecord>,
  clearDelegatedAccess : Text -> (),
  insurancePolicies : Map.Map<Text, Types.InsurancePolicy>,
  dropClaims : Text -> Nat,
  dropInventory : Text -> Nat,
  dropGuide : Text -> Nat,
  dropHoa : Text -> Nat,
  homeWarrantyPlans : Map.Map<Text, HomeFinance.Plan>,
  dropWarrantyClaims : Text -> Nat,
  mortgageLoans : Map.Map<Text, HomeFinance.Loan>,
  floodZones : Map.Map<Text, FloodZone.FloodZone>,
  propertyTaxYears : Map.Map<Text, [PropertyTax.Year]>,
  moveInPlans : Map.Map<Text, MoveIn.Plan>,
  systemYears : Map.Map<Text, [SystemYears.SystemYear]>,
  successors : Map.Map<Text, Succession.Successor>,
  pendingTransfers : Map.Map<Text, Types.PendingTransfer>,
  properties : Map.Map<Text, Types.Property>,
  addressIdx : Map.Map<Text, Text>,
  roomIndexes : [Index.Keyed<Types.RoomRecord>],
  dropSuccessor : Text -> (),
  tokenIndex : Map.Map<Text, Text>,
  propertyIndexes : [Index.Keyed<Types.Property>],
  isVerified : Types.VerificationLevel -> Bool,
  addressClaimSince : Map.Map<Text, Int>
) {
  // ─── Account deletion ─────────────────────────────────────────────────────

  /// Account deletion: removes everything this canister holds for the caller.
  /// Every property the caller owns goes, with its rooms/fixtures, managers,
  /// manager invites, approval requests, owner notifications, pending
  /// transfer and transfer history. Identity-check and verification-document
  /// data live on the Property record itself, so they go with it. The address
  /// index is re-pointed at another claim on the same address if one exists,
  /// otherwise the address is released (index + addressClaimSince dropped) so
  /// someone else can claim it. The caller is also removed as a manager from
  /// other owners' properties. Synchronous: nothing can interleave.
  /// Returns how many records were removed.
  public shared (msg) func deleteMyData() : async Result.Result<Nat, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err e } case _ {} };
    if msg.caller.isAnonymous() { return #err(#NotAuthorized) };
    let caller = msg.caller;
    // A registration suspended at an await would write a property after us.
    if inFlightRegistrations.get(caller.toText()) != null {
      return #err(#Unavailable("A property registration is in progress; try again shortly"))
    };

    var removed = 0;
    let owned = ownedBy(caller).toArray();

    for p in owned.values() {
      let pid = p.id;

      // Rooms (and their fixtures) on this property.
      let roomIds = Index.ids(roomsByProperty, pid).toArray();
      for rid in roomIds.values() {
        Index.delete(rooms, roomIndexes, rid);
        removed += 1
      };

      // Managers, invites (+ token index), approvals, owner notifications.
      clearDelegatedAccess(pid);

      // #711: the home's insurance policy.
      if insurancePolicies.get(pid) != null { insurancePolicies.remove(pid); removed += 1 };
      removed += dropClaims(pid);
      removed += dropInventory(pid);
      // #725 house guide and links; #726 HOA paperwork.
      removed += dropGuide(pid);
      removed += dropHoa(pid);
      // #719 home warranty plan and claims, #722 mortgage, #718 flood zone.
      if homeWarrantyPlans.get(pid) != null { homeWarrantyPlans.remove(pid); removed += 1 };
      removed += dropWarrantyClaims(pid);
      if mortgageLoans.get(pid) != null { mortgageLoans.remove(pid); removed += 1 };
      if floodZones.get(pid) != null { floodZones.remove(pid); removed += 1 };
      // #714 property-tax years.
      switch propertyTaxYears.get(pid) {
        case ?ys { propertyTaxYears.remove(pid); removed += ys.size() }
        case null {}
      };
      // #712 move-in plan.
      if moveInPlans.get(pid) != null { moveInPlans.remove(pid); removed += 1 };
      if systemYears.get(pid) != null { systemYears.remove(pid); removed += 1 };
      // #724 successor, its link, and the claims on this home (with proofs).
      if successors.get(pid) != null { dropSuccessor(pid); removed += 1 };
      removed += dropSuccessionClaims(func(c : Types.SuccessionClaim) : Bool { c.propertyId == pid });

      // Pending transfer and its token index.
      switch pendingTransfers.get(pid) {
        case ?pt { tokenIndex.remove(pt.token); pendingTransfers.remove(pid); removed += 1 }
        case null {}
      };

      // Transfer history for this property.
      for k in Index.ids(transfersByProperty, pid).toArray().values() {
        switch Nat.fromText(k) { case ?n { transfers.remove(n); removed += 1 } case null {} }
      };
      transfersByProperty.remove(pid);

      // The property itself (also unfiles it from propertiesByOwner).
      Index.delete(properties, propertyIndexes, pid);
      removed += 1;

      // Address index: only touch it if it points at this property.
      let key = addressKey(p.address, p.city, p.state, p.zipCode);
      switch addressIdx.get(key) {
        case ?indexedId {
          if indexedId == pid {
            // Re-point at the best remaining claim on the same address
            // (verified wins, else newest, as registerProperty keeps).
            var best : ?Types.Property = null;
            for other in properties.values() {
              if addressKey(other.address, other.city, other.state, other.zipCode) == key {
                best := switch best {
                  case null { ?other }
                  case ?b {
                    if isVerified(b.verificationLevel) != isVerified(other.verificationLevel) {
                      if isVerified(other.verificationLevel) { ?other } else { ?b }
                    } else if other.createdAt > b.createdAt { ?other } else { ?b }
                  }
                }
              }
            };
            switch best {
              case ?b { addressIdx.add(key, b.id) }
              case null {
                // No claim left on this address: release it entirely so the
                // next registrant starts clean and nothing dangles.
                addressIdx.remove(key);
                addressClaimSince.remove(key)
              }
            }
          }
        }
        case null {
          // Unindexed address: drop the claim-run start only if no property
          // at this address remains.
          let anyLeft = properties.values().find(func(o : Types.Property) : Bool {
            addressKey(o.address, o.city, o.state, o.zipCode) == key
          });
          if anyLeft == null { addressClaimSince.remove(key) }
        }
      }
    };

    // #724: claims the caller opened on other owners' homes (open ones end
    // with their proof).
    removed += dropSuccessionClaims(func(c : Types.SuccessionClaim) : Bool { c.claimant == caller });

    // Remove the caller as a delegated manager on other owners' properties.
    let managedIds = managersMap.entries()
      .filter(func((_, ms) : (Text, [Types.PropertyManager])) : Bool {
        ms.find(func(m : Types.PropertyManager) : Bool { m.principal == caller }) != null
      })
      .map(func((k, _) : (Text, [Types.PropertyManager])) : Text { k })
      .toArray();
    for pid in managedIds.values() {
      switch managersMap.get(pid) {
        case ?ms {
          setManagers(pid, ms.filter(func(m : Types.PropertyManager) : Bool { m.principal != caller }));
          owe(pid, Time.now(), #JobAccess({ who = caller; allowed = false })); // SA-8, sent by the timer
          removed += 1
        }
        case null {}
      }
    };

    scheduleOwed<system>();

    // L-7 (2026-10-28 audit): homes the caller sold or bought keep their
    // ownership history, with the deleted account replaced by the anonymous
    // principal.
    let anon = Principal.anonymous();
    let named = transfers.entries()
      .filter(func((_, r) : (Nat, Types.TransferRecord)) : Bool { r.from == caller or r.to == caller })
      .toArray();
    for (k, r) in named.values() {
      transfers.add(k, {
        r with
        from = if r.from == caller { anon } else { r.from };
        to = if r.to == caller { anon } else { r.to }
      });
      removed += 1
    };

    updateCallLimits.remove(caller.toText());
    #ok(removed)
  }

}
