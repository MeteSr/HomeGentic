import Map "mo:core/Map";

// First migration: the chain starts from an empty canister (mainnet held no
// data when the chain was adopted). Types are inlined from the stable
// signature moc generates, so this file never depends on project code.
module {
  type FeeRecord =
    {
      agentId : Principal;
      amountCents : Nat;
      createdAt : Int;
      homeownerId : Principal;
      id : Text;
      proposalId : Text;
      requestId : Text;
      status : FeeStatus;
      updatedAt : Int
    };
  type FeeStatus = {#Invoiced; #Owed; #Paid; #Waived};
  type ReferralBid =
    {
      bidAt : Int;
      bidCents : Nat;
      contractor : Principal;
      homeowner : Principal;
      propertyId : Text;
      quoteId : Text;
      requestId : Text;
      serviceType : Text
    };
  type ReferralCard =
    {
      agreedAt : Int;
      brand : Text;
      customerId : Text;
      last4 : Text;
      paymentMethodId : Text;
      termsVersion : Text
    };
  type ReferralFeeStatus =
    {#Due; #Paid; #PaymentFailed; #Pending; #Waived};
  type ReferralFee =
    {
      acceptedAt : ?Int;
      bidCents : Nat;
      contractor : Principal;
      createdAt : Int;
      dueAt : ?Int;
      failedAt : ?Int;
      feeCents : Nat;
      homeowner : Principal;
      id : Text;
      jobId : ?Text;
      payUrl : Text;
      paymentRef : Text;
      propertyId : Text;
      quoteId : Text;
      reason : Text;
      requestId : Text;
      serviceType : Text;
      status : ReferralFeeStatus;
      updatedAt : Int
    };

  type OldActor = {};
  type NewActor = {
    var adminEntries : [Principal];
    var adminInitialized : Bool;
    var bootstrapNonce : ?Text;
    feeByRequest : Map.Map<Text, Text>;
    var feeCounter : Nat;
    fees : Map.Map<Text, FeeRecord>;
    inAppHolds : Map.Map<Text, Int>;
    var isPaused : Bool;
    var jobCanisterId : Text;
    var listingCanisterId : Text;
    var maxUpdatesPerMin : Nat;
    var pauseExpiryNs : ?Int;
    platformFeePayments : Map.Map<Text, Text>;
    var quoteCanisterId : Text;
    referralBids : Map.Map<Text, ReferralBid>;
    referralCards : Map.Map<Principal, ReferralCard>;
    var referralCounter : Nat;
    referralFeeByJob : Map.Map<Text, Text>;
    referralFeeByQuote : Map.Map<Text, Text>;
    referralFees : Map.Map<Text, ReferralFee>;
    var referralRelayEntries : [Principal];
    updateCallLimits : Map.Map<Text, (Nat, Int)>;
  };

  public func migration(_ : OldActor) : NewActor {
    {
      var adminEntries = [];
      var adminInitialized = false;
      var bootstrapNonce = null;
      feeByRequest = Map.empty();
      var feeCounter = 0;
      fees = Map.empty();
      inAppHolds = Map.empty();
      var isPaused = false;
      var jobCanisterId = "";
      var listingCanisterId = "";
      var maxUpdatesPerMin = 30;
      var pauseExpiryNs = null;
      platformFeePayments = Map.empty();
      var quoteCanisterId = "";
      referralBids = Map.empty();
      referralCards = Map.empty();
      var referralCounter = 0;
      referralFeeByJob = Map.empty();
      referralFeeByQuote = Map.empty();
      referralFees = Map.empty();
      var referralRelayEntries = [];
      updateCallLimits = Map.empty();
    };
  };
};
