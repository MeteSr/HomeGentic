/// Contractor agent keys: the types the contractor canister (which holds the
/// registry) and the quote canister (which checks every agent call against
/// it) both use. Declared once here so the two can't drift: a scope or
/// verification tag added on one side only would make quote fail to decode
/// contractor.getAgentRegistration (C-2, security audit 2026-11-30).

module {
  /// What an agent may do for its contractor, in the quote canister.
  ///  - ReadLeads:       agentGetOpenRequests, agentGetMyQuotes
  ///  - OfferVisitTimes: agentOfferVisitTimes
  ///  - SubmitQuote:     agentSubmitQuote, up to maxQuoteCents
  public type AgentScope = { #ReadLeads; #OfferVisitTimes; #SubmitQuote };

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

  /// The contractor canister method the quote canister calls.
  public type Registry = actor {
    getAgentRegistration : shared query Principal -> async ?AgentRegistration;
  };

  public func registry(id : Text) : Registry = actor (id);

  public func hasScope(scopes : [AgentScope], s : AgentScope) : Bool {
    for (x in scopes.values()) { if (x == s) return true };
    false
  };
};
