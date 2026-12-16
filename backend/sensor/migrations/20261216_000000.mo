import Map "mo:core/Map";

// First migration: the chain starts from an empty canister (mainnet held no
// data when the chain was adopted). Types are inlined from the stable
// signature moc generates, so this file never depends on project code.
module {
  type DeviceSource =
    {
      #Ecobee;
      #EmporiaVue;
      #EnphaseEnvoy;
      #GESmartHQ;
      #HomeAssistant;
      #HoneywellHome;
      #LGThinQ;
      #Manual;
      #MoenFlo;
      #Nest;
      #Rachio;
      #RheemEcoNet;
      #RingAlarm;
      #Sense;
      #SmartThings;
      #SolarEdge;
      #TeslaPowerwall
    };
  type SensorDevice =
    {
      externalDeviceId : Text;
      homeowner : Principal;
      id : Text;
      isActive : Bool;
      name : Text;
      propertyId : Text;
      registeredAt : Int;
      source : DeviceSource
    };
  type SensorEventType =
    {
      #ApplianceFault;
      #ApplianceMaintenance;
      #BatteryLow;
      #FloodRisk;
      #GridOutage;
      #HighHumidity;
      #HighTemperature;
      #HvacAlert;
      #HvacFilterDue;
      #LeakDetected;
      #LowProduction;
      #LowTemperature;
      #SolarFault;
      #WaterLeak
    };
  type SensorEvent =
    {
      deviceId : Text;
      eventType : SensorEventType;
      homeowner : Principal;
      id : Text;
      jobId : ?Text;
      propertyId : Text;
      rawPayload : Text;
      severity : Severity;
      timestamp : Int;
      unit : Text;
      value : Float
    };
  type Severity = {#Critical; #Info; #Warning};

  type OldActor = {};
  type NewActor = {
    var adminListEntries : [Principal];
    var authorizedGateways : [Principal];
    var bootstrapNonce : ?Text;
    var deviceCounter : Nat;
    deviceVendorAccount : Map.Map<Text, Text>;
    devices : Map.Map<Text, SensorDevice>;
    errsByMethod : Map.Map<Text, Nat>;
    var eventCounter : Nat;
    eventLog : Map.Map<Nat, SensorEvent>;
    events : Map.Map<Text, SensorEvent>;
    externalIdIdx : Map.Map<Text, Text>;
    var isPaused : Bool;
    var jobCanisterId : Text;
    var jobsCreatedCount : Nat;
    lastCriticalJobNs : Map.Map<Text, Int>;
    var maxUpdatesPerMin : Nat;
    var pauseExpiryNs : ?Int;
    var propCanisterId : Text;
    var trustedReaders : [Principal];
    updateCallLimits : Map.Map<Text, (Nat, Int)>;
    verifiedIdx : Map.Map<Text, Text>;
    var verifiedOnlySources : [DeviceSource];
  };

  public func migration(_ : OldActor) : NewActor {
    {
      var adminListEntries = [];
      var authorizedGateways = [];
      var bootstrapNonce = null;
      var deviceCounter = 0;
      deviceVendorAccount = Map.empty();
      devices = Map.empty();
      errsByMethod = Map.empty();
      var eventCounter = 0;
      eventLog = Map.empty();
      events = Map.empty();
      externalIdIdx = Map.empty();
      var isPaused = false;
      var jobCanisterId = "";
      var jobsCreatedCount = 0;
      lastCriticalJobNs = Map.empty();
      var maxUpdatesPerMin = 30;
      var pauseExpiryNs = null;
      var propCanisterId = "";
      var trustedReaders = [];
      updateCallLimits = Map.empty();
      verifiedIdx = Map.empty();
      var verifiedOnlySources = [#Ecobee, #HoneywellHome, #LGThinQ, #GESmartHQ];
    };
  };
};
