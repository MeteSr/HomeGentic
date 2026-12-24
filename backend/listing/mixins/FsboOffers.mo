import Array "mo:core/Array";
import Map "mo:core/Map";
import Int "mo:core/Int";
import Debug "mo:core/Debug";
import Iter "mo:core/Iter";
import List "mo:core/List";
import Nat "mo:core/Nat";
import Option "mo:core/Option";
import Principal "mo:core/Principal";
import Result "mo:core/Result";
import Text "mo:core/Text";
import Time "mo:core/Time";
import Random "mo:core/Random";
import Index "../../shared/Index";
import Notify "../../shared/Notify";
import Uuid "../../shared/Uuid";
import RateLimit "../../shared/RateLimit";
import Admin "../../shared/Admin";
import Canisters "../../shared/Canisters";
import Inspect "../../shared/Inspect";
import BidRequestsMixin "../mixins/BidRequests";
import PhotoReviewMixin "../mixins/PhotoReview";
import ProposalsMixin "../mixins/Proposals";
import AwardMixin "../mixins/Award";
import ThreadsMixin "../mixins/Threads";
import FsboMediaMixin "../mixins/FsboMedia";
import FsboSearchMixin "../mixins/FsboSearch";
import FsboSellerMixin "../mixins/FsboSeller";
import FsboShowingsMixin "../mixins/FsboShowings";
import Types "../Types";

mixin (
  tooLong : (Text, Nat) -> Bool,
  listTooBig : [Text] -> Bool,
  fsboOffers : Map.Map<Text, [Types.FsboOffer]>,
  isFsboSeller : (Text, Principal) -> Bool,
  requireActive : Principal -> Result.Result<(), Types.Error>,
  MAX_COUNTERS_PER_OFFER : Nat,
  MAX_SHORT_TEXT : Nat,
  MAX_OFFERS_PER_PROPERTY : Nat,
  isAdmin : Principal -> Bool,
  MAX_LONG_TEXT : Nat
) {
  // ─── FSBO offers (logged by the seller) ─────────────────────────────────────

  private func validOfferInput(o : Types.FsboOfferInput) : ?Text {
    if Text.size(o.buyerName) == 0 or tooLong(o.buyerName, MAX_SHORT_TEXT) { return ?"Enter the buyer's name" };
    if o.offerAmountCents == 0 { return ?"Enter the offer amount" };
    if listTooBig(o.contingencies) { return ?"Too many contingencies" };
    null
  };

  public shared (msg) func logFsboOffer(propertyId : Text, input : Types.FsboOfferInput) : async Result.Result<Types.FsboOffer, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if not isFsboSeller(propertyId, msg.caller) { return #err(#NotAuthorized) };
    switch validOfferInput(input) { case ?m { return #err(#InvalidInput(m)) } case null {} };
    let id = Uuid.fromBlob(await Random.blob());
    if not isFsboSeller(propertyId, msg.caller) { return #err(#NotAuthorized) };
    let xs = switch fsboOffers.get(propertyId) { case null { [] } case ?xs { xs } };
    if xs.size() >= MAX_OFFERS_PER_PROPERTY { return #err(#InvalidInput("Offer limit reached for this listing")) };
    let offer : Types.FsboOffer = {
      id;
      propertyId;
      buyerName = input.buyerName;
      offerAmountCents = input.offerAmountCents;
      earnestMoneyCents = input.earnestMoneyCents;
      contingencies = input.contingencies;
      closeDate = input.closeDate;
      hasEscalationClause = input.hasEscalationClause;
      status = #Active;
      loggedAt = Time.now();
      counters = []
    };
    fsboOffers.add(propertyId, xs.concat([offer]));
    #ok(offer)
  };

  public query (msg) func getFsboOffers(propertyId : Text) : async Result.Result<[Types.FsboOffer], Types.Error> {
    if not isFsboSeller(propertyId, msg.caller) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    #ok(switch fsboOffers.get(propertyId) { case null { [] } case ?xs { xs } })
  };

  private func updateOffer(caller : Principal, propertyId : Text, offerId : Text, f : Types.FsboOffer -> Result.Result<Types.FsboOffer, Types.Error>) : Result.Result<Types.FsboOffer, Types.Error> {
    if not isFsboSeller(propertyId, caller) { return #err(#NotAuthorized) };
    let xs = switch fsboOffers.get(propertyId) { case null { return #err(#NotFound) } case ?xs { xs } };
    let current = switch xs.find(func(o : Types.FsboOffer) : Bool { o.id == offerId }) { case null { return #err(#NotFound) } case ?o { o } };
    if current.status == #Accepted or current.status == #Rejected { return #err(#InvalidInput("This offer is closed")) };
    switch f(current) {
      case #err(e) { #err(e) }
      case #ok(u) {
        fsboOffers.add(propertyId, xs.map(func(o : Types.FsboOffer) : Types.FsboOffer { if o.id == offerId { u } else { o } }));
        #ok(u)
      }
    }
  };

  /// Record a counter-offer in the thread (from the seller or the buyer).
  public shared (msg) func counterFsboOffer(propertyId : Text, offerId : Text, amountCents : Nat, notes : Text, fromSeller : Bool) : async Result.Result<Types.FsboOffer, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if amountCents == 0 { return #err(#InvalidInput("Enter the counter amount")) };
    if tooLong(notes, MAX_LONG_TEXT) { return #err(#InvalidInput("notes too long")) };
    let id = Uuid.fromBlob(await Random.blob());
    updateOffer(msg.caller, propertyId, offerId, func(o) {
      if o.counters.size() >= MAX_COUNTERS_PER_OFFER { return #err(#InvalidInput("Counter limit reached for this offer")) };
      #ok({ o with status = #Countered; counters = o.counters.concat([{ id; amountCents; notes; fromSeller; createdAt = Time.now() }]) })
    })
  };

  /// Accept one offer: the home is under contract and every other open offer is rejected.
  public shared (msg) func acceptFsboOffer(propertyId : Text, offerId : Text) : async Result.Result<Types.FsboOffer, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    switch updateOffer(msg.caller, propertyId, offerId, func(o) { #ok({ o with status = #Accepted }) }) {
      case #err(e) { #err(e) }
      case #ok(accepted) {
        let xs = switch fsboOffers.get(propertyId) { case null { [] } case ?xs { xs } };
        fsboOffers.add(propertyId, xs.map(func(o : Types.FsboOffer) : Types.FsboOffer {
          if o.id != offerId and (o.status == #Active or o.status == #Countered) { { o with status = #Rejected } } else { o }
        }));
        #ok(accepted)
      }
    }
  };

  public shared (msg) func rejectFsboOffer(propertyId : Text, offerId : Text) : async Result.Result<Types.FsboOffer, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    updateOffer(msg.caller, propertyId, offerId, func(o) { #ok({ o with status = #Rejected }) })
  }

}
