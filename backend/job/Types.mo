/// Types of the job canister, shared by main.mo and its mixins.
import Char "mo:core/Char";
import Array "mo:core/Array";
import Blob "mo:core/Blob";
import Debug "mo:core/Debug";
import Int "mo:core/Int";
import Map "mo:core/Map";
import Iter "mo:core/Iter";
import Set "mo:core/Set";
import List "mo:core/List";
import Nat "mo:core/Nat";
import Nat8 "mo:core/Nat8";
import Nat32 "mo:core/Nat32";
import Option "mo:core/Option";
import Principal "mo:core/Principal";
import Random "mo:core/Random";
import Result "mo:core/Result";
import Text "mo:core/Text";
import Time "mo:core/Time";
import Runtime "mo:core/Runtime";
import ServiceTypes "../shared/ServiceType";
import Notify "../shared/Notify";
import Index "../shared/Index";
import Uuid "../shared/Uuid";
import RateLimit "../shared/RateLimit";
import Admin "../shared/Admin";
import Score "../shared/Score";
import Canisters "../shared/Canisters";
import Inspect "../shared/Inspect";
import Errors "../shared/Errors";
import ApiDoc "ApiDoc";
import Oql "../shared/Oql";
import LocalCosts "LocalCosts";
import JobOql "JobOql";

module {
  public type ServiceType = ServiceTypes.ServiceType;

  public type JobStatus = {
    #Pending;
    #InProgress;
    #Completed;
    #Verified;
    #PendingHomeownerApproval; // contractor proposed, awaiting homeowner sign-off
    #RejectedByHomeowner // homeowner declined — kept briefly for audit, then pruned
  };

  /// Lightweight job summary consumed by the market canister's computePropertyScore.
  /// serviceType is serialised to Text so the market canister avoids importing the
  /// ServiceType variant; completedDate is converted to a calendar year.
  public type JobSnapshot = {
    serviceType : Text;
    completedYear : Nat;
    amountCents : Nat;
    isDiy : Bool;
    isVerified : Bool
  };

  public type Job = {
    id : Text;
    propertyId : Text;
    homeowner : Principal;
    contractor : ?Principal;
    title : Text;
    serviceType : ServiceType;
    description : Text;
    contractorName : ?Text; // null = DIY
    amount : Nat; // cents
    completedDate : Time.Time;
    permitNumber : ?Text; // null = no permit / not applicable
    warrantyMonths : ?Nat; // null = no warranty
    isDiy : Bool;
    status : JobStatus;
    verified : Bool;
    homeownerSigned : Bool;
    contractorSigned : Bool;
    createdAt : Time.Time;
    sourceQuoteId : ?Text // null = not sourced via a HomeGentic quote request; set = referral fee applies on verification
  };

  /// #713: the owner's own mark on a job for their improvements record. An
  /// improvement can add to the home's cost basis; a repair keeps it as it
  /// was. HomeGentic doesn't decide which applies: the owner's tax preparer does.
  public type CostCategory = { #Improvement; #Repair };

  /// #716: where a job's building permit stands, as the household records it
  /// (or as a permit import found it). HomeGentic doesn't check it with the
  /// permit office: the record says what the owner filed.
  public type PermitStatus = { #Open; #Closed; #Expired };

  /// #716: close-out papers filed on a job. The file itself is a document in
  /// the home's vault (photo canister); `photoId` points at it.
  public type PaperKind = { #FinalLienWaiver; #NoticeOfCommencement };

  public type JobPaper = {
    kind : PaperKind;
    photoId : Text;
    addedBy : Principal;
    addedAt : Int
  };

  public type JobCloseout = {
    jobId : Text;
    permitStatus : ?PermitStatus;
    papers : [JobPaper]
  };

  public type Error = Errors.Common or {
    #AlreadyVerified;
    #TierLimitReached : Text
  };

  public type Metrics = {
    totalJobs : Nat;
    pendingJobs : Nat;
    completedJobs : Nat;
    verifiedJobs : Nat;
    diyJobs : Nat;
    isPaused : Bool;
    errorsByMethod : [(Text, Nat)]
  };

  /// Short-lived token that lets a contractor sign a job without having an account.
  public type InviteToken = {
    token : Text; // "INV_<32 hex chars>" — unguessable
    jobId : Text;
    propertyAddress : Text; // denormalised at creation — avoids cross-canister call on verify page
    createdAt : Int;
    expiresAt : Int; // createdAt + 48 hours
    usedAt : ?Int; // null until redeemed
    contractorPrincipal : ?Principal // M-12: optional lock to one redeemer; null = bearer link (the guest-contractor flow — createInviteToken always issues these)
  };

  /// Subset of job data returned to the public verify page (no auth required).
  public type InvitePreview = {
    jobId : Text;
    title : Text;
    serviceType : ServiceType;
    description : Text;
    amount : Nat;
    completedDate : Int;
    propertyAddress : Text;
    contractorName : ?Text;
    expiresAt : Int;
    alreadySigned : Bool
  };

  public type EmailDraft = {
    id : Text;
    owner : Principal;
    receivedAt : Int;
    fromAddress : Text;
    subject : Text;
    title : Text;
    serviceType : Text; // display label, "" when unknown
    contractorName : Text;
    amountCents : Nat;
    completedDate : Text; // YYYY-MM-DD, "" when unknown
    warrantyMonths : Nat; // 0 when none
    description : Text
  };

  public type EmailDraftInput = {
    fromAddress : Text;
    subject : Text;
    title : Text;
    serviceType : Text;
    contractorName : Text;
    amountCents : Nat;
    completedDate : Text;
    warrantyMonths : Nat;
    description : Text
  };

  public type InboxCheck = { #accepting; #unknown; #full };

  public type InboxActivity = { forwarded : Bool; openDrafts : Nat };

  public type CalendarEvent = {
    uid : Text; // stable id within HomeGentic, e.g. "warranty-<jobId>"
    date : Text; // YYYY-MM-DD, an all-day event
    title : Text;
    description : Text;
    rrule : Text // "" or e.g. "FREQ=MONTHLY;INTERVAL=3"
  };

  public type CalendarFeed = {
    token : Text;
    version : Text; // the app's fingerprint of the published events
    events : [CalendarEvent];
    updatedAt : Int // ns; 0 until first published
  };

  public type CalendarFeedStatus = {
    token : Text;
    version : Text;
    eventCount : Nat;
    updatedAt : Int
  };

  public type CalendarFeedView = {
    events : [CalendarEvent];
    updatedAt : Int
  };

  /// A home whose owner shares its finished job costs. `zip` is read from the
  /// home's record when sharing is turned on, never typed by the owner.
  public type CostShare = { owner : Principal; zip : Text; since : Int };

  public type VerifiedCosts = LocalCosts.Stats;

  /// Stored values the mixins read and change (main.mo passes the record to each).
  public type CanisterIds = {
    var propCanisterId : Text;
    var photoCanisterId : Text;
    var contrCanisterId : Text;
    var feeCanisterId : Text;
    var payCanisterId : Text
  };

  /// Stored values the mixins read and change (main.mo passes the record to each).
  public type Settings = {
    var isPaused : Bool;
    var authorizedSensors : [Principal];
    var maxUpdatesPerMin : Nat;
    var maxReadsPerMin : Nat;
    var adminInitialized : Bool;
    var adminListEntries : [Principal];
    var trustedCanisterEntries : [Principal];
    var bootstrapNonce : ?Text;
    var inboxRelayEntries : [Principal];
    var pauseExpiryNs : ?Int
  };

  /// Stored values the mixins read and change (main.mo passes the record to each).
  public type Counters = {
    var notifyLatestSeq : Nat
  }
}
