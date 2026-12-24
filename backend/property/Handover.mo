/// Security audit 2026-12-23, SA-7: what the other canisters still have to be
/// told after a home, or someone's access to it, changes hands. A call that
/// fails (the canister was stopped for an upgrade, or isn't wired yet) stays
/// owed and is made again later. Types and rules only, no state.
import Int "mo:core/Int";
import Iter "mo:core/Iter";
import Nat "mo:core/Nat";

module {
  public type Call = {
    /// photo: the seller's personal papers become private to them.
    #SealPhotos;
    /// job, quote: `from` stops reading the home's records, `to` may.
    #JobsSold : { from : Principal; to : Principal };
    #QuotesSold : { from : Principal; to : Principal };
    /// job: a manager was removed from the home, or invited back.
    #JobAccess : { who : Principal; allowed : Bool };
    /// bills: the seller's mortgage, insurance and other recurring costs go.
    #BillsSold;
    /// report: the previous owner's share links and risk profiles end.
    #ReportsEnd;
    /// listing: the previous owner's For Sale By Owner listing comes down.
    #ListingEnds : { to : Principal };
    /// payment: decides on the new owner's year of Pro.
    #HandoffYear : { to : Principal };
  };

  /// One call owed about `propertyId`. `at` is when the change happened: the
  /// callee leaves alone what the new owner has added since.
  public type Owed = {
    propertyId : Text;
    at : Int;
    call : Call;
    attempts : Nat;
    nextTryAt : Int;
  };

  let FIRST_RETRY_NS : Int = 600_000_000_000;      // 10 minutes
  let MAX_RETRY_NS : Int = 86_400_000_000_000;     // a day

  public func owed(propertyId : Text, at : Int, call : Call) : Owed {
    { propertyId; at; call; attempts = 0; nextTryAt = at }
  };

  /// `o` after an attempt at `now` failed: tried again in 10 minutes, then
  /// twice as long each time, up to once a day.
  public func later(o : Owed, now : Int) : Owed {
    let doublings = Nat.min(o.attempts, 10);
    let delay = Int.min(FIRST_RETRY_NS * 2 ** doublings, MAX_RETRY_NS);
    { o with attempts = o.attempts + 1; nextTryAt = now + delay }
  };

  /// Calls in the same lane (one canister, one home) are made in the order
  /// the changes happened: a sale and the sale back must not be swapped.
  public func lane(o : Owed) : Text {
    let callee = switch (o.call) {
      case (#SealPhotos) "photo";
      case (#JobsSold _ or #JobAccess _) "job";
      case (#QuotesSold _) "quote";
      case (#BillsSold) "bills";
      case (#ReportsEnd) "report";
      case (#ListingEnds _) "listing";
      case (#HandoffYear _) "payment";
    };
    callee # ":" # o.propertyId
  };

  /// When the next owed call is due, or null when nothing is owed.
  public func nextDue(all : Iter.Iter<Owed>) : ?Int {
    var soonest : ?Int = null;
    for (o in all) {
      soonest := switch (soonest) {
        case (?t) ?Int.min(t, o.nextTryAt);
        case null ?o.nextTryAt;
      };
    };
    soonest
  };
};
