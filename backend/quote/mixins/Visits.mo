import Array "mo:core/Array";
import Debug "mo:core/Debug";
import Blob "mo:core/Blob";
import Char "mo:core/Char";
import List "mo:core/List";
import Map "mo:core/Map";
import Int "mo:core/Int";
import Iter "mo:core/Iter";
import Nat "mo:core/Nat";
import Nat8 "mo:core/Nat8";
import Nat32 "mo:core/Nat32";
import Option "mo:core/Option";
import Principal "mo:core/Principal";
import Result "mo:core/Result";
import Set "mo:core/Set";
import Text "mo:core/Text";
import Time "mo:core/Time";
import Cycles "mo:core/Cycles";
import ServiceTypes "../../shared/ServiceType";
import ServiceSubtypes "../../shared/ServiceSubtype";
import Notify "../../shared/Notify";
import Index "../../shared/Index";
import RateLimit "../../shared/RateLimit";
import Admin "../../shared/Admin";
import Canisters "../../shared/Canisters";
import ThresholdCost "../../shared/ThresholdCost";
import Inspect "../../shared/Inspect";
import ApiDoc "../ApiDoc";
import AgentKeys "../../shared/AgentKeys";
import Visits "../Visits";
import JobPayments "../JobPayments";
import Money "../../shared/Money";
import NotifyKinds "../../shared/NotifyKinds";
import SealedBidsMixin "../mixins/SealedBids";
import VetKeysMixin "../mixins/VetKeys";
import UsageSharingMixin "../mixins/UsageSharing";
import Types "../Types";

mixin (
  offerVisitTimesAs : (Principal, Text, [Types.VisitSlot], Text) -> Result.Result<Types.VisitBooking, Types.Error>,
  acceptedQuote : Text -> Result.Result<(Types.Quote, Types.QuoteRequest), Types.Error>,
  isAdmin : Principal -> Bool,
  visitBookings : Map.Map<Text, Types.VisitBooking>,
  requireActive : Principal -> Result.Result<(), Types.Error>,
  visitOfferedByAgent : Map.Map<Text, Types.AgentStamp>,
  authorize : (Text, Principal, Principal, Bool) -> async* Result.Result<(), Types.Error>,
  notify : (Text, ?Principal, Text, Text) -> (),
  isNotifier : Principal -> Bool,
  quotes : Map.Map<Text, Types.Quote>,
  bookingSummary : Types.QuoteRequest -> Text,
  requesterOfQuote : (Types.Quote, Principal) -> Bool
) {
  // ─── Visit times on accepted quotes ───────────────────────────────────────────

  /// The contractor of an accepted quote offers up to 5 visit times (and a
  /// short note). Replaces any earlier offer; on a booked visit it is a
  /// reschedule, and the homeowner picks again. The homeowner is notified.
  public shared (msg) func offerVisitTimes(quoteId : Text, slots : [Types.VisitSlot], note : Text) : async Result.Result<Types.VisitBooking, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let res = offerVisitTimesAs(msg.caller, quoteId, slots, note);
    // The contractor's own offer replaces an agent's.
    switch res { case #ok(_) { visitOfferedByAgent.remove(quoteId) } case _ {} };
    res
  };

  /// The homeowner (or a manager with write access) books one of the offered
  /// times, by its position in the offer. The contractor is notified, and
  /// both sides get a reminder the day before.
  public shared (msg) func bookVisitTime(quoteId : Text, slotIndex : Nat) : async Result.Result<Types.VisitBooking, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let (_, r0) = switch acceptedQuote(quoteId) { case #err(e) { return #err(e) } case #ok(x) { x } };
    switch (await* authorize(r0.propertyId, r0.homeowner, msg.caller, true)) { case #err(e) { return #err(e) } case #ok(_) {} };
    // Re-read after the await: the contractor may have changed the offer.
    let (q, r) = switch acceptedQuote(quoteId) { case #err(e) { return #err(e) } case #ok(x) { x } };
    let b = switch visitBookings.get(quoteId) { case null { return #err(#NotFound) } case ?b { b } };
    if b.status != #TimesOffered { return #err(#InvalidInput("There are no offered times to pick from")) };
    if slotIndex >= b.offered.size() { return #err(#InvalidInput("Pick one of the offered times")) };
    let slot = b.offered[slotIndex];
    let now = Time.now();
    if slot.startsAt <= now { return #err(#InvalidInput("That time has passed; ask for other times")) };
    let booking : Types.VisitBooking = { b with status = #Booked; booked = ?slot; updatedAt = now };
    visitBookings.add(quoteId, booking);
    notify(NotifyKinds.VISIT_BOOKED, ?q.contractor, quoteId, bookingSummary(r));
    notify(NotifyKinds.VISIT_CONFIRMED, ?r.homeowner, quoteId, bookingSummary(r));
    #ok(booking)
  };

  /// The homeowner asks the contractor for other times (before or after
  /// booking). Any booked time is released.
  public shared (msg) func askForNewVisitTimes(quoteId : Text) : async Result.Result<Types.VisitBooking, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let (_, r0) = switch acceptedQuote(quoteId) { case #err(e) { return #err(e) } case #ok(x) { x } };
    switch (await* authorize(r0.propertyId, r0.homeowner, msg.caller, true)) { case #err(e) { return #err(e) } case #ok(_) {} };
    let (q, r) = switch acceptedQuote(quoteId) { case #err(e) { return #err(e) } case #ok(x) { x } };
    let b = switch visitBookings.get(quoteId) { case null { return #err(#NotFound) } case ?b { b } };
    if b.status != #TimesOffered and b.status != #Booked {
      return #err(#InvalidInput("There are no times to change"))
    };
    let booking : Types.VisitBooking = { b with status = #NewTimesRequested; booked = null; updatedAt = Time.now() };
    visitBookings.add(quoteId, booking);
    notify(NotifyKinds.VISIT_NEW_TIMES_REQUESTED, ?q.contractor, quoteId, bookingSummary(r));
    #ok(booking)
  };

  /// Either side cancels the visit. The other side is notified. The contractor
  /// can offer new times afterwards.
  public shared (msg) func cancelVisit(quoteId : Text) : async Result.Result<Types.VisitBooking, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let (q0, r0) = switch acceptedQuote(quoteId) { case #err(e) { return #err(e) } case #ok(x) { x } };
    let byContractor = q0.contractor == msg.caller;
    if not byContractor {
      switch (await* authorize(r0.propertyId, r0.homeowner, msg.caller, true)) { case #err(e) { return #err(e) } case #ok(_) {} }
    };
    let (q, r) = switch acceptedQuote(quoteId) { case #err(e) { return #err(e) } case #ok(x) { x } };
    let b = switch visitBookings.get(quoteId) { case null { return #err(#NotFound) } case ?b { b } };
    if b.status == #Cancelled { return #err(#InvalidInput("The visit is already cancelled")) };
    let booking : Types.VisitBooking = { b with status = #Cancelled; booked = null; updatedAt = Time.now() };
    visitBookings.add(quoteId, booking);
    notify(NotifyKinds.VISIT_CANCELLED, if byContractor { ?r.homeowner } else { ?q.contractor }, quoteId, bookingSummary(r));
    #ok(booking)
  };

  /// The visit bookings on these quotes the caller can see: the quote's
  /// contractor, the request's homeowner, admins and the notification relay.
  /// Quotes with no booking, and ones the caller can't see, are left out.
  /// At most 100 ids.
  public query (msg) func getVisitBookings(quoteIds : [Text]) : async [Types.VisitBooking] {
    let out = List.empty<Types.VisitBooking>();
    let privileged = isAdmin(msg.caller) or isNotifier(msg.caller);
    for id in quoteIds.sliceToArray(0, Nat.min(quoteIds.size(), Visits.MAX_LOOKUP)).values() {
      switch (visitBookings.get(id), quotes.get(id)) {
        case (?b, ?q) {
          if privileged or q.contractor == msg.caller or requesterOfQuote(q, msg.caller) { out.add(b) }
        }
        case _ {}
      }
    };
    out.toArray()
  }

}
