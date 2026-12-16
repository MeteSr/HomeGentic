import Map "mo:core/Map";

// First migration: the chain starts from an empty canister (mainnet held no
// data when the chain was adopted). Types are inlined from the stable
// signature moc generates, so this file never depends on project code.
module {
  type AgentStamp = {agent : Principal; at : Int; name : Text};
  type CheckoutAttempt =
    {
      checkoutRef : Text;
      method : JobPaymentMethod;
      recordedAt : Int;
      referralFeeCents : Nat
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
  type JobPaymentMethod = {#Bank; #Card};
  type JobPaymentStatus = {#Failed; #Paid; #Processing; #Started};
  type JobPayment =
    {
      amountCents : Nat;
      bidCents : Nat;
      checkoutRef : Text;
      contractor : Principal;
      createdAt : Int;
      homeowner : Principal;
      method : JobPaymentMethod;
      paymentRef : Text;
      platformFeeCents : Nat;
      quoteId : Text;
      referralFeeCents : Nat;
      requestId : Text;
      status : JobPaymentStatus;
      updatedAt : Int
    };
  type PayoutAccount =
    {
      accountId : Text;
      payoutsEnabled : Bool;
      transfersActive : Bool;
      updatedAt : Int
    };
  type QuoteRequest =
    {
      closeAt : ?Int;
      createdAt : Int;
      description : Text;
      homeowner : Principal;
      id : Text;
      maxBids : ?Nat;
      minJobsCompleted : ?Nat;
      minReviews : ?Nat;
      minTrustScore : ?Nat;
      propertyId : Text;
      serviceType : ServiceType;
      status : RequestStatus;
      urgency : UrgencyLevel;
      zipCode : ?Text
    };
  type QuoteStatus = {#Accepted; #Expired; #Pending; #Rejected};
  type Quote =
    {
      amount : Nat;
      contractor : Principal;
      createdAt : Int;
      id : Text;
      requestId : Text;
      status : QuoteStatus;
      timeline : Nat;
      validUntil : Int
    };
  type RequestStatus =
    {#Accepted; #Cancelled; #Closed; #Open; #Quoted};
  type RevealedBid =
    {
      amountCents : Nat;
      contractor : Principal;
      id : Text;
      isWinner : Bool;
      requestId : Text;
      submittedAt : Int;
      timelineDays : Nat
    };
  type SealedBid =
    {
      ciphertext : [Nat8];
      contractor : Principal;
      id : Text;
      requestId : Text;
      submittedAt : Int;
      timelineDays : Nat
    };
  type ServiceType =
    {
      #BathroomRemodel;
      #Concrete;
      #Drywall;
      #Electrical;
      #Fencing;
      #Flooring;
      #Foundation;
      #GeneralHandyman;
      #Gutters;
      #HVAC;
      #Insulation;
      #KitchenRemodel;
      #Landscaping;
      #Other;
      #Painting;
      #Pest;
      #Plumbing;
      #Pool;
      #Roofing;
      #Solar;
      #Windows
    };
  type UrgencyLevel = {#Emergency; #High; #Low; #Medium};
  type UsageCategory = {#Electric; #Gas; #Water};
  type UsageMonth = {amountCents : Nat; month : Text; usage : ?Float};
  type UsageSeries =
    {
      category : UsageCategory;
      months : [UsageMonth];
      unit : ?Text
    };
  type UsageSummary =
    {asOf : Text; series : [UsageSeries]};
  type VisitBooking =
    {
      booked : ?VisitSlot;
      note : Text;
      offered : [VisitSlot];
      quoteId : Text;
      requestId : Text;
      status : VisitStatus;
      updatedAt : Int
    };
  type VisitSlot = {endsAt : Int; startsAt : Int};
  type VisitStatus =
    {#Booked; #Cancelled; #NewTimesRequested; #TimesOffered};

  type OldActor = {};
  type NewActor = {
    var adminListEntries : [Principal];
    agentOffersOff : Map.Map<Principal, Int>;
    var bootstrapNonce : ?Text;
    checkoutAttempts : Map.Map<Text, [CheckoutAttempt]>;
    var contrCanisterId : Text;
    contractorRateLimits : Map.Map<Principal, (Nat, Int)>;
    var feeCanisterId : Text;
    homeSellers : Map.Map<Text, [Principal]>;
    var isPaused : Bool;
    jobPayments : Map.Map<Text, JobPayment>;
    var maxUpdatesPerMin : Nat;
    var notifierEntries : [Principal];
    var notifyLatestSeq : Nat;
    notifyLog : Map.Map<Nat, Event>;
    var pauseExpiryNs : ?Int;
    var payCanisterId : Text;
    var paymentRelayEntries : [Principal];
    payoutAccounts : Map.Map<Principal, PayoutAccount>;
    var propCanisterId : Text;
    var quoteCounter : Nat;
    quoteSentByAgent : Map.Map<Text, AgentStamp>;
    quotes : Map.Map<Text, Quote>;
    var reqCounter : Nat;
    requestSubtypes : Map.Map<Text, Text>;
    requests : Map.Map<Text, QuoteRequest>;
    revealedBids : Map.Map<Text, [RevealedBid]>;
    var sealedBidCounter : Nat;
    sealedBids : Map.Map<Text, SealedBid>;
    sealedBidsByContractor : Map.Map<Text, Text>;
    sealedBidsByRequest : Map.Map<Text, [Text]>;
    updateCallLimits : Map.Map<Text, (Nat, Int)>;
    usageSummaries : Map.Map<Text, UsageSummary>;
    var vetkdKeyName : Text;
    visitBookings : Map.Map<Text, VisitBooking>;
    visitOfferedByAgent : Map.Map<Text, AgentStamp>;
  };

  public func migration(_ : OldActor) : NewActor {
    {
      var adminListEntries = [];
      agentOffersOff = Map.empty();
      var bootstrapNonce = null;
      checkoutAttempts = Map.empty();
      var contrCanisterId = "";
      contractorRateLimits = Map.empty();
      var feeCanisterId = "";
      homeSellers = Map.empty();
      var isPaused = false;
      jobPayments = Map.empty();
      var maxUpdatesPerMin = 30;
      var notifierEntries = [];
      var notifyLatestSeq = 0;
      notifyLog = Map.empty();
      var pauseExpiryNs = null;
      var payCanisterId = "";
      var paymentRelayEntries = [];
      payoutAccounts = Map.empty();
      var propCanisterId = "";
      var quoteCounter = 0;
      quoteSentByAgent = Map.empty();
      quotes = Map.empty();
      var reqCounter = 0;
      requestSubtypes = Map.empty();
      requests = Map.empty();
      revealedBids = Map.empty();
      var sealedBidCounter = 0;
      sealedBids = Map.empty();
      sealedBidsByContractor = Map.empty();
      sealedBidsByRequest = Map.empty();
      updateCallLimits = Map.empty();
      usageSummaries = Map.empty();
      var vetkdKeyName = "test_key_1";
      visitBookings = Map.empty();
      visitOfferedByAgent = Map.empty();
    };
  };
};
