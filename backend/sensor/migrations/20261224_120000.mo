import Map "mo:core/Map";

// Drops `events`, the text-keyed event store from before the chain. The first
// migration set it to an empty map and nothing has written it since, so no
// event is lost; the postupgrade hook that drained it into `eventLog` is gone.
module {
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
  type Severity = { #Critical; #Info; #Warning };

  type OldActor = { events : Map.Map<Text, SensorEvent> };
  type NewActor = {};

  public func migration(_ : OldActor) : NewActor { {} }
}
