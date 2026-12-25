/// Types of the listing canister, shared by main.mo and its mixins.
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
import Index "../shared/Index";
import Notify "../shared/Notify";
import Uuid "../shared/Uuid";
import RateLimit "../shared/RateLimit";
import Admin "../shared/Admin";
import Canisters "../shared/Canisters";
import Inspect "../shared/Inspect";
import Errors "../shared/Errors";

module {
  public type BidRequestStatus = { #Open; #Awarded; #Cancelled };

  public type ProposalStatus = { #Pending; #Accepted; #Rejected; #Withdrawn };

  public type WindowDays = { #Three; #Seven; #Fourteen };

  public type MessageRole = { #seller; #agent };

  public type Error = Errors.Common or {
    #AlreadyCancelled;
    #DeadlinePassed;
    #SlotsFull
  };

  public type PanoramaEntry = {
    roomLabel : Text;
    photoId : Text
  };

  public type ListingBidRequest = {
    id : Text;
    propertyId : Text;
    homeowner : Principal;
    address : Text; // never exposed to agents pre-award (invariant 01)
    city : Text;
    county : Text;
    zipCode : Text;
    homeownerEmail : Text; // never exposed to agents pre-award (invariant 01)
    beds : ?Nat;
    baths : ?Nat;
    sqft : ?Nat;
    targetListDate : Time.Time;
    desiredSalePrice : ?Nat;
    notes : Text;
    windowDays : WindowDays;
    bidDeadline : Time.Time;
    status : BidRequestStatus;
    feePaid : Bool;
    createdAt : Time.Time
  };

  /// Non-identifying view for the agent browse feed (A2). No address, no email.
  public type BidRequestSummary = {
    id : Text;
    city : Text;
    county : Text;
    zipCode : Text;
    beds : ?Nat;
    baths : ?Nat;
    sqft : ?Nat;
    targetListDate : Time.Time;
    desiredSalePrice : ?Nat;
    notes : Text;
    windowDays : WindowDays;
    bidDeadline : Time.Time;
    status : BidRequestStatus;
    proposalCount : Nat;
    openSlots : Nat;
    createdAt : Time.Time
  };

  /// Server-computed at bid time, snapshotted — never re-ranked live off a
  /// changing agent record (state-management note in the design handoff).
  public type DerivedSignals = {
    estNetToSellerCents : Nat;
    pctVsCompsBps : Int; // signed basis points vs. local comps median
    overCompFlag : Bool; // suggestedList > comps median * 1.04
    thinCompsFlag : Bool // comps sale count < 8
  };

  /// Snapshot of the agent's own record at bid time (v1 approximation — pulled
  /// from the agent canister's aggregate stats; per-zip MLS granularity is a
  /// real data-source dependency called out as an open question, not built here).
  public type AgentRecordSnapshot = {
    closedInZip : Nat;
    avgDom : Nat;
    saleToListRatioBps : Nat;
    withdrawnUnsold : Nat;
    commitmentsUnmet : Nat
  };

  public type ListingProposal = {
    id : Text;
    requestId : Text;
    agentId : Principal;
    agentName : Text;
    agentEmail : Text;
    agentBrokerage : Text;
    letter : Text; // stable "A".."E", assigned on submit
    commissionBps : Nat;
    suggestedListCents : Nat;
    cmaSummary : Text;
    marketingPlan : Text;
    marketingCommitments : [Text];
    estimatedDaysOnMarket : Nat;
    includedServices : [Text];
    validUntil : Time.Time;
    coverLetter : Text;
    status : ProposalStatus;
    derived : DerivedSignals;
    agentRecord : AgentRecordSnapshot;
    createdAt : Time.Time
  };

  /// A bid without its terms: what the email Worker needs to decide who to
  /// mail (relayGetProposalStatuses).
  public type ProposalStatusView = {
    id : Text;
    requestId : Text;
    letter : Text;
    agentId : Principal;
    status : ProposalStatus;
    createdAt : Time.Time
  };

  /// What a homeowner (pre-award) or a non-bidding agent may see: letter, no name.
  public type MaskedProposal = {
    id : Text;
    requestId : Text;
    letter : Text;
    commissionBps : Nat;
    suggestedListCents : Nat;
    cmaSummary : Text;
    marketingPlan : Text;
    marketingCommitments : [Text];
    estimatedDaysOnMarket : Nat;
    status : ProposalStatus;
    derived : DerivedSignals;
    agentRecord : AgentRecordSnapshot;
    isMine : Bool;
    agentName : ?Text;
    agentEmail : ?Text;
    agentBrokerage : ?Text;
    createdAt : Time.Time
  };

  public type Message = {
    id : Text;
    proposalId : Text;
    authorRole : MessageRole;
    scrubbedBody : Text;
    redactions : [Text];
    sentAt : Time.Time
  };

  public type CompsConfig = {
    medianCents : Nat;
    saleCount : Nat
  };

  public type PhotoReviewState = {
    flagged : Bool;
    reviewed : Bool
  };

  public type Metrics = {
    totalRequests : Nat;
    openRequests : Nat;
    awardedRequests : Nat;
    totalProposals : Nat;
    isPaused : Bool
  };

  /// Denormalised record written by the homeowner when they activate FSBO mode.
  /// Returned verbatim by listActiveFsboListings() for the public buyer search.
  /// Unrelated to the Bid to List marketplace above — a separate feature.
  public type PublicFsboListing = {
    propertyId : Text;
    homeowner : Principal;
    listPriceCents : Nat;
    activatedAt : Time.Time;
    address : Text;
    city : Text;
    state : Text;
    zipCode : Text;
    propertyType : Text;
    yearBuilt : Nat;
    squareFeet : Nat;
    bedrooms : Nat;
    bathrooms : Nat;
    verificationLevel : Text;
    score : ?Nat;
    verifiedJobCount : Nat;
    description : ?Text;
    photoUrl : ?Text;
    hasPublicReport : Bool;
    systemHighlights : [Text]
  };

  /// The seller's own FSBO state for a property, before and after it goes
  /// live: the asking price and description they set, and which setup step
  /// they're on (1 price, 2 report, 3 go live, 4 live). Seller-only.
  public type FsboDraft = {
    owner : Principal;
    listPriceCents : Nat;
    description : ?Text;
    step : Nat;
    startedAt : Time.Time;
    updatedAt : Time.Time
  };

  public type FsboPricePoint = { priceCents : Nat; recordedAt : Time.Time };

  public type ShowingStatus = { #Pending; #Accepted; #Declined; #AlternateProposed };

  /// A buyer's request to see a live FSBO listing. `contact` is the email or
  /// phone the buyer typed; the seller replies to them directly.
  public type ShowingRequest = {
    id : Text;
    propertyId : Text;
    requester : Principal;
    name : Text;
    contact : Text;
    preferredTime : Text;
    createdAt : Time.Time;
    status : ShowingStatus;
    alternateTime : ?Text
  };

  public type ShowingResponse = { #Accept; #Decline; #ProposeAlternate : Text };

  public type FsboOfferStatus = { #Active; #Countered; #Accepted; #Rejected };

  public type FsboCounter = {
    id : Text;
    amountCents : Nat;
    notes : Text;
    fromSeller : Bool;
    createdAt : Time.Time
  };

  /// An offer the seller received and logged (buyers make offers outside the
  /// app, on paper or through their agent). Seller-only.
  public type FsboOffer = {
    id : Text;
    propertyId : Text;
    buyerName : Text;
    offerAmountCents : Nat;
    earnestMoneyCents : Nat;
    contingencies : [Text];
    closeDate : Time.Time;
    hasEscalationClause : Bool;
    status : FsboOfferStatus;
    loggedAt : Time.Time;
    counters : [FsboCounter]
  };

  public type FsboOfferInput = {
    buyerName : Text;
    offerAmountCents : Nat;
    earnestMoneyCents : Nat;
    contingencies : [Text];
    closeDate : Time.Time;
    hasEscalationClause : Bool
  };

  /// Stored values the mixins read and change (main.mo passes the record to each).
  public type CanisterIds = {
    var agentCanisterId : Text;
    var feeCanisterId : Text;
    var propCanisterId : Text;
    var jobCanisterId : Text;
    var reportCanisterId : Text;
    var marketCanisterId : Text;
    var photoCanisterId : Text
  };

  /// Stored values the mixins read and change (main.mo passes the record to each).
  public type Settings = {
    var platformFeeCents : Nat;
    var showingRelayEntries : [Principal];
    var isPaused : Bool;
    var pauseExpiryNs : ?Int;
    var maxUpdatesPerMin : Nat;
    var adminInitialized : Bool;
    var adminListEntries : [Principal];
    var bootstrapNonce : ?Text;
    /// The Bid to List email Worker: reads bid ids, bidders and statuses
    /// (relayGetProposalStatuses) and the request it mails about, never terms.
    var bidStatusReaderEntries : [Principal]
  };

  /// A brokerage affiliated with HomeGentic's broker of record (one the same
  /// person owns or runs). Sellers are told when one bids on their listing.
  public type AffiliatedBrokerage = {
    licenseNumber : Text;
    name : Text
  };

  /// Bid to List's own licensing: it stays closed until HomeGentic's
  /// brokerage licence is set and an admin opens it.
  public type BidToListConfig = {
    var open : Bool;
    var brokerageName : Text;
    var brokerageLicense : Text;
    var brokerOfRecord : Text;
    var affiliates : [AffiliatedBrokerage]
  };

  public type BidToListInfo = {
    open : Bool;
    brokerageName : Text;
    brokerageLicense : Text;
    brokerOfRecord : Text;
    affiliatedBrokerages : [AffiliatedBrokerage]
  };

  /// The bidder's brokerage as the agent canister gave it (agent.bidderBrokerage):
  /// verified, and the agent approved by its broker.
  public type BidderBrokerage = {
    licenseNumber : Text;
    name : Text;
    broker : Principal;
    billingEmail : Text
  };

  /// Stored values the mixins read and change (main.mo passes the record to each).
  public type Counters = {
    var notifyLatestSeq : Nat
  }
}
