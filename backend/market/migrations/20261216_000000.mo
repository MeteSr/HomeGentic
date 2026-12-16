import Set "mo:core/Set";
import Map "mo:core/Map";

// First migration: the chain starts from an empty canister (mainnet held no
// data when the chain was adopted). Types are inlined from the stable
// signature moc generates, so this file never depends on project code.
module {
  type MarketSnapshot =
    {
      marketTrend : {#Declining; #Rising; #Stable};
      medianDaysOnMarket : Nat;
      medianSaleCents : Nat;
      pricePerSqFtCents : Nat;
      recordedAt : Int;
      zipCode : Text
    };
  type Set__195681557<T> = Set__29061695<T>;
  type Set__29061695<T> =
    Set.Set<T>;
  type StoredScore =
    {score : Nat; updatedAt : Int; zipCode : Text};

  type OldActor = {};
  type NewActor = {
    var adminListEntries : [Principal];
    var bootstrapNonce : ?Text;
    deriveLimits : Map.Map<Principal, (Nat, Int)>;
    var isPaused : Bool;
    var jobCanisterId : Text;
    var listingCanisterId : Text;
    var maxUpdatesPerMin : Nat;
    var pauseExpiryNs : ?Int;
    var propCanisterId : Text;
    var reportCanisterId : Text;
    scoreStore : Map.Map<Principal, StoredScore>;
    snapshots : Map.Map<Text, MarketSnapshot>;
    updateCallLimits : Map.Map<Text, (Nat, Int)>;
    var vetkdKeyName : Text;
    zipIndex : Map.Map<Text, [Principal]>;
    zipMembers : Map.Map<Text, Set__195681557<Principal>>;
  };

  public func migration(_ : OldActor) : NewActor {
    {
      var adminListEntries = [];
      var bootstrapNonce = null;
      deriveLimits = Map.empty();
      var isPaused = false;
      var jobCanisterId = "";
      var listingCanisterId = "";
      var maxUpdatesPerMin = 30;
      var pauseExpiryNs = null;
      var propCanisterId = "";
      var reportCanisterId = "";
      scoreStore = Map.empty();
      snapshots = Map.empty();
      updateCallLimits = Map.empty();
      var vetkdKeyName = "test_key_1";
      zipIndex = Map.empty();
      zipMembers = Map.empty();
    };
  };
};
