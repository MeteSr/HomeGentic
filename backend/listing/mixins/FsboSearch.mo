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
import Types "../Types";

mixin (
  requireActive : Principal -> Result.Result<(), Types.Error>,
  tooLong : (Text, Nat) -> Bool,
  listTooBig : [Text] -> Bool,
  readPropCanisterId : () -> Text,
  readJobCanisterId : () -> Text,
  readReportCanisterId : () -> Text,
  readMarketCanisterId : () -> Text,
  fsboScoreHidden : Map.Map<Text, ()>,
  fsboListings : Map.Map<Text, Types.PublicFsboListing>,
  addPricePoint : (Text, Nat) -> (),
  fsboDrafts : Map.Map<Text, Types.FsboDraft>,
  page : <T>(Iter.Iter<T>, Nat, Nat) -> [T],
  fsboPriceHistory : Map.Map<Text, [Types.FsboPricePoint]>,
  MAX_SHORT_TEXT : Nat,
  MAX_URL_TEXT : Nat,
  FSBO_LIVE_STEP : Nat,
  isAdmin : Principal -> Bool,
  clearFsboState : Text -> (),
  MAX_FEED_PAGE : Nat,
  MAX_ADDRESS_TEXT : Nat
) {
  // ─── Public FSBO search index (unrelated to Bid to List, unchanged) ────────

  public shared (msg) func activateFsboListing(listing : Types.PublicFsboListing) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if Text.size(listing.propertyId) == 0 { return #err(#InvalidInput("propertyId cannot be empty")) };
    if listing.listPriceCents == 0 { return #err(#InvalidInput("listPriceCents must be positive")) };
    switch listing.description {
      case ?d { if Text.size(d) > 5000 { return #err(#InvalidInput("description exceeds 5000 characters")) } }
      case null {}
    };
    // M6: bound every caller-supplied field of the public buyer-search record.
    if (tooLong(listing.propertyId, MAX_SHORT_TEXT) or tooLong(listing.address, MAX_ADDRESS_TEXT)
      or tooLong(listing.city, MAX_SHORT_TEXT) or tooLong(listing.state, MAX_SHORT_TEXT)
      or tooLong(listing.zipCode, 20) or tooLong(listing.propertyType, MAX_SHORT_TEXT)
      or tooLong(listing.verificationLevel, MAX_SHORT_TEXT)) {
      return #err(#InvalidInput("listing field too long"))
    };
    switch listing.photoUrl {
      case ?u { if tooLong(u, MAX_URL_TEXT) { return #err(#InvalidInput("photoUrl too long")) } }
      case null {}
    };
    if listTooBig(listing.systemHighlights) { return #err(#InvalidInput("too many or too long systemHighlights")) };

    var resolvedVerificationLevel : Text = "Unverified";
    var resolvedVerifiedJobCount : Nat = 0;
    var resolvedHasPublicReport : Bool = false;

    if Text.size(readPropCanisterId()) == 0 {
      return #err(#Unavailable("Ownership checks are unavailable right now. Please try again later."))
    };
    let propActor = Canisters.property(readPropCanisterId());
    switch (await* Canisters.ownerOf(readPropCanisterId(), listing.propertyId)) {
      case #err(e) { return #err(e) }
      case #ok(null) { return #err(#NotFound) }
      case #ok(?owner) { if owner != msg.caller { return #err(#NotAuthorized) } }
    };
    let level = try { await propActor.getVerificationLevel(listing.propertyId) } catch _ { return #err(#Unavailable(Canisters.unavailable("property"))) };
    switch level {
      case null {}
      case ?level { resolvedVerificationLevel := level }
    };

    if readJobCanisterId() != "" {
      let jobActor = actor (readJobCanisterId()) : actor {
        getCertificationData : query (Text) -> async { verifiedJobCount : Nat; verifiedKeySystems : [Text]; meetsStructural : Bool }
      };
      let certData = try { await jobActor.getCertificationData(listing.propertyId) } catch _ { return #err(#Unavailable(Canisters.unavailable("job"))) };
      resolvedVerifiedJobCount := certData.verifiedJobCount
    };

    if readReportCanisterId() != "" {
      let reportActor = actor (readReportCanisterId()) : actor { hasActivePublicShareLink : query (Text) -> async Bool };
      resolvedHasPublicReport := try { await reportActor.hasActivePublicShareLink(listing.propertyId) } catch _ { return #err(#Unavailable(Canisters.unavailable("report"))) }
    };

    var resolvedScore : ?Nat = null;
    if readMarketCanisterId() != "" and fsboScoreHidden.get(listing.propertyId) == null {
      let marketActor = actor (readMarketCanisterId()) : actor { computePropertyScore : (Text) -> async ?Nat };
      resolvedScore := try { await marketActor.computePropertyScore(listing.propertyId) } catch _ { return #err(#Unavailable(Canisters.unavailable("market"))) }
    };

    // The seller may have hidden the score while we waited on the market canister.
    if fsboScoreHidden.get(listing.propertyId) != null { resolvedScore := null };

    let stamped : Types.PublicFsboListing = {
      listing with homeowner = msg.caller;
      activatedAt = Time.now();
      verificationLevel = resolvedVerificationLevel;
      score = resolvedScore;
      verifiedJobCount = resolvedVerifiedJobCount;
      hasPublicReport = resolvedHasPublicReport
    };
    fsboListings.add(listing.propertyId, stamped);
    addPricePoint(listing.propertyId, listing.listPriceCents);
    let now = Time.now();
    fsboDrafts.add(listing.propertyId, {
      owner = msg.caller;
      listPriceCents = listing.listPriceCents;
      description = listing.description;
      step = FSBO_LIVE_STEP;
      startedAt = switch fsboDrafts.get(listing.propertyId) { case ?d { d.startedAt } case null { now } };
      updatedAt = now
    });
    #ok(())
  };

  public shared (msg) func deactivateFsboListing(propertyId : Text) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    switch fsboListings.get(propertyId) {
      case null { return #err(#NotFound) }
      case ?existing {
        if existing.homeowner != msg.caller and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
        fsboListings.remove(propertyId);
        clearFsboState(propertyId);
        #ok(())
      }
    }
  };

  /// M6: capped at MAX_FEED_PAGE entries; use listActiveFsboListingsPage for the rest.
  public query func listActiveFsboListings() : async [Types.PublicFsboListing] {
    page(fsboListings.values(), 0, MAX_FEED_PAGE)
  };

  public query func listActiveFsboListingsPage(from : Nat, limit : Nat) : async [Types.PublicFsboListing] {
    page(fsboListings.values(), from, limit)
  };

  /// One live listing, for its public page (/for-sale/:propertyId).
  public query func getFsboListing(propertyId : Text) : async ?Types.PublicFsboListing {
    fsboListings.get(propertyId)
  };

  /// Asking-price history of a live listing, oldest first. Public, like the price.
  public query func getFsboPriceHistory(propertyId : Text) : async [Types.FsboPricePoint] {
    if fsboListings.get(propertyId) == null { return [] };
    switch fsboPriceHistory.get(propertyId) { case null { [] } case ?h { h } }
  }

}
