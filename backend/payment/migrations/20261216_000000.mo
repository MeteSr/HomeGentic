import Map "mo:core/Map";

// First migration: the chain starts from an empty canister (mainnet held no
// data when the chain was adopted). Types are inlined from the stable
// signature moc generates, so this file never depends on project code.
module {
  type AgentCreditBalance = {balance : Nat; expiresAt : Int};
  type BillingPeriod = {#Monthly; #Yearly};
  type PendingGift =
    {
      billing : BillingPeriod;
      createdAt : Int;
      deliveryDate : Text;
      giftMessage : Text;
      giftToken : Text;
      recipientEmail : Text;
      recipientName : Text;
      redeemedBy : ?Principal;
      senderName : Text;
      tier : Tier
    };
  type StripeConfig =
    {
      cancelUrl : Text;
      priceIds : StripePriceIds;
      secretKey : Text;
      successUrl : Text
    };
  type StripePriceIds =
    {
      contractorProMonthly : Text;
      contractorProYearly : Text;
      proMonthly : Text;
      proYearly : Text
    };
  type Subscription =
    {
      cancelledAt : ?Int;
      createdAt : Int;
      expiresAt : Int;
      owner : Principal;
      tier : Tier
    };
  type Tier = {#ContractorFree; #ContractorPro; #Free; #Pro};

  type OldActor = {};
  type NewActor = {
    var adminEntries : [Principal];
    var adminInitialized : Bool;
    agentCreditBalances : Map.Map<Principal, AgentCreditBalance>;
    var auditCanisterId : ?Principal;
    var bootstrapNonce : ?Text;
    consumedStripeRefs : Map.Map<Text, Principal>;
    errsByMethod : Map.Map<Text, Nat>;
    handoffGrantsByBuyer : Map.Map<Principal, Int>;
    handoffGrantsByProperty : Map.Map<Text, Int>;
    var isPaused : Bool;
    var maxUpdatesPerMin : Nat;
    var pauseExpiryNs : ?Int;
    pendingGifts : Map.Map<Text, PendingGift>;
    var stripeConfig : ?StripeConfig;
    var stripeRelayEntries : [Principal];
    stripeSource : Map.Map<Principal, Text>;
    subscriptions : Map.Map<Principal, Subscription>;
    var trustedCanisterEntries : [Principal];
    updateCallLimits : Map.Map<Text, (Nat, Int)>;
  };

  public func migration(_ : OldActor) : NewActor {
    {
      var adminEntries = [];
      var adminInitialized = false;
      agentCreditBalances = Map.empty();
      var auditCanisterId = null;
      var bootstrapNonce = null;
      consumedStripeRefs = Map.empty();
      errsByMethod = Map.empty();
      handoffGrantsByBuyer = Map.empty();
      handoffGrantsByProperty = Map.empty();
      var isPaused = false;
      var maxUpdatesPerMin = 30;
      var pauseExpiryNs = null;
      pendingGifts = Map.empty();
      var stripeConfig = null;
      var stripeRelayEntries = [];
      stripeSource = Map.empty();
      subscriptions = Map.empty();
      var trustedCanisterEntries = [];
      updateCallLimits = Map.empty();
    };
  };
};
