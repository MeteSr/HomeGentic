import Map "mo:core/Map";

// Bid to List fees owed by the winning agent's brokerage (paid broker to
// broker): feeId → the brokerage that owes it. Fees recorded before this
// have no entry and stay owed by the agent.
module {
  type FeePayer = {
    brokerageLicense : Text;
    brokerageName : Text;
    broker : Principal;
    billingEmail : Text
  };

  type OldActor = {};
  type NewActor = { feePayers : Map.Map<Text, FeePayer> };

  public func migration(_ : OldActor) : NewActor {
    { feePayers = Map.empty() }
  }
}
