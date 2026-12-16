import Map "mo:core/Map";

// First migration: the chain starts from an empty canister (mainnet held no
// data when the chain was adopted). Types are inlined from the stable
// signature moc generates, so this file never depends on project code.
module {
  type Frequency =
    {#Annually; #BiWeekly; #Monthly; #Quarterly; #SemiAnnually; #Weekly};
  type RecurringServiceType =
    {
      #GutterCleaning;
      #LawnCare;
      #Other;
      #PestControl;
      #PoolMaintenance;
      #PressureWashing
    };
  type RecurringService =
    {
      contractDocPhotoId : ?Text;
      contractEndDate : ?Text;
      createdAt : Int;
      frequency : Frequency;
      homeowner : Principal;
      id : Text;
      notes : ?Text;
      propertyId : Text;
      providerLicense : ?Text;
      providerName : Text;
      providerPhone : ?Text;
      serviceType : RecurringServiceType;
      startDate : Text;
      status : ServiceStatus
    };
  type ServiceStatus = {#Active; #Cancelled; #Paused};
  type VisitLog =
    {
      createdAt : Int;
      id : Text;
      note : ?Text;
      propertyId : Text;
      serviceId : Text;
      visitDate : Text
    };

  type OldActor = {};
  type NewActor = {
    var adminInitialized : Bool;
    var adminListEntries : [Principal];
    var bootstrapNonce : ?Text;
    var idSeq : Nat;
    var isPaused : Bool;
    var maxReadsPerMin : Nat;
    var maxUpdatesPerMin : Nat;
    var pauseExpiryNs : ?Int;
    var propCanisterId : Text;
    readCallLimits : Map.Map<Text, (Nat, Int)>;
    services : Map.Map<Text, RecurringService>;
    updateCallLimits : Map.Map<Text, (Nat, Int)>;
    visits : Map.Map<Text, VisitLog>;
  };

  public func migration(_ : OldActor) : NewActor {
    {
      var adminInitialized = false;
      var adminListEntries = [];
      var bootstrapNonce = null;
      var idSeq = 0;
      var isPaused = false;
      var maxReadsPerMin = 120;
      var maxUpdatesPerMin = 30;
      var pauseExpiryNs = null;
      var propCanisterId = "";
      readCallLimits = Map.empty();
      services = Map.empty();
      updateCallLimits = Map.empty();
      visits = Map.empty();
    };
  };
};
