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
import Types "../Types";

mixin (
  tierOpenLimit : Types.SubscriptionTier -> Nat,
  requireActive : Principal -> Result.Result<(), Types.Error>,
  MAX_CIPHERTEXT_BYTES : Nat,
  MAX_TIMELINE_DAYS : Nat,
  requests : Map.Map<Text, Types.QuoteRequest>,
  referralGate : Principal -> async* Result.Result<Bool, Types.Error>,
  sealedBidsByContractor : Map.Map<Text, Text>,
  readVetkdKeyName : () -> Text,
  revealedBids : Map.Map<Text, [Types.RevealedBid]>,
  nextReqId : () -> Text,
  TIMELINE_TOO_LONG : Text,
  canBidOn : (Types.QuoteRequest, Principal) -> async* Result.Result<(), Types.Error>,
  sealedBidsByRequest : Map.Map<Text, [Text]>,
  sealedBids : Map.Map<Text, Types.SealedBid>,
  isAdmin : Principal -> Bool,
  MIN_SEALED_WINDOW_NS : Int,
  dailyRequestCapError : (Principal, Nat) -> ?Types.Error,
  canCreateFor : (Text, Principal) -> async* Result.Result<(), Types.Error>,
  requestTier : (Text, Principal) -> async* Result.Result<Types.SubscriptionTier, Types.Error>,
  sealedRequestsCreatedToday : (Principal, Int) -> Nat,
  countOpenRequests : Principal -> Nat,
  putRequest : Types.QuoteRequest -> (),
  notify : (Text, ?Principal, Text, Text) -> (),
  nextSealedBidId : () -> Text,
  authorize : (Text, Principal, Principal, Bool) -> async* Result.Result<(), Types.Error>,
  mockDecryptBytes : [Nat8] -> Nat,
  isRequester : (Types.QuoteRequest, Principal) -> Bool,
  MAX_NEW_REQUESTS_PER_DAY_PAID : Nat,
  newRequestDailyLimit : Types.SubscriptionTier -> Nat,
  MAX_SEALED_REQUESTS_PER_DAY : Nat,
  tryConsumeSubmissionSlot : Principal -> Bool,
  sealedBidsByBidder : Index.Index
) {
  // ─── Sealed-Bid Functions (2.4) ───────────────────────────────────────────────

  /// Create a quote request with a bid-window close time.
  /// After closeAt the canister will accept reveal requests but reject new bids.
  public shared (msg) func createSealedBidRequest(
    propertyId : Text,
    serviceType : Types.ServiceType,
    description : Text,
    urgency : Types.UrgencyLevel,
    closeAtNs : Time.Time,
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
    if closeAtNs < Time.now() + MIN_SEALED_WINDOW_NS {
      return #err(#InvalidInput("closeAt must be at least an hour from now"))
    };
    if Text.size(propertyId) > 200 { return #err(#InvalidInput("propertyId too long")) };
    switch zipCode { case ?z { if Text.size(z) > 20 { return #err(#InvalidInput("zipCode too long")) } } case null {} };

    switch dailyRequestCapError(msg.caller, MAX_NEW_REQUESTS_PER_DAY_PAID) { case ?e { return #err(e) } case null {} };

    // M1: caller must own or manage the property.
    switch (await* canCreateFor(propertyId, msg.caller)) { case #err(e) { return #err(e) } case #ok(_) {} };

    let callerTier : Types.SubscriptionTier = switch (await* requestTier(propertyId, msg.caller)) {
      case #err(e) { return #err(e) }
      case #ok(t) { t }
    };
    if callerTier == #Free { return #err(#InvalidInput("Quote requests require an active subscription.")) };
    switch dailyRequestCapError(msg.caller, newRequestDailyLimit(callerTier)) { case ?e { return #err(e) } case null {} };
    // CD-17: each sealed request can lead to paid reveals.
    if sealedRequestsCreatedToday(msg.caller, Time.now()) >= MAX_SEALED_REQUESTS_PER_DAY {
      return #err(#InvalidInput("You can open " # MAX_SEALED_REQUESTS_PER_DAY.toText() # " sealed-bid requests a day. Please try again tomorrow."))
    };
    let limit = tierOpenLimit(callerTier);
    if countOpenRequests(msg.caller) >= limit {
      return #err(#InvalidInput("Open request limit reached for your plan"))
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
      closeAt = ?closeAtNs;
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

  /// Submit a sealed (IBE-encrypted) bid for a request.
  /// Rejects submissions after the bid window closes.
  ///
  /// ciphertext: in production — IBE ciphertext from @dfinity/vetkeys.
  ///             in dev/mock  — little-endian Nat8 encoding of amountCents.
  public shared (msg) func submitSealedBid(
    requestId : Text,
    ciphertext : [Nat8],
    timelineDays : Nat
  ) : async Result.Result<Types.SealedBid, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if ciphertext.size() > MAX_CIPHERTEXT_BYTES {
      return #err(#InvalidInput("ciphertext too large"))
    };
    if timelineDays > MAX_TIMELINE_DAYS { return #err(#InvalidInput(TIMELINE_TOO_LONG)) };

    // M2: registered contractor the request is visible to (never the homeowner).
    switch requests.get(requestId) {
      case null { return #err(#NotFound) }
      case ?r0 { switch (await* canBidOn(r0, msg.caller)) { case #err(e) { return #err(e) } case #ok(_) {} } }
    };
    // Sealed amounts stay encrypted, so no fee is recorded for them, but the
    // same card and overdue rules apply before a contractor can bid.
    switch (await* referralGate(msg.caller)) { case #err(e) { return #err(e) } case #ok(_) {} };

    // Everything below re-reads state after the await (TOCTOU).
    switch requests.get(requestId) {
      case null { return #err(#NotFound) }
      case ?req {
        if req.status != #Open and req.status != #Quoted {
          return #err(#InvalidInput("Request is not open for bids"))
        };
        if ciphertext.size() == 0 {
          return #err(#InvalidInput("ciphertext cannot be empty"))
        };
        // M2: one sealed bid per contractor per request.
        let contractorKey = msg.caller.toText() # ":" # requestId;
        if Option.isSome(sealedBidsByContractor.get(contractorKey)) {
          return #err(#InvalidInput("You already have a sealed bid on this request"))
        };
        // M2: maxBids applies to sealed bids too.
        let bidCount = switch sealedBidsByRequest.get(requestId) { case null { 0 } case ?xs { xs.size() } };
        switch req.maxBids {
          case ?cap { if bidCount >= cap { return #err(#InvalidInput("This request has reached its maximum number of bids (" # cap.toText() # ")")) } }
          case null {}
        };
        if timelineDays == 0 {
          return #err(#InvalidInput("timelineDays must be greater than 0"))
        };

        // Enforce bid window
        switch req.closeAt {
          case ?closeAt {
            if Time.now() >= closeAt {
              return #err(#InvalidInput("Bid window has closed"))
            }
          }
          case null {}
        };

        // M2: sealed bids share the 20/day submission cap with quotes.
        if not tryConsumeSubmissionSlot(msg.caller) {
          return #err(#InvalidInput("Daily bid submission limit reached (20/day per contractor)."))
        };

        let id = nextSealedBidId();
        let bid : Types.SealedBid = {
          id;
          requestId;
          contractor = msg.caller;
          ciphertext;
          timelineDays;
          submittedAt = Time.now()
        };
        sealedBids.add(id, bid);
        Index.add(sealedBidsByBidder, bid.contractor.toText(), id);
        notify(NotifyKinds.QUOTE_RECEIVED, ?req.homeowner, requestId, ServiceTypes.toText(req.serviceType));

        // Index by request
        let existing = switch sealedBidsByRequest.get(requestId) {
          case null { [] }
          case ?xs { xs }
        };
        sealedBidsByRequest.add(requestId, existing.concat([id]));

        // Index by contractor (one bid per contractor per request)
        let key = msg.caller.toText() # ":" # requestId;
        sealedBidsByContractor.add(key, id);

        #ok(bid)
      }
    }
  };

  /// Returns the caller's own sealed bid for a request (ciphertext only).
  /// Returns #NotFound if the caller has not submitted a bid.
  public query (msg) func getMyBid(requestId : Text) : async Result.Result<Types.SealedBid, Types.Error> {
    let key = msg.caller.toText() # ":" # requestId;
    switch sealedBidsByContractor.get(key) {
      case null { #err(#NotFound) }
      case ?bidId {
        switch sealedBids.get(bidId) {
          case null { #err(#NotFound) }
          case ?b { #ok(b) }
        }
      }
    }
  };

  /// Reveal all sealed bids for a request after the bid window closes.
  ///
  /// Only the homeowner of the request may call this.
  /// Decrypts every ciphertext (mock: reads bytes; production: vetkd_derive_key),
  /// marks the lowest price as winner, stores the result, and returns it.
  ///
  /// Idempotent: calling twice returns the same result.
  ///
  /// V-1/H2: this decodes *mock* ciphertexts (little-endian bytes). Real IBE
  /// ciphertexts would decode to garbage and be cached, so it only runs when
  /// the canister is explicitly in local mock mode (vetKD key "dfx_test_key").
  /// Everywhere else use revealBidsEncrypted and decrypt client-side.
  public shared (msg) func revealBids(requestId : Text) : async Result.Result<[Types.RevealedBid], Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if readVetkdKeyName() != "dfx_test_key" {
      return #err(#InvalidInput("Mock reveal is disabled; use revealBidsEncrypted"))
    };

    switch requests.get(requestId) {
      case null { return #err(#NotFound) }
      case ?req {
        switch (await* authorize(req.propertyId, req.homeowner, msg.caller, true)) { case #err(e) { return #err(e) } case #ok(_) {} };

        // Enforce: window must be closed before reveal
        switch req.closeAt {
          case ?closeAt {
            if Time.now() < closeAt {
              return #err(#InvalidInput("Bid window has not yet closed"))
            }
          }
          case null {
            return #err(#InvalidInput("This request does not use sealed bids"))
          }
        };

        // Return cached reveal if already done
        switch revealedBids.get(requestId) {
          case ?cached { return #ok(cached) }
          case null {}
        };

        // Decrypt all bids and determine winner
        let bidIds = switch sealedBidsByRequest.get(requestId) {
          case null { [] }
          case ?xs { xs }
        };

        var decoded : [(Types.SealedBid, Nat)] = [];
        for bidId in bidIds.values() {
          switch sealedBids.get(bidId) {
            case null {}
            case ?b {
              // In production: call vetkd_derive_key to get IBE private key, then decrypt.
              // Mock: decode little-endian bytes back to Nat.
              let amount = mockDecryptBytes(b.ciphertext);
              decoded := decoded.concat([(b, amount)])
            }
          }
        };

        if decoded.size() == 0 { return #err(#InvalidInput("No bids to reveal")) };

        // Find minimum amount
        var minAmount : Nat = decoded[0].1;
        for (_, amt) in decoded.values() {
          if amt < minAmount { minAmount := amt }
        };

        let revealed : [Types.RevealedBid] = decoded.map(
          func((b, amt)) {
            {
              id = b.id;
              requestId = b.requestId;
              contractor = b.contractor;
              amountCents = amt;
              timelineDays = b.timelineDays;
              submittedAt = b.submittedAt;
              isWinner = amt == minAmount
            }
          }
        );

        revealedBids.add(requestId, revealed);
        #ok(revealed)
      }
    }
  };

  /// Returns already-revealed bids for a request, or an empty array if not yet revealed.
  /// L2: the homeowner and admins see every revealed bid; a bidder sees only
  /// their own; anyone else gets [].
  public query (msg) func getRevealedBids(requestId : Text) : async [Types.RevealedBid] {
    let all = switch revealedBids.get(requestId) {
      case null { return [] }
      case ?rb { rb }
    };
    let full = isAdmin(msg.caller) or (switch requests.get(requestId) {
      case ?r { isRequester(r, msg.caller) }
      case null { false }
    });
    if full { all } else { all.filter(func(b) { b.contractor == msg.caller }) }
  }

}
