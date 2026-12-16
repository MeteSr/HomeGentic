import Set "mo:core/Set";
import Map "mo:core/Map";

// First migration: the chain starts from an empty canister (mainnet held no
// data when the chain was adopted). Types are inlined from the stable
// signature moc generates, so this file never depends on project code.
module {
  type CalendarEvent =
    {date : Text; description : Text; rrule : Text; title : Text; uid : Text};
  type CalendarFeed =
    {
      events : [CalendarEvent];
      token : Text;
      updatedAt : Int;
      version : Text
    };
  type CostCategory = {#Improvement; #Repair};
  type CostShare = {owner : Principal; since : Int; zip : Text};
  type EmailDraft =
    {
      amountCents : Nat;
      completedDate : Text;
      contractorName : Text;
      description : Text;
      fromAddress : Text;
      id : Text;
      owner : Principal;
      receivedAt : Int;
      serviceType : Text;
      subject : Text;
      title : Text;
      warrantyMonths : Nat
    };
  type Event =
    {
      createdAt : Int;
      kind : Text;
      recipient : ?Principal;
      refId : Text;
      seq : Nat;
      summary : Text
    };
  type InviteToken =
    {
      contractorPrincipal : ?Principal;
      createdAt : Int;
      expiresAt : Int;
      jobId : Text;
      propertyAddress : Text;
      token : Text;
      usedAt : ?Int
    };
  type JobPaper =
    {
      addedAt : Int;
      addedBy : Principal;
      kind : PaperKind;
      photoId : Text
    };
  type JobStatus =
    {
      #Completed;
      #InProgress;
      #Pending;
      #PendingHomeownerApproval;
      #RejectedByHomeowner;
      #Verified
    };
  type Job =
    {
      amount : Nat;
      completedDate : Int;
      contractor : ?Principal;
      contractorName : ?Text;
      contractorSigned : Bool;
      createdAt : Int;
      description : Text;
      homeowner : Principal;
      homeownerSigned : Bool;
      id : Text;
      isDiy : Bool;
      permitNumber : ?Text;
      propertyId : Text;
      serviceType : ServiceType;
      sourceQuoteId : ?Text;
      status : JobStatus;
      title : Text;
      verified : Bool;
      warrantyMonths : ?Nat
    };
  type PaperKind = {#FinalLienWaiver; #NoticeOfCommencement};
  type PermitStatus = {#Closed; #Expired; #Open};
  type ServiceType =
    {
      #BathroomRemodel;
      #Concrete;
      #Drywall;
      #Electrical;
      #Fencing;
      #Flooring;
      #Foundation;
      #GeneralHandyman;
      #Gutters;
      #HVAC;
      #Insulation;
      #KitchenRemodel;
      #Landscaping;
      #Other;
      #Painting;
      #Pest;
      #Plumbing;
      #Pool;
      #Roofing;
      #Solar;
      #Windows
    };
  type Set__195681557<T> = Set__29061695<T>;
  type Set__29061695<T> =
    Set.Set<T>;

  type OldActor = {};
  type NewActor = {
    var adminInitialized : Bool;
    var adminListEntries : [Principal];
    var authorizedSensors : [Principal];
    var bootstrapNonce : ?Text;
    calendarFeedTokens : Map.Map<Text, Principal>;
    calendarFeeds : Map.Map<Text, CalendarFeed>;
    var contrCanisterId : Text;
    contractorAttest : Map.Map<Text, Bool>;
    costCategories : Map.Map<Text, CostCategory>;
    costShares : Map.Map<Text, CostShare>;
    emailDrafts : Map.Map<Text, EmailDraft>;
    errsByMethod : Map.Map<Text, Nat>;
    var feeCanisterId : Text;
    formerOwners : Map.Map<Text, [Principal]>;
    inboxByOwner : Map.Map<Text, Text>;
    inboxDayCounts : Map.Map<Text, (Int, Nat)>;
    var inboxRelayEntries : [Principal];
    inboxTokens : Map.Map<Text, Principal>;
    inviteTokens : Map.Map<Text, InviteToken>;
    var isPaused : Bool;
    var jobIndexesFilled : Bool;
    jobPapers : Map.Map<Text, [JobPaper]>;
    jobs : Map.Map<Text, Job>;
    jobsByContractor : Map.Map<Text, Set__195681557<Text>>;
    jobsByHomeowner : Map.Map<Text, Set__195681557<Text>>;
    jobsByProperty : Map.Map<Text, Set__195681557<Text>>;
    var maxReadsPerMin : Nat;
    var maxUpdatesPerMin : Nat;
    var notifierEntries : [Principal];
    var notifyLatestSeq : Nat;
    notifyLog : Map.Map<Nat, Event>;
    var pauseExpiryNs : ?Int;
    var payCanisterId : Text;
    permitStatuses : Map.Map<Text, PermitStatus>;
    var photoCanisterId : Text;
    var propCanisterId : Text;
    readCallLimits : Map.Map<Text, (Nat, Int)>;
    var trustedCanisterEntries : [Principal];
    updateCallLimits : Map.Map<Text, (Nat, Int)>;
  };

  public func migration(_ : OldActor) : NewActor {
    {
      var adminInitialized = false;
      var adminListEntries = [];
      var authorizedSensors = [];
      var bootstrapNonce = null;
      calendarFeedTokens = Map.empty();
      calendarFeeds = Map.empty();
      var contrCanisterId = "";
      contractorAttest = Map.empty();
      costCategories = Map.empty();
      costShares = Map.empty();
      emailDrafts = Map.empty();
      errsByMethod = Map.empty();
      var feeCanisterId = "";
      formerOwners = Map.empty();
      inboxByOwner = Map.empty();
      inboxDayCounts = Map.empty();
      var inboxRelayEntries = [];
      inboxTokens = Map.empty();
      inviteTokens = Map.empty();
      var isPaused = false;
      var jobIndexesFilled = false;
      jobPapers = Map.empty();
      jobs = Map.empty();
      jobsByContractor = Map.empty();
      jobsByHomeowner = Map.empty();
      jobsByProperty = Map.empty();
      var maxReadsPerMin = 120;
      var maxUpdatesPerMin = 30;
      var notifierEntries = [];
      var notifyLatestSeq = 0;
      notifyLog = Map.empty();
      var pauseExpiryNs = null;
      var payCanisterId = "";
      permitStatuses = Map.empty();
      var photoCanisterId = "";
      var propCanisterId = "";
      readCallLimits = Map.empty();
      var trustedCanisterEntries = [];
      updateCallLimits = Map.empty();
    };
  };
};
