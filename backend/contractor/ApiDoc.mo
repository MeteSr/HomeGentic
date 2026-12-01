/// getApiDoc() text for the contractor canister (see backend/shared/ApiDoc.mo).
import Shared "../shared/ApiDoc";

module {
  public func text() : Text {
    "# HomeGentic contractor canister\n\n" #
    "Contractor profiles, trust scores, reviews and portfolios. Homeowners use it to find and review contractors. Contractors use it to manage their own profile.\n\n" #
    "## Reading\n" #
    "- `getBySpecialty(serviceType)` and `getByZip(zipCode)` (query): find contractors. `getPage(from, limit)` (query): page through all of them.\n" #
    "- `getContractor(principal)` (query), `getReviewsForContractor(principal)` (query), `getPortfolio(principal)` (query), `getCredentials(principal)` (query) and `getLicenseCheck(principal)` (query): details for one contractor. The trust score combines verified jobs, reviews and license checks.\n" #
    "- `getContractorEmail(principal)` (composite query): returns the email only to a homeowner who has worked with or received a bid from that contractor. Otherwise it returns `#NotAuthorized`.\n" #
    "- `getMyProfile()` (query): the caller's own profile if they are a contractor.\n\n" #
    "## Changing\n" #
    "- `submitReview(contractor, rating, comment, jobId)`: posts a 1-to-5 review of a contractor for a job. Reviews are visible to everyone and can't be edited afterwards. Only the homeowner of that job can review a contractor who worked on it, one review per job, and up to 10 reviews a day.\n" #
    "- `register(args)`, `updateProfile(args)`, `setPortfolio(entries)`, `setProfilePrivacy(p)`, `updateNotificationPrefs(args)`: for contractors managing their own profile.\n\n" #
    "## AI agents acting for a contractor\n" #
    "- `linkAgent({ agent; name; scopes; maxQuoteCents; days })`: a verified contractor (verified by HomeGentic, or with an active Florida licence under their name) lets an AI agent's key act for them in the quote canister. Scopes: ReadLeads (see leads and their quotes), OfferVisitTimes, SubmitQuote (needs `maxQuoteCents`, the largest quote it may send). **Quotes an agent sends are real bids from the contractor, with the same referral fee as the contractor's own.** A key lasts 1 to 90 days; linking it again renews it. At most 5 agents. The key must be a public-key principal, not a canister or another account. **The link is pending until the agent's key calls `acceptAgentLink(contractor)`**; only then can it act. A pending link can be replaced by another contractor, an accepted one can't.\n" #
    "- `revokeAgent(agent)`: ends the agent's access at once. `getMyAgents()` (query): the caller's agents, expired ones included. `getMyPendingAgents()` (query): the caller's agents whose key hasn't accepted yet.\n" #
    "- `getAgentRegistration(agent)` (query, public): the business a live agent key acts for, its name, scopes, expiry and how the business was verified (by HomeGentic, or the Florida licence number checked with DBPR). Use it to check that an agent really represents a business. Null when the key is unknown, expired, revoked, or the business is no longer verified. The quote limit is shown only to the contractor, the agent itself and HomeGentic; others see null there. Sent as an update call, the answer is certified by the subnet. The same check is on the web at /verify-agent.\n" #
    "- `getAgentEndpoint(agent)` (query, public): where a live agent can be reached: its A2A Agent Card URL, service URL and the domain HomeGentic checked (the domain publishes the agent's key in /.well-known/homegentic-agents.json; re-checked weekly). Null when none is recorded or the agent isn't live. `removeAgentEndpoint(agent)`: the contractor stops listing it.\n" #
    "- `getContractorAgentEndpoints(contractor)` (query, public): the same, for each of a contractor's live agents that has a checked web address. Empty when there are none. HomeGentic's assistant uses it to offer asking a contractor's agent about open times or an estimate, which shares only what the homeowner approves.\n" #
    "- `relayRecordAgentEndpoint(contractor, input)`, `relayDropAgentEndpoint(agent)`, `relayListAgentEndpoints(offset)`, `relayListAgentEndpointsAfter(after)`: HomeGentic's own Worker only (it records the domain check and re-checks it weekly).\n\n" #
    Shared.common()
  };
};
