// Candid interface for the sensor canister — keep in sync with backend/sensor/main.mo
export const idlFactory = ({ IDL }: any) => {
  const DeviceSource = IDL.Variant({
    Nest:           IDL.Null, Ecobee:        IDL.Null,
    MoenFlo:        IDL.Null, Manual:        IDL.Null,
    RingAlarm:      IDL.Null, HoneywellHome: IDL.Null,
    RheemEcoNet:    IDL.Null, Sense:         IDL.Null,
    EmporiaVue:     IDL.Null, Rachio:        IDL.Null,
    SmartThings:    IDL.Null, HomeAssistant: IDL.Null,
    EnphaseEnvoy:   IDL.Null, TeslaPowerwall: IDL.Null,
    LGThinQ:        IDL.Null, GESmartHQ:     IDL.Null,
    SolarEdge:      IDL.Null,
  });
  const SensorEventType = IDL.Variant({
    WaterLeak:            IDL.Null,
    LeakDetected:         IDL.Null,
    FloodRisk:            IDL.Null,
    LowTemperature:       IDL.Null,
    HvacAlert:            IDL.Null,
    HvacFilterDue:        IDL.Null,
    HighHumidity:         IDL.Null,
    HighTemperature:      IDL.Null,
    SolarFault:           IDL.Null,
    LowProduction:        IDL.Null,
    BatteryLow:           IDL.Null,
    GridOutage:           IDL.Null,
    ApplianceFault:       IDL.Null,
    ApplianceMaintenance: IDL.Null,
  });
  const Severity = IDL.Variant({ Info: IDL.Null, Warning: IDL.Null, Critical: IDL.Null });
  const SensorDevice = IDL.Record({
    id:               IDL.Text,
    propertyId:       IDL.Text,
    homeowner:        IDL.Principal,
    externalDeviceId: IDL.Text,
    source:           DeviceSource,
    name:             IDL.Text,
    registeredAt:     IDL.Int,
    isActive:         IDL.Bool,
  });
  const SensorEvent = IDL.Record({
    id:         IDL.Text,
    deviceId:   IDL.Text,
    propertyId: IDL.Text,
    homeowner:  IDL.Principal,
    eventType:  SensorEventType,
    value:      IDL.Float64,
    unit:       IDL.Text,
    rawPayload: IDL.Text,
    timestamp:  IDL.Int,
    severity:   Severity,
    jobId:      IDL.Opt(IDL.Text),
  });
  const Error = IDL.Variant({
    NotFound:     IDL.Null,
    NotAuthorized: IDL.Null,
    InvalidInput: IDL.Text,
    AlreadyExists: IDL.Null,
    Paused: IDL.Null,
    RateLimited: IDL.Null,
    Unavailable: IDL.Text,
  });
  // OQL (backend/shared/Oql.mo): rows of named cells.
  const OqlCellValue = IDL.Variant({
    text:  IDL.Text,
    int:   IDL.Int,
    float: IDL.Float64,
    bool:  IDL.Bool,
    null:  IDL.Null,
  });
  const OqlCell = IDL.Record({ name: IDL.Text, value: OqlCellValue });
  const OqlResult = IDL.Record({ hasMore: IDL.Bool, rows: IDL.Vec(IDL.Vec(OqlCell)) });
  return IDL.Service({
    // OQL for AI assistants: a JSON catalogue, and one JSON query -> paged rows.
    getApiDoc: IDL.Func([], [IDL.Text], ["query"]),
    schema:  IDL.Func([], [IDL.Text], ["query"]),
    execute: IDL.Func([IDL.Text], [OqlResult], ["composite_query"]),
    registerDevice: IDL.Func(
      [IDL.Text, IDL.Text, DeviceSource, IDL.Text],
      [IDL.Variant({ ok: SensorDevice, err: Error })],
      []
    ),
    // M9 / F-14: gateway-only — binds a device whose ownership the IoT gateway
    // verified through the vendor account (owner, propertyId, externalDeviceId,
    // source, vendorAccountId, name).
    registerVerifiedDevice: IDL.Func(
      [IDL.Principal, IDL.Text, IDL.Text, DeviceSource, IDL.Text, IDL.Text],
      [IDL.Variant({ ok: SensorDevice, err: Error })],
      []
    ),
    // Gateway-only: (source, vendorAccountId, externalDeviceId, eventType, value, unit, rawPayload)
    recordEventFor: IDL.Func(
      [DeviceSource, IDL.Text, IDL.Text, SensorEventType, IDL.Float64, IDL.Text, IDL.Text],
      [IDL.Variant({ ok: SensorEvent, err: Error })],
      []
    ),
    setVerifiedOnlySources: IDL.Func(
      [IDL.Vec(DeviceSource)],
      [IDL.Variant({ ok: IDL.Null, err: Error })],
      []
    ),
    getVerifiedOnlySources: IDL.Func([], [IDL.Vec(DeviceSource)], ["query"]),
    deactivateDevice: IDL.Func(
      [IDL.Text],
      [IDL.Variant({ ok: IDL.Null, err: Error })],
      []
    ),
    deleteMyData: IDL.Func([], [IDL.Variant({ ok: IDL.Nat, err: Error })], []),
    recordEvent: IDL.Func(
      [IDL.Text, SensorEventType, IDL.Float64, IDL.Text, IDL.Text],
      [IDL.Variant({ ok: SensorEvent, err: Error })],
      []
    ),
    getDevicesForProperty: IDL.Func([IDL.Text], [IDL.Vec(SensorDevice)], ["composite_query"]),  // M9: live property-role check
    // M-07: both require msg.caller for ownership check → update calls
    getEventsForProperty:  IDL.Func([IDL.Text, IDL.Nat], [IDL.Vec(SensorEvent)], []),
    getPendingAlerts:      IDL.Func([IDL.Text], [IDL.Vec(SensorEvent)], []),
    // Several homes in one composite query (no consensus round).
    getEventsForProperties:        IDL.Func([IDL.Vec(IDL.Text), IDL.Nat], [IDL.Vec(SensorEvent)], ["composite_query"]),
    getPendingAlertsForProperties: IDL.Func([IDL.Vec(IDL.Text)], [IDL.Vec(SensorEvent)], ["composite_query"]),
  });
};
