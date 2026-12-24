import Array "mo:core/Array";
import Blob "mo:core/Blob";
import Char "mo:core/Char";
import Cycles "mo:core/Cycles";
import Debug "mo:core/Debug";
import Error "mo:core/Error";
import Map "mo:core/Map";
import Int "mo:core/Int";
import Iter "mo:core/Iter";
import Nat "mo:core/Nat";
import Nat8 "mo:core/Nat8";
import Option "mo:core/Option";
import Principal "mo:core/Principal";
import Random "mo:core/Random";
import Result "mo:core/Result";
import Text "mo:core/Text";
import Time "mo:core/Time";
import ServiceTypes "../../shared/ServiceType";
import ServiceSubtypes "../../shared/ServiceSubtype";
import Index "../../shared/Index";
import Uuid "../../shared/Uuid";
import RateLimit "../../shared/RateLimit";
import Admin "../../shared/Admin";
import Canisters "../../shared/Canisters";
import ThresholdCost "../../shared/ThresholdCost";
import Inspect "../../shared/Inspect";
import ApiDoc "../ApiDoc";
import GenerateMixin "../mixins/Generate";
import ViewMixin "../mixins/View";
import ShareLinksMixin "../mixins/ShareLinks";
import AccountDeletionMixin "../mixins/AccountDeletion";
import AdminMixin "../mixins/Admin";
import Types "../Types";

mixin (
  blobToHex : Blob -> Text,
  riskProfiles : Map.Map<Text, Types.RiskProfile>,
  isAdmin : Principal -> Bool,
  readSensorCanisterId : () -> Text,
  writeSensorCanisterId : Text -> (),
  readMarketCanisterId : () -> Text,
  writeMarketCanisterId : Text -> (),
  readRiskJobCanisterId : () -> Text,
  writeRiskJobCanisterId : Text -> (),
  requireActive : Principal -> Result.Result<(), Types.Error>,
  readPropCanisterId : () -> Text,
  fetchJobs : Text -> async ?[Types.JobRec],
  consumePropertySlot : (Map.Map<Text, (Nat, Int)>, Text, Nat) -> Bool,
  riskWindowByProperty : Map.Map<Text, (Nat, Int)>,
  MAX_RISK_PER_PROPERTY_DAY : Nat
) {
  // ─── Risk Profile Helpers ────────────────────────────────────────────────────

  private func computeMaintenanceScore(
    alerts : [Types.AlertSummary],
    openOldJobCount : Nat,
    verifiedWithPermit : Nat,
    hasSensors : Bool,
    isVerified : Bool
  ) : Nat {
    var score : Int = 100;

    // −5 per unresolved Critical alert, cap −30
    var critPenalty : Int = 0;
    for a in alerts.values() {
      if a.severity == "Critical" and a.resolvedByJobId == null {
        critPenalty += 5
      }
    };
    if critPenalty > 30 { critPenalty := 30 };
    score -= critPenalty;

    // −3 per open job older than 90 days, cap −20
    var oldJobPenalty : Int = openOldJobCount * 3;
    if oldJobPenalty > 20 { oldJobPenalty := 20 };
    score -= oldJobPenalty;

    // +5 per verified job with permit, cap +20
    var permitBonus : Int = verifiedWithPermit * 5;
    if permitBonus > 20 { permitBonus := 20 };
    score += permitBonus;

    // −10 if no sensor coverage
    if not hasSensors { score -= 10 };

    // −15 if unverified
    if not isVerified { score -= 15 };

    // clamp 0–100
    if score < 0 { 0 } else if score > 100 { 100 } else { Int.abs(score) }
  };

  /// Generate a time-limited risk profile token. Fetches live data from
  /// job and sensor canisters via cross-canister queries.
  ///
  /// M-4: `verificationLevel` is accepted for Candid compatibility but
  /// IGNORED — the level is read from the property canister. Only the owner,
  /// a co-owner or a manager (write access) may generate a profile.
  public shared (msg) func generateRiskProfile(
    propertyId : Text,
    expiryDays : ?Nat,
    verificationLevel : Text
  ) : async Result.Result<Types.RiskProfile, Types.RiskProfileError> {
    ignore verificationLevel;
    switch requireActive(msg.caller) {
      case #err(#InvalidInput(m)) { return #err(#InvalidInput(m)) }
      case #err(_) { return #err(#NotAuthorized) }
      case _ {}
    };
    if Text.size(propertyId) == 0 { return #err(#InvalidInput("propertyId required")) };
    if Text.size(propertyId) > 100 { return #err(#InvalidInput("propertyId too long")) };
    if Text.size(readPropCanisterId()) == 0 { return #err(#NotAuthorized) };

    let propActor = Canisters.property(readPropCanisterId());
    // H-14 / M-4: write access (owner / co-owner / manager) required.
    if not isAdmin(msg.caller) {
      let authorized = await propActor.isAuthorized(propertyId, msg.caller, true);
      if not authorized { return #err(#NotAuthorized) }
    };
    let onChainLevel : Text = switch (await propActor.getVerificationLevel(propertyId)) {
      case null { return #err(#NotFound) }
      case ?l { l }
    };

    let now = Time.now();
    let NINETY_DAYS_NS : Int = 90 * 24 * 3600 * 1_000_000_000;

    // ── Fetch sensor data ───────────────────────────────────────────────────
    var sensorCoverage : [Types.SensorSummary] = [];
    var recentAlerts : [Types.AlertSummary] = [];

    if Text.size(readSensorCanisterId()) > 0 {
      // sensor answers these only for trusted readers (deploy.sh registers
      // report); the caller's access was checked above.
      let sensorActor = actor (readSensorCanisterId()) : actor {
        getDevicesForReader : (Text) -> async [{
          id : Text;
          name : Text;
          source : {
            #Nest;
            #Ecobee;
            #MoenFlo;
            #Manual;
            #RingAlarm;
            #HoneywellHome;
            #RheemEcoNet;
            #Sense;
            #EmporiaVue;
            #Rachio;
            #SmartThings;
            #HomeAssistant;
            #EnphaseEnvoy;
            #TeslaPowerwall;
            #LGThinQ;
            #GESmartHQ;
            #SolarEdge
          };
          isActive : Bool;
          registeredAt : Int;
          propertyId : Text;
          homeowner : Principal;
          externalDeviceId : Text
        }];
        getEventsForProperty : (Text, Nat) -> async [{
          id : Text;
          eventType : {
            #WaterLeak;
            #LeakDetected;
            #FloodRisk;
            #LowTemperature;
            #HvacAlert;
            #HvacFilterDue;
            #HighHumidity;
            #HighTemperature;
            #SolarFault;
            #LowProduction;
            #BatteryLow;
            #GridOutage;
            #ApplianceFault;
            #ApplianceMaintenance
          };
          timestamp : Int;
          severity : { #Info; #Warning; #Critical };
          jobId : ?Text
        }]
      };

      let rawDevices = await sensorActor.getDevicesForReader(propertyId);
      sensorCoverage := rawDevices.map(func(d : {
        id : Text;
        name : Text;
        source : {
          #Nest;
          #Ecobee;
          #MoenFlo;
          #Manual;
          #RingAlarm;
          #HoneywellHome;
          #RheemEcoNet;
          #Sense;
          #EmporiaVue;
          #Rachio;
          #SmartThings;
          #HomeAssistant;
          #EnphaseEnvoy;
          #TeslaPowerwall;
          #LGThinQ;
          #GESmartHQ;
          #SolarEdge
        };
        isActive : Bool;
        registeredAt : Int;
        propertyId : Text;
        homeowner : Principal;
        externalDeviceId : Text
      }) : Types.SensorSummary {
        let sourceName = switch d.source {
          case #Nest { "Nest" }
          case #Ecobee { "Ecobee" }
          case #MoenFlo { "MoenFlo" }
          case #Manual { "Manual" }
          case #RingAlarm { "RingAlarm" }
          case #HoneywellHome { "HoneywellHome" }
          case #RheemEcoNet { "RheemEcoNet" }
          case #Sense { "Sense" }
          case #EmporiaVue { "EmporiaVue" }
          case #Rachio { "Rachio" }
          case #SmartThings { "SmartThings" }
          case #HomeAssistant { "HomeAssistant" }
          case #EnphaseEnvoy { "EnphaseEnvoy" }
          case #TeslaPowerwall { "TeslaPowerwall" }
          case #LGThinQ { "LGThinQ" }
          case #GESmartHQ { "GESmartHQ" }
          case #SolarEdge { "SolarEdge" }
        };
        {
          deviceId = d.id;
          name = d.name;
          source = sourceName;
          isActive = d.isActive;
          lastEventAt = null;
          eventCount = 0
        }
      });

      let rawEvents = await sensorActor.getEventsForProperty(propertyId, 50);
      var alertAcc : [Types.AlertSummary] = [];
      for e in rawEvents.values() {
        let sev = switch e.severity {
          case #Critical { "Critical" }
          case #Warning { "Warning" }
          case #Info { "" }
        };
        if sev != "" {
          let evtName = switch e.eventType {
            case #WaterLeak { "WaterLeak" }
            case #LeakDetected { "LeakDetected" }
            case #FloodRisk { "FloodRisk" }
            case #LowTemperature { "LowTemperature" }
            case #HvacAlert { "HvacAlert" }
            case #HvacFilterDue { "HvacFilterDue" }
            case #HighHumidity { "HighHumidity" }
            case #HighTemperature { "HighTemperature" }
            case #SolarFault { "SolarFault" }
            case #LowProduction { "LowProduction" }
            case #BatteryLow { "BatteryLow" }
            case #GridOutage { "GridOutage" }
            case #ApplianceFault { "ApplianceFault" }
            case #ApplianceMaintenance { "ApplianceMaintenance" }
          };
          alertAcc := alertAcc.concat([{
            alertId = e.id;
            eventType = evtName;
            severity = sev;
            timestamp = e.timestamp;
            resolvedByJobId = e.jobId
          }])
        }
      };
      recentAlerts := alertAcc
    };

    // ── Fetch job data ──────────────────────────────────────────────────────
    var openJobs : Nat = 0;
    var openOldJobCount : Nat = 0;
    var verifiedJobCount : Nat = 0;
    var permitCount : Nat = 0;
    var verifiedWithPermit : Nat = 0;

    do {
      switch (await fetchJobs(propertyId)) {
        case null {}
        case ?allJobs {
          for j in allJobs.values() {
            let isOpen = switch j.status {
              case #Pending { true }
              case #InProgress { true }
              case _ { false }
            };
            if isOpen {
              openJobs += 1;
              if now - j.createdAt > NINETY_DAYS_NS {
                openOldJobCount += 1
              }
            };
            if j.verified {
              verifiedJobCount += 1;
              switch j.permitNumber {
                case ?_ {
                  permitCount += 1;
                  verifiedWithPermit += 1
                }
                case null {}
              }
            }
          }
        }
      }
    };

    // ── Compute score ───────────────────────────────────────────────────────
    let hasSensors = sensorCoverage.size() > 0;
    let isVerifiedProp = onChainLevel != "Unverified" and onChainLevel != "PendingReview";
    let score = computeMaintenanceScore(
      recentAlerts,
      openOldJobCount,
      verifiedWithPermit,
      hasSensors,
      isVerifiedProp
    );

    // ── Issue token ─────────────────────────────────────────────────────────
    let randBytes = await Random.blob();
    let token = "RISK_" # blobToHex(randBytes);
    // M-5: per-property daily cap, checked after the awaits (TOCTOU).
    if not isAdmin(msg.caller) and not consumePropertySlot(riskWindowByProperty, propertyId, MAX_RISK_PER_PROPERTY_DAY) {
      return #err(#InvalidInput("Risk profile limit reached for this property; try again tomorrow"))
    };

    let expiresAt : ?Int = switch expiryDays {
      case null { null }
      case ?days { ?(now + (days * 24 * 3600 * 1_000_000_000)) }
    };

    let profile : Types.RiskProfile = {
      schemaVersion = "homegentic-risk/1.0";
      token;
      propertyId;
      generatedAt = now;
      expiresAt;
      maintenanceScore = score;
      verificationLevel = onChainLevel;
      sensorCoverage;
      recentAlerts;
      openJobs;
      verifiedJobCount;
      permitCount
    };
    riskProfiles.add(token, profile);
    #ok(profile)
  };

  /// Retrieve a previously generated risk profile by token.
  public query func getRiskProfile(token : Text) : async Result.Result<Types.RiskProfile, Types.RiskProfileError> {
    switch riskProfiles.get(token) {
      case null { #err(#NotFound) }
      case ?p {
        switch p.expiresAt {
          case ?exp {
            if Time.now() > exp { return #err(#Expired) }
          }
          case null {}
        };
        #ok(p)
      }
    }
  };

  /// Wire the report canister to the sensor canister. Admin only.
  public shared (msg) func setSensorCanisterId(id : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeSensorCanisterId(id);
    #ok(())
  };

  /// R2: wire the market canister (on-chain certificate score). Admin only.
  public shared (msg) func setMarketCanisterId(id : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeMarketCanisterId(id);
    #ok(())
  };

  /// Wire the report canister to the job canister for risk profile queries. Admin only.
  public shared (msg) func setRiskJobCanisterId(id : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeRiskJobCanisterId(id);
    #ok(())
  }

}
