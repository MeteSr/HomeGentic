import Map "mo:core/Map";

// First migration: the chain starts from an empty canister (mainnet held no
// data when the chain was adopted). Types are inlined from the stable
// signature moc generates, so this file never depends on project code.
module {
  type ApprovalStatus = {#Approved; #Declined; #Pending};
  type ArchitecturalReview =
    {
      approvalDocId : ?Text;
      conditions : Text;
      createdAt : Int;
      decisionDate : Text;
      details : Text;
      id : Text;
      jobId : ?Text;
      project : Text;
      propertyId : Text;
      status : ReviewStatus;
      submittedDate : Text;
      updatedAt : Int
    };
  type ClaimLogEntry = {addedAt : Int; date : Text; note : Text};
  type ClaimOutcome =
    {#Approved; #Denied; #Open; #PartlyApproved; #Withdrawn};
  type ClaimStatus__1045437752 =
    {
      #Approved : {at : Int};
      #AwaitingReview;
      #Cancelled : {at : Int; by : Principal};
      #Completed : {at : Int};
      #Rejected : {at : Int; reason : Text}
    };
  type ClaimStatus__704708513 = {#Closed; #Open};
  type Claim__656020841 =
    {
      claimant : Principal;
      claimantName : Text;
      fileName : Text;
      id : Text;
      mimeType : Text;
      note : Text;
      openedAt : Int;
      proofKind : ProofKind;
      proofSize : Nat;
      propertyId : Text;
      status : ClaimStatus__1045437752;
      waitEndsAt : Int
    };
  type Claim__77542192 =
    {
      claimNumber : Text;
      createdAt : Int;
      dateFiled : Text;
      id : Text;
      issue : Text;
      jobId : ?Text;
      outcome : ClaimOutcome;
      outcomeNotes : Text;
      propertyId : Text;
      serviceFeePaidCents : ?Nat;
      updatedAt : Int
    };
  type CondoRecord =
    {
      associationName : Text;
      milestoneDocId : ?Text;
      milestoneLastDate : Text;
      milestoneNextDue : Text;
      notes : Text;
      reserveStudyDocId : ?Text;
      reserveStudyLastDate : Text;
      reserveStudyNextDue : Text;
      updatedAt : Int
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
  type Exemption =
    {#Applied; #Denied; #Granted; #NotApplying; #Unknown};
  type Fixture =
    {
      brand : Text;
      id : Text;
      installedDate : Text;
      model : Text;
      notes : Text;
      serialNumber : Text;
      warrantyExpiry : Text
    };
  type FloodZone =
    {
      baseFloodElevation : Text;
      checkedAt : Int;
      firmEffectiveDate : Text;
      firmPanel : Text;
      latitude : Text;
      longitude : Text;
      matchedAddress : Text;
      specialFloodHazardArea : Bool;
      status : Status;
      zone : Text;
      zoneSubtype : Text
    };
  type GuideContact = {name : Text; phone : Text; role : Text};
  type GuideLink =
    {
      createdAt : Int;
      createdBy : Principal;
      expiresAt : Int;
      name : Text;
      propertyId : Text;
      revoked : Bool;
      token : Text
    };
  type HouseGuide =
    {
      alarm : Text;
      contacts : [GuideContact];
      electricPanel : Text;
      gasShutoff : Text;
      notes : Text;
      photoIds : [Text];
      recyclingDay : Text;
      trashDay : Text;
      updatedAt : Int;
      waterShutoff : Text;
      wifiName : Text;
      wifiPassword : Text
    };
  type HurricaneDeductible =
    {#Amount : Nat; #PercentOfCoverageA : Nat};
  type InsuranceClaim =
    {
      adjusterContact : Text;
      adjusterName : Text;
      cause : Text;
      claimNumber : Text;
      createdAt : Int;
      dateOfLoss : Text;
      description : Text;
      id : Text;
      log : [ClaimLogEntry];
      propertyId : Text;
      status : ClaimStatus__704708513;
      title : Text;
      updatedAt : Int
    };
  type InsurancePolicy =
    {
      carrier : Text;
      coverageACents : ?Nat;
      hurricaneDeductible : ?HurricaneDeductible;
      policyNumber : Text;
      renewalDate : Text;
      updatedAt : Int
    };
  type InventoryItem =
    {
      category : Text;
      createdAt : Int;
      id : Text;
      name : Text;
      notes : Text;
      propertyId : Text;
      purchaseDate : Text;
      quantity : Nat;
      roomId : ?Text;
      serialNumber : Text;
      updatedAt : Int;
      valueCents : ?Nat
    };
  type Loan =
    {
      currentValueCents : ?Nat;
      firstPaymentDate : Text;
      lender : Text;
      monthlyEscrowCents : ?Nat;
      monthlyPmiCents : ?Nat;
      originalAmountCents : Nat;
      originalValueCents : ?Nat;
      rateThousandthsPct : Nat;
      statementBalanceCents : ?Nat;
      statementDate : Text;
      termMonths : Nat;
      updatedAt : Int
    };
  type ManagerInvite =
    {
      createdAt : Int;
      displayName : Text;
      expiresAt : Int;
      invitedBy : Principal;
      propertyId : Text;
      role : ManagerRole;
      spendLimitCents : ?Nat;
      token : Text
    };
  type ManagerRole = {#CoOwner; #Manager; #Viewer};
  type OwnerNotification =
    {
      description : Text;
      id : Nat;
      managerName : Text;
      managerPrincipal : Principal;
      seen : Bool;
      timestamp : Int
    };
  type PendingApprovalRequest =
    {
      amountCents : Nat;
      createdAt : Int;
      description : Text;
      id : Nat;
      propertyId : Text;
      requestedBy : Principal;
      requesterName : Text;
      status : ApprovalStatus
    };
  type PendingTransfer =
    {
      expiresAt : Int;
      from : Principal;
      initiatedAt : Int;
      propertyId : Text;
      token : Text
    };
  type Plan__829848496 =
    {
      claimContact : Text;
      contractDocId : ?Text;
      contractNumber : Text;
      coverageNotes : Text;
      exclusionNotes : Text;
      planName : Text;
      provider : Text;
      renewalDate : Text;
      serviceFeeCents : ?Nat;
      startDate : Text;
      updatedAt : Int
    };
  type Plan__918734067 =
    {
      doneSteps : [Text];
      startedAt : Int;
      tasks : [Task];
      updatedAt : Int
    };
  type ProofKind =
    {
      #DeathCertificate;
      #LettersOfAdministration;
      #LettersTestamentary;
      #TrustDocument
    };
  type Proof = {data : Blob; fileName : Text; mimeType : Text};
  type PropertyManager =
    {
      addedAt : Int;
      displayName : Text;
      principal : Principal;
      role : ManagerRole;
      spendLimitCents : ?Nat
    };
  type PropertyType =
    {#Condo; #MultiFamily; #SingleFamily; #Townhouse};
  type Property =
    {
      address : Text;
      city : Text;
      conflictWindowEndsAt : ?Int;
      contestedWithId : ?Text;
      createdAt : Int;
      id : Text;
      identitySessionId : ?Text;
      identityVerified : ?Bool;
      identityVerifiedAt : ?Int;
      isActive : Bool;
      nameOnDocument : ?Text;
      nameOnId : ?Text;
      owner : Principal;
      propertyType : PropertyType;
      squareFeet : Nat;
      state : Text;
      tier : SubscriptionTier;
      updatedAt : Int;
      verificationDate : ?Int;
      verificationDocHash : ?Text;
      verificationLevel : VerificationLevel;
      verificationMethod : ?Text;
      yearBuilt : Nat;
      zipCode : Text
    };
  type ReviewStatus =
    {
      #Approved;
      #ApprovedWithConditions;
      #Denied;
      #Planned;
      #Submitted;
      #Withdrawn
    };
  type RoomRecord =
    {
      createdAt : Int;
      fixtures : [Fixture];
      floorName : Text;
      floorType : Text;
      id : Text;
      name : Text;
      notes : Text;
      owner : Principal;
      paintBrand : Text;
      paintCode : Text;
      paintColor : Text;
      propertyId : Text;
      updatedAt : Int
    };
  type SpecialAssessment =
    {
      amountCents : Nat;
      createdAt : Int;
      documentId : ?Text;
      dueDate : Text;
      id : Text;
      notes : Text;
      paidDate : Text;
      propertyId : Text;
      title : Text;
      updatedAt : Int
    };
  type Status = {#Mapped; #NotMapped};
  type SubscriptionTier =
    {#ContractorFree; #ContractorPro; #Free; #Pro};
  type Successor =
    {
      email : Text;
      name : Text;
      namedAt : Int;
      relationship : Text;
      token : Text
    };
  type SystemYear = {installYear : Nat; name : Text};
  type TaskUrgency = {#Monitor; #Repair; #Safety};
  type Task =
    {
      area : Text;
      createdAt : Int;
      detail : Text;
      id : Text;
      title : Text;
      urgency : TaskUrgency
    };
  type TransferRecord =
    {
      from : Principal;
      propertyId : Text;
      timestamp : Int;
      to : Principal;
      txHash : Text
    };
  type VerificationLevel =
    {#Basic; #PendingReview; #Premium; #Unverified};
  type Year =
    {
      assessedValueCents : ?Nat;
      exemption : Exemption;
      marketValueCents : ?Nat;
      notes : Text;
      petitionDeadline : Text;
      taxableValueCents : ?Nat;
      updatedAt : Int;
      year : Nat
    };

  type OldActor = {};
  type NewActor = {
    addressClaimSince : Map.Map<Text, Int>;
    addressIdx : Map.Map<Text, Text>;
    var adminInitialized : Bool;
    var admins : [Principal];
    var approvalCounter : Nat;
    approvalsMap : Map.Map<Text, [PendingApprovalRequest]>;
    archReviews : Map.Map<Text, ArchitecturalReview>;
    var auditCanisterId : ?Principal;
    var bootstrapNonce : ?Text;
    condoRecords : Map.Map<Text, CondoRecord>;
    errsByMethod : Map.Map<Text, Nat>;
    var fixtureCounter : Nat;
    floodZones : Map.Map<Text, FloodZone>;
    guideLinks : Map.Map<Text, GuideLink>;
    homeWarrantyClaims : Map.Map<Text, Claim__77542192>;
    homeWarrantyPlans : Map.Map<Text, Plan__829848496>;
    houseGuides : Map.Map<Text, HouseGuide>;
    var identityRelayEntries : [Principal];
    insuranceClaims : Map.Map<Text, InsuranceClaim>;
    insurancePolicies : Map.Map<Text, InsurancePolicy>;
    inventoryItems : Map.Map<Text, InventoryItem>;
    var isPaused : Bool;
    var jobCanisterId : ?Principal;
    var listingCanisterId : Text;
    managerInvites : Map.Map<Text, ManagerInvite>;
    managerTokenIdx : Map.Map<Text, Text>;
    managersMap : Map.Map<Text, [PropertyManager]>;
    var maxUpdatesPerMin : Nat;
    mortgageLoans : Map.Map<Text, Loan>;
    moveInPlans : Map.Map<Text, Plan__918734067>;
    var moveInTaskCounter : Nat;
    var notifCounter : Nat;
    var notifierEntries : [Principal];
    var notifyLatestSeq : Nat;
    notifyLog : Map.Map<Nat, Event>;
    openClaimByProperty : Map.Map<Text, Text>;
    ownerNotifs : Map.Map<Text, [OwnerNotification]>;
    var pauseExpiryNs : ?Int;
    var payCanisterId : Text;
    pendingTransfers : Map.Map<Text, PendingTransfer>;
    var photoCanisterId : Text;
    properties : Map.Map<Text, Property>;
    propertyInvitesIdx : Map.Map<Text, [Text]>;
    propertyTaxYears : Map.Map<Text, [Year]>;
    var quoteCanisterId : Text;
    var roomCounter : Nat;
    rooms : Map.Map<Text, RoomRecord>;
    specialAssessments : Map.Map<Text, SpecialAssessment>;
    var successionClaimCounter : Nat;
    successionClaims : Map.Map<Text, Claim__656020841>;
    successionProofs : Map.Map<Text, Proof>;
    successorTokenIdx : Map.Map<Text, Text>;
    successors : Map.Map<Text, Successor>;
    systemYears : Map.Map<Text, [SystemYear]>;
    tokenIndex : Map.Map<Text, Text>;
    var transferCounter : Nat;
    transfers : Map.Map<Nat, TransferRecord>;
    var trustedCanisterEntries : [Principal];
    updateCallLimits : Map.Map<Text, (Nat, Int)>;
  };

  public func migration(_ : OldActor) : NewActor {
    {
      addressClaimSince = Map.empty();
      addressIdx = Map.empty();
      var adminInitialized = false;
      var admins = [];
      var approvalCounter = 0;
      approvalsMap = Map.empty();
      archReviews = Map.empty();
      var auditCanisterId = null;
      var bootstrapNonce = null;
      condoRecords = Map.empty();
      errsByMethod = Map.empty();
      var fixtureCounter = 0;
      floodZones = Map.empty();
      guideLinks = Map.empty();
      homeWarrantyClaims = Map.empty();
      homeWarrantyPlans = Map.empty();
      houseGuides = Map.empty();
      var identityRelayEntries = [];
      insuranceClaims = Map.empty();
      insurancePolicies = Map.empty();
      inventoryItems = Map.empty();
      var isPaused = false;
      var jobCanisterId = null;
      var listingCanisterId = "";
      managerInvites = Map.empty();
      managerTokenIdx = Map.empty();
      managersMap = Map.empty();
      var maxUpdatesPerMin = 30;
      mortgageLoans = Map.empty();
      moveInPlans = Map.empty();
      var moveInTaskCounter = 0;
      var notifCounter = 0;
      var notifierEntries = [];
      var notifyLatestSeq = 0;
      notifyLog = Map.empty();
      openClaimByProperty = Map.empty();
      ownerNotifs = Map.empty();
      var pauseExpiryNs = null;
      var payCanisterId = "";
      pendingTransfers = Map.empty();
      var photoCanisterId = "";
      properties = Map.empty();
      propertyInvitesIdx = Map.empty();
      propertyTaxYears = Map.empty();
      var quoteCanisterId = "";
      var roomCounter = 0;
      rooms = Map.empty();
      specialAssessments = Map.empty();
      var successionClaimCounter = 0;
      successionClaims = Map.empty();
      successionProofs = Map.empty();
      successorTokenIdx = Map.empty();
      successors = Map.empty();
      systemYears = Map.empty();
      tokenIndex = Map.empty();
      var transferCounter = 0;
      transfers = Map.empty();
      var trustedCanisterEntries = [];
      updateCallLimits = Map.empty();
    };
  };
};
