import Map "mo:core/Map";

// First migration: the chain starts from an empty canister (mainnet held no
// data when the chain was adopted). Types are inlined from the stable
// signature moc generates, so this file never depends on project code.
module {
  type ConstructionPhase =
    {
      #Drywall;
      #Electrical;
      #Finishing;
      #Foundation;
      #Framing;
      #HVAC;
      #Insulation;
      #Listing;
      #Plumbing;
      #PostConstruction;
      #PreConstruction;
      #Warranty
    };
  type LegacyPhoto =
    {
      approvals : [Principal];
      createdAt : Int;
      data : [Nat8];
      description : Text;
      hash : Text;
      id : Text;
      jobId : Text;
      owner : Principal;
      phase : ConstructionPhase;
      propertyId : Text;
      size : Nat;
      verified : Bool
    };
  type Photo =
    {
      approvals : [Principal];
      createdAt : Int;
      data : Blob;
      description : Text;
      hash : Text;
      id : Text;
      jobId : Text;
      owner : Principal;
      phase : ConstructionPhase;
      propertyId : Text;
      size : Nat;
      verified : Bool
    };

  type OldActor = {};
  type NewActor = {
    var adminListEntries : [Principal];
    var auditCanisterId : ?Principal;
    var bootstrapNonce : ?Text;
    var cronConfirmsPerDay : Nat;
    var cronDropsPerDay : Nat;
    var cronRelays : [Principal];
    hashIndex : Map.Map<Text, Text>;
    var isPaused : Bool;
    var jobCanisterId : Text;
    var maxUpdatesPerMin : Nat;
    offChainIds : Map.Map<Text, ()>;
    var offChainMigrationEnabled : Bool;
    var onChainUploadsEnabled : Bool;
    var pauseExpiryNs : ?Int;
    var payCanisterId : Text;
    var photoCounter : Nat;
    photoRateLimits : Map.Map<Text, (Nat, Int)>;
    var photoRelays : [Principal];
    photoStore : Map.Map<Text, Photo>;
    photos : Map.Map<Text, LegacyPhoto>;
    var propCanisterId : Text;
    sealedIds : Map.Map<Text, ()>;
    updateCallLimits : Map.Map<Text, (Nat, Int)>;
  };

  public func migration(_ : OldActor) : NewActor {
    {
      var adminListEntries = [];
      var auditCanisterId = null;
      var bootstrapNonce = null;
      var cronConfirmsPerDay = 20_000;
      var cronDropsPerDay = 1_000;
      var cronRelays = [];
      hashIndex = Map.empty();
      var isPaused = false;
      var jobCanisterId = "";
      var maxUpdatesPerMin = 30;
      offChainIds = Map.empty();
      var offChainMigrationEnabled = false;
      var onChainUploadsEnabled = true;
      var pauseExpiryNs = null;
      var payCanisterId = "";
      var photoCounter = 0;
      photoRateLimits = Map.empty();
      var photoRelays = [];
      photoStore = Map.empty();
      photos = Map.empty();
      var propCanisterId = "";
      sealedIds = Map.empty();
      updateCallLimits = Map.empty();
    };
  };
};
