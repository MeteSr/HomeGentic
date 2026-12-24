/// Types of the report canister, shared by main.mo and its mixins.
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
import ServiceTypes "../shared/ServiceType";
import ServiceSubtypes "../shared/ServiceSubtype";
import Index "../shared/Index";
import Uuid "../shared/Uuid";
import RateLimit "../shared/RateLimit";
import Admin "../shared/Admin";
import Canisters "../shared/Canisters";
import ThresholdCost "../shared/ThresholdCost";
import Inspect "../shared/Inspect";
import Errors "../shared/Errors";
import ApiDoc "ApiDoc";

module {
  public type JobInput = {
    serviceType : Text;
    description : Text;
    contractorName : ?Text;
    amountCents : Nat;
    date : Text; // YYYY-MM-DD
    isDiy : Bool;
    permitNumber : ?Text;
    warrantyMonths : ?Nat;
    isVerified : Bool;
    status : Text
  };

  /// Buyer-facing summary for one recurring service contract.
  /// Built by the frontend from recurringService.toSummary() before calling generateReport.
  public type RecurringServiceInput = {
    serviceType : Text; // human-readable label, e.g. "Pest Control"
    providerName : Text;
    frequency : Text; // human-readable label, e.g. "Monthly"
    status : Text; // "Active" | "Paused" | "Cancelled"
    startDate : Text; // YYYY-MM-DD
    lastVisitDate : ?Text; // YYYY-MM-DD, null = no visits logged
    totalVisits : Nat
  };

  /// Buyer-facing summary for one room. Built by the frontend from room canister data.
  public type RoomInput = {
    name : Text;
    floorType : Text;
    paintColor : Text;
    paintBrand : Text;
    paintCode : Text;
    fixtureCount : Nat
  };

  public type PropertyInput = {
    address : Text;
    city : Text;
    state : Text;
    zipCode : Text;
    propertyType : Text;
    yearBuilt : Nat;
    squareFeet : Nat;
    verificationLevel : Text // "Unverified" | "Basic" | "Premium"
  };

  /// Immutable on-chain score certificate. Payload is JSON (no personal data).
  public type CertRecord = {
    id : Text;
    propertyId : Text;
    payload : Text; // JSON-encoded CertPayload (address, score, grade, certified, generatedAt)
    issuedAt : Int
  };

  public type VisibilityLevel = { #Public; #BuyerOnly };

  /// Cost categories a shared report may carry. Deliberately has no mortgage or
  /// "other housing" entry — those stay private to the household.
  public type BillsCategory = {
    #Electric;
    #Gas;
    #Water;
    #Internet;
    #Telecom;
    #OtherUtility;
    #PropertyTax;
    #HOA;
    #HomeInsurance
  };

  /// #Statements n = average of n months of bills; #Scheduled = from a fixed schedule.
  public type BillsBasis = { #Statements : Nat; #Scheduled };

  public type BillsSummaryLine = {
    category : BillsCategory;
    avgMonthlyCents : Nat;
    basis : BillsBasis
  };

  /// Owner-chosen monthly cost averages attached to a report for buyers/agents.
  public type BillsSummary = {
    lines : [BillsSummaryLine];
    asOf : Text // YYYY-MM-DD
  };

  /// #716: where the home's permits and lien waivers stood when the report
  /// was made, from what the household recorded on its jobs. Counts only.
  public type PermitCounts = { open : Nat; closed : Nat; expired : Nat; unrecorded : Nat };

  public type CloseoutSummary = {
    permits : PermitCounts;
    largeJobs : Nat; // contractor jobs over thresholdCents
    largeJobsWithWaiver : Nat; // of those, with a final lien waiver filed
    thresholdCents : Nat
  };

  /// What getReportCloseout returns: permits is null on a link that hides them.
  public type CloseoutView = {
    permits : ?PermitCounts;
    largeJobs : Nat;
    largeJobsWithWaiver : Nat;
    thresholdCents : Nat
  };

  /// Immutable snapshot of property state at time of report generation.
  public type ReportSnapshot = {
    snapshotId : Text;
    propertyId : Text;
    generatedBy : Principal;
    address : Text;
    city : Text;
    state : Text;
    zipCode : Text;
    propertyType : Text;
    yearBuilt : Nat;
    squareFeet : Nat;
    verificationLevel : Text;
    jobs : [JobInput];
    recurringServices : [RecurringServiceInput];
    rooms : ?[RoomInput]; // null for reports generated before 1.4.7
    totalAmountCents : Nat;
    verifiedJobCount : Nat;
    diyJobCount : Nat;
    permitCount : Nat;
    generatedAt : Time.Time;
    schemaVersion : ?Nat // 14.4.3 — null = pre-14.4.3, 2 = current; use ?Nat so old records upgrade safely
  };

  /// Share link record — separate from the snapshot so we can revoke without
  /// destroying the snapshot.
  ///
  /// hideAmounts / hideContractors / hidePermits / hideDescriptions are stored
  /// as ?Bool so that links created before these fields were added deserialize
  /// cleanly with null (treated as false). This is the Motoko-idiomatic way to
  /// add fields to a stable record type without breaking upgrade compatibility.
  public type ShareLink = {
    token : Text;
    snapshotId : Text;
    propertyId : Text;
    createdBy : Principal;
    expiresAt : ?Time.Time; // null = never
    visibility : VisibilityLevel;
    viewCount : Nat;
    isActive : Bool;
    createdAt : Time.Time;
    // 14.2.3 — disclosure flags stored on-chain and enforced in getReport()
    hideAmounts : ?Bool; // null = false (pre-14.2.3 links)
    hideContractors : ?Bool;
    hidePermits : ?Bool;
    hideDescriptions : ?Bool
  };

  public type Error = Errors.Common or {
    #Expired;
    #Revoked;
    /// Caller attempted to share a report for an unverified property.
    /// The property must reach #Basic or #Premium before a share link
    /// can be issued.
    #UnverifiedProperty
  };

  public type Metrics = {
    totalReports : Nat;
    totalShareLinks : Nat;
    activeLinks : Nat;
    totalViews : Nat;
    isPaused : Bool
  };

  /// Each report (as its share link shows it) and each score certificate is
  /// signed with an Ed25519 key held by the IC's threshold signing service
  /// (sign_with_schnorr), derived for this canister. `message` is the exact
  /// UTF-8 JSON that was signed, so anyone with the public key can check it
  /// with any Ed25519 library; the web app's /verify-record page does it in
  /// the browser. Kept in side maps (not new fields on ReportSnapshot or
  /// CertRecord) per the stable-memory rule.
  public type Attestation = {
    message : Text; // the signed JSON
    signature : Blob; // 64-byte Ed25519 signature over message's UTF-8 bytes
    publicKey : Blob; // 32-byte Ed25519 public key that signed it
    keyName : Text; // IC master key it was derived from ("key_1" on mainnet)
    signedAt : Int // ns
  };

  /// Subset of property.Property (Candid record subtyping drops the rest).
  public type PropFacts = {
    owner : Principal;
    address : Text;
    city : Text;
    state : Text;
    zipCode : Text;
    propertyType : { #SingleFamily; #Condo; #Townhouse; #MultiFamily };
    yearBuilt : Nat;
    squareFeet : Nat;
    verificationLevel : { #Unverified; #PendingReview; #Basic; #Premium }
  };

  /// Shape of job.Job as returned by job.getJobsForProperty.
  public type JobRec = {
    id : Text;
    propertyId : Text;
    homeowner : Principal;
    contractor : ?Principal;
    title : Text;
    serviceType : ServiceTypes.ServiceType;
    description : Text;
    contractorName : ?Text;
    amount : Nat;
    completedDate : Int;
    permitNumber : ?Text;
    warrantyMonths : ?Nat;
    isDiy : Bool;
    status : {
      #Pending;
      #InProgress;
      #Completed;
      #Verified;
      #PendingHomeownerApproval;
      #RejectedByHomeowner
    };
    verified : Bool;
    homeownerSigned : Bool;
    contractorSigned : Bool;
    createdAt : Int;
    sourceQuoteId : ?Text
  };

  public type PaperRec = { kind : { #FinalLienWaiver; #NoticeOfCommencement }; photoId : Text; addedBy : Principal; addedAt : Int };

  public type CloseoutRec = { jobId : Text; permitStatus : ?{ #Open; #Closed; #Expired }; papers : [PaperRec] };

  public type SchnorrAlgorithm = { #ed25519; #bip340secp256k1 };

  public type SchnorrKeyId = { algorithm : SchnorrAlgorithm; name : Text };

  /// Buyer lookup (/check): the newest active, unexpired #Public report whose
  /// street address matches. Anonymous query, so it only returns what the
  /// public report itself shows. `address` is what the buyer typed: the street
  /// line, optionally followed by city, state and ZIP; when it contains a
  /// 5-digit ZIP that differs from the report's, it doesn't match.
  /// Scans every link; fine at today's volumes, an address index would be the
  /// next step if this grows.
  public type PublicReportMatch = {
    token : Text;
    address : Text;
    city : Text;
    state : Text;
    zipCode : Text;
    propertyType : Text;
    yearBuilt : Nat;
    verificationLevel : Text
  };

  /// Per-device summary included in RiskProfile.
  public type SensorSummary = {
    deviceId : Text;
    name : Text;
    source : Text; // "Nest" | "Ecobee" | …
    isActive : Bool;
    lastEventAt : ?Int; // ns timestamp, null = no events recorded
    eventCount : Nat
  };

  /// Per-alert summary (Critical/Warning) included in RiskProfile.
  public type AlertSummary = {
    alertId : Text;
    eventType : Text;
    severity : Text; // "Critical" | "Warning"
    timestamp : Int; // ns
    resolvedByJobId : ?Text // null = still open
  };

  /// Machine-readable property health report for insurance carrier underwriting.
  /// Intended for periodic export — always fetched live from job/sensor canisters.
  public type RiskProfile = {
    schemaVersion : Text; // "homegentic-risk/1.0"
    token : Text;
    propertyId : Text;
    generatedAt : Int;
    expiresAt : ?Int; // null = never
    maintenanceScore : Nat; // 0-100
    verificationLevel : Text;
    sensorCoverage : [SensorSummary];
    recentAlerts : [AlertSummary];
    openJobs : Nat;
    verifiedJobCount : Nat;
    permitCount : Nat
  };

  public type RiskProfileError = {
    #NotFound;
    #Expired;
    #NotAuthorized;
    #InvalidInput : Text
  };

  /// Stored values the mixins read and change (main.mo passes the record to each).
  public type CanisterIds = {
    var marketCanisterId : Text;
    var propCanisterId : Text;
    var auditCanisterId : ?Principal;
    var sensorCanisterId : Text;
    var riskJobCanisterId : Text
  };

  /// Stored values the mixins read and change (main.mo passes the record to each).
  public type Settings = {
    var maxUpdatesPerMin : Nat;
    var adminInitialized : Bool;
    var adminListEntries : [Principal];
    var trustedCanisterEntries : [Principal];
    var isPaused : Bool;
    var pauseExpiryNs : ?Int;
    var bootstrapNonce : ?Text;
    var attestKeyName : Text
  }
}
