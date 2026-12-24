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
import Types "../Types";

mixin (
  isAdmin : Principal -> Bool,
  photoPropertyOf : Text -> ?Text,
  requireActive : Principal -> Result.Result<(), Types.Error>,
  photoReviews : Map.Map<Text, Types.PhotoReviewState>,
  canManageProperty : (Text, Principal) -> async* Result.Result<(), Types.Error>
) {
  // ─── Homeowner: Photo review (H1 flagged-tile gate) ─────────────────────────
  // v1 stub: real house-number/street-sign/mail detection is a stated ML/data
  // dependency, not built here. flagPhotoForReview stands in for that scan —
  // wire a real vision pipeline to call it later without changing this surface.

  /// M7: review-state changes are limited to admins and the owner/manager of
  /// the property whose listing holds the photo.
  private func canChangePhotoReview(photoId : Text, caller : Principal) : async* Result.Result<(), Types.Error> {
    if isAdmin(caller) { return #ok(()) };
    switch photoPropertyOf(photoId) {
      case null { #err(#NotAuthorized) }
      case ?pid { await* canManageProperty(pid, caller) }
    }
  };

  public shared (msg) func flagPhotoForReview(photoId : Text) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    switch (await* canChangePhotoReview(photoId, msg.caller)) { case #err(e) { return #err(e) } case #ok(_) {} };
    photoReviews.add(photoId, { flagged = true; reviewed = false });
    #ok(())
  };

  public shared (msg) func reviewPhoto(photoId : Text) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    switch (await* canChangePhotoReview(photoId, msg.caller)) { case #err(e) { return #err(e) } case #ok(_) {} };
    photoReviews.add(photoId, { flagged = true; reviewed = true });
    #ok(())
  };

  public query func getPhotoReviewState(photoId : Text) : async ?Types.PhotoReviewState {
    photoReviews.get(photoId)
  }

}
