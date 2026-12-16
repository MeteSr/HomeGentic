import Map "mo:core/Map";

// First migration: the chain starts from an empty canister (mainnet held no
// data when the chain was adopted). Types are inlined from the stable
// signature moc generates, so this file never depends on project code.
module {

  type OldActor = {};
  type NewActor = {
    var adminInitialized : Bool;
    var adminListEntries : [Principal];
    var attomApiKey : Text;
    var attomDailyBudget : Nat;
    var bootstrapNonce : ?Text;
    var emailSentDaily : Nat;
    var emailSentMonthly : Nat;
    var emailSentTotal : Nat;
    errsByMethod : Map.Map<Text, Nat>;
    var isPaused : Bool;
    var maxUpdatesPerMin : Nat;
    var openPermitApiKey : Text;
    var pauseExpiryNs : ?Int;
    var permitDailyBudget : Nat;
    var permitsFetched : Nat;
    var resendApiKey : Text;
    var resendFromAddress : Text;
    var trustedCanisterEntries : [Principal];
    updateCallLimits : Map.Map<Text, (Nat, Int)>;
  };

  public func migration(_ : OldActor) : NewActor {
    {
      var adminInitialized = false;
      var adminListEntries = [];
      var attomApiKey = "";
      var attomDailyBudget = 300;
      var bootstrapNonce = null;
      var emailSentDaily = 0;
      var emailSentMonthly = 0;
      var emailSentTotal = 0;
      errsByMethod = Map.empty();
      var isPaused = false;
      var maxUpdatesPerMin = 30;
      var openPermitApiKey = "";
      var pauseExpiryNs = null;
      var permitDailyBudget = 1_000;
      var permitsFetched = 0;
      var resendApiKey = "";
      var resendFromAddress = "HomeGentic <noreply@homegentic.app>";
      var trustedCanisterEntries = [];
      updateCallLimits = Map.empty();
    };
  };
};
