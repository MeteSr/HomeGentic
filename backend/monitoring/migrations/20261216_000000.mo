import Map "mo:core/Map";

// First migration: the chain starts from an empty canister (mainnet held no
// data when the chain was adopted). Types are inlined from the stable
// signature moc generates, so this file never depends on project code.
module {
  type AlertCategory =
    {#Cycles; #ErrorRate; #Memory; #Milestone; #ResponseTime; #Stale; #TopUp};
  type AlertSeverity = {#Critical; #Info; #Warning};
  type Alert =
    {
      canisterId : ?Principal;
      category : AlertCategory;
      createdAt : Int;
      id : Text;
      message : Text;
      resolved : Bool;
      resolvedAt : ?Int;
      severity : AlertSeverity
    };
  type CanisterMetrics =
    {
      avgResponseTimeMs : Nat;
      canisterId : Principal;
      cyclesBalance : Nat;
      cyclesBurned : Nat;
      errorCount : Nat;
      memoryBytes : Nat;
      memoryCapacity : Nat;
      requestCount : Nat;
      updatedAt : Int
    };
  type ErrorSummary =
    {
      count : Nat;
      errorType : Text;
      fingerprint : Text;
      firstSeen : Int;
      lastSeen : Int;
      message : Text;
      release : ?Text;
      resolved : Bool;
      tierCounts : [(Text, Nat)]
    };
  type MethodCyclesSummary =
    {avgCycles : Nat; lastUpdatedAt : Int; method : Text; sampleCount : Nat};
  type TrackedCanister = {id : Principal; name : Text};

  type OldActor = {};
  type NewActor = {
    var adminListEntries : [Principal];
    var alertCounter : Nat;
    alerts : Map.Map<Text, Alert>;
    var bootstrapNonce : ?Text;
    canisterMetrics : Map.Map<Principal, CanisterMetrics>;
    cyclesPerCall : Map.Map<Text, MethodCyclesSummary>;
    frontendErrors : Map.Map<Text, ErrorSummary>;
    var isPaused : Bool;
    var jobCanisterId : Text;
    var lowCycleThresholdT : Nat;
    var maxUpdatesPerMin : Nat;
    var pauseExpiryNs : ?Int;
    var paymentCanisterId : Text;
    var propCanisterId : Text;
    var quoteCanisterId : Text;
    var reporterEntries : [Principal];
    serviceErrors : Map.Map<Text, ErrorSummary>;
    var trackedCanisterEntries : [TrackedCanister];
    updateCallLimits : Map.Map<Text, (Nat, Int)>;
  };

  public func migration(_ : OldActor) : NewActor {
    {
      var adminListEntries = [];
      var alertCounter = 0;
      alerts = Map.empty();
      var bootstrapNonce = null;
      canisterMetrics = Map.empty();
      cyclesPerCall = Map.empty();
      frontendErrors = Map.empty();
      var isPaused = false;
      var jobCanisterId = "";
      var lowCycleThresholdT = 1_000_000_000_000;
      var maxUpdatesPerMin = 30;
      var pauseExpiryNs = null;
      var paymentCanisterId = "";
      var propCanisterId = "";
      var quoteCanisterId = "";
      var reporterEntries = [];
      serviceErrors = Map.empty();
      var trackedCanisterEntries = [];
      updateCallLimits = Map.empty();
    };
  };
};
