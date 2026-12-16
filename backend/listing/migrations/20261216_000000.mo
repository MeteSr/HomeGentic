import Map "mo:core/Map";

// First migration: the chain starts from an empty canister (mainnet held no
// data when the chain was adopted). Types are inlined from the stable
// signature moc generates, so this file never depends on project code.
module {
  type AgentRecordSnapshot =
    {
      avgDom : Nat;
      closedInZip : Nat;
      commitmentsUnmet : Nat;
      saleToListRatioBps : Nat;
      withdrawnUnsold : Nat
    };
  type BidRequestStatus = {#Awarded; #Cancelled; #Open};
  type CompsConfig = {medianCents : Nat; saleCount : Nat};
  type DerivedSignals =
    {
      estNetToSellerCents : Nat;
      overCompFlag : Bool;
      pctVsCompsBps : Int;
      thinCompsFlag : Bool
    };
  type Event =
    {
      createdAt : Int;
      kind : Text;
      recipient : ?Principal;
      refId : Text;
      seq : Nat;
      summary : Text
    };
  type FsboCounter =
    {
      amountCents : Nat;
      createdAt : Int;
      fromSeller : Bool;
      id : Text;
      notes : Text
    };
  type FsboDraft =
    {
      description : ?Text;
      listPriceCents : Nat;
      owner : Principal;
      startedAt : Int;
      step : Nat;
      updatedAt : Int
    };
  type FsboOfferStatus = {#Accepted; #Active; #Countered; #Rejected};
  type FsboOffer =
    {
      buyerName : Text;
      closeDate : Int;
      contingencies : [Text];
      counters : [FsboCounter];
      earnestMoneyCents : Nat;
      hasEscalationClause : Bool;
      id : Text;
      loggedAt : Int;
      offerAmountCents : Nat;
      propertyId : Text;
      status : FsboOfferStatus
    };
  type FsboPricePoint =
    {priceCents : Nat; recordedAt : Int};
  type ListingBidRequest =
    {
      address : Text;
      baths : ?Nat;
      beds : ?Nat;
      bidDeadline : Int;
      city : Text;
      county : Text;
      createdAt : Int;
      desiredSalePrice : ?Nat;
      feePaid : Bool;
      homeowner : Principal;
      homeownerEmail : Text;
      id : Text;
      notes : Text;
      propertyId : Text;
      sqft : ?Nat;
      status : BidRequestStatus;
      targetListDate : Int;
      windowDays : WindowDays;
      zipCode : Text
    };
  type ListingProposal =
    {
      agentBrokerage : Text;
      agentEmail : Text;
      agentId : Principal;
      agentName : Text;
      agentRecord : AgentRecordSnapshot;
      cmaSummary : Text;
      commissionBps : Nat;
      coverLetter : Text;
      createdAt : Int;
      derived : DerivedSignals;
      estimatedDaysOnMarket : Nat;
      id : Text;
      includedServices : [Text];
      letter : Text;
      marketingCommitments : [Text];
      marketingPlan : Text;
      requestId : Text;
      status : ProposalStatus;
      suggestedListCents : Nat;
      validUntil : Int
    };
  type MessageRole = {#agent; #seller};
  type Message =
    {
      authorRole : MessageRole;
      id : Text;
      proposalId : Text;
      redactions : [Text];
      scrubbedBody : Text;
      sentAt : Int
    };
  type PanoramaEntry = {photoId : Text; roomLabel : Text};
  type PhotoReviewState = {flagged : Bool; reviewed : Bool};
  type ProposalStatus = {#Accepted; #Pending; #Rejected; #Withdrawn};
  type PublicFsboListing =
    {
      activatedAt : Int;
      address : Text;
      bathrooms : Nat;
      bedrooms : Nat;
      city : Text;
      description : ?Text;
      hasPublicReport : Bool;
      homeowner : Principal;
      listPriceCents : Nat;
      photoUrl : ?Text;
      propertyId : Text;
      propertyType : Text;
      score : ?Nat;
      squareFeet : Nat;
      state : Text;
      systemHighlights : [Text];
      verificationLevel : Text;
      verifiedJobCount : Nat;
      yearBuilt : Nat;
      zipCode : Text
    };
  type ShowingRequest =
    {
      alternateTime : ?Text;
      contact : Text;
      createdAt : Int;
      id : Text;
      name : Text;
      preferredTime : Text;
      propertyId : Text;
      requester : Principal;
      status : ShowingStatus
    };
  type ShowingStatus =
    {#Accepted; #AlternateProposed; #Declined; #Pending};
  type WindowDays = {#Fourteen; #Seven; #Three};

  type OldActor = {};
  type NewActor = {
    var adminInitialized : Bool;
    var adminListEntries : [Principal];
    var agentCanisterId : Text;
    awardedAt : Map.Map<Text, Int>;
    var bidCounter : Nat;
    var bootstrapNonce : ?Text;
    closesRecorded : Map.Map<Text, ()>;
    compsConfig : Map.Map<Text, CompsConfig>;
    var feeCanisterId : Text;
    fsboDrafts : Map.Map<Text, FsboDraft>;
    fsboListings : Map.Map<Text, PublicFsboListing>;
    fsboOffers : Map.Map<Text, [FsboOffer]>;
    fsboPriceHistory : Map.Map<Text, [FsboPricePoint]>;
    fsboScoreHidden : Map.Map<Text, ()>;
    fsboShowings : Map.Map<Text, [ShowingRequest]>;
    var isPaused : Bool;
    var jobCanisterId : Text;
    listingPanoramaOwners : Map.Map<Text, Principal>;
    listingPanoramas : Map.Map<Text, [PanoramaEntry]>;
    listingPhotoOwners : Map.Map<Text, Principal>;
    listingPhotoProperty : Map.Map<Text, Text>;
    listingPhotos : Map.Map<Text, [Text]>;
    var marketCanisterId : Text;
    var maxUpdatesPerMin : Nat;
    var messageCounter : Nat;
    var notifierEntries : [Principal];
    var notifyLatestSeq : Nat;
    notifyLog : Map.Map<Nat, Event>;
    var pauseExpiryNs : ?Int;
    var photoCanisterId : Text;
    photoReviews : Map.Map<Text, PhotoReviewState>;
    var platformFeeCents : Nat;
    var propCanisterId : Text;
    var proposalCounter : Nat;
    proposals : Map.Map<Text, ListingProposal>;
    var reportCanisterId : Text;
    requests : Map.Map<Text, ListingBidRequest>;
    showingDayWindow : Map.Map<Text, (Nat, Int)>;
    var showingRelayEntries : [Principal];
    threads : Map.Map<Text, [Message]>;
    updateCallLimits : Map.Map<Text, (Nat, Int)>;
  };

  public func migration(_ : OldActor) : NewActor {
    {
      var adminInitialized = false;
      var adminListEntries = [];
      var agentCanisterId = "";
      awardedAt = Map.empty();
      var bidCounter = 0;
      var bootstrapNonce = null;
      closesRecorded = Map.empty();
      compsConfig = Map.empty();
      var feeCanisterId = "";
      fsboDrafts = Map.empty();
      fsboListings = Map.empty();
      fsboOffers = Map.empty();
      fsboPriceHistory = Map.empty();
      fsboScoreHidden = Map.empty();
      fsboShowings = Map.empty();
      var isPaused = false;
      var jobCanisterId = "";
      listingPanoramaOwners = Map.empty();
      listingPanoramas = Map.empty();
      listingPhotoOwners = Map.empty();
      listingPhotoProperty = Map.empty();
      listingPhotos = Map.empty();
      var marketCanisterId = "";
      var maxUpdatesPerMin = 30;
      var messageCounter = 0;
      var notifierEntries = [];
      var notifyLatestSeq = 0;
      notifyLog = Map.empty();
      var pauseExpiryNs = null;
      var photoCanisterId = "";
      photoReviews = Map.empty();
      var platformFeeCents = 39900;
      var propCanisterId = "";
      var proposalCounter = 0;
      proposals = Map.empty();
      var reportCanisterId = "";
      requests = Map.empty();
      showingDayWindow = Map.empty();
      var showingRelayEntries = [];
      threads = Map.empty();
      updateCallLimits = Map.empty();
    };
  };
};
