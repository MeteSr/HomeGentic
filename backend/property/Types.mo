/// Types of the property canister, shared by main.mo and its mixins.
import Time "mo:core/Time";
import Errors "../shared/Errors";
import Insurance "Insurance";
import HouseGuide "HouseGuide";
import Hoa "Hoa";
import HomeFinance "HomeFinance";
import FloodZone "FloodZone";
import MoveIn "MoveIn";
import SystemYears "SystemYears";
import PropertyTax "PropertyTax";
import Succession "Succession";

module {
  public type PropertyType = {
    #SingleFamily;
    #Condo;
    #Townhouse;
    #MultiFamily
  };

  /// Ownership verification level.
  ///
  ///  #Unverified   — registered, no documents submitted
  ///  #PendingReview — documents uploaded, awaiting admin approval
  ///  #Basic         — utility bill confirmed (self-serve + admin reviewed)
  ///  #Premium       — deed or county tax record confirmed
  public type VerificationLevel = {
    #Unverified;
    #PendingReview;
    #Basic;
    #Premium
  };

  public type SubscriptionTier = {
    #Free; // unsubscribed sentinel — 0 properties (blocked)
    #Pro; // 5 properties
    #ContractorFree; // 0 properties — contractors work on others' properties
    #ContractorPro // unlimited
  };

  /// Full on-chain property record.
  ///
  /// verificationDate / verificationMethod / verificationDocHash are null
  /// until the owner submits verification documents.  Making them optional
  /// keeps canister upgrades backward-compatible.
  public type Property = {
    id : Text;
    owner : Principal;
    address : Text;
    city : Text;
    state : Text;
    zipCode : Text;
    propertyType : PropertyType;
    yearBuilt : Nat;
    squareFeet : Nat;
    verificationLevel : VerificationLevel;
    verificationDate : ?Time.Time; // set when level moves to Basic/Premium
    verificationMethod : ?Text; // "UtilityBill" | "DeedRecord" | "TaxRecord"
    verificationDocHash : ?Text; // SHA-256 hex of the submitted document
    tier : SubscriptionTier;
    createdAt : Int;
    updatedAt : Int;
    isActive : Bool;
    // ── Verify v2 fields ──────────────────────────────────────────────────
    identityVerified : ?Bool; // null = not started, true = cleared by Stripe
    identityVerifiedAt : ?Time.Time;
    identitySessionId : ?Text; // Stripe VerificationSession ID
    nameOnId : ?Text; // legal name extracted from Stripe
    nameOnDocument : ?Text; // name on the submitted ownership document
    contestedWithId : ?Text; // property ID of the competing claim
    conflictWindowEndsAt : ?Time.Time // set when both proofs submitted (#PendingReview)
  };

  public type PulseProperty = {
    id : Text;
    address : Text;
    city : Text;
    state : Text;
    zipCode : Text;
    yearBuilt : Nat
  };

  /// #711: the hurricane deductible on a home insurance policy, as printed on
  /// the declarations page: a whole percent of Coverage A (1–25) or a dollar
  /// amount in cents.
  public type HurricaneDeductible = {
    #PercentOfCoverageA : Nat;
    #Amount : Nat
  };

  /// #711: the household's own copy of the home's insurance policy details.
  /// `renewalDate` is a calendar date, "YYYY-MM-DD". Nothing here is checked
  /// with the carrier.
  public type InsurancePolicyInput = {
    carrier : Text;
    policyNumber : Text;
    renewalDate : Text;
    coverageACents : ?Nat;
    hurricaneDeductible : ?HurricaneDeductible
  };

  public type InsurancePolicy = {
    carrier : Text;
    policyNumber : Text;
    renewalDate : Text;
    coverageACents : ?Nat;
    hurricaneDeductible : ?HurricaneDeductible;
    updatedAt : Int
  };

  /// #711: what the weekly Home Pulse email needs for a renewal reminder.
  public type PulseInsurance = {
    propertyId : Text;
    carrier : Text;
    renewalDate : Text
  };

  /// One appliance for the relay's weekly CPSC recall check (Home Pulse).
  public type PulseAppliance = {
    propertyId : Text;
    room : Text;
    brand : Text;
    model : Text
  };

  public type ClaimStatus = Insurance.ClaimStatus;

  public type ClaimInput = Insurance.ClaimInput;

  public type ClaimLogEntry = Insurance.ClaimLogEntry;

  public type InsuranceClaim = Insurance.InsuranceClaim;

  public type InventoryItemInput = Insurance.InventoryItemInput;

  public type InventoryItem = Insurance.InventoryItem;

  public type GuideContact = HouseGuide.GuideContact;

  public type HouseGuideInput = HouseGuide.GuideInput;

  public type HouseGuideRecord = HouseGuide.HouseGuide;

  public type HouseGuideLink = HouseGuide.GuideLink;

  public type SharedHouseGuide = HouseGuide.SharedHouseGuide;

  public type ReviewStatus = Hoa.ReviewStatus;

  public type ReviewInput = Hoa.ReviewInput;

  public type ArchitecturalReview = Hoa.ArchitecturalReview;

  public type AssessmentInput = Hoa.AssessmentInput;

  public type SpecialAssessment = Hoa.SpecialAssessment;

  public type CondoRecordInput = Hoa.CondoRecordInput;

  public type CondoRecord = Hoa.CondoRecord;

  public type HomeWarrantyPlanInput = HomeFinance.PlanInput;

  public type HomeWarrantyPlan = HomeFinance.Plan;

  public type WarrantyClaimOutcome = HomeFinance.ClaimOutcome;

  public type HomeWarrantyClaimInput = HomeFinance.ClaimInput;

  public type HomeWarrantyClaim = HomeFinance.Claim;

  public type MortgageLoanInput = HomeFinance.LoanInput;

  public type MortgageLoan = HomeFinance.Loan;

  public type PulseHomeFinance = HomeFinance.PulseHomeFinance;

  public type FloodZoneStatus = FloodZone.Status;

  public type FloodZoneInput = FloodZone.Input;

  public type FloodZoneRecord = FloodZone.FloodZone;

  public type FloodTarget = FloodZone.Target;

  public type MoveInTaskUrgency = MoveIn.TaskUrgency;

  public type TaxExemption = PropertyTax.Exemption;

  public type PropertyTaxYearInput = PropertyTax.YearInput;

  public type PropertyTaxYear = PropertyTax.Year;

  public type PulsePropertyTax = PropertyTax.PulsePropertyTax;

  public type MoveInTaskInput = MoveIn.TaskInput;

  public type MoveInTask = MoveIn.Task;

  public type MoveInPlan = MoveIn.Plan;

  public type SystemYear = SystemYears.SystemYear;

  public type PulseSetup = SystemYears.PulseSetup;

  public type SuccessorInput = Succession.SuccessorInput;

  public type Successor = Succession.Successor;

  public type SuccessionProofKind = Succession.ProofKind;

  public type SuccessionClaimInput = Succession.ClaimInput;

  public type SuccessionClaimStatus = Succession.ClaimStatus;

  public type SuccessionClaim = Succession.Claim;

  public type SuccessionProof = Succession.Proof;

  /// What a successor link shows: the home (identity and verification
  /// evidence blanked), who the owner named, and the waiting period.
  public type SuccessionInvite = {
    property : Property;
    successorName : Text;
    waitDays : Nat
  };

  /// One claim in the admin review queue.
  public type SuccessionReview = {
    claim : SuccessionClaim;
    property : Property;
    successor : ?Successor
  };

  /// What the notification relay needs to send a waiting-period reminder.
  public type SuccessionNotice = {
    claim : SuccessionClaim;
    address : Text;
    household : [Principal]
  };

  public type RegisterPropertyArgs = {
    address : Text;
    city : Text;
    state : Text;
    zipCode : Text;
    propertyType : PropertyType;
    yearBuilt : Nat;
    squareFeet : Nat;
    tier : SubscriptionTier
  };

  public type Metrics = {
    totalProperties : Nat;
    verifiedProperties : Nat;
    pendingReviewProperties : Nat;
    unverifiedProperties : Nat;
    isPaused : Bool;
    errorsByMethod : [(Text, Nat)]
  };

  /// Aggregated verification status for the v2 verify flow.
  public type VerifyStatus = {
    propertyId : Text;
    address : Text;
    city : Text;
    state : Text;
    verificationLevel : VerificationLevel;
    claimStartedAt : Int; // nanoseconds — property.createdAt
    claimWindowEndsAt : Int; // end of the 7-day window addressConflict enforces
    identityVerified : Bool;
    identityVerifiedAt : ?Time.Time;
    identitySessionId : ?Text;
    nameOnId : ?Text;
    verificationDocHash : ?Text;
    verificationMethod : ?Text;
    nameOnDocument : ?Text;
    contestedWithId : ?Text;
    conflictWindowEndsAt : ?Time.Time
  };

  public type BulkImportError = {
    index : Nat; // 0-based row index in input array
    reason : Text
  };

  public type BulkImportResult = {
    succeeded : [Text]; // property IDs created
    failed : [BulkImportError]
  };

  public type Error = Errors.Common or {
    #LimitReached;
    /// Address is already registered AND verified by another owner.
    #DuplicateAddress;
    /// Address is registered by another user who still has time to verify.
    /// Carries the Unix-nanosecond timestamp when the window expires.
    #AddressConflict : Int
  };

  /// Access level granted to a delegated manager.
  ///
  ///  #Viewer  — read-only: can view all data but cannot make changes.
  ///  #Manager — operational: can add/edit jobs, approve proposals,
  ///             manage rooms/fixtures, upload photos, record bills.
  ///             Cannot transfer the property or manage other managers.
  ///  #CoOwner — full control alongside the owner (no spend limit, no
  ///             approvals) but cannot remove the original owner.
  public type ManagerRole = { #Viewer; #Manager; #CoOwner };

  /// A principal's standing on one property (see getAccessRole).
  public type AccessRole = { #Owner; #CoOwner; #Manager; #Viewer; #NoAccess };

  /// A principal that has been granted delegated access to a property.
  public type PropertyManager = {
    principal : Principal;
    role : ManagerRole;
    /// Free-text display name set by the owner (e.g. "Sarah - daughter").
    displayName : Text;
    addedAt : Time.Time;
    /// Spend threshold in cents — actions at or under this amount don't need
    /// owner approval. Null means no limit (full trust). Not meaningful for
    /// #Viewer (read-only) or #CoOwner (never limited).
    spendLimitCents : ?Nat
  };

  /// Pending manager invite — claimed by the invitee via bearer token.
  public type ManagerInvite = {
    propertyId : Text;
    token : Text;
    role : ManagerRole;
    displayName : Text; // pre-filled name the owner sets
    invitedBy : Principal;
    createdAt : Time.Time;
    expiresAt : Time.Time;
    spendLimitCents : ?Nat
  };

  /// A notification pushed to the property owner when a manager performs
  /// a significant write action (job approval, large expense, etc.).
  public type OwnerNotification = {
    id : Nat;
    managerPrincipal : Principal;
    managerName : Text;
    description : Text;
    timestamp : Time.Time;
    seen : Bool
  };

  /// Status of a manager's request to spend above their limit.
  public type ApprovalStatus = { #Pending; #Approved; #Declined };

  /// A manager's request to exceed their spend limit — sits in the owner's
  /// approval queue until the owner responds.
  public type PendingApprovalRequest = {
    id : Nat;
    propertyId : Text;
    requestedBy : Principal;
    requesterName : Text;
    description : Text;
    amountCents : Nat;
    createdAt : Time.Time;
    status : ApprovalStatus
  };

  /// Immutable record of a single ownership transfer event.
  public type TransferRecord = {
    propertyId : Text;
    from : Principal;
    to : Principal;
    timestamp : Time.Time;
    /// Optional hash / txid from an off-chain deed recording or blockchain tx.
    /// Empty string when not provided.
    txHash : Text
  };

  /// Pending transfer awaiting claim via bearer token.
  ///
  /// The seller calls initiateTransfer() and receives a URL-safe token.
  /// Any principal that presents the token before expiresAt can claim
  /// the property — no prior knowledge of the buyer's principal needed.
  public type PendingTransfer = {
    propertyId : Text;
    from : Principal;
    token : Text; // bearer token embedded in the claim URL
    initiatedAt : Time.Time;
    expiresAt : Time.Time // initiatedAt + NINETY_DAYS_NS
  };

  public type Fixture = {
    id : Text;
    brand : Text;
    model : Text;
    serialNumber : Text;
    installedDate : Text; // YYYY-MM-DD or ""
    warrantyExpiry : Text; // YYYY-MM-DD or ""
    notes : Text
  };

  public type RoomRecord = {
    id : Text;
    propertyId : Text;
    owner : Principal;
    name : Text;
    floorName : Text; // floor/level label e.g. "First Floor", "Basement", "2", "L3"
    floorType : Text;
    paintColor : Text;
    paintBrand : Text;
    paintCode : Text;
    notes : Text;
    fixtures : [Fixture];
    createdAt : Time.Time;
    updatedAt : Time.Time
  };

  public type CreateRoomArgs = {
    propertyId : Text;
    name : Text;
    floorName : Text;
    floorType : Text;
    paintColor : Text;
    paintBrand : Text;
    paintCode : Text;
    notes : Text
  };

  public type UpdateRoomArgs = {
    name : Text;
    floorName : Text;
    floorType : Text;
    paintColor : Text;
    paintBrand : Text;
    paintCode : Text;
    notes : Text
  };

  public type AddFixtureArgs = {
    brand : Text;
    model : Text;
    serialNumber : Text;
    installedDate : Text;
    warrantyExpiry : Text;
    notes : Text
  };

  public type RoomMetrics = {
    totalRooms : Nat;
    totalFixtures : Nat
  };

  public type AddressMatch = {
    id : Text;
    owner : Principal;
    address : Text // "12 Elm St, Austin, TX 78701"
  };

  public type JobPropertyAddress = {
    jobId : Text;
    propertyId : Text;
    address : Text
  };

  /// How many of each record a home may hold. Free accounts cost nothing to
  /// make, so Free homes get smaller caps (about 0.75 MB of these records per
  /// home instead of about 11 MB); Pro keeps the module limits.
  public type RecordCaps = {
    free : Bool;
    claims : Nat;
    claimLog : Nat;
    inventory : Nat;
    reviews : Nat;
    assessments : Nat;
    warrantyClaims : Nat
  };

  /// Stored values the mixins read and change (main.mo passes the record to each).
  public type CanisterIds = {
    var payCanisterId : Text;
    var jobCanisterId : ?Principal;
    var quoteCanisterId : Text;
    var listingCanisterId : Text;
    var photoCanisterId : Text;
    var billsCanisterId : Text;
    var reportCanisterId : Text;
    var auditCanisterId : ?Principal
  };

  /// Stored values the mixins read and change (main.mo passes the record to each).
  public type Settings = {
    var notifierEntries : [Principal];
    var isPaused : Bool;
    var pauseExpiryNs : ?Int;
    var admins : [Principal];
    var identityRelayEntries : [Principal];
    var maxUpdatesPerMin : Nat;
    var adminInitialized : Bool;
    var trustedCanisterEntries : [Principal];
    var bootstrapNonce : ?Text
  };

  /// Stored values the mixins read and change (main.mo passes the record to each).
  public type Counters = {
    var roomCounter : Nat;
    var fixtureCounter : Nat;
    var approvalCounter : Nat;
    var successionClaimCounter : Nat;
    var notifyLatestSeq : Nat;
    var moveInTaskCounter : Nat
  }
}
