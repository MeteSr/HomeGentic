/**
 * HomeGentic Listing Canister — Bid to List
 * Masked, sealed-bid marketplace where up to five verified agents compete for
 * a homeowner's listing. Bid terms stay sealed until three bids are in or the
 * window closes (invariant 02); agent identity stays masked until the winning
 * agent's fee settles (invariant 04); agents never see each other's bids or
 * bid counts, only the open-slot count (invariant 03).
 */

import Array "mo:core/Array";
import Map "mo:core/Map";
import Int "mo:core/Int";
import Iter "mo:core/Iter";
import List "mo:core/List";
import Nat "mo:core/Nat";
import Option "mo:core/Option";
import Principal "mo:core/Principal";
import Result "mo:core/Result";
import Text "mo:core/Text";
import Time "mo:core/Time";
import Index "../shared/Index";
import Notify "../shared/Notify";
import RateLimit "../shared/RateLimit";
import Admin "../shared/Admin";
import Canisters "../shared/Canisters";
import Inspect "../shared/Inspect";

import Types "Types";
import BidRequestsMixin "mixins/BidRequests";
import PhotoReviewMixin "mixins/PhotoReview";
import ProposalsMixin "mixins/Proposals";
import AwardMixin "mixins/Award";
import ThreadsMixin "mixins/Threads";
import FsboMediaMixin "mixins/FsboMedia";
import FsboSearchMixin "mixins/FsboSearch";
import FsboSellerMixin "mixins/FsboSeller";
import FsboShowingsMixin "mixins/FsboShowings";
import FsboOffersMixin "mixins/FsboOffers";
import AccountDeletionMixin "mixins/AccountDeletion";
import AdminMixin "mixins/Admin";

actor Listing {

  // ─── Types ──────────────────────────────────────────────────────────────────

  public type BidRequestStatus = Types.BidRequestStatus;
  public type ProposalStatus = Types.ProposalStatus;
  public type WindowDays = Types.WindowDays;
  public type MessageRole = Types.MessageRole;

  public type Error = Types.Error;

  public type PanoramaEntry = Types.PanoramaEntry;

  public type ListingBidRequest = Types.ListingBidRequest;

  public type BidRequestSummary = Types.BidRequestSummary;

  public type DerivedSignals = Types.DerivedSignals;

  public type AgentRecordSnapshot = Types.AgentRecordSnapshot;

  public type ListingProposal = Types.ListingProposal;

  public type MaskedProposal = Types.MaskedProposal;

  public type Message = Types.Message;

  public type CompsConfig = Types.CompsConfig;

  public type PhotoReviewState = Types.PhotoReviewState;

  public type Metrics = Types.Metrics;

  public type PublicFsboListing = Types.PublicFsboListing;

  public type FsboDraft = Types.FsboDraft;

  public type FsboPricePoint = Types.FsboPricePoint;

  public type ShowingStatus = Types.ShowingStatus;

  public type ShowingRequest = Types.ShowingRequest;

  public type ShowingResponse = Types.ShowingResponse;

  public type FsboOfferStatus = Types.FsboOfferStatus;

  public type FsboCounter = Types.FsboCounter;

  public type FsboOffer = Types.FsboOffer;

  public type FsboOfferInput = Types.FsboOfferInput;

  // ─── Stable State ────────────────────────────────────────────────────────────

  private var bidCounter : Nat;
  private var proposalCounter : Nat;
  private var messageCounter : Nat;
  private var isPaused : Bool;
  private var pauseExpiryNs : ?Int;
  private var adminListEntries : [Principal];
  private var adminInitialized : Bool;
  /// H-20: Bootstrap nonce — must be set via setBootstrapNonce() before the
  /// first addAdmin() call. Consumed on first successful use.
  private var bootstrapNonce : ?Text;
  /// Canister IDs for cross-canister resolution — set post-deploy via setXxxCanisterId().
  private var propCanisterId : Text;
  private var jobCanisterId : Text;
  private var reportCanisterId : Text;
  private var marketCanisterId : Text;
  private var agentCanisterId : Text;
  private var feeCanisterId : Text;
  /// Photo canister: addListingPhoto/addPanorama check the photo really is a
  /// listing photo of that property. Empty (local dev) skips the check.
  private var photoCanisterId : Text;
  /// Bid to List platform fee, in cents. $399.00 default — a tweakable parameter,
  /// not a literal (design handoff explicitly calls this out as configuration).
  private var platformFeeCents : Nat;

  private let requests : Map.Map<Text, ListingBidRequest>;

  // Secondary indexes over `requests` (transient, rebuilt on every upgrade).
  // Writes go through Index.put / Index.delete so they stay in step.
  private transient let requestsByHomeowner = Index.empty();
  private transient let openBidRequests = Index.empty();
  private transient let requestsByProperty = Index.empty();
  private transient let requestsIndexes : [Index.Keyed<ListingBidRequest>] = Index.indexed(requests, [
    (requestsByHomeowner, func(r : ListingBidRequest) : ?Text { ?r.homeowner.toText() }),
    (requestsByProperty, func(r : ListingBidRequest) : ?Text { ?r.propertyId }),
    (openBidRequests, func(r : ListingBidRequest) : ?Text { if r.status == #Open { ?"open" } else { null } }),
  ]);
  private let proposals : Map.Map<Text, ListingProposal>;
  /// When each request was awarded (its fee settled): requestId -> time. A
  /// side map so ListingBidRequest's stored type is unchanged.
  private let awardedAt : Map.Map<Text, Int>;
  /// Awarded requests whose sale has been counted on the agent's record
  /// (agent.recordListingClose), so a home is counted once per award.
  private let closesRecorded : Map.Map<Text, ()>;

  // Secondary indexes over `proposals` (transient, rebuilt on every upgrade).
  // Writes go through Index.put / Index.delete so they stay in step.
  private transient let proposalsByRequest = Index.empty();
  private transient let proposalsByAgent = Index.empty();
  private transient let proposalsIndexes : [Index.Keyed<ListingProposal>] = Index.indexed(proposals, [
    (proposalsByRequest, func(r : ListingProposal) : ?Text { ?r.requestId }),
    (proposalsByAgent, func(r : ListingProposal) : ?Text { ?r.agentId.toText() }),
  ]);
  private let threads : Map.Map<Text, [Message]>; // proposalId -> messages
  private let compsConfig : Map.Map<Text, CompsConfig>; // zipCode -> comps
  private let photoReviews : Map.Map<Text, PhotoReviewState>; // photoId -> review state
  /// propertyId → active public FSBO listing (absent when not FSBO-active)
  private let fsboListings : Map.Map<Text, PublicFsboListing>;
  /// propertyId → the seller's FSBO setup and asking price (see FsboDraft).
  private let fsboDrafts : Map.Map<Text, FsboDraft>;
  /// propertyId → asking-price history, oldest first (at most MAX_PRICE_POINTS).
  private let fsboPriceHistory : Map.Map<Text, [FsboPricePoint]>;
  /// propertyId → buyers' showing requests, oldest first.
  private let fsboShowings : Map.Map<Text, [ShowingRequest]>;
  /// propertyId → offers the seller logged, oldest first.
  private let fsboOffers : Map.Map<Text, [FsboOffer]>;
  /// propertyId → (showing requests in the current day, day start).
  private let showingDayWindow : Map.Map<Text, (Nat, Int)>;
  /// propertyIds whose seller hid the HomeGentic score from the public listing.
  private let fsboScoreHidden : Map.Map<Text, ()>;

  /// Push/email outbox read by the notification relay (shared/Notify.mo):
  /// "showing_request" to the seller when a buyer asks to see the home.
  private let notifyLog : Map.Map<Nat, Notify.Event>;
  private var notifyLatestSeq : Nat;
  private var notifierEntries : [Principal];
  /// The voice Worker: files buyers' showing requests after its per-IP limits
  /// (relayRequestShowing). M-2, 2026-10-28 audit: direct calls let anyone
  /// mint keys and flood a listing.
  private var showingRelayEntries : [Principal];
  /// propertyId → ordered list of photo IDs (first = cover image)
  private let listingPhotos : Map.Map<Text, [Text]>;
  /// propertyId → the principal who first added a photo (owner lock)
  private let listingPhotoOwners : Map.Map<Text, Principal>;
  /// propertyId → ordered list of 360° panorama entries (room label + photo ID)
  private let listingPanoramas : Map.Map<Text, [PanoramaEntry]>;
  /// propertyId → the principal who first added a panorama (owner lock)
  private let listingPanoramaOwners : Map.Map<Text, Principal>;

  /// photoId → the propertyId whose listing first added it. Ties a photo's
  /// review state to one property so another owner can't clear its gate (M7).
  private let listingPhotoProperty : Map.Map<Text, Text>;

  // ─── Input caps (M6) — keep every stored Text/array bounded so public feeds
  // can never be pushed past the reply-size limit. ──────────────────────────
  private transient let MAX_SHORT_TEXT : Nat = 200; // city, county, zip, names, labels
  private transient let MAX_ADDRESS_TEXT : Nat = 300;
  private transient let MAX_EMAIL_TEXT : Nat = 254;
  private transient let MAX_URL_TEXT : Nat = 2048;
  private transient let MAX_LONG_TEXT : Nat = 4000; // cmaSummary, marketingPlan, coverLetter
  private transient let MAX_LIST_ENTRIES : Nat = 20;
  private transient let MAX_ENTRY_TEXT : Nat = 300;
  private transient let MAX_THREAD_MESSAGES : Nat = 200;
  /// Public feeds return at most this many records per call; page through the
  /// rest with the *Page variants.
  private transient let MAX_FEED_PAGE : Nat = 200;

  private transient let MAX_LISTING_PHOTOS : Nat = 15;
  private transient let MAX_LISTING_PANORAMAS : Nat = 10;
  private transient let MAX_PROPOSALS_PER_REQUEST : Nat = 5; // "up to five agents" — invariant surface
  private transient let SEAL_REVEAL_COUNT : Nat = 3; // invariant 02
  private transient let LETTERS : [Text] = ["A", "B", "C", "D", "E"];

  private transient let MAX_PRICE_POINTS : Nat = 50;
  private transient let MAX_SHOWINGS_PER_PROPERTY : Nat = 100;
  private transient let MAX_SHOWINGS_PER_DAY : Nat = 25;
  private transient let MAX_SHOWINGS_PER_BUYER : Nat = 3; // open requests per buyer per listing
  private transient let MAX_OFFERS_PER_PROPERTY : Nat = 50;
  private transient let MAX_COUNTERS_PER_OFFER : Nat = 20;
  private transient let FSBO_LIVE_STEP : Nat = 4;
  private transient let DAY_NS : Int = 86_400_000_000_000;

  // ─── Rate Limit (cycle-drain protection) ────────────────────────────────────

  private let updateCallLimits : Map.Map<Text, (Nat, Int)>;
  private var maxUpdatesPerMin : Nat;

  system func inspect({
    caller : Principal;
    arg : Blob;
    msg : {
      #acceptFsboOffer : Any;
      #acceptProposal : Any;
      #activateFsboListing : Any;
      #addAdmin : Any;
      #addListingPhoto : Any;
      #addNotifier : Any;
      #addPanorama : Any;
      #addShowingRelay : Any;
      #cancelBidRequest : Any;
      #counterFsboOffer : Any;
      #createBidRequest : Any;
      #deactivateFsboListing : Any;
      #deleteMyData : Any;
      #discardFsboDraft : Any;
      #flagPhotoForReview : Any;
      #getBidProgress : Any;
      #getBidRequest : Any;
      #getCompsMedian : Any;
      #getFsboDraft : Any;
      #getFsboListing : Any;
      #getFsboOffers : Any;
      #getFsboPriceHistory : Any;
      #getListingPhotos : Any;
      #getMyBidRequests : Any;
      #getMyProposals : Any;
      #getNotificationEvents : Any;
      #getOpenBidRequests : Any;
      #getOpenBidRequestsPage : Any;
      #getPanoramas : Any;
      #getPhotoReviewState : Any;
      #getPlatformFee : Any;
      #getProposalsForRequest : Any;
      #getReviewEligibility : Any;
      #getShowingRequests : Any;
      #getThread : Any;
      #isFsboScoreHidden : Any;
      #listActiveFsboListings : Any;
      #listActiveFsboListingsPage : Any;
      #logFsboOffer : Any;
      #markListingFeePaid : Any;
      #metrics : Any;
      #pause : Any;
      #postMessage : Any;
      #propertyTransferred : Any;
      #rejectFsboOffer : Any;
      #relayRequestShowing : Any;
      #removeAdmin : Any;
      #removeListingPhoto : Any;
      #removeNotifier : Any;
      #removePanorama : Any;
      #removeShowingRelay : Any;
      #reorderListingPhotos : Any;
      #requestShowing : Any;
      #respondToShowing : Any;
      #reviewPhoto : Any;
      #saveFsboDraft : Any;
      #setAgentCanisterId : Any;
      #setBootstrapNonce : Any;
      #setCompsMedian : Any;
      #setFeeCanisterId : Any;
      #setFsboScoreVisible : Any;
      #setJobCanisterId : Any;
      #setMarketCanisterId : Any;
      #setPhotoCanisterId : Any;
      #setPlatformFeeCents : Any;
      #setPropertyCanisterId : Any;
      #setReportCanisterId : Any;
      #setUpdateRateLimit : Any;
      #submitProposal : Any;
      #unpause : Any;
      #updateFsboPrice : Any;
      #withdrawProposal : Any
    }
  }) : Bool {
    // CD-19 (cycle-drain audit 2026-12-16; every plain query since 2026-12-17):
    // clients call these as queries, which cost us nothing. Sent as an update,
    // one would run on every replica at our expense, so it is refused here.
    switch msg {
      case (#getMyBidRequests _ or #getBidRequest _ or #getOpenBidRequests _
        or #getOpenBidRequestsPage _ or #getPhotoReviewState _ or #getProposalsForRequest _
        or #getBidProgress _ or #getMyProposals _ or #getReviewEligibility _ or #getThread _
        or #getCompsMedian _ or #getPlatformFee _ or #getListingPhotos _ or #getPanoramas _
        or #listActiveFsboListings _ or #listActiveFsboListingsPage _ or #getFsboListing _
        or #getFsboPriceHistory _ or #getFsboDraft _ or #isFsboScoreHidden _
        or #getShowingRequests _ or #getFsboOffers _ or #getNotificationEvents _ or #metrics _) { return false }
      case _ {}
    };
    // A caller that has used its per-minute update allowance is refused before
    // the ingress fee is charged. The methods would refuse it anyway.
    if overUpdateLimit(caller) { return false };
    // CD-26: 64 KiB for methods that take free text, records or lists, 8 KiB
    // for the rest (scripts/ci/inspect-gate.mjs sorts them by parameter type).
    let max = switch msg {
      case (#createBidRequest _ or #submitProposal _ or #postMessage _
        or #reorderListingPhotos _ or #addPanorama _ or #removePanorama _
        or #activateFsboListing _ or #saveFsboDraft _ or #requestShowing _
        or #relayRequestShowing _ or #respondToShowing _ or #logFsboOffer _
        or #counterFsboOffer _) { Inspect.MAX_ARG_BYTES }
      case _ { Inspect.MAX_SMALL_ARG_BYTES }
    };
    Inspect.accept(caller, arg, max)
  };

  private func tryConsumeUpdateSlot(caller : Principal) : Bool {
    if isAdmin(caller) { return true };
    RateLimit.tryConsume(updateCallLimits, caller.toText(), Time.now(), maxUpdatesPerMin)
  };

  /// Read-only twin of tryConsumeUpdateSlot for `system func inspect`: true
  /// when the caller has already used this minute's update allowance.
  private func overUpdateLimit(caller : Principal) : Bool {
    if isAdmin(caller) { return false };
    RateLimit.isOver(updateCallLimits, caller.toText(), Time.now(), maxUpdatesPerMin)
  };

  private func isAdmin(caller : Principal) : Bool {
    Admin.contains(adminListEntries, caller)
  };

  private func requireActive(caller : Principal) : Result.Result<(), Error> {
    if caller.isAnonymous() { return #err(#NotAuthorized) };
    if Admin.pausedNow(isPaused, pauseExpiryNs, Time.now()) { return #err(#Paused) };
    if not tryConsumeUpdateSlot(caller) {
      return #err(#RateLimited)
    };
    #ok(())
  };

  private func nextBidId() : Text { bidCounter += 1; "BID_" # bidCounter.toText() };
  private func nextProposalId() : Text { proposalCounter += 1; "PROP_" # proposalCounter.toText() };
  private func nextMessageId() : Text { messageCounter += 1; "MSG_" # messageCounter.toText() };

  private func windowDaysToNs(w : WindowDays) : Int {
    let days : Int = switch w { case #Three { 3 } case #Seven { 7 } case #Fourteen { 14 } };
    days * 86_400_000_000_000
  };

  private func proposalsFor(requestId : Text) : [ListingProposal] {
    Index.records(proposalsByRequest, requestId, proposals).toArray()
  };

  private func isWinningAgent(requestId : Text, caller : Principal) : Bool {
    Option.isSome(proposalsFor(requestId).find(func(p) {
      p.agentId == caller and p.status == #Accepted
    }))
  };

  /// M5: coarse buckets for the agent-record snapshot shown while identity is
  /// masked, so a homeowner can't match exact (closedInZip, avgDom) pairs
  /// against public agent stats to re-identify the bidder.
  private func bucketCount(n : Nat) : Nat {
    if n == 0 { 0 } else if n < 5 { 1 } else if n < 10 { 5 } else if n < 25 { 10 } else if n < 50 { 25 } else { 50 }
  };
  private func bucketDays(n : Nat) : Nat { (n / 15) * 15 };

  private func scrubbed(t : Text) : Text { scrubText(t).0 };

  private func toMasked(p : ListingProposal, caller : Principal, unmasked : Bool) : MaskedProposal {
    let mine = p.agentId == caller;
    let reveal = unmasked or mine;
    // M5: free text is scrubbed of contact details until identity release
    // (also scrubbed at submit; this covers proposals stored before that).
    {
      id = p.id;
      requestId = p.requestId;
      letter = p.letter;
      commissionBps = p.commissionBps;
      suggestedListCents = p.suggestedListCents;
      cmaSummary = if reveal { p.cmaSummary } else { scrubbed(p.cmaSummary) };
      marketingPlan = if reveal { p.marketingPlan } else { scrubbed(p.marketingPlan) };
      marketingCommitments = if reveal { p.marketingCommitments }
        else { p.marketingCommitments.map(scrubbed) };
      estimatedDaysOnMarket = p.estimatedDaysOnMarket;
      status = p.status;
      derived = p.derived;
      agentRecord = if reveal { p.agentRecord } else {
        {
          p.agentRecord with closedInZip = bucketCount(p.agentRecord.closedInZip);
          avgDom = bucketDays(p.agentRecord.avgDom)
        }
      };
      isMine = mine;
      agentName = if reveal { ?p.agentName } else { null };
      agentEmail = if reveal { ?p.agentEmail } else { null };
      agentBrokerage = if reveal { ?p.agentBrokerage } else { null };
      createdAt = p.createdAt
    }
  };

  private func tooLong(t : Text, max : Nat) : Bool { Text.size(t) > max };

  private func listTooBig(xs : [Text]) : Bool {
    if xs.size() > MAX_LIST_ENTRIES { return true };
    for x in xs.values() { if Text.size(x) > MAX_ENTRY_TEXT { return true } };
    false
  };

  private func page<T>(it : Iter.Iter<T>, from : Nat, limit : Nat) : [T] {
    it.drop(from).take(Nat.min(limit, MAX_FEED_PAGE)).toArray()
  };

  /// Property-canister ownership: the property's registered owner only.
  /// Fails closed when the property canister isn't wired; #Unavailable when
  /// it didn't answer (M-4).
  private func isPropertyOwner(propertyId : Text, caller : Principal) : async* Result.Result<(), Error> {
    if propCanisterId == "" { return #err(#NotAuthorized) };
    switch (await* Canisters.ownerOf(propCanisterId, propertyId)) {
      case #err(e) { #err(e) }
      case #ok(?owner) { if owner == caller { #ok(()) } else { #err(#NotAuthorized) } }
      case #ok(null) { #err(#NotAuthorized) }
    }
  };

  /// Owner or write-capable manager (co-owner / manager) of a property.
  /// Fails closed when the property canister isn't wired; #Unavailable when
  /// it didn't answer (M-4).
  private func canManageProperty(propertyId : Text, caller : Principal) : async* Result.Result<(), Error> {
    if propCanisterId == "" { return #err(#NotAuthorized) };
    await* Canisters.authorize(propCanisterId, propertyId, caller, true)
  };

  /// Whether `photoId` was uploaded to the photo canister as a listing photo
  /// of `propertyId`. Photo ids are sequential, so without this anyone could
  /// claim another seller's next ids for their own listing and lock the
  /// seller out of adding them ("Photo belongs to another listing").
  private func isListingPhotoOf(propertyId : Text, photoId : Text) : async Bool {
    if Text.size(photoCanisterId) == 0 { return true };
    let photoActor = actor (photoCanisterId) : actor {
      getPublicListingPhotos : query (Text) -> async [{ id : Text }]
    };
    let photos = try { await photoActor.getPublicListingPhotos(propertyId) } catch _ { return false };
    Option.isSome(photos.find(func(p : { id : Text }) : Bool { p.id == photoId }))
  };

  /// The property whose listing holds this photo (M7). Falls back to a scan
  /// for photos added before listingPhotoProperty existed.
  private func photoPropertyOf(photoId : Text) : ?Text {
    switch listingPhotoProperty.get(photoId) {
      case ?pid { return ?pid }
      case null {}
    };
    for (pid, ids) in listingPhotos.entries() {
      if Option.isSome(ids.find(func(id) { id == photoId })) { return ?pid }
    };
    for (pid, entries) in listingPanoramas.entries() {
      if Option.isSome(entries.find(func(e) { e.photoId == photoId })) { return ?pid }
    };
    null
  };

  /// Redacts phone numbers, emails, street addresses and social handles from
  /// a raw message. Token-based heuristic (Motoko has no regex in mo:core):
  /// good enough to be a real server-side gate, not a claim of perfect NLP.
  /// Only the returned scrubbedBody is ever persisted — the raw text is
  /// never stored, matching the "server-side, before persistence" requirement.
  private func scrubText(raw : Text) : (Text, [Text]) {
    let suffixes : [Text] = [
      "st",
      "street",
      "ave",
      "avenue",
      "rd",
      "road",
      "blvd",
      "boulevard",
      "dr",
      "drive",
      "ln",
      "lane",
      "ct",
      "court",
      "way",
      "pl",
      "place"
    ];
    let tlds : [Text] = [
      ".com",
      ".net",
      ".org",
      ".io",
      ".co",
      ".us",
      ".biz",
      ".info",
      ".me",
      ".realty",
      ".realtor",
      ".homes",
      ".house",
      ".properties",
      ".app",
      ".site"
    ];
    let tokens = raw.split(#char ' ').toArray();
    let redactions = List.empty<Text>();
    let out = List.empty<Text>();
    let n = tokens.size();

    func digitsIn(t : Text) : Nat {
      var d = 0;
      for c in t.chars() { if c >= '0' and c <= '9' { d += 1 } };
      d
    };
    // Token made only of digits and phone punctuation, with at least one digit.
    func phoneish(t : Text) : Bool {
      if Text.size(t) == 0 { return false };
      for c in t.chars() {
        if not ((c >= '0' and c <= '9') or c == '(' or c == ')' or c == '-' or c == '.' or c == '+' or c == ',') { return false }
      };
      digitsIn(t) > 0
    };
    func redact(kind : Text) { redactions.add(kind); out.add("[redacted]") };

    var i = 0;
    while i < n {
      let t = tokens[i];
      let lower = t.toLower();
      let trimmed = lower.trimEnd(#char ',').trimEnd(#char '.').trimEnd(#char ')');
      let digitCount = digitsIn(t);

      // Phone numbers split across tokens ("555 123 4567", "(555) 123-4567").
      var j = i;
      var runDigits = 0;
      while j < n and phoneish(tokens[j]) { runDigits += digitsIn(tokens[j]); j += 1 };

      if t.contains(#char '@') and t.contains(#char '.') {
        redact("email");
        i += 1
      } else if t.startsWith(#char '@') {
        redact("social-handle");
        i += 1
      } else if (lower.contains(#text "instagram.com") or lower.contains(#text "facebook.com")
        or lower.contains(#text "twitter.com") or lower.contains(#text "tiktok.com")) {
        redact("social-handle");
        i += 1
      } else if (lower.contains(#text "http://") or lower.contains(#text "https://")
        or lower.startsWith(#text "www.")
        or Option.isSome(tlds.find(func(d) { trimmed.endsWith(#text d) or trimmed.contains(#text (d # "/")) }))) {
        redact("url");
        i += 1
      } else if digitCount >= 7 {
        redact("phone");
        i += 1
      } else if j > i + 1 and runDigits >= 7 {
        redact("phone");
        i := j
      } else if digitCount >= 1 and digitCount == Text.size(t) and Text.size(t) <= 6 and i + 1 < n {
        // Numeric token — look ahead up to 3 tokens for a street-suffix word.
        var k = i + 1;
        var found = false;
        let lookahead = Nat.min(i + 4, n);
        while k < lookahead and not found {
          let cand = tokens[k].trimEnd(#char ',').trimEnd(#char '.').toLower();
          if Option.isSome(suffixes.find(func(s) { s == cand })) { found := true } else { k += 1 }
        };
        if found {
          redact("address");
          i := k + 1
        } else {
          out.add(t);
          i += 1
        }
      } else {
        out.add(t);
        i += 1
      }
    };
    (out.values().join(" "), redactions.toArray())
  };

  // ─── Comps & platform-fee configuration (admin) ─────────────────────────────

  public shared (msg) func setCompsMedian(zipCode : Text, medianCents : Nat, saleCount : Nat) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    compsConfig.add(zipCode, { medianCents; saleCount });
    #ok(())
  };

  public query func getCompsMedian(zipCode : Text) : async ?CompsConfig {
    compsConfig.get(zipCode)
  };

  public shared (msg) func setPlatformFeeCents(cents : Nat) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    if cents == 0 { return #err(#InvalidInput("platform fee must be positive")) };
    platformFeeCents := cents;
    #ok(())
  };

  public query func getPlatformFee() : async Nat { platformFeeCents };

  private func addPricePoint(propertyId : Text, priceCents : Nat) {
    let h = switch fsboPriceHistory.get(propertyId) { case null { [] } case ?h { h } };
    let last = if h.size() == 0 { null } else { ?h[h.size() - 1].priceCents };
    if last == ?priceCents { return };
    let next = h.concat([{ priceCents; recordedAt = Time.now() }]);
    fsboPriceHistory.add(propertyId, if next.size() > MAX_PRICE_POINTS { next.sliceToArray(-MAX_PRICE_POINTS, next.size()) } else { next })
  };

  /// Everything FSBO keeps for a property besides the public listing: run when
  /// the listing comes down, so buyers' contact details don't outlive it.
  private func clearFsboState(propertyId : Text) {
    fsboDrafts.remove(propertyId);
    fsboPriceHistory.remove(propertyId);
    fsboShowings.remove(propertyId);
    fsboOffers.remove(propertyId);
    showingDayWindow.remove(propertyId);
    fsboScoreHidden.remove(propertyId)
  };

  /// The seller of a property's FSBO state: the draft's owner, or the live
  /// listing's homeowner. Queries use it (they can't ask the property canister).
  private func fsboSeller(propertyId : Text) : ?Principal {
    switch fsboListings.get(propertyId) {
      case ?l { ?l.homeowner }
      case null { switch fsboDrafts.get(propertyId) { case ?d { ?d.owner } case null { null } } }
    }
  };

  private func isFsboSeller(propertyId : Text, caller : Principal) : Bool {
    fsboSeller(propertyId) == ?caller
  };

  // ─── Notification outbox ─────────────────────────────────────────────────────

  private func isNotifier(p : Principal) : Bool { Admin.contains(notifierEntries, p) };

  public shared (msg) func addNotifier(p : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    notifierEntries := Admin.add(notifierEntries, p);
    #ok(())
  };

  public shared (msg) func removeNotifier(p : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    notifierEntries := Admin.remove(notifierEntries, p);
    #ok(())
  };

  /// Outbox events with seq > afterSeq, oldest first (at most 200 per call).
  /// Notifiers and admins only.
  public query (msg) func getNotificationEvents(afterSeq : Nat, limit : Nat) : async Result.Result<Notify.Page, Error> {
    if not isNotifier(msg.caller) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    #ok(Notify.page(notifyLog, notifyLatestSeq, afterSeq, limit))
  };

  // ─── Sibling canister IDs (M-5) ─────────────────────────────────────────────

  /// Re-read sibling IDs from icp-cli's PUBLIC_CANISTER_ID:<name> variables;
  /// see Canisters.envId. Runs on install and on every upgrade.
  func syncCanisterIds<system>() {
    propCanisterId := Canisters.envId<system>("property", propCanisterId);
    jobCanisterId := Canisters.envId<system>("job", jobCanisterId);
    reportCanisterId := Canisters.envId<system>("report", reportCanisterId);
    marketCanisterId := Canisters.envId<system>("market", marketCanisterId);
    agentCanisterId := Canisters.envId<system>("agent", agentCanisterId);
    feeCanisterId := Canisters.envId<system>("fee", feeCanisterId);
    photoCanisterId := Canisters.envId<system>("photo", photoCanisterId)
  };
  include BidRequestsMixin(
    nextBidId,
    requestsByHomeowner,
    requests,
    requireActive,
    proposalsFor,
    page,
    scrubText,
    isAdmin,
    requestsIndexes,
    MAX_PROPOSALS_PER_REQUEST,
    openBidRequests,
    tooLong,
    isPropertyOwner,
    windowDaysToNs,
    isWinningAgent,
    MAX_FEED_PAGE,
    MAX_SHORT_TEXT,
    MAX_ADDRESS_TEXT,
    MAX_EMAIL_TEXT
  );
  include PhotoReviewMixin(
    isAdmin,
    photoPropertyOf,
    requireActive,
    photoReviews,
    canManageProperty
  );
  func readAgentCanisterId() : Text { agentCanisterId };
  include ProposalsMixin(
    requireActive,
    tooLong,
    listTooBig,
    readAgentCanisterId,
    requests,
    proposals,
    proposalsByAgent,
    MAX_LONG_TEXT,
    proposalsFor,
    proposalsIndexes,
    compsConfig,
    isAdmin,
    SEAL_REVEAL_COUNT,
    nextProposalId,
    toMasked,
    LETTERS,
    MAX_PROPOSALS_PER_REQUEST,
    scrubbed
  );
  func readFeeCanisterId() : Text { feeCanisterId };
  func readPlatformFeeCents() : Nat { platformFeeCents };
  func readNotifyLatestSeq() : Nat { notifyLatestSeq };
  func writeNotifyLatestSeq(v : Nat) { notifyLatestSeq := v };
  include AwardMixin(
    requireActive,
    readFeeCanisterId,
    proposals,
    readAgentCanisterId,
    isAdmin,
    requests,
    readPlatformFeeCents,
    readNotifyLatestSeq,
    writeNotifyLatestSeq,
    proposalsIndexes,
    proposalsFor,
    requestsIndexes,
    awardedAt,
    notifyLog
  );
  include ThreadsMixin(
    isAdmin,
    requests,
    requireActive,
    proposals,
    scrubText,
    threads,
    nextMessageId,
    MAX_THREAD_MESSAGES
  );
  include FsboMediaMixin(
    requireActive,
    tooLong,
    isAdmin,
    isListingPhotoOf,
    photoPropertyOf,
    listingPhotoOwners,
    listingPhotos,
    MAX_LISTING_PHOTOS,
    listingPhotoProperty,
    listingPanoramaOwners,
    listingPanoramas,
    MAX_LISTING_PANORAMAS,
    MAX_SHORT_TEXT,
    canManageProperty
  );
  func readPropCanisterId() : Text { propCanisterId };
  func readJobCanisterId() : Text { jobCanisterId };
  func readReportCanisterId() : Text { reportCanisterId };
  func readMarketCanisterId() : Text { marketCanisterId };
  include FsboSearchMixin(
    requireActive,
    tooLong,
    listTooBig,
    readPropCanisterId,
    readJobCanisterId,
    readReportCanisterId,
    readMarketCanisterId,
    fsboScoreHidden,
    fsboListings,
    addPricePoint,
    fsboDrafts,
    page,
    fsboPriceHistory,
    MAX_SHORT_TEXT,
    MAX_URL_TEXT,
    FSBO_LIVE_STEP,
    isAdmin,
    clearFsboState,
    MAX_FEED_PAGE,
    MAX_ADDRESS_TEXT
  );
  include FsboSellerMixin(
    requireActive,
    tooLong,
    isAdmin,
    fsboListings,
    fsboDrafts,
    isFsboSeller,
    clearFsboState,
    fsboScoreHidden,
    readPropCanisterId,
    fsboSeller,
    listingPhotoOwners,
    listingPanoramaOwners,
    DAY_NS,
    requestsByProperty,
    MAX_SHORT_TEXT,
    isPropertyOwner,
    addPricePoint,
    readMarketCanisterId,
    listingPhotos,
    listingPanoramas,
    requests,
    readAgentCanisterId,
    closesRecorded,
    awardedAt,
    proposalsFor
  );
  func readShowingRelayEntries() : [Principal] { showingRelayEntries };
  func writeShowingRelayEntries(v : [Principal]) { showingRelayEntries := v };
  func readIsPaused() : Bool { isPaused };
  func readPauseExpiryNs() : ?Int { pauseExpiryNs };
  include FsboShowingsMixin(
    requireActive,
    isAdmin,
    readShowingRelayEntries,
    writeShowingRelayEntries,
    readIsPaused,
    fsboListings,
    fsboShowings,
    readPauseExpiryNs,
    showingDayWindow,
    isFsboSeller,
    tooLong,
    MAX_SHORT_TEXT,
    MAX_EMAIL_TEXT,
    MAX_SHOWINGS_PER_BUYER,
    DAY_NS,
    MAX_SHOWINGS_PER_DAY,
    MAX_SHOWINGS_PER_PROPERTY,
    readNotifyLatestSeq,
    writeNotifyLatestSeq,
    notifyLog
  );
  include FsboOffersMixin(
    tooLong,
    listTooBig,
    fsboOffers,
    isFsboSeller,
    requireActive,
    MAX_COUNTERS_PER_OFFER,
    MAX_SHORT_TEXT,
    MAX_OFFERS_PER_PROPERTY,
    isAdmin,
    MAX_LONG_TEXT
  );
  include AccountDeletionMixin(
    proposals,
    threads,
    requestsByHomeowner,
    proposalsIndexes,
    requests,
    proposalsByAgent,
    fsboListings,
    fsboDrafts,
    fsboShowings,
    listingPhotoOwners,
    listingPanoramaOwners,
    requireActive,
    readFeeCanisterId,
    proposalsFor,
    requestsIndexes,
    clearFsboState,
    listingPhotoProperty,
    photoReviews,
    listingPhotos,
    listingPanoramas
  );
  func writePropCanisterId(v : Text) { propCanisterId := v };
  func writeJobCanisterId(v : Text) { jobCanisterId := v };
  func writeReportCanisterId(v : Text) { reportCanisterId := v };
  func writeMarketCanisterId(v : Text) { marketCanisterId := v };
  func writeAgentCanisterId(v : Text) { agentCanisterId := v };
  func writeFeeCanisterId(v : Text) { feeCanisterId := v };
  func readPhotoCanisterId() : Text { photoCanisterId };
  func writePhotoCanisterId(v : Text) { photoCanisterId := v };
  func readMaxUpdatesPerMin() : Nat { maxUpdatesPerMin };
  func writeMaxUpdatesPerMin(v : Nat) { maxUpdatesPerMin := v };
  func readAdminInitialized() : Bool { adminInitialized };
  func writeAdminInitialized(v : Bool) { adminInitialized := v };
  func readAdminListEntries() : [Principal] { adminListEntries };
  func writeAdminListEntries(v : [Principal]) { adminListEntries := v };
  func writeIsPaused(v : Bool) { isPaused := v };
  func writePauseExpiryNs(v : ?Int) { pauseExpiryNs := v };
  func readBootstrapNonce() : ?Text { bootstrapNonce };
  func writeBootstrapNonce(v : ?Text) { bootstrapNonce := v };
  include AdminMixin(
    isAdmin,
    readPropCanisterId,
    writePropCanisterId,
    readJobCanisterId,
    writeJobCanisterId,
    readReportCanisterId,
    writeReportCanisterId,
    readMarketCanisterId,
    writeMarketCanisterId,
    readAgentCanisterId,
    writeAgentCanisterId,
    readFeeCanisterId,
    writeFeeCanisterId,
    readPhotoCanisterId,
    writePhotoCanisterId,
    readMaxUpdatesPerMin,
    writeMaxUpdatesPerMin,
    readAdminInitialized,
    writeAdminInitialized,
    readAdminListEntries,
    writeAdminListEntries,
    readIsPaused,
    writeIsPaused,
    readPauseExpiryNs,
    writePauseExpiryNs,
    requests,
    readBootstrapNonce,
    writeBootstrapNonce,
    proposals
  );
  syncCanisterIds<system>()
}
