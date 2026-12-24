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
import Types "../Types";

mixin (
  sealedBids : Map.Map<Text, Types.SealedBid>,
  jobPayments : Map.Map<Text, Types.JobPayment>,
  checkoutAttempts : Map.Map<Text, [JobPayments.CheckoutAttempt]>,
  quotesByContractor : Index.Index,
  isAdmin : Principal -> Bool,
  readVetkdKeyName : () -> Text,
  writeVetkdKeyName : Text -> (),
  readPayCanisterId : () -> Text,
  writePayCanisterId : Text -> (),
  readContrCanisterId : () -> Text,
  writeContrCanisterId : Text -> (),
  readFeeCanisterId : () -> Text,
  writeFeeCanisterId : Text -> (),
  readPropCanisterId : () -> Text,
  writePropCanisterId : Text -> (),
  sealedBidsByBidder : Index.Index,
  sealedBidsByContractor : Map.Map<Text, Text>,
  sealedBidsByRequest : Map.Map<Text, [Text]>,
  quotes : Map.Map<Text, Types.Quote>,
  notifyLog : Map.Map<Nat, Notify.Event>,
  requireActive : Principal -> Result.Result<(), Types.Error>,
  payoutAccounts : Map.Map<Principal, Types.PayoutAccount>,
  agentOffersOff : Map.Map<Principal, Int>,
  requestsByHomeowner : Index.Index,
  quotesFor : Text -> Iter.Iter<Types.Quote>,
  requests : Map.Map<Text, Types.QuoteRequest>,
  quoteIndexes : [Index.Keyed<Types.Quote>],
  quoteSentByAgent : Map.Map<Text, Types.AgentStamp>,
  revealedBids : Map.Map<Text, [Types.RevealedBid]>,
  visitBookings : Map.Map<Text, Types.VisitBooking>,
  visitOfferedByAgent : Map.Map<Text, Types.AgentStamp>,
  usageSummaries : Map.Map<Text, Types.UsageSummary>,
  requestSubtypes : Map.Map<Text, Text>,
  requestIndexes : [Index.Keyed<Types.QuoteRequest>],
  putRequest : Types.QuoteRequest -> ()
) {
  // ─── Account Deletion ────────────────────────────────────────────────────────

  /// Removes one sealed bid and its by-request / by-contractor index entries.
  private func deleteSealedBid(bidId : Text) {
    switch sealedBids.get(bidId) {
      case null {}
      case ?b {
        sealedBids.remove(bidId);
        Index.remove(sealedBidsByBidder, b.contractor.toText(), bidId);
        sealedBidsByContractor.remove(b.contractor.toText() # ":" # b.requestId);
        switch sealedBidsByRequest.get(b.requestId) {
          case null {}
          case ?xs {
            let rest = xs.filter(func(x) { x != bidId });
            if rest.size() == 0 { sealedBidsByRequest.remove(b.requestId) }
            else { sealedBidsByRequest.add(b.requestId, rest) }
          }
        }
      }
    }
  };

  /// Forget the payment on a deleted quote only once nothing can come of it.
  func dropFailedPayment(quoteId : Text) {
    switch jobPayments.get(quoteId) {
      case ?p { if p.status != #Failed { return } }
      case null {}
    };
    jobPayments.remove(quoteId);
    checkoutAttempts.remove(quoteId)
  };

  /// Account deletion: removes everything this canister holds for the caller.
  /// Returns how many records were removed.
  ///
  ///   - Quote requests the caller made as homeowner, with every quote, sealed
  ///     bid, revealed-bid snapshot and usage summary on them.
  ///   - Quotes and sealed bids the caller placed as a contractor, but only on
  ///     requests still taking bids (#Open/#Quoted, sealed-bid window not
  ///     closed, not yet revealed). Bids on accepted/closed/cancelled or
  ///     revealed requests are kept: they are the other homeowner's record of
  ///     who bid what.
  ///   - Push-outbox events addressed to the caller or about deleted records.
  ///
  /// Kept on purpose: records of in-app payments that settled or may still
  /// settle (SA-6: a bank payment clears days later, and the contractor and
  /// the referral fee depend on it), which only the contractor, admins and the
  /// payment relay can read afterwards; and the caller's entries in contractorRateLimits /
  /// updateCallLimits (rate-limit windows; deleting them would reset limits).
  public shared (msg) func deleteMyData() : async Result.Result<Nat, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if msg.caller.isAnonymous() { return #err(#NotAuthorized) };
    let caller = msg.caller;
    let now = Time.now();
    var removed = 0;
    let deletedRefs = Set.empty<Text>();

    payoutAccounts.remove(caller);
    agentOffersOff.remove(caller);

    // 1. The caller's own requests and everything on them.
    let myRequestIds = Index.ids(requestsByHomeowner, caller.toText()).toArray();
    for reqId in myRequestIds.values() {
      let quoteIds = quotesFor(reqId).map(func(q) { q.id }).toArray();
      for qid in quoteIds.values() {
        Index.delete(quotes, quoteIndexes, qid);
        visitBookings.remove(qid);
        quoteSentByAgent.remove(qid);
        visitOfferedByAgent.remove(qid);
        dropFailedPayment(qid);
        deletedRefs.add(qid);
        removed += 1
      };
      let bidIds = switch sealedBidsByRequest.get(reqId) { case null { [] } case ?xs { xs } };
      for bidId in bidIds.values() { deleteSealedBid(bidId); removed += 1 };
      sealedBidsByRequest.remove(reqId);
      revealedBids.remove(reqId);
      usageSummaries.remove(reqId);
      requestSubtypes.remove(reqId);
      Index.delete(requests, requestIndexes, reqId);
      deletedRefs.add(reqId);
      removed += 1
    };

    // 2. Bids the caller placed on other homeowners' requests that are still open.
    func stillOpen(reqId : Text) : Bool {
      switch requests.get(reqId) {
        case null { false }
        case ?r { r.status == #Open or r.status == #Quoted }
      }
    };
    let myQuoteIds = Index.records(quotesByContractor, caller.toText(), quotes)
      .filter(func(q) { stillOpen(q.requestId) and q.status == #Pending })
      .map(func(q) { q.id })
      .toArray();
    for qid in myQuoteIds.values() {
      switch quotes.get(qid) {
        case null {}
        case ?q {
          Index.delete(quotes, quoteIndexes, qid);
          quoteSentByAgent.remove(qid);
          deletedRefs.add(qid);
          removed += 1;
          // A #Quoted request with no quotes left goes back to #Open.
          switch requests.get(q.requestId) {
            case ?r {
              if r.status == #Quoted and Option.isNull(quotesFor(r.id).next()) {
                putRequest({ r with status = #Open })
              }
            }
            case null {}
          }
        }
      }
    };
    let mySealedBidIds = Index.records(sealedBidsByBidder, caller.toText(), sealedBids)
      .filter(func(b) {
        b.contractor == caller and stillOpen(b.requestId)
          and Option.isNull(revealedBids.get(b.requestId))
          and (switch requests.get(b.requestId) {
            case ?r { switch r.closeAt { case ?c { now < c } case null { true } } }
            case null { false }
          })
      })
      .map(func(b) { b.id })
      .toArray();
    for bidId in mySealedBidIds.values() { deleteSealedBid(bidId); removed += 1 };

    // 3. Outbox events addressed to the caller or about deleted records.
    let eventSeqs = notifyLog.values()
      .filter(func(e) { e.recipient == ?caller or deletedRefs.contains(e.refId) })
      .map(func(e) { e.seq })
      .toArray();
    for seq in eventSeqs.values() { notifyLog.remove(seq) };

    #ok(removed)
  };

  /// Select the vetKD master key ("key_1" in production). Admin only.
  public shared (msg) func setVetkdKeyName(name : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    if name != "key_1" and name != "test_key_1" and name != "dfx_test_key" {
      return #err(#InvalidInput("unknown vetKD key name"))
    };
    // Sealed bids are encrypted to the key in use when they were placed; a
    // different key derives a different decryption key and those bids could
    // never be revealed (vetkeys skill: the key name is fixed for the life of
    // the data). deploy.sh sets key_1 before the first bid exists.
    if name != readVetkdKeyName() and sealedBids.size() > 0 {
      return #err(#InvalidInput("The vetKD key can't change once sealed bids exist"))
    };
    writeVetkdKeyName(name);
    #ok(())
  };

  public query func getVetkdKeyName() : async Text { readVetkdKeyName() };

  /// Wire the quote canister to the payment canister for live tier enforcement.
  /// Must be called once after both canisters are deployed.
  public shared (msg) func setPaymentCanisterId(id : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writePayCanisterId(id.toText());
    #ok(())
  };

  /// Wire the quote canister to the contractor canister for service-area filtering.
  /// When set, getOpenRequestsForMe() queries the contractor's serviceZips before filtering.
  public shared (msg) func setContractorCanisterId(id : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeContrCanisterId(id.toText());
    #ok(())
  };

  /// Wire the quote canister to the fee canister for the Contractor Free
  /// referral fee. fee.setQuoteCanisterId must name this canister too.
  public shared (msg) func setFeeCanisterId(id : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeFeeCanisterId(id.toText());
    #ok(())
  };

  /// Wire the quote canister to the property canister for manager tier bypass.
  /// When set, quote creation uses the property owner's tier when the caller
  /// is a delegated manager.  Must be called once after both canisters are deployed.
  public shared (msg) func setPropertyCanisterId(id : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writePropCanisterId(id.toText());
    #ok(())
  }

  /// Set the update-call rate limit (admin only). Pass 0 to disable enforcement.
}
