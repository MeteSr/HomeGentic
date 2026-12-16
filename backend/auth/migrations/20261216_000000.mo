import Map "mo:core/Map";

// First migration: the chain starts from an empty canister (mainnet held no
// data when the chain was adopted). Types are inlined from the stable
// signature moc generates, so this file never depends on project code.
module {
  type AgentSession = {expiresAt : Int; owner : Principal};
  type ServiceAudience = {#iotGateway; #notifications};
  type ServiceSession =
    {audience : ServiceAudience; expiresAt : Int; owner : Principal};
  type UserProfile =
    {
      createdAt : Int;
      email : Text;
      isActive : Bool;
      lastLoggedIn : ?Int;
      onboardingComplete : ?Bool;
      phone : Text;
      principal : Principal;
      role : UserRole;
      updatedAt : Int
    };
  type UserRole = {#Builder; #Contractor; #Homeowner; #Realtor};

  type OldActor = {};
  type NewActor = {
    var admins : [Principal];
    var deployerSeeded : Bool;
    agentSessionByOwner : Map.Map<Principal, Text>;
    agentSessionHashByOwner : Map.Map<Principal, Text>;
    agentSessions : Map.Map<Text, AgentSession>;
    agentSessionsByHash : Map.Map<Text, AgentSession>;
    var auditCanisterId : ?Principal;
    errsByMethod : Map.Map<Text, Nat>;
    var isPaused : Bool;
    var maxUpdatesPerMin : Nat;
    var notifierEntries : [Principal];
    var pauseExpiryNs : ?Int;
    serviceSessionHashByOwner : Map.Map<Text, Text>;
    serviceSessionsByHash : Map.Map<Text, ServiceSession>;
    updateCallLimits : Map.Map<Text, (Nat, Int)>;
    users : Map.Map<Principal, UserProfile>;
  };

  public func migration(_ : OldActor) : NewActor {
    {
      var admins = [];  // the actor body seeds the install argument (main.mo)
      var deployerSeeded = false;
      agentSessionByOwner = Map.empty();
      agentSessionHashByOwner = Map.empty();
      agentSessions = Map.empty();
      agentSessionsByHash = Map.empty();
      var auditCanisterId = null;
      errsByMethod = Map.empty();
      var isPaused = false;
      var maxUpdatesPerMin = 30;
      var notifierEntries = [];
      var pauseExpiryNs = null;
      serviceSessionHashByOwner = Map.empty();
      serviceSessionsByHash = Map.empty();
      updateCallLimits = Map.empty();
      users = Map.empty();
    };
  };
};
