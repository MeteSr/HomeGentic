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
import Types "../Types";

mixin (
  requireActive : Principal -> Result.Result<(), Types.Error>,
  tooLong : (Text, Nat) -> Bool,
  isAdmin : Principal -> Bool,
  isListingPhotoOf : (Text, Text) -> async Bool,
  photoPropertyOf : Text -> ?Text,
  listingPhotoOwners : Map.Map<Text, Principal>,
  listingPhotos : Map.Map<Text, [Text]>,
  MAX_LISTING_PHOTOS : Nat,
  listingPhotoProperty : Map.Map<Text, Text>,
  listingPanoramaOwners : Map.Map<Text, Principal>,
  listingPanoramas : Map.Map<Text, [Types.PanoramaEntry]>,
  MAX_LISTING_PANORAMAS : Nat,
  MAX_SHORT_TEXT : Nat,
  canManageProperty : (Text, Principal) -> async* Result.Result<(), Types.Error>
) {
  // ─── Listing Photos (FSBO feature — unrelated to Bid to List, unchanged) ────

  public shared (msg) func addListingPhoto(propertyId : Text, photoId : Text) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if Text.size(propertyId) == 0 { return #err(#InvalidInput("propertyId cannot be empty")) };
    if Text.size(photoId) == 0 { return #err(#InvalidInput("photoId cannot be empty")) };
    if tooLong(propertyId, MAX_SHORT_TEXT) or tooLong(photoId, MAX_SHORT_TEXT) { return #err(#InvalidInput("id too long")) };

    // M7: authorise against the property canister (owner or write-capable
    // manager) instead of a first-come owner lock. State is read after the await.
    if not isAdmin(msg.caller) { switch (await* canManageProperty(propertyId, msg.caller)) { case #err(e) { return #err(e) } case #ok(_) {} } };
    if not (await isListingPhotoOf(propertyId, photoId)) { return #err(#InvalidInput("Not a listing photo of this property")) };
    // A photo belongs to one listing, so another property can't claim it and
    // clear its review gate.
    switch photoPropertyOf(photoId) {
      case ?pid { if pid != propertyId { return #err(#InvalidInput("Photo belongs to another listing")) } }
      case null {}
    };
    if Option.isNull(listingPhotoOwners.get(propertyId)) {
      listingPhotoOwners.add(propertyId, msg.caller)
    };

    let existing : [Text] = switch listingPhotos.get(propertyId) { case null { [] } case ?ids { ids } };
    if existing.size() >= MAX_LISTING_PHOTOS {
      return #err(#InvalidInput("Listing photo limit (" # MAX_LISTING_PHOTOS.toText() # ") reached"))
    };
    if Option.isSome(existing.find(func(id) { id == photoId })) {
      return #err(#InvalidInput("Photo already added to this listing"))
    };

    listingPhotos.add(propertyId, existing.concat([photoId]));
    listingPhotoProperty.add(photoId, propertyId);
    #ok(())
  };

  public query func getListingPhotos(propertyId : Text) : async [Text] {
    switch listingPhotos.get(propertyId) { case null { [] } case ?ids { ids } }
  };

  public shared (msg) func removeListingPhoto(propertyId : Text, photoId : Text) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if not isAdmin(msg.caller) { switch (await* canManageProperty(propertyId, msg.caller)) { case #err(e) { return #err(e) } case #ok(_) {} } };
    let existing : [Text] = switch listingPhotos.get(propertyId) { case null { return #err(#NotFound) } case ?ids { ids } };
    listingPhotos.add(propertyId, existing.filter(func(id) { id != photoId }));
    #ok(())
  };

  public shared (msg) func reorderListingPhotos(propertyId : Text, photoIds : [Text]) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if not isAdmin(msg.caller) { switch (await* canManageProperty(propertyId, msg.caller)) { case #err(e) { return #err(e) } case #ok(_) {} } };
    let existing : [Text] = switch listingPhotos.get(propertyId) { case null { return #err(#NotFound) } case ?ids { ids } };
    if photoIds.size() != existing.size() {
      return #err(#InvalidInput("Reorder list must contain the same number of photos"))
    };
    for id in photoIds.values() {
      if not Option.isSome(existing.find(func(e) { e == id })) {
        return #err(#InvalidInput("Unknown photo ID in reorder list: " # id))
      }
    };
    // Same size and every id known still allows [a, a] for [a, b], which
    // would drop b from the listing: every photo must appear in the new order.
    for id in existing.values() {
      if not Option.isSome(photoIds.find(func(e) { e == id })) {
        return #err(#InvalidInput("Reorder list must contain every photo once"))
      }
    };
    listingPhotos.add(propertyId, photoIds);
    #ok(())
  };

  // ─── 360° Panoramas (FSBO feature — unrelated to Bid to List, unchanged) ────

  public shared (msg) func addPanorama(propertyId : Text, roomLabel : Text, photoId : Text) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if Text.size(propertyId) == 0 { return #err(#InvalidInput("propertyId cannot be empty")) };
    if Text.size(roomLabel) == 0 { return #err(#InvalidInput("roomLabel cannot be empty")) };
    if Text.size(photoId) == 0 { return #err(#InvalidInput("photoId cannot be empty")) };
    if tooLong(propertyId, MAX_SHORT_TEXT) or tooLong(roomLabel, MAX_SHORT_TEXT) or tooLong(photoId, MAX_SHORT_TEXT) {
      return #err(#InvalidInput("field too long"))
    };

    // M7: property-canister ownership instead of a first-come owner lock.
    if not isAdmin(msg.caller) { switch (await* canManageProperty(propertyId, msg.caller)) { case #err(e) { return #err(e) } case #ok(_) {} } };
    if not (await isListingPhotoOf(propertyId, photoId)) { return #err(#InvalidInput("Not a listing photo of this property")) };
    switch photoPropertyOf(photoId) {
      case ?pid { if pid != propertyId { return #err(#InvalidInput("Photo belongs to another listing")) } }
      case null {}
    };
    if Option.isNull(listingPanoramaOwners.get(propertyId)) {
      listingPanoramaOwners.add(propertyId, msg.caller)
    };

    let existing : [Types.PanoramaEntry] = switch listingPanoramas.get(propertyId) { case null { [] } case ?entries { entries } };
    if existing.size() >= MAX_LISTING_PANORAMAS {
      return #err(#InvalidInput("Panorama limit (" # MAX_LISTING_PANORAMAS.toText() # ") reached"))
    };
    if Option.isSome(existing.find(func(e) { e.roomLabel == roomLabel })) {
      return #err(#InvalidInput("Room label \"" # roomLabel # "\" already exists"))
    };

    listingPanoramas.add(propertyId, existing.concat([{ roomLabel; photoId }]));
    listingPhotoProperty.add(photoId, propertyId);
    #ok(())
  };

  public query func getPanoramas(propertyId : Text) : async [Types.PanoramaEntry] {
    switch listingPanoramas.get(propertyId) { case null { [] } case ?entries { entries } }
  };

  public shared (msg) func removePanorama(propertyId : Text, roomLabel : Text) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if not isAdmin(msg.caller) { switch (await* canManageProperty(propertyId, msg.caller)) { case #err(e) { return #err(e) } case #ok(_) {} } };
    let existing : [Types.PanoramaEntry] = switch listingPanoramas.get(propertyId) { case null { return #err(#NotFound) } case ?entries { entries } };
    if not Option.isSome(existing.find(func(e) { e.roomLabel == roomLabel })) { return #err(#NotFound) };
    listingPanoramas.add(propertyId, existing.filter(func(e) { e.roomLabel != roomLabel }));
    #ok(())
  }

}
