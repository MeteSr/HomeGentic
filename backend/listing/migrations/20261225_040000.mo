import Map "mo:core/Map";

// Bid to List through licensed brokerages: whether it is open and
// HomeGentic's own brokerage licence (closed, with no licence, until an admin
// sets them), and each bid's brokerage. Nothing else changes.
module {
  type AffiliatedBrokerage = {
    licenseNumber : Text;
    name : Text
  };
  type BidToListConfig = {
    var open : Bool;
    var brokerageName : Text;
    var brokerageLicense : Text;
    var brokerOfRecord : Text;
    var affiliates : [AffiliatedBrokerage]
  };
  type BidderBrokerage = {
    licenseNumber : Text;
    name : Text;
    broker : Principal;
    billingEmail : Text
  };

  type OldActor = {};
  type NewActor = {
    bidToList : BidToListConfig;
    proposalBrokerage : Map.Map<Text, BidderBrokerage>
  };

  public func migration(_ : OldActor) : NewActor {
    {
      bidToList = {
        var open = false;
        var brokerageName = "";
        var brokerageLicense = "";
        var brokerOfRecord = "";
        var affiliates = []
      };
      proposalBrokerage = Map.empty()
    }
  }
}
