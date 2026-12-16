import Map "mo:core/Map";

// First migration: the chain starts from an empty canister (mainnet held no
// data when the chain was adopted). Types are inlined from the stable
// signature moc generates, so this file never depends on project code.
module {
  type AlertSummary =
    {
      alertId : Text;
      eventType : Text;
      resolvedByJobId : ?Text;
      severity : Text;
      timestamp : Int
    };
  type Attestation =
    {
      keyName : Text;
      message : Text;
      publicKey : Blob;
      signature : Blob;
      signedAt : Int
    };
  type BillsBasis = {#Scheduled; #Statements : Nat};
  type BillsCategory =
    {
      #Electric;
      #Gas;
      #HOA;
      #HomeInsurance;
      #Internet;
      #OtherUtility;
      #PropertyTax;
      #Telecom;
      #Water
    };
  type BillsSummaryLine =
    {
      avgMonthlyCents : Nat;
      basis : BillsBasis;
      category : BillsCategory
    };
  type BillsSummary =
    {asOf : Text; lines : [BillsSummaryLine]};
  type CertRecord =
    {id : Text; issuedAt : Int; payload : Text; propertyId : Text};
  type CloseoutSummary =
    {
      largeJobs : Nat;
      largeJobsWithWaiver : Nat;
      permits : PermitCounts;
      thresholdCents : Nat
    };
  type JobInput =
    {
      amountCents : Nat;
      contractorName : ?Text;
      date : Text;
      description : Text;
      isDiy : Bool;
      isVerified : Bool;
      permitNumber : ?Text;
      serviceType : Text;
      status : Text;
      warrantyMonths : ?Nat
    };
  type PermitCounts =
    {closed : Nat; expired : Nat; open : Nat; unrecorded : Nat};
  type RecurringServiceInput =
    {
      frequency : Text;
      lastVisitDate : ?Text;
      providerName : Text;
      serviceType : Text;
      startDate : Text;
      status : Text;
      totalVisits : Nat
    };
  type ReportSnapshot =
    {
      address : Text;
      city : Text;
      diyJobCount : Nat;
      generatedAt : Int;
      generatedBy : Principal;
      jobs : [JobInput];
      permitCount : Nat;
      propertyId : Text;
      propertyType : Text;
      recurringServices : [RecurringServiceInput];
      rooms : ?[RoomInput];
      schemaVersion : ?Nat;
      snapshotId : Text;
      squareFeet : Nat;
      state : Text;
      totalAmountCents : Nat;
      verificationLevel : Text;
      verifiedJobCount : Nat;
      yearBuilt : Nat;
      zipCode : Text
    };
  type RiskProfile =
    {
      expiresAt : ?Int;
      generatedAt : Int;
      maintenanceScore : Nat;
      openJobs : Nat;
      permitCount : Nat;
      propertyId : Text;
      recentAlerts : [AlertSummary];
      schemaVersion : Text;
      sensorCoverage : [SensorSummary];
      token : Text;
      verificationLevel : Text;
      verifiedJobCount : Nat
    };
  type RoomInput =
    {
      fixtureCount : Nat;
      floorType : Text;
      name : Text;
      paintBrand : Text;
      paintCode : Text;
      paintColor : Text
    };
  type SensorSummary =
    {
      deviceId : Text;
      eventCount : Nat;
      isActive : Bool;
      lastEventAt : ?Int;
      name : Text;
      source : Text
    };
  type ShareLink =
    {
      createdAt : Int;
      createdBy : Principal;
      expiresAt : ?Int;
      hideAmounts : ?Bool;
      hideContractors : ?Bool;
      hideDescriptions : ?Bool;
      hidePermits : ?Bool;
      isActive : Bool;
      propertyId : Text;
      snapshotId : Text;
      token : Text;
      viewCount : Nat;
      visibility : VisibilityLevel
    };
  type VisibilityLevel = {#BuyerOnly; #Public};

  type OldActor = {};
  type NewActor = {
    var adminInitialized : Bool;
    var adminListEntries : [Principal];
    var attestKeyName : Text;
    attestPublicKeys : Map.Map<Text, Blob>;
    attestations : Map.Map<Text, Attestation>;
    var auditCanisterId : ?Principal;
    billsSummaries : Map.Map<Text, BillsSummary>;
    var bootstrapNonce : ?Text;
    certWindowByProperty : Map.Map<Text, (Nat, Int)>;
    certs : Map.Map<Text, CertRecord>;
    closeoutSummaries : Map.Map<Text, CloseoutSummary>;
    var isPaused : Bool;
    links : Map.Map<Text, ShareLink>;
    var marketCanisterId : Text;
    var maxUpdatesPerMin : Nat;
    var pauseExpiryNs : ?Int;
    var propCanisterId : Text;
    publicReportsOff : Map.Map<Principal, ()>;
    reportScores : Map.Map<Text, Nat>;
    var riskJobCanisterId : Text;
    riskProfiles : Map.Map<Text, RiskProfile>;
    riskWindowByProperty : Map.Map<Text, (Nat, Int)>;
    var sensorCanisterId : Text;
    snapshots : Map.Map<Text, ReportSnapshot>;
    var trustedCanisterEntries : [Principal];
    updateCallLimits : Map.Map<Text, (Nat, Int)>;
  };

  public func migration(_ : OldActor) : NewActor {
    {
      var adminInitialized = false;
      var adminListEntries = [];
      var attestKeyName = "test_key_1";
      attestPublicKeys = Map.empty();
      attestations = Map.empty();
      var auditCanisterId = null;
      billsSummaries = Map.empty();
      var bootstrapNonce = null;
      certWindowByProperty = Map.empty();
      certs = Map.empty();
      closeoutSummaries = Map.empty();
      var isPaused = false;
      links = Map.empty();
      var marketCanisterId = "";
      var maxUpdatesPerMin = 30;
      var pauseExpiryNs = null;
      var propCanisterId = "";
      publicReportsOff = Map.empty();
      reportScores = Map.empty();
      var riskJobCanisterId = "";
      riskProfiles = Map.empty();
      riskWindowByProperty = Map.empty();
      var sensorCanisterId = "";
      snapshots = Map.empty();
      var trustedCanisterEntries = [];
      updateCallLimits = Map.empty();
    };
  };
};
