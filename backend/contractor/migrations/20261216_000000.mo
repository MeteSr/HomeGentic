import Map "mo:core/Map";

// First migration: the chain starts from an empty canister (mainnet held no
// data when the chain was adopted). Types are inlined from the stable
// signature moc generates, so this file never depends on project code.
module {
  type AgentEndpoint =
    {
      agent : Principal;
      cardName : Text;
      cardUrl : Text;
      checkedAt : Int;
      contractor : Principal;
      domain : Text;
      serviceUrl : Text
    };
  type AgentLink =
    {
      agent : Principal;
      contractor : Principal;
      createdAt : Int;
      expiresAt : Int;
      maxQuoteCents : ?Nat;
      name : Text;
      scopes : [AgentScope]
    };
  type AgentScope = {#OfferVisitTimes; #ReadLeads; #SubmitQuote};
  type ContractorOrigin = {#GuestSigned : Text; #SelfRegistered};
  type ContractorProfile =
    {
      alertZips : [Text];
      bio : ?Text;
      createdAt : Int;
      email : Text;
      id : Principal;
      isVerified : Bool;
      jobsCompleted : Nat;
      licenseNumber : ?Text;
      name : Text;
      notifyEmail : ?Text;
      notifyPush : ?Bool;
      origin : ContractorOrigin;
      phone : Text;
      serviceArea : ?Text;
      serviceZips : [Text];
      specialties : [ServiceType];
      trustScore : Nat
    };
  type JobCredential =
    {
      contractorId : Principal;
      homeownerPrincipal : Principal;
      id : Nat;
      jobId : Text;
      serviceType : Text;
      verifiedAt : Int
    };
  type LicenseCheck =
    {
      active : Bool;
      checkedAt : Int;
      dbaName : Text;
      expiresOn : Text;
      found : Bool;
      licenseNumber : Text;
      licenseType : Text;
      licenseeName : Text;
      nameMatches : Bool;
      sourceDate : Text;
      status : Text
    };
  type PortfolioEntry =
    {credentialId : Nat; description : Text; featuredAt : Int; title : Text};
  type ProfilePrivacy =
    {listed : Bool; showJobsCompleted : Bool; showTrustScore : Bool};
  type Review =
    {
      comment : Text;
      contractor : Principal;
      createdAt : Int;
      id : Text;
      jobId : Text;
      rating : Nat;
      reviewer : Principal
    };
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

  type OldActor = {};
  type NewActor = {
    var adminInitialized : Bool;
    var admins : [Principal];
    agentAcceptedBy : Map.Map<Principal, Principal>;
    agentEndpoints : Map.Map<Principal, AgentEndpoint>;
    agentLinks : Map.Map<Principal, AgentLink>;
    agentsByContractor : Map.Map<Principal, [Principal]>;
    var bootstrapNonce : ?Text;
    contractors : Map.Map<Principal, ContractorProfile>;
    var credentialCounter : Nat;
    credentials : Map.Map<Nat, JobCredential>;
    endpointDomains : Map.Map<Text, Principal>;
    var isPaused : Bool;
    var jobCanisterId : Text;
    licenseChecks : Map.Map<Principal, LicenseCheck>;
    licenseHolders : Map.Map<Text, Principal>;
    var licenseRelayEntries : [Principal];
    var maxUpdatesPerMin : Nat;
    var notifierEntries : [Principal];
    var pauseExpiryNs : ?Int;
    var payCanisterId : Text;
    portfolios : Map.Map<Principal, [PortfolioEntry]>;
    profilePrivacy : Map.Map<Principal, ProfilePrivacy>;
    var quoteCanisterId : Text;
    var reviewCounter : Nat;
    reviewKeys : Map.Map<Text, Text>;
    reviewRateLimits : Map.Map<Text, (Nat, Int)>;
    reviews : Map.Map<Text, Review>;
    var trustedCanisterEntries : [Principal];
    updateCallLimits : Map.Map<Text, (Nat, Int)>;
  };

  public func migration(_ : OldActor) : NewActor {
    {
      var adminInitialized = false;
      var admins = [];
      agentAcceptedBy = Map.empty();
      agentEndpoints = Map.empty();
      agentLinks = Map.empty();
      agentsByContractor = Map.empty();
      var bootstrapNonce = null;
      contractors = Map.empty();
      var credentialCounter = 0;
      credentials = Map.empty();
      endpointDomains = Map.empty();
      var isPaused = false;
      var jobCanisterId = "";
      licenseChecks = Map.empty();
      licenseHolders = Map.empty();
      var licenseRelayEntries = [];
      var maxUpdatesPerMin = 30;
      var notifierEntries = [];
      var pauseExpiryNs = null;
      var payCanisterId = "";
      portfolios = Map.empty();
      profilePrivacy = Map.empty();
      var quoteCanisterId = "";
      var reviewCounter = 0;
      reviewKeys = Map.empty();
      reviewRateLimits = Map.empty();
      reviews = Map.empty();
      var trustedCanisterEntries = [];
      updateCallLimits = Map.empty();
    };
  };
};
