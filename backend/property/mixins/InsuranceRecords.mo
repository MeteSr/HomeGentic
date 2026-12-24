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
import Types "../Types";

mixin (
  requireActive : Principal -> Result.Result<(), Types.Error>,
  properties : Map.Map<Text, Types.Property>,
  checkAuthorized : (Text, Principal, Bool) -> Bool,
  insurancePolicies : Map.Map<Text, Types.InsurancePolicy>,
  insuranceClaims : Map.Map<Text, Types.InsuranceClaim>,
  capsFor : Text -> async* Result.Result<Types.RecordCaps, Types.Error>,
  putClaim : Types.InsuranceClaim -> (),
  claimsByProperty : Index.Index,
  rooms : Map.Map<Text, Types.RoomRecord>,
  inventoryItems : Map.Map<Text, Types.InventoryItem>,
  inventoryByProperty : Index.Index,
  capReached : (Text, Types.RecordCaps) -> Types.Error,
  claimIndexes : [Index.Keyed<Types.InsuranceClaim>],
  isAdmin : Principal -> Bool,
  putItem : Types.InventoryItem -> (),
  inventoryIndexes : [Index.Keyed<Types.InventoryItem>],
  seesAccountNumbers : (Text, Principal) -> Bool
) {
  // ─── Insurance policy (#711) ──────────────────────────────────────────────

  /// Most a Coverage A limit or dollar deductible may be: $100,000,000.
  private transient let MAX_INSURANCE_CENTS : Nat = 10_000_000_000;

  private func validatePolicy(p : Types.InsurancePolicyInput) : ?Text {
    let carrier = p.carrier.trim(#char ' ');
    if carrier.size() == 0 { return ?"Enter the insurance company" };
    if p.carrier.size() > 100 { return ?"Insurance company name is over 100 characters" };
    if p.policyNumber.size() > 60 { return ?"Policy number is over 60 characters" };
    if not Insurance.isIsoDate(p.renewalDate) { return ?"Renewal date must be a real date written YYYY-MM-DD" };
    switch p.coverageACents {
      case ?c { if c > MAX_INSURANCE_CENTS { return ?"Coverage A is over $100,000,000" } }
      case null {}
    };
    switch p.hurricaneDeductible {
      case ?#PercentOfCoverageA(pct) { if pct < 1 or pct > 25 { return ?"Hurricane deductible percent must be 1 to 25" } }
      case ?#Amount(c) { if c > MAX_INSURANCE_CENTS { return ?"Hurricane deductible is over $100,000,000" } }
      case null {}
    };
    null
  };

  /// #711: save the home's insurance policy details, or clear them with null.
  /// Needs write access to the home (owner, co-owner or manager).
  public shared (msg) func setInsurancePolicy(propertyId : Text, policy : ?Types.InsurancePolicyInput) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    switch policy {
      case null { insurancePolicies.remove(propertyId) }
      case ?p {
        switch validatePolicy(p) { case ?why { return #err(#InvalidInput(why)) } case null {} };
        insurancePolicies.add(propertyId, {
          carrier = p.carrier.trim(#char ' ');
          policyNumber = p.policyNumber.trim(#char ' ');
          renewalDate = p.renewalDate;
          coverageACents = p.coverageACents;
          hurricaneDeductible = p.hurricaneDeductible;
          updatedAt = Time.now()
        })
      }
    };
    #ok(())
  };

  // ─── Per-home record caps by plan (M-3, security audit 2026-11-10) ───────

  // ─── Insurance claim kit (#711) ───────────────────────────────────────────

  /// The claim and its property, when `caller` may change it. NotFound comes
  /// before NotAuthorized, as elsewhere in this canister.
  private func writableClaim(claimId : Text, caller : Principal) : Result.Result<Types.InsuranceClaim, Types.Error> {
    switch insuranceClaims.get(claimId) {
      case null { #err(#NotFound) }
      case ?c {
        if not checkAuthorized(c.propertyId, caller, true) { #err(#NotAuthorized) } else { #ok(c) }
      }
    }
  };

  /// #711: start a record of an insurance claim on the home. Needs write
  /// access to the home. Records only what the household enters: nothing is
  /// filed with the insurer.
  public shared (msg) func createInsuranceClaim(propertyId : Text, input : Types.ClaimInput) : async Result.Result<Types.InsuranceClaim, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    let c = Insurance.clean(input);
    switch Insurance.validateClaim(c) { case ?why { return #err(#InvalidInput(why)) } case null {} };
    let caps = switch (await* capsFor(propertyId)) { case #err(e) { return #err(e) } case #ok(x) { x } };
    let id = Uuid.fromBlob(await Random.blob());
    // Re-check after the awaits: the home may have changed hands meanwhile.
    if not checkAuthorized(propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    if Index.ids(claimsByProperty, propertyId).size() >= caps.claims {
      return #err(capReached("This home already has " # caps.claims.toText() # " claim records", caps))
    };
    let now = Time.now();
    let claim : Types.InsuranceClaim = {
      id;
      propertyId;
      title = c.title;
      dateOfLoss = c.dateOfLoss;
      cause = c.cause;
      description = c.description;
      claimNumber = c.claimNumber;
      adjusterName = c.adjusterName;
      adjusterContact = c.adjusterContact;
      status = c.status;
      log = [];
      createdAt = now;
      updatedAt = now
    };
    putClaim(claim);
    #ok(claim)
  };

  /// #711: change a claim's details (not its log). Needs write access to the home.
  public shared (msg) func updateInsuranceClaim(claimId : Text, input : Types.ClaimInput) : async Result.Result<Types.InsuranceClaim, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let existing = switch writableClaim(claimId, msg.caller) { case #err(e) { return #err(e) } case #ok(c) { c } };
    let c = Insurance.clean(input);
    switch Insurance.validateClaim(c) { case ?why { return #err(#InvalidInput(why)) } case null {} };
    let updated : Types.InsuranceClaim = {
      existing with
      title = c.title;
      dateOfLoss = c.dateOfLoss;
      cause = c.cause;
      description = c.description;
      claimNumber = c.claimNumber;
      adjusterName = c.adjusterName;
      adjusterContact = c.adjusterContact;
      status = c.status;
      updatedAt = Time.now()
    };
    putClaim(updated);
    #ok(updated)
  };

  /// #711: add a dated line to a claim's log. Needs write access to the home.
  public shared (msg) func addInsuranceClaimLog(claimId : Text, date : Text, note : Text) : async Result.Result<Types.InsuranceClaim, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let first = switch writableClaim(claimId, msg.caller) { case #err(e) { return #err(e) } case #ok(c) { c } };
    let n = Insurance.trim(note);
    switch Insurance.validateLogEntry(date, n) { case ?why { return #err(#InvalidInput(why)) } case null {} };
    let caps = switch (await* capsFor(first.propertyId)) { case #err(e) { return #err(e) } case #ok(x) { x } };
    // Re-read after the await: the claim may have changed or the home changed hands.
    let existing = switch writableClaim(claimId, msg.caller) { case #err(e) { return #err(e) } case #ok(c) { c } };
    if existing.log.size() >= caps.claimLog {
      return #err(capReached("This claim's log is full (" # caps.claimLog.toText() # " entries)", caps))
    };
    let now = Time.now();
    let updated : Types.InsuranceClaim = {
      existing with
      log = existing.log.concat([{ date; note = n; addedAt = now }]);
      updatedAt = now
    };
    putClaim(updated);
    #ok(updated)
  };

  /// #711: delete a claim record and its log. Can't be undone. Needs write
  /// access to the home. Damage photos stay in the photo canister.
  public shared (msg) func deleteInsuranceClaim(claimId : Text) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    switch writableClaim(claimId, msg.caller) { case #err(e) { return #err(e) } case #ok(_) {} };
    Index.delete(insuranceClaims, claimIndexes, claimId);
    #ok(())
  };

  /// #711: the home's claim records, newest date of loss first. Anyone with a
  /// role on the home and admins.
  public query (msg) func getInsuranceClaims(propertyId : Text) : async Result.Result<[Types.InsuranceClaim], Types.Error> {
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, msg.caller, false) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let list = Index.records(claimsByProperty, propertyId, insuranceClaims).toArray();
    #ok(list.sort(func(a : Types.InsuranceClaim, b : Types.InsuranceClaim) : Order.Order {
      switch Text.compare(b.dateOfLoss, a.dateOfLoss) {
        case #equal { Int.compare(b.createdAt, a.createdAt) }
        case o { o }
      }
    }))
  };

  // ─── Contents inventory (#711) ────────────────────────────────────────────

  /// The problem with an item for `propertyId`, including its room, or null.
  private func itemProblem(propertyId : Text, i : Types.InventoryItemInput) : ?Text {
    switch Insurance.validateItem(i) { case ?why { return ?why } case null {} };
    switch i.roomId {
      case ?rid {
        switch rooms.get(rid) {
          case ?r { if r.propertyId != propertyId { return ?"That room is in another home" } }
          case null { return ?"That room doesn't exist" }
        }
      }
      case null {}
    };
    null
  };

  /// #711: add something in the home to its contents inventory. Needs write
  /// access to the home; at most 500 items per home.
  public shared (msg) func addInventoryItem(propertyId : Text, input : Types.InventoryItemInput) : async Result.Result<Types.InventoryItem, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    let i = Insurance.cleanItem(input);
    switch itemProblem(propertyId, i) { case ?why { return #err(#InvalidInput(why)) } case null {} };
    let caps = switch (await* capsFor(propertyId)) { case #err(e) { return #err(e) } case #ok(x) { x } };
    let id = Uuid.fromBlob(await Random.blob());
    // Re-check after the awaits: the home may have changed hands meanwhile.
    if not checkAuthorized(propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    if Index.ids(inventoryByProperty, propertyId).size() >= caps.inventory {
      return #err(capReached("This home's inventory is full (" # caps.inventory.toText() # " items)", caps))
    };
    let now = Time.now();
    let item : Types.InventoryItem = {
      id;
      propertyId;
      roomId = i.roomId;
      name = i.name;
      category = i.category;
      quantity = i.quantity;
      valueCents = i.valueCents;
      purchaseDate = i.purchaseDate;
      serialNumber = i.serialNumber;
      notes = i.notes;
      createdAt = now;
      updatedAt = now
    };
    putItem(item);
    #ok(item)
  };

  /// #711: change an inventory item, including moving it to another room of
  /// the same home (or none). Needs write access to the home.
  public shared (msg) func updateInventoryItem(itemId : Text, input : Types.InventoryItemInput) : async Result.Result<Types.InventoryItem, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let existing = switch inventoryItems.get(itemId) { case null { return #err(#NotFound) } case ?x { x } };
    if not checkAuthorized(existing.propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    let i = Insurance.cleanItem(input);
    switch itemProblem(existing.propertyId, i) { case ?why { return #err(#InvalidInput(why)) } case null {} };
    let updated : Types.InventoryItem = {
      existing with
      roomId = i.roomId;
      name = i.name;
      category = i.category;
      quantity = i.quantity;
      valueCents = i.valueCents;
      purchaseDate = i.purchaseDate;
      serialNumber = i.serialNumber;
      notes = i.notes;
      updatedAt = Time.now()
    };
    putItem(updated);
    #ok(updated)
  };

  /// #711: remove an item from the inventory. Can't be undone. Its photos and
  /// receipts stay in the photo canister.
  public shared (msg) func deleteInventoryItem(itemId : Text) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let existing = switch inventoryItems.get(itemId) { case null { return #err(#NotFound) } case ?x { x } };
    if not checkAuthorized(existing.propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    Index.delete(inventoryItems, inventoryIndexes, itemId);
    #ok(())
  };

  /// #711: the home's contents inventory. Anyone with a role on the home and admins.
  public query (msg) func getInventory(propertyId : Text) : async Result.Result<[Types.InventoryItem], Types.Error> {
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, msg.caller, false) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let items = Index.records(inventoryByProperty, propertyId, inventoryItems);
    if seesAccountNumbers(propertyId, msg.caller) { #ok(items.toArray()) }
    else { #ok(items.map(func(i : Types.InventoryItem) : Types.InventoryItem = { i with serialNumber = "" }).toArray()) }
  };

  /// #711: the home's insurance policy, or null when none is on record. Anyone
  /// with a role on the home (owner, co-owner, manager, viewer) and admins.
  public query (msg) func getInsurancePolicy(propertyId : Text) : async Result.Result<?Types.InsurancePolicy, Types.Error> {
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, msg.caller, false) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let p = insurancePolicies.get(propertyId);
    if seesAccountNumbers(propertyId, msg.caller) { #ok(p) }
    else { #ok(p.map(func(x : Types.InsurancePolicy) : Types.InsurancePolicy = { x with policyNumber = "" })) }
  }

}
