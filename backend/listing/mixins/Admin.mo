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
import FsboOffersMixin "../mixins/FsboOffers";
import AccountDeletionMixin "../mixins/AccountDeletion";
import Types "../Types";

mixin (
  isAdmin : Principal -> Bool,
  readPropCanisterId : () -> Text,
  writePropCanisterId : Text -> (),
  readJobCanisterId : () -> Text,
  writeJobCanisterId : Text -> (),
  readReportCanisterId : () -> Text,
  writeReportCanisterId : Text -> (),
  readMarketCanisterId : () -> Text,
  writeMarketCanisterId : Text -> (),
  readAgentCanisterId : () -> Text,
  writeAgentCanisterId : Text -> (),
  readFeeCanisterId : () -> Text,
  writeFeeCanisterId : Text -> (),
  readPhotoCanisterId : () -> Text,
  writePhotoCanisterId : Text -> (),
  readMaxUpdatesPerMin : () -> Nat,
  writeMaxUpdatesPerMin : Nat -> (),
  readAdminInitialized : () -> Bool,
  writeAdminInitialized : Bool -> (),
  readAdminListEntries : () -> [Principal],
  writeAdminListEntries : [Principal] -> (),
  readIsPaused : () -> Bool,
  writeIsPaused : Bool -> (),
  readPauseExpiryNs : () -> ?Int,
  writePauseExpiryNs : ?Int -> (),
  requests : Map.Map<Text, Types.ListingBidRequest>,
  readBootstrapNonce : () -> ?Text,
  writeBootstrapNonce : ?Text -> (),
  proposals : Map.Map<Text, Types.ListingProposal>
) {
  // ─── Admin Controls ───────────────────────────────────────────────────────────

  public shared (msg) func setPropertyCanisterId(id : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writePropCanisterId(id);
    #ok(())
  };
  public shared (msg) func setJobCanisterId(id : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeJobCanisterId(id);
    #ok(())
  };
  public shared (msg) func setReportCanisterId(id : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeReportCanisterId(id);
    #ok(())
  };
  public shared (msg) func setMarketCanisterId(id : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeMarketCanisterId(id);
    #ok(())
  };
  public shared (msg) func setAgentCanisterId(id : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeAgentCanisterId(id);
    #ok(())
  };
  public shared (msg) func setFeeCanisterId(id : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeFeeCanisterId(id);
    #ok(())
  };
  public shared (msg) func setPhotoCanisterId(id : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writePhotoCanisterId(id);
    #ok(())
  };
  public shared (msg) func setUpdateRateLimit(n : Nat) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeMaxUpdatesPerMin(n);
    #ok(())
  };

  /// H-20: Set the one-time bootstrap nonce before calling addAdmin() the first time.
  /// Ignored once adminInitialized = true, and can only be set once.
  public shared (msg) func setBootstrapNonce(nonce : Text) : async () {
    if Admin.canSetNonce(msg.caller, readAdminInitialized(), readBootstrapNonce()) { writeBootstrapNonce(?nonce) }
  };

  public shared (msg) func addAdmin(newAdmin : Principal, nonce : Text) : async Result.Result<(), Types.Error> {
    switch Admin.authorizeAdd(readAdminInitialized(), isAdmin(msg.caller), readBootstrapNonce(), nonce) {
      case #denied { return #err(#NotAuthorized) }
      case #bootstrap { writeBootstrapNonce(null) } // the nonce is single use
      case #admin {}
    };
    writeAdminListEntries(Admin.add(readAdminListEntries(), newAdmin));
    writeAdminInitialized(true);
    #ok(())
  };

  public shared (msg) func removeAdmin(target : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeAdminListEntries(Admin.remove(readAdminListEntries(), target));
    #ok(())
  };

  public shared (msg) func pause(durationSeconds : ?Nat) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeIsPaused(true);
    writePauseExpiryNs(Admin.pauseExpiry(durationSeconds, Time.now()));
    #ok(())
  };

  public shared (msg) func unpause() : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeIsPaused(false);
    writePauseExpiryNs(null);
    #ok(())
  };

  public query func metrics() : async Types.Metrics {
    var open = 0;
    var awarded = 0;
    for r in requests.values() {
      if r.status == #Open { open += 1 };
      if r.status == #Awarded { awarded += 1 }
    };
    { totalRequests = requests.size(); openRequests = open; awardedRequests = awarded; totalProposals = proposals.size(); isPaused = readIsPaused() }
  }

}
