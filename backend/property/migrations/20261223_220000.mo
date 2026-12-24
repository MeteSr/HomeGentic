import Map "mo:core/Map";

// Security audit 2026-12-23, SA-3, SA-7 and SA-9: the bills and report
// canisters are told when a home changes hands, and a call to any canister
// that fails is kept in owedCalls and made again. Starts empty: homes that
// changed hands before this build aren't cleaned up in bills and report, which
// were never told. Only testnet had any; mainnet held no data.
module {
  type Call = {
    #SealPhotos;
    #JobsSold : { from : Principal; to : Principal };
    #QuotesSold : { from : Principal; to : Principal };
    #JobAccess : { who : Principal; allowed : Bool };
    #BillsSold;
    #ReportsEnd;
    #ListingEnds : { to : Principal };
    #HandoffYear : { to : Principal };
  };
  type Owed = {
    propertyId : Text;
    at : Int;
    call : Call;
    attempts : Nat;
    nextTryAt : Int;
  };

  type OldActor = {};
  type NewActor = {
    var billsCanisterId : Text;
    var reportCanisterId : Text;
    owedCalls : Map.Map<Nat, Owed>;
    var owedCounter : Nat;
  };

  public func migration(_old : OldActor) : NewActor {
    {
      var billsCanisterId = "";
      var reportCanisterId = "";
      owedCalls = Map.empty();
      var owedCounter = 0;
    };
  };
};
