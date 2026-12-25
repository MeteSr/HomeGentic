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
import BidRequestsMixin "../mixins/BidRequests";
import PhotoReviewMixin "../mixins/PhotoReview";
import ProposalsMixin "../mixins/Proposals";
import Types "../Types";

mixin (
  canisterIds : Types.CanisterIds,
  settings : Types.Settings,
  counters : Types.Counters,
  requireActive : Principal -> Result.Result<(), Types.Error>,
  proposals : Map.Map<Text, Types.ListingProposal>,
  isAdmin : Principal -> Bool,
  requests : Map.Map<Text, Types.ListingBidRequest>,
  proposalsIndexes : [Index.Keyed<Types.ListingProposal>],
  proposalsFor : Text -> [Types.ListingProposal],
  requestsIndexes : [Index.Keyed<Types.ListingBidRequest>],
  awardedAt : Map.Map<Text, Int>,
  notifyLog : Map.Map<Nat, Notify.Event>,
  bidderBrokerageOf : Principal -> async* Result.Result<Types.BidderBrokerage, Types.Error>
) {
  // ─── Homeowner: Selection & Payment-Gated Award ─────────────────────────────

  /// Select a winning proposal. Does NOT reveal identity or close the other
  /// bids — that only happens in markListingFeePaid, driven by a settled
  /// payment webhook. Returns the requestId/proposalId pair the caller passes
  /// on to the fee canister to start a Stripe Checkout session. If the charge
  /// never settles, nothing here changed and the auction stays fully live —
  /// invariant 04. The fee is owed by the winning agent's brokerage, as it
  /// stands now (verified, agent still approved), and its broker is told.
  public shared (msg) func acceptProposal(proposalId : Text) : async Result.Result<Text, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if Text.size(canisterIds.feeCanisterId) == 0 { return #err(#Unavailable("Platform fees are unavailable right now. Please try again later.")) };
    switch proposals.get(proposalId) {
      case null { #err(#NotFound) }
      case ?p {
        switch requests.get(p.requestId) {
          case null { #err(#NotFound) }
          case ?req {
            if req.homeowner != msg.caller { return #err(#NotAuthorized) };
            if req.status != #Open { return #err(#InvalidInput("Request is no longer open")) };
            if p.status != #Pending { return #err(#InvalidInput("This bid is no longer sealed/pending")) };
            // Invariant 05: a licence revoked after the bid went in can't win.
            if not (await agentStillVerified(p.agentId)) {
              return #err(#InvalidInput("This agent's licence is no longer verified"))
            };
            let firm = switch (await* bidderBrokerageOf(p.agentId)) {
              case #ok(b) { b }
              case #err(#InvalidInput _) {
                return #err(#InvalidInput("This agent's brokerage is no longer approved on HomeGentic"))
              }
              case #err(e) { return #err(e) }
            };
            // Re-read after the await (TOCTOU): withdrawn or cancelled meanwhile.
            switch (proposals.get(proposalId), requests.get(p.requestId)) {
              case (?p2, ?r2) {
                if r2.status != #Open or p2.status != #Pending {
                  return #err(#InvalidInput("This bid is no longer sealed/pending"))
                }
              }
              case _ { return #err(#NotFound) }
            };

            let feeActor = actor (canisterIds.feeCanisterId) : actor {
              recordBrokerageFeeOwed : (
                Text,
                Text,
                Principal,
                Principal,
                Nat,
                { brokerageLicense : Text; brokerageName : Text; broker : Principal; billingEmail : Text }
              ) -> async Result.Result<{ id : Text }, Canisters.FeeError>
            };
            let payer = {
              brokerageLicense = firm.licenseNumber;
              brokerageName = firm.name;
              broker = firm.broker;
              billingEmail = firm.billingEmail
            };
            let result = try { await feeActor.recordBrokerageFeeOwed(req.id, p.id, p.agentId, req.homeowner, settings.platformFeeCents, payer) }
                         catch _ { return #err(#Unavailable(Canisters.unavailable("fee"))) };
            switch result {
              case #err(#NotFound) { #err(#NotFound) }
              case #err(#NotAuthorized) { #err(#NotAuthorized) }
              case #err(#AlreadyExists) { #err(#InvalidInput("This listing has already been awarded")) }
              case #err(#InvalidInput m) { #err(#InvalidInput(m)) }
              case #err(#Paused) { #err(#Paused) }
              case #err(#RateLimited) { #err(#RateLimited) }
              case #err(#Unavailable m) { #err(#Unavailable(m)) }
              case #ok(fee) {
                // Tell the winning agent to pay; their details stay masked until they do.
                counters.notifyLatestSeq := Notify.record(notifyLog, counters.notifyLatestSeq, "bid_chosen", ?p.agentId, p.id, req.city);
                // The brokerage pays: its broker is asked to.
                counters.notifyLatestSeq := Notify.record(notifyLog, counters.notifyLatestSeq, "brokerage_fee_due", ?firm.broker, p.id, req.city);
                #ok(fee.id)
              }
            }
          }
        }
      }
    }
  };

  /// Whether the agent canister still has `agentId` as verified. Fails closed
  /// when the agent canister isn't wired (submitProposal needs it anyway).
  private func agentStillVerified(agentId : Principal) : async Bool {
    if Text.size(canisterIds.agentCanisterId) == 0 { return false };
    let agentActor = actor (canisterIds.agentCanisterId) : actor { isVerifiedAgent : query (Principal) -> async Bool };
    try { await agentActor.isVerifiedAgent(agentId) } catch _ { false }
  };

  /// Called by the fee canister once the Worker reports the brokerage's settled
  /// Stripe payment (fee.relayMarkPlatformFeePaid) or an admin waives the fee
  /// (fee.waiveFee), or by an admin. Reveals identity to both sides, closes the other bids,
  /// marks the request Awarded. Idempotent on webhook retry.
  ///
  /// M13: the relay's (requestId, proposalId) is not trusted on its own. The
  /// fee canister's record for the request — written only by acceptProposal,
  /// i.e. the homeowner's latest selection — must be #Paid for exactly this
  /// proposal, and the request/proposal must still be open/pending.
  public shared (msg) func markListingFeePaid(requestId : Text, proposalId : Text) : async Result.Result<(), Types.Error> {
    // The fee canister calls this when the Worker reports the Stripe payment.
    let fromFee = Text.size(canisterIds.feeCanisterId) > 0 and msg.caller.toText() == canisterIds.feeCanisterId;
    if not isAdmin(msg.caller) and not fromFee { return #err(#NotAuthorized) };
    switch requests.get(requestId) {
      case null { return #err(#NotFound) }
      case ?req {
        if req.status == #Awarded and req.feePaid {
          // Idempotent retry — only for the proposal that actually won.
          return if isProposalAccepted(requestId, proposalId) { #ok(()) } else { #err(#InvalidInput("request already awarded to another proposal")) }
        }
      }
    };
    if Text.size(canisterIds.feeCanisterId) == 0 { return #err(#Unavailable("Platform fees are unavailable right now. Please try again later.")) };
    type FeeRec = {
      id : Text;
      requestId : Text;
      proposalId : Text;
      agentId : Principal;
      homeownerId : Principal;
      amountCents : Nat;
      status : { #Owed; #Invoiced; #Paid; #Waived };
      createdAt : Int;
      updatedAt : Int
    };
    let feeActor = actor (canisterIds.feeCanisterId) : actor { getFeeForRequest : query (Text) -> async ?FeeRec };
    let feeRec = try { await feeActor.getFeeForRequest(requestId) } catch _ { return #err(#Unavailable(Canisters.unavailable("fee"))) };
    let fee = switch feeRec {
      case null { return #err(#InvalidInput("no fee record for this request")) }
      case ?f { f }
    };
    if fee.requestId != requestId or fee.proposalId != proposalId {
      return #err(#InvalidInput("proposal is not the homeowner's selected bid"))
    };
    if fee.status != #Paid and fee.status != #Waived { return #err(#InvalidInput("platform fee has not settled")) };

    // Re-read after the await (TOCTOU): the request may have been cancelled or
    // awarded, or the proposal withdrawn, while we waited on the fee canister.
    switch requests.get(requestId) {
      case null { #err(#NotFound) }
      case ?req {
        if req.status == #Awarded and req.feePaid {
          return if isProposalAccepted(requestId, proposalId) { #ok(()) } else { #err(#InvalidInput("request already awarded to another proposal")) }
        };
        if req.status != #Open { return #err(#InvalidInput("Request is no longer open")) };
        switch proposals.get(proposalId) {
          case null { #err(#NotFound) }
          case ?winner {
            if winner.requestId != requestId { return #err(#InvalidInput("proposal does not belong to this request")) };
            if winner.agentId != fee.agentId { return #err(#InvalidInput("fee was paid for a different agent")) };
            if winner.status != #Pending { return #err(#InvalidInput("proposal is no longer pending")) };
            Index.put(proposals, proposalsIndexes, winner.id, { winner with status = #Accepted });
            for p in proposalsFor(requestId).values() {
              if p.id != winner.id and p.status == #Pending {
                Index.put(proposals, proposalsIndexes, p.id, { p with status = #Rejected })
              }
            };
            Index.put(requests, requestsIndexes, requestId, { req with status = #Awarded; feePaid = true });
            awardedAt.add(requestId, Time.now());
            #ok(())
          }
        }
      }
    }
  };

  private func isProposalAccepted(requestId : Text, proposalId : Text) : Bool {
    switch proposals.get(proposalId) {
      case ?p { p.requestId == requestId and p.status == #Accepted }
      case null { false }
    }
  };

  /// M4: what the agent canister needs to accept a review — the awarded,
  /// fee-paid proposal behind a transactionId (= proposalId). Admins and the
  /// wired agent canister only; everyone else gets null.
  public query (msg) func getReviewEligibility(proposalId : Text) : async ?{
    agentId : Principal;
    homeowner : Principal;
    awarded : Bool
  } {
    if not isAdmin(msg.caller) and msg.caller.toText() != canisterIds.agentCanisterId { return null };
    switch proposals.get(proposalId) {
      case null { null }
      case ?p {
        switch requests.get(p.requestId) {
          case null { null }
          case ?req {
            ?{
              agentId = p.agentId;
              homeowner = req.homeowner;
              awarded = p.status == #Accepted and req.feePaid and req.status == #Awarded
            }
          }
        }
      }
    }
  }

}
