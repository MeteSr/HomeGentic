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
import Types "../Types";

mixin (
  properties : Map.Map<Text, Types.Property>,
  successorTokenIdx : Map.Map<Text, Text>,
  hasFullControl : (Text, Principal) -> Bool,
  openClaimByProperty : Map.Map<Text, Text>,
  successionClaims : Map.Map<Text, Succession.Claim>,
  isAdmin : Principal -> Bool,
  successionProofs : Map.Map<Text, Succession.Proof>,
  readNotifierEntries : () -> [Principal],
  notifyLog : Map.Map<Nat, Notify.Event>,
  requireActive : Principal -> Result.Result<(), Types.Error>,
  dropSuccessor : Text -> (),
  blobToHex : Blob -> Text,
  successors : Map.Map<Text, Succession.Successor>,
  readSuccessionClaimCounter : () -> Nat,
  writeSuccessionClaimCounter : Nat -> (),
  closeClaim : (Types.SuccessionClaim, Types.SuccessionClaimStatus) -> Types.SuccessionClaim,
  addressOf : Text -> Text,
  moveRecord : (Types.Property, Principal, Text, Int, Bool) -> Types.Property,
  household : (Text, Principal) -> [Principal],
  readNotifyLatestSeq : () -> Nat,
  redactProperty : Types.Property -> Types.Property,
  notify : (Text, Principal, Text, Text) -> (),
  auditLog : (Text, ?Principal, Text) -> async (),
  settleOwed : <system>?Text -> async* ()
) {
  // ─── Successor / legacy contact (#724) ───────────────────────────────────
  //
  //  1. The owner names a successor (setSuccessor) and gets a successor link
  //     (/successor/<token>) to give them or keep with their estate papers.
  //     HomeGentic doesn't email the successor.
  //  2. The successor opens a claim from the link with a proof document
  //     (openSuccessionClaim). The owner and co-owners are told at once.
  //  3. A HomeGentic admin reads the document and approves or rejects it
  //     (reviewSuccessionClaim).
  //  4. Once approved AND 30 days after it was opened, the successor finishes
  //     it (completeSuccessionClaim) and the record moves like claimTransfer.
  //     The owner or a co-owner can cancel at any point before that.
  //  HomeGentic passes on the record only; it doesn't transfer the property.

  /// #724: name (or rename) the home's successor. Owner only. Every call
  /// issues a new successor link; the old one stops working. Refused while a
  /// claim is open.
  public shared (msg) func setSuccessor(propertyId : Text, input : Types.SuccessorInput) : async Result.Result<Types.Successor, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    // Randomness first, so the checks and writes below run as one step.
    let rand = await Random.blob();
    let prop = switch properties.get(propertyId) { case null { return #err(#NotFound) } case ?p { p } };
    if prop.owner != msg.caller { return #err(#NotAuthorized) };
    if openClaimByProperty.get(propertyId) != null {
      return #err(#InvalidInput("A successor claim is open on this home; cancel it before changing your successor"))
    };
    let s = Succession.cleanSuccessor(input);
    switch Succession.validateSuccessor(s) { case ?why { return #err(#InvalidInput(why)) } case null {} };
    dropSuccessor(propertyId);
    let rec : Types.Successor = { s with token = blobToHex(rand); namedAt = Time.now() };
    successors.add(propertyId, rec);
    successorTokenIdx.add(rec.token, propertyId);
    #ok(rec)
  };

  /// #724: the home's successor and link, or null. Owner only.
  public query (msg) func getSuccessor(propertyId : Text) : async Result.Result<?Types.Successor, Types.Error> {
    let prop = switch properties.get(propertyId) { case null { return #err(#NotFound) } case ?p { p } };
    if prop.owner != msg.caller { return #err(#NotAuthorized) };
    #ok(successors.get(propertyId))
  };

  /// #724: remove the successor; the link stops working. Owner only.
  /// Refused while a claim is open.
  public shared (msg) func removeSuccessor(propertyId : Text) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let prop = switch properties.get(propertyId) { case null { return #err(#NotFound) } case ?p { p } };
    if prop.owner != msg.caller { return #err(#NotAuthorized) };
    if openClaimByProperty.get(propertyId) != null {
      return #err(#InvalidInput("A successor claim is open on this home; cancel it first"))
    };
    dropSuccessor(propertyId);
    #ok(())
  };

  /// #724: what a successor link shows, or null for an unknown link. The
  /// token is the credential.
  public query func getSuccessionInvite(token : Text) : async ?Types.SuccessionInvite {
    let pid = switch successorTokenIdx.get(token) { case null { return null } case ?p { p } };
    switch (successors.get(pid), properties.get(pid)) {
      case (?s, ?p) {
        if s.token != token or not p.isActive { return null };
        ?{ property = redactProperty(p); successorName = s.name; waitDays = Succession.WAIT_DAYS }
      }
      case _ { null }
    }
  };

  /// #724: the successor opens a claim from their link, with a proof
  /// document (PDF, JPEG or PNG, at most 1.8 MB). One open claim per home;
  /// the owner can't claim their own home. The owner and co-owners are
  /// told at once and can cancel until the record moves.
  public shared (msg) func openSuccessionClaim(token : Text, input : Types.SuccessionClaimInput, proof : Blob) : async Result.Result<Types.SuccessionClaim, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let pid = switch successorTokenIdx.get(token) { case null { return #err(#NotFound) } case ?p { p } };
    let prop = switch properties.get(pid) { case null { return #err(#NotFound) } case ?p { p } };
    if not prop.isActive { return #err(#NotFound) };
    if prop.owner == msg.caller { return #err(#InvalidInput("You own this home; only your successor can open a claim")) };
    if openClaimByProperty.get(pid) != null {
      return #err(#InvalidInput("A claim is already open on this home"))
    };
    let c = Succession.cleanClaim(input);
    switch Succession.validateClaim(c, proof) { case ?why { return #err(#InvalidInput(why)) } case null {} };
    let onHome = successionClaims.values().filter(func(x : Types.SuccessionClaim) : Bool { x.propertyId == pid }).size();
    if onHome >= Succession.MAX_CLAIMS_PER_PROPERTY {
      return #err(#InvalidInput("This home has had too many claims; contact HomeGentic support"))
    };

    writeSuccessionClaimCounter(readSuccessionClaimCounter() + 1);
    let id = "sc-" # readSuccessionClaimCounter().toText();
    let claim = Succession.open(id, pid, msg.caller, c, proof.size(), Time.now());
    successionClaims.add(id, claim);
    successionProofs.add(id, { fileName = c.fileName; mimeType = c.mimeType; data = proof });
    openClaimByProperty.add(pid, id);
    for p in household(pid, prop.owner).values() { notify("succession_claim_opened", p, id, prop.address) };
    #ok(claim)
  };

  /// #724: the home's open claim, or null. Owner and co-owners only.
  public query (msg) func getOpenSuccessionClaim(propertyId : Text) : async Result.Result<?Types.SuccessionClaim, Types.Error> {
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not hasFullControl(propertyId, msg.caller) { return #err(#NotAuthorized) };
    #ok(switch openClaimByProperty.get(propertyId) { case ?id { successionClaims.get(id) } case null { null } })
  };

  /// #724: the claims the caller opened, newest first.
  public query (msg) func getMySuccessionClaims() : async [Types.SuccessionClaim] {
    successionClaims.values()
      .filter(func(c : Types.SuccessionClaim) : Bool { c.claimant == msg.caller })
      .toArray()
      .sort(func(a : Types.SuccessionClaim, b : Types.SuccessionClaim) : Order.Order { Int.compare(b.openedAt, a.openedAt) })
  };

  /// #724: cancel an open claim. The home's owner or a co-owner, the
  /// claimant (withdrawing it) or an admin. The proof is deleted.
  public shared (msg) func cancelSuccessionClaim(claimId : Text) : async Result.Result<Types.SuccessionClaim, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let c = switch successionClaims.get(claimId) { case null { return #err(#NotFound) } case ?x { x } };
    if c.claimant != msg.caller and not hasFullControl(c.propertyId, msg.caller) and not isAdmin(msg.caller) {
      return #err(#NotAuthorized)
    };
    if not Succession.isOpen(c) { return #err(#InvalidInput("This claim is no longer open")) };
    let closed = closeClaim(c, #Cancelled({ at = Time.now(); by = msg.caller }));
    if msg.caller != c.claimant { notify("succession_claim_cancelled", c.claimant, c.id, addressOf(c.propertyId)) };
    #ok(closed)
  };

  /// #724: claims waiting for review, oldest first, with the home and the
  /// successor the owner named. Admins only.
  public query (msg) func listSuccessionClaimsForReview() : async Result.Result<[Types.SuccessionReview], Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let out = List.empty<Types.SuccessionReview>();
    for c in successionClaims.values() {
      if c.status == #AwaitingReview {
        switch properties.get(c.propertyId) {
          case ?p { out.add({ claim = c; property = p; successor = successors.get(c.propertyId) }) }
          case null {}
        }
      }
    };
    #ok(out.toArray().sort(func(a : Types.SuccessionReview, b : Types.SuccessionReview) : Order.Order { Int.compare(a.claim.openedAt, b.claim.openedAt) }))
  };

  /// #724: the proof document of an open claim. Admins only.
  public query (msg) func getSuccessionProof(claimId : Text) : async Result.Result<Types.SuccessionProof, Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    switch successionProofs.get(claimId) { case null { #err(#NotFound) } case ?p { #ok(p) } }
  };

  /// #724: an admin approves or rejects a claim waiting for review. A
  /// rejection needs a reason the claimant will read; its proof is deleted.
  /// Approval doesn't move the record: the claimant finishes it after the wait.
  public shared (msg) func reviewSuccessionClaim(claimId : Text, approve : Bool, reason : Text) : async Result.Result<Types.SuccessionClaim, Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let c = switch successionClaims.get(claimId) { case null { return #err(#NotFound) } case ?x { x } };
    if c.status != #AwaitingReview { return #err(#InvalidInput("This claim isn't waiting for review")) };
    let why = Succession.trim(reason);
    if not approve and why.size() == 0 { return #err(#InvalidInput("Give the claimant a reason")) };
    if why.size() > 500 { return #err(#InvalidInput("Reason is over 500 characters")) };
    let now = Time.now();
    let address = addressOf(c.propertyId);
    let out = if approve {
      let approved = { c with status = #Approved({ at = now }) };
      successionClaims.add(c.id, approved);
      let owner = switch properties.get(c.propertyId) { case ?p { p.owner } case null { c.claimant } };
      for p in household(c.propertyId, owner).values() { notify("succession_claim_approved", p, c.id, address) };
      notify("succession_claim_approved", c.claimant, c.id, address);
      approved
    } else {
      let rejected = closeClaim(c, #Rejected({ at = now; reason = why }));
      notify("succession_claim_rejected", c.claimant, c.id, address);
      rejected
    };
    try { await auditLog(if approve { "SuccessionClaimApproved" } else { "SuccessionClaimRejected" }, ?c.claimant, "claimId=" # c.id # " propertyId=" # c.propertyId # " caller=" # msg.caller.toText()) } catch _ { Debug.print("[property] fire-and-forget call failed") };
    #ok(out)
  };

  /// #724: the claimant finishes an approved claim once the 30-day wait is
  /// over, and the record moves to them like a transfer (the previous
  /// household loses access; the history records "succession:<claimId>"). Unlike
  /// a sale, the heir keeps the household's own records and personal papers.
  public shared (msg) func completeSuccessionClaim(claimId : Text) : async Result.Result<Types.Property, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let c = switch successionClaims.get(claimId) { case null { return #err(#NotFound) } case ?x { x } };
    if c.claimant != msg.caller { return #err(#NotAuthorized) };
    let now = Time.now();
    switch Succession.blockToComplete(c, now) { case ?why { return #err(#InvalidInput(why)) } case null {} };
    let prop = switch properties.get(c.propertyId) { case null { return #err(#NotFound) } case ?p { p } };
    // Take the claim out of the open slot first so moveRecord doesn't cancel it.
    ignore closeClaim(c, #Completed({ at = now }));
    let updated = moveRecord(prop, msg.caller, "succession:" # c.id, now, false);
    await* settleOwed<system>(?c.propertyId);
    #ok(updated)
  };

  /// #724: for a waiting-period reminder: the claim, the address and who is
  /// in the household now. Notifiers and admins only.
  public query (msg) func getSuccessionNotice(claimId : Text) : async Result.Result<?Types.SuccessionNotice, Types.Error> {
    if not Admin.contains(readNotifierEntries(), msg.caller) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    switch successionClaims.get(claimId) {
      case null { #ok(null) }
      case ?c {
        switch properties.get(c.propertyId) {
          case null { #ok(null) }
          case ?p { #ok(?{ claim = c; address = p.address; household = household(p.id, p.owner) }) }
        }
      }
    }
  };

  /// Outbox events with seq > afterSeq, oldest first (at most 200 per call).
  /// Notifiers and admins only.
  public query (msg) func getNotificationEvents(afterSeq : Nat, limit : Nat) : async Result.Result<Notify.Page, Types.Error> {
    if not Admin.contains(readNotifierEntries(), msg.caller) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    #ok(Notify.page(notifyLog, readNotifyLatestSeq(), afterSeq, limit))
  }

}
