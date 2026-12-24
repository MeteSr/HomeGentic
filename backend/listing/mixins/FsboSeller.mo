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
import Types "../Types";

mixin (
  requireActive : Principal -> Result.Result<(), Types.Error>,
  tooLong : (Text, Nat) -> Bool,
  isAdmin : Principal -> Bool,
  fsboListings : Map.Map<Text, Types.PublicFsboListing>,
  fsboDrafts : Map.Map<Text, Types.FsboDraft>,
  isFsboSeller : (Text, Principal) -> Bool,
  clearFsboState : Text -> (),
  fsboScoreHidden : Map.Map<Text, ()>,
  readPropCanisterId : () -> Text,
  fsboSeller : Text -> ?Principal,
  listingPhotoOwners : Map.Map<Text, Principal>,
  listingPanoramaOwners : Map.Map<Text, Principal>,
  DAY_NS : Int,
  requestsByProperty : Index.Index,
  MAX_SHORT_TEXT : Nat,
  isPropertyOwner : (Text, Principal) -> async* Result.Result<(), Types.Error>,
  addPricePoint : (Text, Nat) -> (),
  readMarketCanisterId : () -> Text,
  listingPhotos : Map.Map<Text, [Text]>,
  listingPanoramas : Map.Map<Text, [Types.PanoramaEntry]>,
  requests : Map.Map<Text, Types.ListingBidRequest>,
  readAgentCanisterId : () -> Text,
  closesRecorded : Map.Map<Text, ()>,
  awardedAt : Map.Map<Text, Int>,
  proposalsFor : Text -> [Types.ListingProposal]
) {
  // ─── FSBO seller state ──────────────────────────────────────────────────────

  /// Start or continue FSBO setup: the asking price, optional description and
  /// the step the seller is on (1–3; going live is activateFsboListing).
  /// Property owner only.
  public shared (msg) func saveFsboDraft(propertyId : Text, listPriceCents : Nat, description : ?Text, step : Nat) : async Result.Result<Types.FsboDraft, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if Text.size(propertyId) == 0 or tooLong(propertyId, MAX_SHORT_TEXT) { return #err(#InvalidInput("invalid propertyId")) };
    if listPriceCents == 0 { return #err(#InvalidInput("listPriceCents must be positive")) };
    if step < 1 or step > 3 { return #err(#InvalidInput("step must be 1, 2 or 3")) };
    switch description {
      case ?d { if Text.size(d) > 5000 { return #err(#InvalidInput("description exceeds 5000 characters")) } }
      case null {}
    };
    if not isAdmin(msg.caller) { switch (await* isPropertyOwner(propertyId, msg.caller)) { case #err(e) { return #err(e) } case #ok(_) {} } };
    if fsboListings.get(propertyId) != null { return #err(#InvalidInput("This listing is already live; change the price with updateFsboPrice")) };
    let now = Time.now();
    let draft : Types.FsboDraft = {
      owner = msg.caller;
      listPriceCents;
      description;
      step;
      startedAt = switch fsboDrafts.get(propertyId) { case ?d { d.startedAt } case null { now } };
      updatedAt = now
    };
    fsboDrafts.add(propertyId, draft);
    #ok(draft)
  };

  /// The seller's FSBO state for a property (null when they haven't started). Seller only.
  public query (msg) func getFsboDraft(propertyId : Text) : async ?Types.FsboDraft {
    if not isFsboSeller(propertyId, msg.caller) and not isAdmin(msg.caller) { return null };
    fsboDrafts.get(propertyId)
  };

  /// Stop FSBO setup before going live (a live listing comes down with deactivateFsboListing).
  public shared (msg) func discardFsboDraft(propertyId : Text) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if not isFsboSeller(propertyId, msg.caller) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    if fsboListings.get(propertyId) != null { return #err(#InvalidInput("This listing is live; take it down instead")) };
    clearFsboState(propertyId);
    #ok(())
  };

  /// Change a live listing's asking price; the change goes into its price history.
  public shared (msg) func updateFsboPrice(propertyId : Text, listPriceCents : Nat) : async Result.Result<Types.PublicFsboListing, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if listPriceCents == 0 { return #err(#InvalidInput("listPriceCents must be positive")) };
    switch fsboListings.get(propertyId) {
      case null { #err(#NotFound) }
      case ?l {
        if l.homeowner != msg.caller and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
        let updated = { l with listPriceCents };
        fsboListings.add(propertyId, updated);
        addPricePoint(propertyId, listPriceCents);
        switch fsboDrafts.get(propertyId) {
          case ?d { fsboDrafts.add(propertyId, { d with listPriceCents; updatedAt = Time.now() }) }
          case null {}
        };
        #ok(updated)
      }
    }
  };

  /// Show or hide the HomeGentic score on the seller's live listing. Showing it
  /// again asks the market canister for the current score.
  public shared (msg) func setFsboScoreVisible(propertyId : Text, visible : Bool) : async Result.Result<Types.PublicFsboListing, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let l = switch fsboListings.get(propertyId) { case null { return #err(#NotFound) } case ?l { l } };
    if l.homeowner != msg.caller and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    if not visible {
      fsboScoreHidden.add(propertyId, ());
      let updated = { l with score = null };
      fsboListings.add(propertyId, updated);
      return #ok(updated)
    };
    fsboScoreHidden.remove(propertyId);
    var score : ?Nat = null;
    if readMarketCanisterId() != "" {
      let marketActor = actor (readMarketCanisterId()) : actor { computePropertyScore : (Text) -> async ?Nat };
      score := try { await marketActor.computePropertyScore(propertyId) } catch _ { return #err(#Unavailable(Canisters.unavailable("market"))) }
    };
    // The listing may have changed during the await, and a "hide" sent in the
    // same round may have landed meanwhile: it wins, so the score stays hidden.
    switch fsboListings.get(propertyId) {
      case null { #err(#NotFound) }
      case ?cur {
        if fsboScoreHidden.get(propertyId) != null { return #ok(cur) };
        let updated = { cur with score };
        fsboListings.add(propertyId, updated);
        #ok(updated)
      }
    }
  };

  /// Whether the seller hid the score (true) on this listing. Seller only.
  public query (msg) func isFsboScoreHidden(propertyId : Text) : async Bool {
    if not isFsboSeller(propertyId, msg.caller) { return false };
    fsboScoreHidden.get(propertyId) != null
  };

  /// Property canister only: the home changed hands. M-6, 2026-10-28 audit:
  /// the seller's live listing, draft, showings (buyers' contact details) and
  /// offers come down, and the listing photo lists are freed for the new owner.
  /// `to` is the new owner: a call made late (SA-7, security audit 2026-12-23)
  /// leaves what they have already put up themselves.
  public shared (msg) func propertyTransferred(propertyId : Text, to : ?Principal) : async Result.Result<(), Types.Error> {
    if Text.size(readPropCanisterId()) == 0 or msg.caller.toText() != readPropCanisterId() { return #err(#NotAuthorized) };
    let isTheirs = func(owner : ?Principal) : Bool { to != null and owner == to };
    if not isTheirs(fsboSeller(propertyId)) {
      fsboListings.remove(propertyId);
      clearFsboState(propertyId)
    };
    if not isTheirs(listingPhotoOwners.get(propertyId)) {
      listingPhotos.remove(propertyId);
      listingPhotoOwners.remove(propertyId)
    };
    if not isTheirs(listingPanoramaOwners.get(propertyId)) {
      listingPanoramas.remove(propertyId);
      listingPanoramaOwners.remove(propertyId)
    };
    await* recordSaleCloses(propertyId);
    #ok(())
  };

  private transient let YEAR_NS : Int = 365 * DAY_NS;

  /// The home changed hands: count the sale on the record of the agent who
  /// won its Bid to List auction (agent.recordListingClose), with days on
  /// market from the award to now. Only awards from the last year count, and
  /// each award once. Best effort: a failed call leaves it uncounted so a
  /// later transfer can't double count it, and is logged.
  private func recordSaleCloses(propertyId : Text) : async* () {
    if Text.size(readAgentCanisterId()) == 0 { return };
    let now = Time.now();
    let agentActor = actor (readAgentCanisterId()) : actor {
      recordListingClose : (Principal, Nat) -> async { #ok; #err : Any }
    };
    let awarded = Index.records(requestsByProperty, propertyId, requests).filter(
      func(r : Types.ListingBidRequest) : Bool { r.status == #Awarded and r.feePaid and closesRecorded.get(r.id) == null }
    ).toArray();
    for r in awarded.values() {
      let since = switch awardedAt.get(r.id) { case ?t { t } case null { r.targetListDate } };
      let winner = proposalsFor(r.id).find(func(p : Types.ListingProposal) : Bool { p.status == #Accepted });
      switch winner {
        case ?w {
          if since <= now and now - since <= YEAR_NS {
            // Marked before the await, so a second transfer in the same
            // round can't count it again.
            closesRecorded.add(r.id, ());
            let days = Int.abs(now - since) / Int.abs(DAY_NS);
            try {
              switch (await agentActor.recordListingClose(w.agentId, days)) {
                case #ok {}
                case #err(_) { Debug.print("[listing] recordListingClose refused for " # r.id) }
              }
            } catch _ { Debug.print("[listing] recordListingClose failed for " # r.id) }
          }
        }
        case null {}
      }
    }
  }

}
