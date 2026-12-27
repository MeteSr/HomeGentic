import Map "mo:core/Map";
import Principal "mo:core/Principal";
import Result "mo:core/Result";
import Array "mo:core/Array";
import Text "mo:core/Text";
import Types "../Types";

/// Bid to List's own licensing and disclosures: it opens only once
/// HomeGentic's brokerage licence is set, and a seller is told when a
/// brokerage affiliated with HomeGentic's broker bids on their listing.
mixin (
  bidToList : Types.BidToListConfig,
  isAdmin : Principal -> Bool,
  audit : (Text, ?Principal, Text) -> async (),
  requests : Map.Map<Text, Types.ListingBidRequest>,
  proposalsFor : Text -> [Types.ListingProposal],
  proposalBrokerage : Map.Map<Text, Types.BidderBrokerage>,
  tooLong : (Text, Nat) -> Bool,
  MAX_SHORT_TEXT : Nat
) {
  /// Admin: HomeGentic's licensed brokerage, shown on the Bid to List pages
  /// and needed before Bid to List can open.
  public shared (msg) func setHomeGenticBrokerage(name : Text, licenseNumber : Text, brokerOfRecord : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let name_ = name.trim(#char ' ');
    let licence = licenseNumber.trim(#char ' ');
    let broker = brokerOfRecord.trim(#char ' ');
    if Text.size(name_) == 0 { return #err(#InvalidInput("Enter the brokerage's name")) };
    if Text.size(licence) == 0 { return #err(#InvalidInput("Enter the brokerage's licence number")) };
    if Text.size(broker) == 0 { return #err(#InvalidInput("Enter the broker of record")) };
    if tooLong(name_, MAX_SHORT_TEXT) or tooLong(licence, 50) or tooLong(broker, MAX_SHORT_TEXT) {
      return #err(#InvalidInput("Brokerage details are too long"))
    };
    bidToList.brokerageName := name_;
    bidToList.brokerageLicense := licence;
    bidToList.brokerOfRecord := broker;
    await audit("HomeGenticBrokerageSet", null, "licence=" # licence # " broker=" # broker # " caller=" # msg.caller.toText());
    #ok(())
  };

  /// Admin: open or close Bid to List to new requests and bids. Requests
  /// already running carry on either way. Opening needs the licence set.
  public shared (msg) func setBidToListOpen(open : Bool) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    if open and Text.size(bidToList.brokerageLicense) == 0 {
      return #err(#InvalidInput("Set HomeGentic's brokerage licence first (setHomeGenticBrokerage)"))
    };
    bidToList.open := open;
    await audit(if open { "BidToListOpened" } else { "BidToListClosed" }, null, "caller=" # msg.caller.toText());
    #ok(())
  };

  /// Admin: the brokerages affiliated with HomeGentic's broker of record.
  /// Replaces the list.
  public shared (msg) func setAffiliatedBrokerages(list : [Types.AffiliatedBrokerage]) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    if list.size() > 10 { return #err(#InvalidInput("At most 10 affiliated brokerages")) };
    for a in list.values() {
      if Text.size(a.licenseNumber) == 0 or tooLong(a.licenseNumber, 50) or tooLong(a.name, MAX_SHORT_TEXT) {
        return #err(#InvalidInput("Each affiliated brokerage needs a licence number and a name"))
      }
    };
    // Matched against agent.registerBrokerage's licence numbers, which are
    // trimmed and upper-cased.
    bidToList.affiliates := list.map(func(a : Types.AffiliatedBrokerage) : Types.AffiliatedBrokerage {
      { a with licenseNumber = a.licenseNumber.trim(#char ' ').toUpper() }
    });
    let listed = bidToList.affiliates.map(func(a : Types.AffiliatedBrokerage) : Text { a.licenseNumber }).values().join(", ");
    await audit("AffiliatedBrokeragesSet", null, "affiliates=[" # listed # "] caller=" # msg.caller.toText());
    #ok(())
  };

  /// Public: whether Bid to List is open, who holds its brokerage licence,
  /// and the brokerages affiliated with that broker.
  public query func getBidToListInfo() : async Types.BidToListInfo {
    {
      open = bidToList.open;
      brokerageName = bidToList.brokerageName;
      brokerageLicense = bidToList.brokerageLicense;
      brokerOfRecord = bidToList.brokerOfRecord;
      affiliatedBrokerages = bidToList.affiliates
    }
  };

  /// Whether a brokerage affiliated with HomeGentic's broker has a live or
  /// winning bid on this request, for the seller and for agents before they
  /// bid (the disclosure the affiliation needs). Never says which bid.
  public query func affiliateHasBid(requestId : Text) : async Bool {
    switch requests.get(requestId) {
      case null { false }
      case ?_ {
        for p in proposalsFor(requestId).values() {
          if p.status == #Pending or p.status == #Accepted {
            switch proposalBrokerage.get(p.id) {
              case ?b {
                for a in bidToList.affiliates.values() {
                  if a.licenseNumber == b.licenseNumber { return true }
                }
              }
              case null {}
            }
          }
        };
        false
      }
    }
  }
}
