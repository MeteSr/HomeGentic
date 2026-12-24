/// Types of the quote canister, shared by main.mo and its mixins.
import Array "mo:core/Array";
import Debug "mo:core/Debug";
import Blob "mo:core/Blob";
import Char "mo:core/Char";
import List "mo:core/List";
import Map "mo:core/Map";
import Int "mo:core/Int";
import Iter "mo:core/Iter";
import Nat "mo:core/Nat";
import Nat8 "mo:core/Nat8";
import Nat32 "mo:core/Nat32";
import Option "mo:core/Option";
import Principal "mo:core/Principal";
import Result "mo:core/Result";
import Set "mo:core/Set";
import Text "mo:core/Text";
import Time "mo:core/Time";
import Cycles "mo:core/Cycles";
import ServiceTypes "../shared/ServiceType";
import ServiceSubtypes "../shared/ServiceSubtype";
import Notify "../shared/Notify";
import Index "../shared/Index";
import RateLimit "../shared/RateLimit";
import Admin "../shared/Admin";
import Canisters "../shared/Canisters";
import ThresholdCost "../shared/ThresholdCost";
import Inspect "../shared/Inspect";
import Errors "../shared/Errors";
import ApiDoc "ApiDoc";
import AgentKeys "../shared/AgentKeys";
import Visits "Visits";
import JobPayments "JobPayments";
import Money "../shared/Money";
import NotifyKinds "../shared/NotifyKinds";

module {
  public type ServiceType = ServiceTypes.ServiceType;

  public type UrgencyLevel = {
    #Low;
    #Medium;
    #High;
    #Emergency
  };

  public type RequestStatus = {
    #Open;
    #Quoted; // at least one quote submitted
    #Accepted; // homeowner accepted a quote
    #Closed; // manually closed by homeowner
    #Cancelled // cancelled by homeowner before acceptance; bidders notified
  };

  public type QuoteStatus = {
    #Pending;
    #Accepted;
    #Rejected;
    #Expired
  };

  public type SubscriptionTier = {
    #Free; // unsubscribed sentinel — blocked (0)
    #Pro; // 10
    #ContractorFree; // unlimited (999_999) — contractors get unlimited quote requests
    #ContractorPro // unlimited (999_999)
  };

  public type QuoteRequest = {
    id : Text;
    propertyId : Text;
    homeowner : Principal;
    serviceType : ServiceType;
    description : Text;
    urgency : UrgencyLevel;
    status : RequestStatus;
    createdAt : Time.Time;
    closeAt : ?Time.Time; // bid-window close time; null = no sealed-bid window
    zipCode : ?Text; // property zip code; null = visible to all contractors
    minTrustScore : ?Nat; // contractor trustScore must be >= this (null = no filter)
    minJobsCompleted : ?Nat; // contractor jobsCompleted must be >= this
    minReviews : ?Nat; // contractor reviewCount must be >= this
    maxBids : ?Nat // cap on total bids accepted (null = unlimited)
  };

  /// A sealed bid submitted by a contractor before the bid window closes.
  /// The amountCents is hidden inside `ciphertext` (IBE-encrypted in production).
  /// In dev/mock: ciphertext is the little-endian Nat8 encoding of amountCents.
  public type SealedBid = {
    id : Text;
    requestId : Text;
    contractor : Principal;
    ciphertext : [Nat8]; // IBE ciphertext; in production: vetKeys IBE output
    timelineDays : Nat;
    submittedAt : Time.Time
  };

  /// A bid after the homeowner triggers reveal (post closeAt).
  public type RevealedBid = {
    id : Text;
    requestId : Text;
    contractor : Principal;
    amountCents : Nat;
    timelineDays : Nat;
    submittedAt : Time.Time;
    isWinner : Bool
  };

  public type Quote = {
    id : Text;
    requestId : Text;
    contractor : Principal;
    amount : Nat; // cents
    timeline : Nat; // days to complete
    validUntil : Time.Time;
    status : QuoteStatus;
    createdAt : Time.Time
  };

  public type Error = Errors.Common;

  /// Returned by revealBidsEncrypted — homeowner's IBE private key (encrypted to
  /// their transport public key) plus the raw sealed bids.
  /// The frontend uses @dfinity/vetkeys to decrypt each ciphertext locally.
  public type SealedBidReveal = {
    encryptedKey : Blob; // vetkd_derive_key response, encrypted to transportPublicKey
    bids : [SealedBid]
  };

  /// Utility usage a homeowner can attach to a quote request. Only the
  /// utilities relevant to the request's service type are accepted (see
  /// relevantUsage), so e.g. a roofer never receives any bill data.
  public type UsageCategory = { #Electric; #Gas; #Water };

  public type UsageMonth = {
    month : Text; // YYYY-MM
    amountCents : Nat; // billed total for the month
    usage : ?Float // metered usage in `unit`, when every bill reported it
  };

  public type UsageSeries = {
    category : UsageCategory;
    unit : ?Text; // "kWh" | "therms" | "gallons" …
    months : [UsageMonth]
  };

  public type UsageSummary = {
    series : [UsageSeries];
    asOf : Text // YYYY-MM-DD
  };

  /// Shape of the retired getLocalPriceStats reply (always null now).
  public type LocalPriceStats = {
    low : Nat; // 25th percentile, cents
    median : Nat; // cents
    high : Nat; // 75th percentile, cents
    sampleSize : Nat; // accepted quotes counted
    area : Text // the ZIP, or its first three digits ("327xx")
  };

  /// Visit times on accepted quotes (types and rules in Visits.mo).
  public type VisitSlot = Visits.VisitSlot;

  public type VisitStatus = Visits.VisitStatus;

  public type VisitBooking = Visits.VisitBooking;

  /// Contractor agent keys (2026-11-30). The contractor canister holds the
  /// registry; quote asks it about each agent call (getAgentRegistration).
  public type AgentScope = AgentKeys.AgentScope;

  /// Who sent something on a contractor's behalf: their agent's key and the
  /// name the contractor gave it.
  public type AgentStamp = { agent : Principal; name : Text; at : Int };

  /// What a contractor's agent did on a quote, for the homeowner and contractor.
  public type AgentActivity = {
    quoteId : Text;
    quoteSentBy : ?AgentStamp; // the agent sent the quote
    visitOfferedBy : ?AgentStamp // the agent offered the current visit times
  };

  /// One of the contractor's quotes, with its visit, as an agent sees it.
  public type AgentQuoteView = { quote : Quote; visit : ?VisitBooking };

  /// In-app payments (types, prices and rules in JobPayments.mo).
  public type PayoutAccount = JobPayments.PayoutAccount;

  public type JobPaymentMethod = JobPayments.JobPaymentMethod;

  public type JobPaymentStatus = JobPayments.JobPaymentStatus;

  public type JobPayment = JobPayments.JobPayment;

  public type PaymentTerms = JobPayments.PaymentTerms;

  public type PaymentUpdate = JobPayments.PaymentUpdate;

  public type Metrics = {
    totalRequests : Nat;
    openRequests : Nat;
    acceptedRequests : Nat;
    totalQuotes : Nat;
    isPaused : Bool
  };

  public type VetKdCurve = { #bls12_381_g2 };

  public type VetKdKeyId = { curve : VetKdCurve; name : Text };

  public type VetKdPublicKeyRequest = { canister_id : ?Principal; context : Blob; key_id : VetKdKeyId };

  public type VetKdPublicKeyResponse = { public_key : Blob };

  public type VetKdDeriveKeyRequest = {
    input : Blob;
    context : Blob;
    transport_public_key : Blob;
    key_id : VetKdKeyId
  };

  public type VetKdDeriveKeyResponse = { encrypted_key : Blob };

  public type ContractorStats = {
    trustScore : Nat;
    jobsCompleted : Nat;
    reviewCount : Nat;
    isVerified : Bool;
    serviceZips : [Text]
  };

  public type ActingAgent = { contractor : Principal; stamp : AgentStamp; maxQuoteCents : ?Nat };

  /// Stored values the mixins read and change (main.mo passes the record to each).
  public type CanisterIds = {
    var contrCanisterId : Text;
    var feeCanisterId : Text;
    var payCanisterId : Text;
    var propCanisterId : Text
  };

  /// Stored values the mixins read and change (main.mo passes the record to each).
  public type Settings = {
    var vetkdKeyName : Text;
    var paymentRelayEntries : [Principal]
  }
}
