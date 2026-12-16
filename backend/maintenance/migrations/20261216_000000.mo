import Map "mo:core/Map";

// First migration: the chain starts from an empty canister (mainnet held no
// data when the chain was adopted). Types are inlined from the stable
// signature moc generates, so this file never depends on project code.
module {
  type ScheduleEntry =
    {
      createdAt : Int;
      createdBy : Principal;
      estimatedCostCents : ?Nat;
      id : Text;
      isCompleted : Bool;
      plannedMonth : ?Nat;
      plannedYear : Nat;
      propertyId : Text;
      systemName : Text;
      taskDescription : Text
    };

  type OldActor = {};
  type NewActor = {
    var adminListEntries : [Principal];
    var bootstrapNonce : ?Text;
    var isPaused : Bool;
    var maxReadsPerMin : Nat;
    var maxUpdatesPerMin : Nat;
    var pauseExpiryNs : ?Int;
    var propCanisterId : Text;
    readCallLimits : Map.Map<Text, (Nat, Int)>;
    schedule : Map.Map<Text, ScheduleEntry>;
    var scheduleCounter : Nat;
    updateCallLimits : Map.Map<Text, (Nat, Int)>;
  };

  public func migration(_ : OldActor) : NewActor {
    {
      var adminListEntries = [];
      var bootstrapNonce = null;
      var isPaused = false;
      var maxReadsPerMin = 120;
      var maxUpdatesPerMin = 30;
      var pauseExpiryNs = null;
      var propCanisterId = "";
      readCallLimits = Map.empty();
      schedule = Map.empty();
      var scheduleCounter = 0;
      updateCallLimits = Map.empty();
    };
  };
};
