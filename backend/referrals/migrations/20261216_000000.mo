import Map "mo:core/Map";

// First migration: the chain starts from an empty canister (mainnet held no
// data when the chain was adopted). Types are inlined from the stable
// signature moc generates, so this file never depends on project code.
module {
  type Referral =
    {
      code : Text;
      convertedAt : ?Int;
      referee : Text;
      referredAt : Int;
      referrer : Text
    };

  type OldActor = {};
  type NewActor = {
    var adminInitialized : Bool;
    var adminList : [Text];
    var bootstrapNonce : ?Text;
    var codeCounter : Nat;
    codeOwner : Map.Map<Text, Text>;
    credits : Map.Map<Text, Nat>;
    var pauseExpiryNs : ?Int;
    var paused : Bool;
    var paymentCanisterId : Text;
    referralOf : Map.Map<Text, Referral>;
    referrerCode : Map.Map<Text, Text>;
  };

  public func migration(_ : OldActor) : NewActor {
    {
      var adminInitialized = false;
      var adminList = [];
      var bootstrapNonce = null;
      var codeCounter = 0;
      codeOwner = Map.empty();
      credits = Map.empty();
      var pauseExpiryNs = null;
      var paused = false;
      var paymentCanisterId = "";
      referralOf = Map.empty();
      referrerCode = Map.empty();
    };
  };
};
