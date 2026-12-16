import Map "mo:core/Map";

// First migration: the chain starts from an empty canister (mainnet held no
// data when the chain was adopted). Types are inlined from the stable
// signature moc generates, so this file never depends on project code.
module {
  type BillRecord =
    {
      amountCents : Nat;
      anomalyFlag : Bool;
      anomalyReason : ?Text;
      billType : BillType;
      homeowner : Principal;
      id : Text;
      periodEnd : Text;
      periodStart : Text;
      propertyId : Text;
      provider : Text;
      uploadedAt : Int;
      usageAmount : ?Float;
      usageUnit : ?Text
    };
  type BillType =
    {#Electric; #Gas; #Internet; #Other; #Telecom; #Water};
  type ExpenseCategory =
    {#HOA; #HomeInsurance; #Mortgage; #Other; #PropertyTax};
  type ExpenseFrequency =
    {#Annual; #Monthly; #Quarterly; #SemiAnnual};
  type RecurringExpense =
    {
      amountCents : Nat;
      category : ExpenseCategory;
      createdAt : Int;
      endDate : ?Text;
      frequency : ExpenseFrequency;
      homeowner : Principal;
      id : Text;
      propertyId : Text;
      provider : Text;
      startDate : Text;
      updatedAt : Int
    };

  type OldActor = {};
  type NewActor = {
    var adminInitialized : Bool;
    var adminListEntries : [Principal];
    var billCounter : Nat;
    bills : Map.Map<Text, BillRecord>;
    var bootstrapNonce : ?Text;
    var isPaused : Bool;
    var maxReadsPerMin : Nat;
    var maxUpdatesPerMin : Nat;
    var pauseExpiryNs : ?Int;
    var payCanisterId : Text;
    var propCanisterId : Text;
    readCallLimits : Map.Map<Text, (Nat, Int)>;
    var recurringCounter : Nat;
    recurringExpenses : Map.Map<Text, RecurringExpense>;
    updateCallLimits : Map.Map<Text, (Nat, Int)>;
  };

  public func migration(_ : OldActor) : NewActor {
    {
      var adminInitialized = false;
      var adminListEntries = [];
      var billCounter = 0;
      bills = Map.empty();
      var bootstrapNonce = null;
      var isPaused = false;
      var maxReadsPerMin = 120;
      var maxUpdatesPerMin = 30;
      var pauseExpiryNs = null;
      var payCanisterId = "";
      var propCanisterId = "";
      readCallLimits = Map.empty();
      var recurringCounter = 0;
      recurringExpenses = Map.empty();
      updateCallLimits = Map.empty();
    };
  };
};
