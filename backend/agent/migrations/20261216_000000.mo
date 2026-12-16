import Map "mo:core/Map";

// First migration: the chain starts from an empty canister (mainnet held no
// data when the chain was adopted). Types are inlined from the stable
// signature moc generates, so this file never depends on project code.
module {
  type AgentProfile =
    {
      avgDaysOnMarket : Nat;
      bio : Text;
      brokerage : Text;
      cardOnFile : Bool;
      county : Text;
      createdAt : Int;
      email : Text;
      id : Principal;
      isVerified : Bool;
      lastVerifiedAt : Int;
      licenseNumber : Text;
      licenseState : Text;
      listingsLast12Months : Nat;
      name : Text;
      phone : Text;
      serviceCities : [Text];
      updatedAt : Int
    };
  type AgentReview =
    {
      agentId : Principal;
      comment : Text;
      createdAt : Int;
      id : Text;
      rating : Nat;
      reviewerPrincipal : Principal;
      transactionId : Text
    };

  type OldActor = {};
  type NewActor = {
    var adminEntries : [Principal];
    var adminInitialized : Bool;
    var bootstrapNonce : ?Text;
    var contactReaders : [Principal];
    var isPaused : Bool;
    var listingCanisterId : Text;
    var maxUpdatesPerMin : Nat;
    var pauseExpiryNs : ?Int;
    profiles : Map.Map<Principal, AgentProfile>;
    reviewByTransaction : Map.Map<Text, Text>;
    var reviewCounter : Nat;
    reviewDedup : Map.Map<Text, Bool>;
    reviewRateLimits : Map.Map<Text, (Nat, Int)>;
    reviews : Map.Map<Text, AgentReview>;
    updateCallLimits : Map.Map<Text, (Nat, Int)>;
  };

  public func migration(_ : OldActor) : NewActor {
    {
      var adminEntries = [];
      var adminInitialized = false;
      var bootstrapNonce = null;
      var contactReaders = [];
      var isPaused = false;
      var listingCanisterId = "";
      var maxUpdatesPerMin = 30;
      var pauseExpiryNs = null;
      profiles = Map.empty();
      reviewByTransaction = Map.empty();
      var reviewCounter = 0;
      reviewDedup = Map.empty();
      reviewRateLimits = Map.empty();
      reviews = Map.empty();
      updateCallLimits = Map.empty();
    };
  };
};
