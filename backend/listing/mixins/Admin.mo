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
  canisterIds : Types.CanisterIds,
  settings : Types.Settings,
  isAdmin : Principal -> Bool,
  requests : Map.Map<Text, Types.ListingBidRequest>,
  proposals : Map.Map<Text, Types.ListingProposal>,
  hasLiveBid : Principal -> Bool,
  proposalsFor : Text -> [Types.ListingProposal],
  audit : (Text, ?Principal, Text) -> async ()
) {
  // ─── Admin Controls ───────────────────────────────────────────────────────────

  public shared (msg) func setPropertyCanisterId(id : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    canisterIds.propCanisterId := id;
    #ok(())
  };
  public shared (msg) func setJobCanisterId(id : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    canisterIds.jobCanisterId := id;
    #ok(())
  };
  public shared (msg) func setReportCanisterId(id : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    canisterIds.reportCanisterId := id;
    #ok(())
  };
  public shared (msg) func setMarketCanisterId(id : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    canisterIds.marketCanisterId := id;
    #ok(())
  };
  public shared (msg) func setAgentCanisterId(id : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    canisterIds.agentCanisterId := id;
    #ok(())
  };
  public shared (msg) func setFeeCanisterId(id : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    canisterIds.feeCanisterId := id;
    #ok(())
  };
  public shared (msg) func setPhotoCanisterId(id : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    canisterIds.photoCanisterId := id;
    #ok(())
  };
  public shared (msg) func setUpdateRateLimit(n : Nat) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    settings.maxUpdatesPerMin := n;
    #ok(())
  };

  /// H-20: Set the one-time bootstrap nonce before calling addAdmin() the first time.
  /// Ignored once adminInitialized = true, and can only be set once.
  public shared (msg) func setBootstrapNonce(nonce : Text) : async () {
    if Admin.canSetNonce(msg.caller, settings.adminInitialized, settings.bootstrapNonce) { settings.bootstrapNonce := ?nonce }
  };

  public shared (msg) func addAdmin(newAdmin : Principal, nonce : Text) : async Result.Result<(), Types.Error> {
    let grant = Admin.authorizeAdd(settings.adminInitialized, isAdmin(msg.caller), settings.bootstrapNonce, nonce);
    if grant == #denied { return #err(#NotAuthorized) };
    // An admin sees what any agent sees and can't bid, so an agent with a bid
    // still open can't become one: the bid would outlive the rule.
    if hasLiveBid(newAdmin) {
      return #err(#InvalidInput("This account has a Bid to List bid still open. Make a separate account the admin."))
    };
    if grant == #bootstrap { settings.bootstrapNonce := null }; // the nonce is single use
    settings.adminListEntries := Admin.add(settings.adminListEntries, newAdmin);
    settings.adminInitialized := true;
    #ok(())
  };

  public shared (msg) func removeAdmin(target : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    settings.adminListEntries := Admin.remove(settings.adminListEntries, target);
    #ok(())
  };

  /// The Bid to List email Worker's identity (relayGetProposalStatuses, and
  /// the unredacted request it mails the seller about).
  public shared (msg) func addBidStatusReader(p : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    settings.bidStatusReaderEntries := Admin.add(settings.bidStatusReaderEntries, p);
    await audit("BidStatusReaderAdded", ?p, "caller=" # msg.caller.toText());
    #ok(())
  };

  public shared (msg) func removeBidStatusReader(p : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    settings.bidStatusReaderEntries := Admin.remove(settings.bidStatusReaderEntries, p);
    await audit("BidStatusReaderRemoved", ?p, "caller=" # msg.caller.toText());
    #ok(())
  };

  /// Open requests with at least one pending bid. deploy.sh reads it before
  /// upgrading this canister: an upgrade while bids are live needs the
  /// operator's explicit go-ahead (and is logged).
  public query func liveAuctionCount() : async Nat {
    var n = 0;
    for r in requests.values() {
      if r.status == #Open and Option.isSome(proposalsFor(r.id).find(func(p : Types.ListingProposal) : Bool { p.status == #Pending })) { n += 1 }
    };
    n
  };

  public shared (msg) func pause(durationSeconds : ?Nat) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    settings.isPaused := true;
    settings.pauseExpiryNs := Admin.pauseExpiry(durationSeconds, Time.now());
    #ok(())
  };

  public shared (msg) func unpause() : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    settings.isPaused := false;
    settings.pauseExpiryNs := null;
    #ok(())
  };

  public query func metrics() : async Types.Metrics {
    var open = 0;
    var awarded = 0;
    for r in requests.values() {
      if r.status == #Open { open += 1 };
      if r.status == #Awarded { awarded += 1 }
    };
    { totalRequests = requests.size(); openRequests = open; awardedRequests = awarded; totalProposals = proposals.size(); isPaused = settings.isPaused }
  }

}
