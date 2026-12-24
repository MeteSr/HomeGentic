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
import Types "../Types";

mixin (
  canisterIds : Types.CanisterIds,
  tryConsumeUpdateSlot : Principal -> Bool,
  agentOffersOff : Map.Map<Principal, Int>,
  requests : Map.Map<Text, Types.QuoteRequest>,
  openRequestsFor : Principal -> async* [Types.QuoteRequest],
  quotesByContractor : Index.Index,
  submitQuoteAs : (Principal, Text, Nat, Nat, Time.Time) -> async* Result.Result<Types.Quote, Types.Error>,
  quotes : Map.Map<Text, Types.Quote>,
  requireActive : Principal -> Result.Result<(), Types.Error>,
  visitBookings : Map.Map<Text, Types.VisitBooking>,
  quoteSentByAgent : Map.Map<Text, Types.AgentStamp>,
  offerVisitTimesAs : (Principal, Text, [Types.VisitSlot], Text) -> Result.Result<Types.VisitBooking, Types.Error>,
  requesterOfQuote : (Types.Quote, Principal) -> Bool,
  visitOfferedByAgent : Map.Map<Text, Types.AgentStamp>,
  isAdmin : Principal -> Bool
) {
  // ─── Contractor agents ──────────────────────────────────────────────────────

  private transient let MAX_AGENT_LOOKUP = 100;

  /// The agent's live registration on the contractor canister, or why it
  /// couldn't be read.
  private func agentRegistration(agent : Principal) : async* Result.Result<?AgentKeys.AgentRegistration, Types.Error> {
    if canisterIds.contrCanisterId == "" { return #err(#Unavailable(Canisters.unavailable("contractor"))) };
    try { #ok(await AgentKeys.registry(canisterIds.contrCanisterId).getAgentRegistration(agent)) }
    catch _ { #err(#Unavailable(Canisters.unavailable("contractor"))) }
  };

  /// The contractor `agent` acts for with `scope`, or why it can't. Checked
  /// on every call, so a revoked or expired key stops at once. Agent calls
  /// also use up the contractor's own per-minute allowance, so several agents
  /// can't multiply it.
  /// CD-25 (cycle-drain audit 2026-12-16): any principal could make every
  /// agent* call cost an inter-canister call to contractor. A "not an agent"
  /// answer is remembered for 10 minutes, so a newly linked agent may wait
  /// that long. Transient: resets on upgrade (reviewing-motoko S2).
  private transient let NOT_AGENT_TTL_NS : Int = 600_000_000_000;
  private transient let MAX_NOT_AGENT_ENTRIES : Nat = 10_000;
  private transient let notAgents = Map.empty<Principal, Int>();

  private func knownNotAgent(p : Principal, now : Int) : Bool {
    switch notAgents.get(p) { case ?at { now - at < NOT_AGENT_TTL_NS } case null { false } }
  };

  private func rememberNotAgent(p : Principal, now : Int) {
    if notAgents.size() >= MAX_NOT_AGENT_ENTRIES {
      for (k, at) in notAgents.entries().toArray().values() {
        if now - at >= NOT_AGENT_TTL_NS { notAgents.remove(k) }
      };
      if notAgents.size() >= MAX_NOT_AGENT_ENTRIES { notAgents.clear() }
    };
    notAgents.add(p, now)
  };

  private func asAgent(agent : Principal, scope : Types.AgentScope) : async* Result.Result<Types.ActingAgent, Types.Error> {
    if knownNotAgent(agent, Time.now()) { return #err(#NotAuthorized) };
    let reg = switch (await* agentRegistration(agent)) { case #err(e) { return #err(e) } case #ok(r) { r } };
    switch reg {
      case null { rememberNotAgent(agent, Time.now()); #err(#NotAuthorized) }
      case ?r {
        if not AgentKeys.hasScope(r.scopes, scope) { return #err(#NotAuthorized) };
        if not tryConsumeUpdateSlot(r.contractor) { return #err(#RateLimited) };
        #ok({ contractor = r.contractor; stamp = { agent; name = r.name; at = Time.now() }; maxQuoteCents = r.maxQuoteCents })
      }
    }
  };

  private func acceptsAgentOffers(homeowner : Principal) : Bool {
    Option.isNull(agentOffersOff.get(homeowner))
  };

  /// Whether the homeowner behind `q` lets contractors' agents see and act on it.
  private func quoteOpenToAgents(q : Types.Quote) : Bool {
    switch requests.get(q.requestId) { case ?r { acceptsAgentOffers(r.homeowner) } case null { false } }
  };

  private transient let AGENTS_OFF_MSG = "This homeowner takes quotes and visit times from contractors directly, not from their assistants.";

  /// Open requests the agent's contractor can bid on (as getOpenRequestsForMe
  /// for the contractor), leaving out homeowners who turned agent offers off.
  /// Scope ReadLeads.
  public shared (msg) func agentGetOpenRequests() : async Result.Result<[Types.QuoteRequest], Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let a = switch (await* asAgent(msg.caller, #ReadLeads)) { case #err(e) { return #err(e) } case #ok(a) { a } };
    let open = await* openRequestsFor(a.contractor);
    #ok(open.filter(func(r : Types.QuoteRequest) : Bool {
      switch requests.get(r.id) { case ?full { acceptsAgentOffers(full.homeowner) } case null { false } }
    }))
  };

  /// The agent's contractor's quotes, each with its visit. The visit is left
  /// out where the homeowner turned agent offers off (S-5, security audit
  /// 2026-11-30). Scope ReadLeads.
  public composite query (msg) func agentGetMyQuotes() : async Result.Result<[Types.AgentQuoteView], Types.Error> {
    if msg.caller.isAnonymous() { return #err(#NotAuthorized) };
    if canisterIds.contrCanisterId == "" { return #err(#Unavailable(Canisters.unavailable("contractor"))) };
    let reg = try { await AgentKeys.registry(canisterIds.contrCanisterId).getAgentRegistration(msg.caller) }
              catch _ { return #err(#Unavailable(Canisters.unavailable("contractor"))) };
    switch reg {
      case null { #err(#NotAuthorized) }
      case ?r {
        if not AgentKeys.hasScope(r.scopes, #ReadLeads) { return #err(#NotAuthorized) };
        #ok(Index.records(quotesByContractor, r.contractor.toText(), quotes)
          .map(func(q : Types.Quote) : Types.AgentQuoteView {
            { quote = q; visit = if quoteOpenToAgents(q) { visitBookings.get(q.id) } else { null } }
          })
          .toArray())
      }
    }
  };

  /// Send a quote as the agent's contractor, as submitQuote does, up to the
  /// cap the contractor set. The quote is labelled as sent by the agent.
  /// Scope SubmitQuote.
  public shared (msg) func agentSubmitQuote(
    requestId : Text,
    amount : Nat,
    timeline : Nat,
    validUntil : Time.Time
  ) : async Result.Result<Types.Quote, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let a = switch (await* asAgent(msg.caller, #SubmitQuote)) { case #err(e) { return #err(e) } case #ok(a) { a } };
    switch a.maxQuoteCents {
      case ?cap { if amount > cap { return #err(#InvalidInput("This quote is above the most your contractor lets you send.")) } }
      case null { return #err(#NotAuthorized) }
    };
    switch requests.get(requestId) {
      case null { return #err(#NotFound) }
      case ?r { if not acceptsAgentOffers(r.homeowner) { return #err(#InvalidInput(AGENTS_OFF_MSG)) } }
    };
    let res = await* submitQuoteAs(a.contractor, requestId, amount, timeline, validUntil);
    switch res { case #ok(q) { quoteSentByAgent.add(q.id, a.stamp) } case _ {} };
    res
  };

  /// Offer visit times on the contractor's accepted quote, as offerVisitTimes
  /// does. The offer is labelled as the agent's. Scope OfferVisitTimes.
  public shared (msg) func agentOfferVisitTimes(quoteId : Text, slots : [Types.VisitSlot], note : Text) : async Result.Result<Types.VisitBooking, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let a = switch (await* asAgent(msg.caller, #OfferVisitTimes)) { case #err(e) { return #err(e) } case #ok(a) { a } };
    let q = switch quotes.get(quoteId) { case null { return #err(#NotFound) } case ?q { q } };
    if requests.get(q.requestId) == null { return #err(#NotFound) };
    if not quoteOpenToAgents(q) { return #err(#InvalidInput(AGENTS_OFF_MSG)) };
    let res = offerVisitTimesAs(a.contractor, quoteId, slots, note);
    switch res { case #ok(_) { visitOfferedByAgent.add(quoteId, a.stamp) } case _ {} };
    res
  };

  /// What contractors' agents did on these quotes (at most 100), for the
  /// quote's homeowner, its contractor and admins. Quotes no agent touched
  /// are left out.
  public query (msg) func getAgentActivity(quoteIds : [Text]) : async [Types.AgentActivity] {
    let out = List.empty<Types.AgentActivity>();
    for id in quoteIds.sliceToArray(0, Nat.min(quoteIds.size(), MAX_AGENT_LOOKUP)).values() {
      switch quotes.get(id) {
        case ?q {
          if q.contractor == msg.caller or requesterOfQuote(q, msg.caller) or isAdmin(msg.caller) {
            let sent = quoteSentByAgent.get(id);
            let offered = visitOfferedByAgent.get(id);
            if Option.isSome(sent) or Option.isSome(offered) {
              out.add({ quoteId = id; quoteSentBy = sent; visitOfferedBy = offered })
            }
          }
        }
        case null {}
      }
    };
    out.toArray()
  };

  /// Whether contractors' assistants may send the caller quotes and visit
  /// times (on by default; their offers are always labelled).
  public shared (msg) func setAgentOffersAllowed(allowed : Bool) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if allowed { agentOffersOff.remove(msg.caller) } else { agentOffersOff.add(msg.caller, Time.now()) };
    #ok(())
  };

  public query (msg) func getAgentOffersAllowed() : async Bool {
    acceptsAgentOffers(msg.caller)
  }

}
