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
import Types "../Types";

mixin (
  requireActive : Principal -> Result.Result<(), Types.Error>,
  isAdmin : Principal -> Bool,
  readShowingRelayEntries : () -> [Principal],
  writeShowingRelayEntries : [Principal] -> (),
  readIsPaused : () -> Bool,
  fsboListings : Map.Map<Text, Types.PublicFsboListing>,
  fsboShowings : Map.Map<Text, [Types.ShowingRequest]>,
  readPauseExpiryNs : () -> ?Int,
  showingDayWindow : Map.Map<Text, (Nat, Int)>,
  isFsboSeller : (Text, Principal) -> Bool,
  tooLong : (Text, Nat) -> Bool,
  MAX_SHORT_TEXT : Nat,
  MAX_EMAIL_TEXT : Nat,
  MAX_SHOWINGS_PER_BUYER : Nat,
  DAY_NS : Int,
  MAX_SHOWINGS_PER_DAY : Nat,
  MAX_SHOWINGS_PER_PROPERTY : Nat,
  readNotifyLatestSeq : () -> Nat,
  writeNotifyLatestSeq : Nat -> (),
  notifyLog : Map.Map<Nat, Notify.Event>
) {
  // ─── FSBO showings ───────────────────────────────────────────────────────────

  /// A buyer asks to see a live listing. Any signed-in caller (the public page
  /// signs with a per-browser key); the seller gets a "showing_request"
  /// notification and replies to the buyer at `contact`. Bounded per listing,
  /// per day and per buyer.
  public shared (msg) func requestShowing(propertyId : Text, name : Text, contact : Text, preferredTime : Text) : async Result.Result<Types.ShowingRequest, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    // M-2: buyers' requests come through the voice Worker (relayRequestShowing),
    // which rate-limits per IP. Admins may still file one directly.
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    await* fileShowing(msg.caller, propertyId, name, contact, preferredTime)
  };

  /// Showing relay (the voice Worker) only: file a buyer's request. `requester`
  /// is the signed-in buyer, or a per-IP principal the Worker derives for a
  /// signed-out visitor; it keys the per-buyer limit.
  public shared (msg) func relayRequestShowing(propertyId : Text, requester : Principal, name : Text, contact : Text, preferredTime : Text) : async Result.Result<Types.ShowingRequest, Types.Error> {
    if not Admin.contains(readShowingRelayEntries(), msg.caller) { return #err(#NotAuthorized) };
    if Admin.pausedNow(readIsPaused(), readPauseExpiryNs(), Time.now()) { return #err(#Paused) };
    if requester.isAnonymous() { return #err(#InvalidInput("requester required")) };
    await* fileShowing(requester, propertyId, name, contact, preferredTime)
  };

  public shared (msg) func addShowingRelay(p : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    if p.isAnonymous() { return #err(#InvalidInput("anonymous principal")) };
    writeShowingRelayEntries(Admin.add(readShowingRelayEntries(), p));
    #ok(())
  };

  public shared (msg) func removeShowingRelay(p : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeShowingRelayEntries(Admin.remove(readShowingRelayEntries(), p));
    #ok(())
  };

  private func fileShowing(requester : Principal, propertyId : Text, name : Text, contact : Text, preferredTime : Text) : async* Result.Result<Types.ShowingRequest, Types.Error> {
    let listing = switch fsboListings.get(propertyId) { case null { return #err(#NotFound) } case ?l { l } };
    if Text.size(name) == 0 or tooLong(name, MAX_SHORT_TEXT) { return #err(#InvalidInput("Enter your name (up to 200 characters)")) };
    if Text.size(contact) < 5 or tooLong(contact, MAX_EMAIL_TEXT) { return #err(#InvalidInput("Enter an email or phone number")) };
    if Text.size(preferredTime) == 0 or tooLong(preferredTime, MAX_SHORT_TEXT) { return #err(#InvalidInput("Enter a preferred time (up to 200 characters)")) };
    if requester == listing.homeowner { return #err(#InvalidInput("You can't request a showing of your own listing")) };

    let id = Uuid.fromBlob(await Random.blob());
    // State checks after the await.
    if fsboListings.get(propertyId) == null { return #err(#NotFound) };
    let existing = switch fsboShowings.get(propertyId) { case null { [] } case ?xs { xs } };
    let open = existing.filter(func(r : Types.ShowingRequest) : Bool { r.requester == requester and r.status != #Declined });
    if open.size() >= MAX_SHOWINGS_PER_BUYER { return #err(#InvalidInput("You already have requests open for this home")) };
    let now = Time.now();
    let (count, dayStart) = switch showingDayWindow.get(propertyId) {
      case ?(n, start) { if now - start < DAY_NS { (n, start) } else { (0, now) } }
      case null { (0, now) }
    };
    if count >= MAX_SHOWINGS_PER_DAY { return #err(#InvalidInput("This home has had a lot of requests today; please try again tomorrow")) };
    // Keep the newest MAX_SHOWINGS_PER_PROPERTY: drop the oldest answered ones first.
    var kept = existing;
    if kept.size() >= MAX_SHOWINGS_PER_PROPERTY {
      switch kept.findIndex(func(r : Types.ShowingRequest) : Bool { r.status != #Pending }) {
        case ?i { kept := kept.sliceToArray(0, i).concat(kept.sliceToArray(i + 1, kept.size())) }
        case null { return #err(#InvalidInput("This home has too many pending requests right now")) }
      }
    };
    let req : Types.ShowingRequest = {
      id;
      propertyId;
      requester;
      name;
      contact;
      preferredTime;
      createdAt = now;
      status = #Pending;
      alternateTime = null
    };
    fsboShowings.add(propertyId, kept.concat([req]));
    showingDayWindow.add(propertyId, (count + 1, dayStart));
    writeNotifyLatestSeq(Notify.record(notifyLog, readNotifyLatestSeq(), "showing_request", ?listing.homeowner, propertyId, name));
    #ok(req)
  };

  /// Showing requests for the seller's listing, newest first. Seller only.
  public query (msg) func getShowingRequests(propertyId : Text) : async Result.Result<[Types.ShowingRequest], Types.Error> {
    if not isFsboSeller(propertyId, msg.caller) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let xs = switch fsboShowings.get(propertyId) { case null { [] } case ?xs { xs } };
    #ok(xs.reverse())
  };

  /// The seller's answer to a request, for their own tracking: HomeGentic
  /// doesn't message the buyer, the seller replies at the buyer's contact.
  public shared (msg) func respondToShowing(propertyId : Text, requestId : Text, response : Types.ShowingResponse) : async Result.Result<Types.ShowingRequest, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if not isFsboSeller(propertyId, msg.caller) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    switch response {
      case #ProposeAlternate(t) { if Text.size(t) == 0 or tooLong(t, MAX_SHORT_TEXT) { return #err(#InvalidInput("Enter the alternate time (up to 200 characters)")) } }
      case _ {}
    };
    let xs = switch fsboShowings.get(propertyId) { case null { return #err(#NotFound) } case ?xs { xs } };
    var found : ?Types.ShowingRequest = null;
    let next = xs.map(func(r : Types.ShowingRequest) : Types.ShowingRequest {
      if r.id != requestId { return r };
      let u : Types.ShowingRequest = switch response {
        case #Accept { { r with status = #Accepted; alternateTime = null } }
        case #Decline { { r with status = #Declined; alternateTime = null } }
        case #ProposeAlternate(t) { { r with status = #AlternateProposed; alternateTime = ?t } }
      };
      found := ?u;
      u
    });
    switch found {
      case null { #err(#NotFound) }
      case ?u { fsboShowings.add(propertyId, next); #ok(u) }
    }
  }

}
