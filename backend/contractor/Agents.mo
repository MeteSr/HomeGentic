/// Contractor agent keys (2026-11-30): the types and input rules for AI
/// agents a verified contractor lets act for them. The registry itself lives
/// in main.mo; the quote canister reads it with getAgentRegistration.
/// Design: /mnt/project-files/audits/agent-to-agent-2026-11-30.md.

import Array "mo:core/Array";
import Principal "mo:core/Principal";

module {
  /// What an agent may do for its contractor, in the quote canister.
  ///  - ReadLeads:       agentGetOpenRequests, agentGetMyQuotes
  ///  - OfferVisitTimes: agentOfferVisitTimes
  ///  - SubmitQuote:     agentSubmitQuote, up to maxQuoteCents
  public type AgentScope = { #ReadLeads; #OfferVisitTimes; #SubmitQuote };

  public type AgentLink = {
    agent:         Principal;   // the agent's own key (self-authenticating principal)
    contractor:    Principal;
    name:          Text;        // shown to homeowners: "Sent by <business>'s <name>"
    scopes:        [AgentScope];
    maxQuoteCents: ?Nat;        // required with SubmitQuote
    createdAt:     Int;
    expiresAt:     Int;
  };

  public type AgentLinkInput = {
    agent:         Principal;
    name:          Text;
    scopes:        [AgentScope];
    maxQuoteCents: ?Nat;
    days:          Nat;         // 1 to 90
  };

  /// Why HomeGentic treats the contractor as a real business: an admin
  /// verified them, or Florida DBPR's file shows their licence active under
  /// their name (and they hold the number).
  public type AgentVerification = { #Admin; #License : Text };

  /// A live agent registration, as anyone (the quote canister, a homeowner,
  /// another platform) can look it up.
  public type AgentRegistration = {
    agent:         Principal;
    contractor:    Principal;
    businessName:  Text;
    name:          Text;
    scopes:        [AgentScope];
    maxQuoteCents: ?Nat;
    expiresAt:     Int;
    verifiedBy:    AgentVerification;
  };

  public let MAX_AGENTS_PER_CONTRACTOR : Nat = 5;
  public let MAX_DAYS : Nat = 90;
  public let MAX_NAME_CHARS : Nat = 60;

  public func hasScope(scopes : [AgentScope], s : AgentScope) : Bool {
    for (x in scopes.values()) { if (x == s) return true };
    false
  };

  /// The scopes in a fixed order, each once.
  public func normalizeScopes(scopes : [AgentScope]) : [AgentScope] {
    let ordered : [AgentScope] = [#ReadLeads, #OfferVisitTimes, #SubmitQuote];
    ordered.filter(func s = hasScope(scopes, s))
  };

  /// The first problem with `input` from `owner`, as text for people, or null.
  public func validate(input : AgentLinkInput, owner : Principal) : ?Text {
    if (not input.agent.isSelfAuthenticating())
      return ?"The agent key must be a public-key principal the agent signs with, not a canister or the anonymous principal.";
    if (input.agent == owner) return ?"Use a separate key for the agent, not your own account.";
    if (input.name.size() == 0) return ?"Give the agent a name.";
    if (input.name.size() > MAX_NAME_CHARS) return ?"Keep the agent's name under 60 characters.";
    if (input.scopes.size() == 0) return ?"Choose at least one thing the agent may do.";
    if (input.days == 0 or input.days > MAX_DAYS) return ?"An agent key lasts 1 to 90 days. Renew it to keep it working.";
    if (hasScope(input.scopes, #SubmitQuote)) {
      switch (input.maxQuoteCents) {
        case (?c) { if (c == 0) return ?"Set a maximum quote amount above zero." };
        case null { return ?"Set the largest quote the agent may send." };
      };
    };
    null
  };
};
