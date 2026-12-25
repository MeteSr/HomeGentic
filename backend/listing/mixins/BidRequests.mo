import Array "mo:core/Array";
import Map "mo:core/Map";
import Int "mo:core/Int";
import Debug "mo:core/Debug";
import Iter "mo:core/Iter";
import List "mo:core/List";
import Nat "mo:core/Nat";
import Option "mo:core/Option";
import Principal "mo:core/Principal";
import Result "mo:core/Result";
import Text "mo:core/Text";
import Time "mo:core/Time";
import Random "mo:core/Random";
import Index "../../shared/Index";
import Notify "../../shared/Notify";
import Uuid "../../shared/Uuid";
import RateLimit "../../shared/RateLimit";
import Admin "../../shared/Admin";
import Canisters "../../shared/Canisters";
import Inspect "../../shared/Inspect";
import Types "../Types";

mixin (
  nextBidId : () -> Text,
  requestsByHomeowner : Index.Index,
  requests : Map.Map<Text, Types.ListingBidRequest>,
  requireActive : Principal -> Result.Result<(), Types.Error>,
  proposalsFor : Text -> [Types.ListingProposal],
  page : <T>(Iter.Iter<T>, Nat, Nat) -> [T],
  scrubText : Text -> (Text, [Text]),
  isAdmin : Principal -> Bool,
  requestsIndexes : [Index.Keyed<Types.ListingBidRequest>],
  MAX_PROPOSALS_PER_REQUEST : Nat,
  openBidRequests : Index.Index,
  tooLong : (Text, Nat) -> Bool,
  isPropertyOwner : (Text, Principal) -> async* Result.Result<(), Types.Error>,
  windowDaysToNs : Types.WindowDays -> Int,
  isWinningAgent : (Text, Principal) -> Bool,
  isBidStatusReader : Principal -> Bool,
  requireBidToListOpen : () -> Result.Result<(), Types.Error>,
  MAX_FEED_PAGE : Nat,
  MAX_SHORT_TEXT : Nat,
  MAX_ADDRESS_TEXT : Nat,
  MAX_EMAIL_TEXT : Nat
) {
  // ─── Homeowner: Bid Request Lifecycle ────────────────────────────────────────

  /// Create a listing bid request. bidDeadline is computed server-side from
  /// windowDays — never trust a client-supplied deadline.
  public shared (msg) func createBidRequest(
    propertyId : Text,
    address : Text,
    city : Text,
    county : Text,
    zipCode : Text,
    homeownerEmail : Text,
    beds : ?Nat,
    baths : ?Nat,
    sqft : ?Nat,
    targetListDate : Int,
    desiredSalePrice : ?Nat,
    notes : Text,
    windowDays : Types.WindowDays
  ) : async Result.Result<Types.ListingBidRequest, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    switch requireBidToListOpen() { case #err(e) { return #err(e) } case _ {} };

    if Text.size(propertyId) == 0 { return #err(#InvalidInput("propertyId cannot be empty")) };
    if Text.size(address) == 0 { return #err(#InvalidInput("address cannot be empty")) };
    if Text.size(zipCode) == 0 { return #err(#InvalidInput("zipCode cannot be empty")) };
    if Text.size(notes) > 180 { return #err(#InvalidInput("notes exceeds 180 characters")) };
    // M6: bound every stored field so the public feed stays under reply limits.
    if tooLong(propertyId, MAX_SHORT_TEXT) { return #err(#InvalidInput("propertyId too long")) };
    if tooLong(address, MAX_ADDRESS_TEXT) { return #err(#InvalidInput("address too long")) };
    if tooLong(city, MAX_SHORT_TEXT) { return #err(#InvalidInput("city too long")) };
    if tooLong(county, MAX_SHORT_TEXT) { return #err(#InvalidInput("county too long")) };
    if tooLong(zipCode, 20) { return #err(#InvalidInput("zipCode too long")) };
    if tooLong(homeownerEmail, MAX_EMAIL_TEXT) { return #err(#InvalidInput("homeownerEmail too long")) };

    // M6: only the property's owner may put it up for Bid to List — no fake
    // listings for homes the caller doesn't own. Fails closed when unwired.
    switch (await* isPropertyOwner(propertyId, msg.caller)) { case #err(e) { return #err(e) } case #ok(_) {} };

    let id = nextBidId();
    let (scrubbedNotes, _) = scrubText(notes);
    let req : Types.ListingBidRequest = {
      id;
      propertyId;
      homeowner = msg.caller;
      address;
      city;
      county;
      zipCode;
      homeownerEmail;
      beds;
      baths;
      sqft;
      targetListDate;
      desiredSalePrice;
      notes = scrubbedNotes;
      windowDays;
      bidDeadline = Time.now() + windowDaysToNs(windowDays);
      status = #Open;
      feePaid = false;
      createdAt = Time.now()
    };
    Index.put(requests, requestsIndexes, id, req);
    #ok(req)
  };

  public query (msg) func getMyBidRequests() : async [Types.ListingBidRequest] {
    Index.records(requestsByHomeowner, msg.caller.toText(), requests).toArray()
  };

  /// Redacts address/homeownerEmail, and also propertyId and the homeowner
  /// principal (either one resolves to the address via the property canister —
  /// L-1/H1), for anyone but the homeowner, an admin, the Bid to List email
  /// Worker (it mails the seller), or (post-payment) the winning agent —
  /// invariant 01. The redacted homeowner is the anonymous principal.
  public query (msg) func getBidRequest(id : Text) : async Result.Result<Types.ListingBidRequest, Types.Error> {
    switch requests.get(id) {
      case null { #err(#NotFound) }
      case ?r {
        let privileged = isAdmin(msg.caller) or isBidStatusReader(msg.caller) or r.homeowner == msg.caller
          or (r.feePaid and isWinningAgent(r.id, msg.caller));
        if privileged { #ok(r) } else {
          #ok({ r with address = ""; homeownerEmail = ""; propertyId = ""; homeowner = Principal.anonymous() })
        }
      }
    }
  };

  public shared (msg) func cancelBidRequest(id : Text) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    switch requests.get(id) {
      case null { #err(#NotFound) }
      case ?req {
        if req.homeowner != msg.caller { return #err(#NotAuthorized) };
        if req.status == #Cancelled { return #err(#AlreadyCancelled) };
        if req.status != #Open { return #err(#InvalidInput("Request is not open")) };
        Index.put(requests, requestsIndexes, id, { req with status = #Cancelled });
        #ok(())
      }
    }
  };

  /// Masked opportunity feed for the agent browse screen (A2). Open-slot count
  /// is the only cross-agent signal permitted — invariant 03.
  private func toSummary(r : Types.ListingBidRequest) : Types.BidRequestSummary {
    let count = proposalsFor(r.id).size();
    {
      id = r.id;
      city = r.city;
      county = r.county;
      zipCode = r.zipCode;
      beds = r.beds;
      baths = r.baths;
      sqft = r.sqft;
      targetListDate = r.targetListDate;
      desiredSalePrice = r.desiredSalePrice;
      notes = r.notes;
      windowDays = r.windowDays;
      bidDeadline = r.bidDeadline;
      status = r.status;
      proposalCount = count;
      openSlots = if count >= MAX_PROPOSALS_PER_REQUEST { 0 } else { MAX_PROPOSALS_PER_REQUEST - count };
      createdAt = r.createdAt
    }
  };

  /// M6: capped at MAX_FEED_PAGE entries; use getOpenBidRequestsPage for the rest.
  public query func getOpenBidRequests() : async [Types.BidRequestSummary] {
    page(Index.records(openBidRequests, "open", requests).map(toSummary), 0, MAX_FEED_PAGE)
  };

  public query func getOpenBidRequestsPage(from : Nat, limit : Nat) : async [Types.BidRequestSummary] {
    page(Index.records(openBidRequests, "open", requests).map(toSummary), from, limit)
  }

}
