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
import Types "../Types";

mixin (
  canisterIds : Types.CanisterIds,
  requireActive : Principal -> Result.Result<(), Types.Error>,
  tooLong : (Text, Nat) -> Bool,
  listTooBig : [Text] -> Bool,
  requests : Map.Map<Text, Types.ListingBidRequest>,
  proposals : Map.Map<Text, Types.ListingProposal>,
  proposalsByAgent : Index.Index,
  MAX_LONG_TEXT : Nat,
  proposalsFor : Text -> [Types.ListingProposal],
  proposalsIndexes : [Index.Keyed<Types.ListingProposal>],
  compsConfig : Map.Map<Text, Types.CompsConfig>,
  isAdmin : Principal -> Bool,
  SEAL_REVEAL_COUNT : Nat,
  nextProposalId : () -> Text,
  toMasked : (Types.ListingProposal, Principal, Bool) -> Types.MaskedProposal,
  LETTERS : [Text],
  MAX_PROPOSALS_PER_REQUEST : Nat,
  scrubbed : Text -> Text,
  isBidStatusReader : Principal -> Bool,
  requireBidToListOpen : () -> Result.Result<(), Types.Error>,
  bidderBrokerageOf : Principal -> async* Result.Result<Types.BidderBrokerage, Types.Error>,
  proposalBrokerage : Map.Map<Text, Types.BidderBrokerage>
) {
  // ─── Agent: Proposal Lifecycle ────────────────────────────────────────────────

  /// Submit a sealed proposal for an open bid request. Agent identity is
  /// resolved server-side from the agent canister — never trusted from the
  /// caller — so a bidder cannot spoof a display name. An admin account can't
  /// bid: admins run the marketplace, and bid from a separate agent account.
  /// The agent must belong to a verified brokerage whose broker approved them:
  /// the referral fee is owed broker to broker.
  public shared (msg) func submitProposal(
    requestId : Text,
    commissionBps : Nat,
    suggestedListCents : Nat,
    cmaSummary : Text,
    marketingPlan : Text,
    marketingCommitments : [Text],
    estimatedDaysOnMarket : Nat,
    includedServices : [Text],
    validUntil : Int,
    coverLetter : Text
  ) : async Result.Result<Types.ListingProposal, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if isAdmin(msg.caller) {
      return #err(#InvalidInput("Admin accounts can't bid. Bid from a separate agent account."))
    };
    switch requireBidToListOpen() { case #err(e) { return #err(e) } case _ {} };

    // M6: bound proposal free text.
    if tooLong(cmaSummary, MAX_LONG_TEXT) { return #err(#InvalidInput("cmaSummary too long")) };
    if tooLong(marketingPlan, MAX_LONG_TEXT) { return #err(#InvalidInput("marketingPlan too long")) };
    if tooLong(coverLetter, MAX_LONG_TEXT) { return #err(#InvalidInput("coverLetter too long")) };
    if listTooBig(marketingCommitments) { return #err(#InvalidInput("too many or too long marketingCommitments")) };
    if listTooBig(includedServices) { return #err(#InvalidInput("too many or too long includedServices")) };

    if Text.size(canisterIds.agentCanisterId) == 0 { return #err(#Unavailable("Licence checks are unavailable right now. Please try again later.")) };
    let agentActor = actor (canisterIds.agentCanisterId) : actor {
      getProfile : query (Principal) -> async ?{
        name : Text;
        email : Text;
        brokerage : Text;
        isVerified : Bool;
        avgDaysOnMarket : Nat;
        listingsLast12Months : Nat
      }
    };
    let found = try { await agentActor.getProfile(msg.caller) } catch _ { return #err(#Unavailable(Canisters.unavailable("agent"))) };
    let profile = switch found {
      case null { return #err(#NotAuthorized) }
      case ?p { p }
    };
    if not profile.isVerified { return #err(#NotAuthorized) };
    let firm = switch (await* bidderBrokerageOf(msg.caller)) {
      case #err(e) { return #err(e) }
      case #ok(b) { b }
    };

    switch requests.get(requestId) {
      case null { #err(#NotFound) }
      case ?req {
        if req.status != #Open { return #err(#InvalidInput("Request is not accepting proposals")) };
        if req.bidDeadline <= Time.now() { return #err(#DeadlinePassed) };
        if commissionBps == 0 { return #err(#InvalidInput("commissionBps must be greater than 0")) };
        if suggestedListCents == 0 { return #err(#InvalidInput("suggestedListCents must be greater than 0")) };
        if marketingCommitments.size() == 0 { return #err(#InvalidInput("at least one marketing commitment is required")) };

        let existing = proposalsFor(requestId);
        if existing.size() >= MAX_PROPOSALS_PER_REQUEST { return #err(#SlotsFull) };
        if Option.isSome(existing.find(func(p) { p.agentId == msg.caller })) {
          return #err(#InvalidInput("You already have a proposal on this listing"))
        };

        let comps = switch compsConfig.get(req.zipCode) {
          case null { { medianCents = 0; saleCount = 0 } }
          case ?c { c }
        };
        let overCompFlag = comps.medianCents > 0 and suggestedListCents * 100 > comps.medianCents * 104;
        let pctVsCompsBps : Int = if comps.medianCents == 0 { 0 } else {
          ((suggestedListCents.toInt() - comps.medianCents.toInt()) * 10000) / comps.medianCents.toInt()
        };
        let derived : Types.DerivedSignals = {
          estNetToSellerCents = suggestedListCents * (10000 - Nat.min(commissionBps, 10000)) / 10000;
          pctVsCompsBps;
          overCompFlag;
          thinCompsFlag = comps.saleCount < 8
        };
        let agentRecord : Types.AgentRecordSnapshot = {
          closedInZip = profile.listingsLast12Months;
          avgDom = profile.avgDaysOnMarket;
          saleToListRatioBps = 10000;
          withdrawnUnsold = 0;
          commitmentsUnmet = 0
        };

        let id = nextProposalId();
        let letter = LETTERS[existing.size()];
        let proposal : Types.ListingProposal = {
          id;
          requestId;
          agentId = msg.caller;
          agentName = profile.name;
          agentEmail = profile.email;
          agentBrokerage = firm.name;
          letter;
          commissionBps;
          suggestedListCents;
          // M5: scrub contact details (phones, emails, URLs, handles, street
          // addresses) from every free-text field before persistence.
          cmaSummary = scrubbed(cmaSummary);
          marketingPlan = scrubbed(marketingPlan);
          marketingCommitments = marketingCommitments.map(scrubbed);
          estimatedDaysOnMarket;
          includedServices = includedServices.map(scrubbed);
          validUntil;
          coverLetter = scrubbed(coverLetter);
          status = #Pending;
          derived;
          agentRecord;
          createdAt = Time.now()
        };
        Index.put(proposals, proposalsIndexes, id, proposal);
        proposalBrokerage.add(id, firm);
        #ok(proposal)
      }
    }
  };

  public shared (msg) func withdrawProposal(proposalId : Text) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    switch proposals.get(proposalId) {
      case null { #err(#NotFound) }
      case ?p {
        if p.agentId != msg.caller { return #err(#NotAuthorized) };
        if p.status != #Pending { return #err(#InvalidInput("Only a sealed, pending bid can be withdrawn")) };
        Index.put(proposals, proposalsIndexes, proposalId, { p with status = #Withdrawn });
        #ok(())
      }
    }
  };

  /// Sealed until three bids are in or the window closes (invariant 02) — for
  /// the homeowner. Everyone else, admins included, only ever sees their own
  /// proposal (invariant 03), regardless of reveal state. Identity stays
  /// masked (letters, not names) until feePaid — invariant 04.
  public query (msg) func getProposalsForRequest(requestId : Text) : async [Types.MaskedProposal] {
    switch requests.get(requestId) {
      case null { [] }
      case ?req {
        let all = proposalsFor(requestId);
        let isHomeowner = req.homeowner == msg.caller;
        let unmasked = req.feePaid; // identity release trigger — settled payment only

        if isHomeowner {
          let sealed = all.size() < SEAL_REVEAL_COUNT and Time.now() < req.bidDeadline;
          if sealed { return [] };
          return Array.values(all).map(func(p) { toMasked(p, msg.caller, unmasked) }).toArray()
        };

        // Any other caller (a bidding agent, an admin): only their own proposal, always.
        switch all.find(func(p) { p.agentId == msg.caller }) {
          case null { [] }
          case ?mine { [toMasked(mine, msg.caller, unmasked)] }
        }
      }
    }
  };

  /// Bid count only, no terms — lets the homeowner render "2 of 5 in" while
  /// still sealed (H2), without leaking anything invariant 02 protects.
  public query (msg) func getBidProgress(requestId : Text) : async Result.Result<{ count : Nat; sealed : Bool }, Types.Error> {
    switch requests.get(requestId) {
      case null { #err(#NotFound) }
      case ?req {
        if not isAdmin(msg.caller) and req.homeowner != msg.caller { return #err(#NotAuthorized) };
        let count = proposalsFor(requestId).size();
        #ok({ count; sealed = count < SEAL_REVEAL_COUNT and Time.now() < req.bidDeadline })
      }
    }
  };

  /// The Bid to List email Worker's view of a request's bids: who bid and
  /// where each bid stands, never its terms. Its reader role only.
  public query (msg) func relayGetProposalStatuses(requestId : Text) : async Result.Result<[Types.ProposalStatusView], Types.Error> {
    if not isBidStatusReader(msg.caller) { return #err(#NotAuthorized) };
    if not requests.containsKey(requestId) { return #err(#NotFound) };
    #ok(proposalsFor(requestId).map(func(p : Types.ListingProposal) : Types.ProposalStatusView {
      { id = p.id; requestId = p.requestId; letter = p.letter; agentId = p.agentId; status = p.status; createdAt = p.createdAt }
    }))
  };

  public query (msg) func getMyProposals() : async [Types.ListingProposal] {
    Index.records(proposalsByAgent, msg.caller.toText(), proposals).toArray()
  }

}
