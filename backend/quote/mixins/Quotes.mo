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
import VisitsMixin "../mixins/Visits";
import ContractorAgentsMixin "../mixins/ContractorAgents";
import PaymentsMixin "../mixins/Payments";
import AccountDeletionMixin "../mixins/AccountDeletion";
import Types "../Types";

mixin (
  canisterIds : Types.CanisterIds,
  tierOpenLimit : Types.SubscriptionTier -> Nat,
  requests : Map.Map<Text, Types.QuoteRequest>,
  requireActive : Principal -> Result.Result<(), Types.Error>,
  openRequestsFor : Principal -> async* [Types.QuoteRequest],
  openRequests : () -> Iter.Iter<Types.QuoteRequest>,
  requestsByHomeowner : Index.Index,
  quotesByContractor : Index.Index,
  submitQuoteAs : (Principal, Text, Nat, Nat, Time.Time) -> async* Result.Result<Types.Quote, Types.Error>,
  quotes : Map.Map<Text, Types.Quote>,
  nextReqId : () -> Text,
  redactFor : (Types.QuoteRequest, Principal) -> Types.QuoteRequest,
  isRequester : (Types.QuoteRequest, Principal) -> Bool,
  quotesFor : Text -> Iter.Iter<Types.Quote>,
  authorize : (Text, Principal, Principal, Bool) -> async* Result.Result<(), Types.Error>,
  putQuote : Types.Quote -> (),
  notify : (Text, ?Principal, Text, Text) -> (),
  putRequest : Types.QuoteRequest -> (),
  dailyRequestCapError : (Principal, Nat) -> ?Types.Error,
  canCreateFor : (Text, Principal) -> async* Result.Result<(), Types.Error>,
  requestTier : (Text, Principal) -> async* Result.Result<Types.SubscriptionTier, Types.Error>,
  countOpenRequests : Principal -> Nat,
  isAdmin : Principal -> Bool,
  MAX_NEW_REQUESTS_PER_DAY_PAID : Nat,
  newRequestDailyLimit : Types.SubscriptionTier -> Nat
) {
  // ─── Core Functions ───────────────────────────────────────────────────────────

  /// Create a quote request for a property.
  /// Open-request quota is enforced against the admin-managed tier — callers
  /// cannot bypass limits by supplying a fake tier.
  public shared (msg) func createQuoteRequest(
    propertyId : Text,
    serviceType : Types.ServiceType,
    description : Text,
    urgency : Types.UrgencyLevel,
    zipCode : ?Text,
    minTrustScore : ?Nat,
    minJobsCompleted : ?Nat,
    minReviews : ?Nat,
    maxBids : ?Nat
  ) : async Result.Result<Types.QuoteRequest, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };

    if Text.size(propertyId) == 0 { return #err(#InvalidInput("propertyId cannot be empty")) };
    if Text.size(description) == 0 { return #err(#InvalidInput("description cannot be empty")) };
    if Text.size(description) > 5000 { return #err(#InvalidInput("description exceeds 5000 characters")) };
    if Text.size(propertyId) > 200 { return #err(#InvalidInput("propertyId too long")) };
    switch zipCode { case ?z { if Text.size(z) > 20 { return #err(#InvalidInput("zipCode too long")) } } case null {} };

    // CD-16: cheap check before the inter-canister calls, with the highest
    // limit; the caller's own limit is checked once the tier is known.
    switch dailyRequestCapError(msg.caller, MAX_NEW_REQUESTS_PER_DAY_PAID) { case ?e { return #err(e) } case null {} };

    // M1: caller must own or manage the property — no requests (and no lead
    // notifications) against other people's homes, no borrowing their tier.
    switch (await* canCreateFor(propertyId, msg.caller)) { case #err(e) { return #err(e) } case #ok(_) {} };

    // When payment canister is wired, tier comes from getTierForPrincipal();
    // otherwise falls back to the local admin-grant map.
    // When the caller is a delegated manager (authorisation checked above),
    // use the property owner's tier so managers don't need their own paid
    // subscription.
    let callerTier : Types.SubscriptionTier = switch (await* requestTier(propertyId, msg.caller)) {
      case #err(e) { return #err(e) }
      case #ok(t) { t }
    };
    switch dailyRequestCapError(msg.caller, newRequestDailyLimit(callerTier)) { case ?e { return #err(e) } case null {} };
    let limit = tierOpenLimit(callerTier);
    if countOpenRequests(msg.caller) >= limit {
      // Only Free has an upgrade path: Pro is the single $59/year plan.
      let upgradeHint = switch callerTier {
        case #Free {
          " Upgrade to Pro ($59/year) for unlimited concurrent requests."
        }
        case _ { "" }
      };
      return #err(#InvalidInput(
        "Open request limit reached for your " # (switch callerTier {
          case #Free { "Free" } case #Pro { "Pro" } case #ContractorFree { "ContractorFree" }
          case #ContractorPro { "ContractorPro" }
        }) # " plan (" # limit.toText() # " max)." # upgradeHint
      ))
    };

    let id = nextReqId();
    let req : Types.QuoteRequest = {
      id;
      propertyId;
      homeowner = msg.caller;
      serviceType;
      description;
      urgency;
      status = #Open;
      createdAt = Time.now();
      closeAt = null;
      zipCode;
      minTrustScore;
      minJobsCompleted;
      minReviews;
      maxBids
    };
    putRequest(req);
    // The relay picks the matching contractors (trade, zip, push opt-in).
    notify(NotifyKinds.NEW_LEAD, null, id, ServiceTypes.toText(serviceType));
    #ok(req)
  };

  /// Fetch a single quote request by ID.
  public query (msg) func getQuoteRequest(requestId : Text) : async Result.Result<Types.QuoteRequest, Types.Error> {
    switch requests.get(requestId) {
      case null { #err(#NotFound) }
      case ?r { #ok(redactFor(r, msg.caller)) }
    }
  };

  /// Fetch open/quoted requests filtered by the caller's declared service zips.
  ///
  /// - If the contractor canister is not wired, returns all requests (backward compatible).
  /// - If the caller has no serviceZips configured (empty), returns all requests (opt-in).
  /// - Otherwise returns only requests whose zipCode is in the caller's serviceZips,
  ///   plus requests with no zipCode set (visible to everyone).
  public shared (msg) func getOpenRequestsForMe() : async [Types.QuoteRequest] {
    // L8: rate-limit — this makes an inter-canister call per invocation.
    switch requireActive(msg.caller) { case #err(_) { return [] } case _ {} };
    await* openRequestsFor(msg.caller)
  };

  /// Fetch all open or quoted requests — unfiltered, visible to any contractor.
  /// Capped at 200 entries; use getOpenRequestsPage for full pagination.
  public query (msg) func getOpenRequests() : async [Types.QuoteRequest] {
    let open = openRequests().map(func(r) { redactFor(r, msg.caller) }).toArray(

    );
    if open.size() <= 200 { open }
    else { Array.tabulate(200, func(i) { open[i] }) }
  };

  public query (msg) func getOpenRequestsPage(from : Nat, limit : Nat) : async [Types.QuoteRequest] {
    let open = openRequests().map(func(r) { redactFor(r, msg.caller) }).toArray(

    );
    let total = open.size();
    if from >= total { return [] };
    let bound = Nat.min(from + Nat.min(limit, 100), total);
    Array.tabulate((bound - from : Nat), func(i) { open[from + i] })
  };

  /// Fetch all requests created by the caller.
  public query (msg) func getMyQuoteRequests() : async [Types.QuoteRequest] {
    Index.records(requestsByHomeowner, msg.caller.toText(), requests)
      .filter(func(r : Types.QuoteRequest) : Bool { isRequester(r, msg.caller) })
      .toArray()
  };

  /// Retired: always null. Accepted bids aren't what work finally cost, and
  /// their ranges could give single bids away. Local prices now come from
  /// job.getVerifiedLocalCosts (finished, dual-signed jobs that owners chose
  /// to share). Kept so installed clients still decode the reply.
  public query func getLocalPriceStats(_serviceType : Text, _zip : Text) : async ?Types.LocalPriceStats {
    null
  };

  /// Fetch all quotes submitted by the caller (contractor bid history).
  public query (msg) func getMyQuotes() : async [Types.Quote] {
    Index.records(quotesByContractor, msg.caller.toText(), quotes).toArray(

    )
  };

  /// Submit a quote for an open request.
  /// Subject to 20-submissions-per-day limit per contractor.
  public shared (msg) func submitQuote(
    requestId : Text,
    amount : Nat,
    timeline : Nat,
    validUntil : Time.Time
  ) : async Result.Result<Types.Quote, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    await* submitQuoteAs(msg.caller, requestId, amount, timeline, validUntil)
  };

  /// Fetch all quotes for a given request.
  /// M-05: homeowner and admin see all quotes; contractors see only their own quote.
  public query (msg) func getQuotesForRequest(requestId : Text) : async Result.Result<[Types.Quote], Types.Error> {
    switch requests.get(requestId) {
      case null { #err(#NotFound) }
      case ?req {
        let allQuotes = quotesFor(requestId).toArray(

        );
        if isAdmin(msg.caller) or isRequester(req, msg.caller) {
          // Admin or homeowner sees all quotes
          #ok(allQuotes)
        } else {
          // Contractor: return only their own quote
          #ok(allQuotes.filter(func(q : Types.Quote) : Bool { q.contractor == msg.caller }))
        }
      }
    }
  };

  /// Accept a quote. Only the request's homeowner may call this.
  /// Accepting one quote rejects all others and closes the request.
  public shared (msg) func acceptQuote(quoteId : Text) : async Result.Result<Types.Quote, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };

    switch quotes.get(quoteId) {
      case null { return #err(#NotFound) }
      case ?q {
        switch requests.get(q.requestId) {
          case null { return #err(#NotFound) }
          case ?req {
            switch (await* authorize(req.propertyId, req.homeowner, msg.caller, true)) { case #err(e) { return #err(e) } case #ok(_) {} };

            // Re-read both maps fresh after the await above: a concurrent
            // acceptQuote/closeQuoteRequest/cancelQuoteRequest call could
            // have already mutated this request or quote while this call
            // was suspended waiting on authorize. Validating against
            // the pre-await `req`/`q` snapshot would let two concurrent
            // accepts on the same request both pass.
            switch requests.get(q.requestId) {
              case null { return #err(#NotFound) }
              case ?freshReq {
                switch quotes.get(quoteId) {
                  case null { return #err(#NotFound) }
                  case ?freshQ {
                    if freshReq.status == #Accepted or freshReq.status == #Closed {
                      return #err(#InvalidInput("Request is already closed"))
                    };
                    if freshReq.status == #Cancelled {
                      return #err(#InvalidInput("Cannot accept a quote on a cancelled request"))
                    };
                    if freshQ.status != #Pending { return #err(#InvalidInput("Quote is no longer pending")) };
                    if freshQ.validUntil <= Time.now() { return #err(#InvalidInput("This quote has expired; ask the contractor for a new one")) };

                    // Accept this quote
                    let accepted : Types.Quote = {
                      id = freshQ.id;
                      requestId = freshQ.requestId;
                      contractor = freshQ.contractor;
                      amount = freshQ.amount;
                      timeline = freshQ.timeline;
                      validUntil = freshQ.validUntil;
                      status = #Accepted;
                      createdAt = freshQ.createdAt
                    };
                    putQuote(accepted);
                    let svcLabel = ServiceTypes.toText(freshReq.serviceType);
                    notify(NotifyKinds.BID_ACCEPTED, ?accepted.contractor, accepted.id, svcLabel);

                    // Reject all other pending quotes for the same request
                    // Snapshot first: the loop writes quotes back.
                    for other in quotesFor(freshQ.requestId).toArray().values() {
                      let otherId = other.id;
                      if otherId != quoteId and other.status == #Pending {
                        let rejected : Types.Quote = {
                          id = other.id;
                          requestId = other.requestId;
                          contractor = other.contractor;
                          amount = other.amount;
                          timeline = other.timeline;
                          validUntil = other.validUntil;
                          status = #Rejected;
                          createdAt = other.createdAt
                        };
                        putQuote(rejected);
                        notify(NotifyKinds.BID_DECLINED, ?rejected.contractor, rejected.id, svcLabel)
                      }
                    };

                    // Close the request
                    let closed : Types.QuoteRequest = {
                      id = freshReq.id;
                      propertyId = freshReq.propertyId;
                      homeowner = freshReq.homeowner;
                      serviceType = freshReq.serviceType;
                      description = freshReq.description;
                      urgency = freshReq.urgency;
                      status = #Accepted;
                      createdAt = freshReq.createdAt;
                      closeAt = freshReq.closeAt;
                      zipCode = freshReq.zipCode;
                      minTrustScore = freshReq.minTrustScore;
                      minJobsCompleted = freshReq.minJobsCompleted;
                      minReviews = freshReq.minReviews;
                      maxBids = freshReq.maxBids
                    };
                    putRequest(closed);

                    // Opens the referral fee when the bid carried one.
                    if canisterIds.feeCanisterId != "" {
                      try {
                        switch (await Canisters.fee(canisterIds.feeCanisterId).recordReferralAccepted(quoteId)) {
                          case #err(_) { Debug.print("quote: fee.recordReferralAccepted rejected " # quoteId) }
                          case #ok(_) {}
                        }
                      } catch _ { Debug.print("quote: fee.recordReferralAccepted failed " # quoteId) }
                    };

                    #ok(accepted)
                  }
                }
              }
            }
          }
        }
      }
    }
  };

  /// Manually close an open request. Only the homeowner may do this.
  public shared (msg) func closeQuoteRequest(requestId : Text) : async Result.Result<Types.QuoteRequest, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };

    switch requests.get(requestId) {
      case null { #err(#NotFound) }
      case ?req {
        switch (await* authorize(req.propertyId, req.homeowner, msg.caller, true)) { case #err(e) { return #err(e) } case #ok(_) {} };

        // Re-read fresh after the await above — a concurrent call could have
        // already accepted/closed/cancelled this request while this call was
        // suspended waiting on authorize.
        switch requests.get(requestId) {
          case null { return #err(#NotFound) }
          case ?freshReq {
            if freshReq.status == #Accepted or freshReq.status == #Closed {
              return #err(#InvalidInput("Request is already closed"))
            };
            if freshReq.status == #Cancelled {
              return #err(#InvalidInput("Request is already cancelled"))
            };

            let updated : Types.QuoteRequest = {
              id = freshReq.id;
              propertyId = freshReq.propertyId;
              homeowner = freshReq.homeowner;
              serviceType = freshReq.serviceType;
              description = freshReq.description;
              urgency = freshReq.urgency;
              status = #Closed;
              createdAt = freshReq.createdAt;
              closeAt = freshReq.closeAt;
              zipCode = freshReq.zipCode;
              minTrustScore = freshReq.minTrustScore;
              minJobsCompleted = freshReq.minJobsCompleted;
              minReviews = freshReq.minReviews;
              maxBids = freshReq.maxBids
            };
            putRequest(updated);
            #ok(updated)
          }
        }
      }
    }
  };

  /// Cancel an open or quoted request. Only the homeowner may call this.
  /// Only allowed while status is #Open or #Quoted.
  /// Returns the list of contractor principals who submitted bids so the caller
  /// can dispatch notifications outside the canister.
  public shared (msg) func cancelQuoteRequest(requestId : Text) : async Result.Result<[Principal], Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };

    switch requests.get(requestId) {
      case null { #err(#NotFound) }
      case ?req {
        switch (await* authorize(req.propertyId, req.homeowner, msg.caller, true)) { case #err(e) { return #err(e) } case #ok(_) {} };

        // Re-read fresh after the await above — a concurrent call could have
        // already accepted/closed/cancelled this request while this call was
        // suspended waiting on authorize.
        switch requests.get(requestId) {
          case null { return #err(#NotFound) }
          case ?freshReq {
            switch freshReq.status {
              case #Open or #Quoted {}
              case #Accepted { return #err(#InvalidInput("Cannot cancel an accepted request")) }
              case #Closed { return #err(#InvalidInput("Cannot cancel a closed request")) }
              case #Cancelled { return #err(#InvalidInput("Request is already cancelled")) }
            };

            let updated : Types.QuoteRequest = {
              id = freshReq.id;
              propertyId = freshReq.propertyId;
              homeowner = freshReq.homeowner;
              serviceType = freshReq.serviceType;
              description = freshReq.description;
              urgency = freshReq.urgency;
              status = #Cancelled;
              createdAt = freshReq.createdAt;
              closeAt = freshReq.closeAt;
              zipCode = freshReq.zipCode;
              minTrustScore = freshReq.minTrustScore;
              minJobsCompleted = freshReq.minJobsCompleted;
              minReviews = freshReq.minReviews;
              maxBids = freshReq.maxBids
            };
            putRequest(updated);

            // Collect principals of contractors who bid on this request
            #ok(quotesFor(requestId).map(func(q : Types.Quote) : Principal { q.contractor }).toArray())
          }
        }
      }
    }
  }

}
