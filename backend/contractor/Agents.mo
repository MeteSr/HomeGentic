/// Contractor agent keys (2026-11-30): the types and input rules for AI
/// agents a verified contractor lets act for them. The registry itself lives
/// in main.mo; the quote canister reads it with getAgentRegistration.
/// Design: /mnt/project-files/audits/agent-to-agent-2026-11-30.md.

import Array "mo:core/Array";
import Principal "mo:core/Principal";
import Text "mo:core/Text";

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

  /// Phase 2: where an agent can be reached (its A2A Agent Card). The voice
  /// Worker records it after checking that the domain publishes this agent's
  /// key in /.well-known/homegentic-agents.json, and re-checks it weekly.
  public type AgentEndpoint = {
    agent:      Principal;
    contractor: Principal;
    cardUrl:    Text;   // https://<domain>/...
    serviceUrl: Text;   // the card's A2A endpoint, on <domain> or a subdomain
    domain:     Text;   // lowercase host the check ran on
    cardName:   Text;   // the card's own name
    checkedAt:  Int;
  };

  public type AgentEndpointInput = {
    agent:      Principal;
    cardUrl:    Text;
    serviceUrl: Text;
    domain:     Text;
    cardName:   Text;
  };

  public let MAX_URL_CHARS : Nat = 500;
  public let MAX_CARD_NAME_CHARS : Nat = 200;

  /// The host of an https URL ("https://a.b.example/x" → "a.b.example"), or
  /// null for anything else (http, credentials, ports, no host).
  public func httpsHost(url : Text) : ?Text {
    let rest = switch (url.stripStart(#text "https://")) { case (?r) r; case null return null };
    let host = switch (rest.split(#predicate(func(c : Char) : Bool { c == '/' or c == '?' or c == '#' })).next()) {
      case (?h) h;
      case null return null;
    };
    if (host.size() == 0 or host.contains(#char '@') or host.contains(#char ':')) return null;
    ?host.toLower()
  };

  /// True when `host` is `domain` or one of its subdomains.
  public func onDomain(host : Text, domain : Text) : Bool {
    host == domain or host.endsWith(#text("." # domain))
  };

  /// The first problem with an endpoint record, as text for people, or null.
  public func validateEndpoint(e : AgentEndpointInput) : ?Text {
    if (e.cardUrl.size() > MAX_URL_CHARS or e.serviceUrl.size() > MAX_URL_CHARS or e.domain.size() > 253)
      return ?"That web address is too long.";
    if (e.cardName.size() > MAX_CARD_NAME_CHARS) return ?"The Agent Card's name is too long.";
    let domain = e.domain.toLower();
    if (domain.size() == 0 or not domain.contains(#char '.')) return ?"That isn't a web domain.";
    switch (httpsHost(e.cardUrl)) {
      case (?h) { if (h != domain) return ?"The Agent Card must be on the domain that was checked." };
      case null return ?"The Agent Card address must start with https://.";
    };
    switch (httpsHost(e.serviceUrl)) {
      case (?h) { if (not onDomain(h, domain)) return ?"The agent's service address must be on the same domain as its card." };
      case null return ?"The agent's service address must start with https://.";
    };
    null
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
