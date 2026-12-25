import Map "mo:core/Map";

// Brokerages for Bid to List referral fees (paid broker to broker): the
// brokerages their brokers signed up, and each agent's link to one. Both start
// empty; nothing else changes.
module {
  type Brokerage = {
    licenseNumber : Text;
    name : Text;
    brokerName : Text;
    brokerLicenseNumber : Text;
    billingEmail : Text;
    broker : Principal;
    agreementVersion : Text;
    agreementAcceptedAt : Int;
    verified : Bool;
    createdAt : Int;
    updatedAt : Int
  };
  type Membership = {
    brokerage : Text;
    approved : Bool;
    requestedAt : Int
  };

  type OldActor = {};
  type NewActor = {
    brokerages : Map.Map<Text, Brokerage>;
    memberships : Map.Map<Principal, Membership>
  };

  public func migration(_ : OldActor) : NewActor {
    {
      brokerages = Map.empty();
      memberships = Map.empty()
    }
  }
}
