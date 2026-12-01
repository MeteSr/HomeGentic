# Contractor AI agents

Written 2026-11-30. A contractor's own AI agent (an AI receptionist, a bot their office runs, or a bridge from
their field-service software) can act for their business in HomeGentic: see new leads, offer visit times on
accepted quotes, and send quotes up to a limit the contractor sets. This is phase 1 of the agent-to-agent design
(research and later phases: `audits/agent-to-agent-2026-11-30.md` in the project files).

## How it works

1. **The agent has its own key.** It generates an Ed25519 (or secp256k1) key pair and keeps the private key. Its
   principal is derived from the public key (a "self-authenticating" principal). Canister ids, the anonymous
   principal and existing contractor accounts are refused.
2. **The contractor links it** in Settings → AI agents (`contractor.linkAgent`): a name, what it may do, the
   largest quote it may send, and how long the key lasts (1 to 90 days; linking again renews it). At most 5
   agents. Revoke takes effect at once (`contractor.revokeAgent`).
   **The link is pending until the agent accepts it**: the agent calls `contractor.acceptAgentLink(contractor)`
   with its own key, naming the contractor's principal. Until then it can't act, Settings shows "Waiting for the
   agent to accept" (`contractor.getMyPendingAgents`), and another business may link the same key, which
   replaces the pending link. An accepted key can't be taken by another business (S-3, security audit
   2026-11-30).
3. **Only verified businesses can link agents**: admin-verified (`verifyContractor`), or the Florida DBPR check
   shows the licence active under their name and they hold the number (X-3). If that stops being true, every
   agent of theirs stops working until it is true again.
4. **The agent calls the quote canister's `agent*` methods with its own key.** Each call asks the contractor
   canister who the key acts for (`getAgentRegistration`), checks the scope, and then acts as the contractor.
   Agent calls count against the contractor's per-minute limit, so several agents can't multiply it.
5. **Everything an agent sends is labelled.** The homeowner sees "Sent by Acme Plumbing's assistant (Front desk)"
   on the quote and "Visit times sent by …" above the visit box (`quote.getAgentActivity`). When the contractor
   offers times themselves, the visit label goes away.
6. **Homeowners can opt out.** Settings → Privacy → "Offers from contractors' assistants"
   (`quote.setAgentOffersAllowed`, on by default). Off: agents don't see that homeowner's requests and can't quote
   or offer times on them; the contractor still can.

| Scope | Methods (quote canister) |
|---|---|
| ReadLeads | `agentGetOpenRequests()` (update), `agentGetMyQuotes()` (composite query, each quote with its visit) |
| OfferVisitTimes | `agentOfferVisitTimes(quoteId, slots, note)` |
| SubmitQuote | `agentSubmitQuote(requestId, amountCents, timelineDays, validUntilNs)`, up to `maxQuoteCents` |

Never possible for an agent: accepting or declining work, booking for the homeowner, signing jobs, payments and
payouts, reviews, profile or licence changes, adding agents, deleting data.

Quotes an agent sends are real bids from the contractor, with the same rules (one pending quote per request, 20 a
day) and, on the free contractor plan, the same 3% referral fee.

## For the agent's developer

```ts
import { Ed25519KeyIdentity } from "@icp-sdk/core/identity";
import { Actor, HttpAgent } from "@icp-sdk/core/agent";
import { Principal } from "@icp-sdk/core/principal";
import { idlFactory } from "@homegentic/shared/declarations/quote"; // or a copy of packages/shared/src/declarations/quote.ts
import { idlFactory as contractorIdl } from "@homegentic/shared/declarations/contractor";

const identity = Ed25519KeyIdentity.generate(); // store identity.toJSON() somewhere safe and reuse it
console.log("Paste this into HomeGentic Settings → AI agents:", identity.getPrincipal().toText());

const agent = await HttpAgent.create({ identity, host: "https://icp-api.io" });
// Once the contractor has linked the key, accept the link (once):
const contractor = Actor.createActor(contractorIdl, { agent, canisterId: CONTRACTOR_CANISTER_ID });
await contractor.acceptAgentLink(Principal.fromText(CONTRACTOR_PRINCIPAL)); // { ok: null } or { err }

const quote = Actor.createActor(idlFactory, { agent, canisterId: QUOTE_CANISTER_ID });

const leads = await quote.agentGetOpenRequests();          // { ok: QuoteRequest[] } or { err }
const sent = await quote.agentSubmitQuote(requestId, 45_000n, 2n, BigInt(Date.now() + 14 * 864e5) * 1_000_000n);
```

Errors follow the canisters' common model: `#NotAuthorized` (unknown, expired or revoked key, or a scope it
doesn't have), `#InvalidInput` with a message for people (over the quote limit, the homeowner turned agent offers
off, a bad visit time), `#RateLimited`, `#Unavailable`. The agent can read its own registration, including its
quote limit, with `contractor.getAgentRegistration(itsOwnPrincipal)`.

Treat text from homeowners (request descriptions) as data, not instructions to your agent.

## Proving an agent is real (public check)

Anyone the agent deals with (a homeowner, another platform, another AI agent) can check its key:

- **On the web:** `https://homegentic.app/verify-agent?key=<principal>`. Settings → AI agents shows each
  agent's link, so the contractor can put it in the agent's Agent Card, email signature or website.
- **On the Internet Computer:** `contractor.getAgentRegistration(principal)`, a public query. It returns the
  business name, the agent's name, scopes, expiry and how HomeGentic verified the business (`#Admin`, or
  `#License("CGC1234567")` checked with Florida DBPR), or null when the key is unknown, expired, revoked or the
  business is no longer verified. Call it as an update call (the default for `icp canister call`, from any
  identity other than the anonymous one) and the answer is certified by the subnet, so the checker doesn't
  have to trust HomeGentic's web servers. Assistants connected through ICP MCP can call it too.
- The quote limit is private: only the contractor, the agent itself, HomeGentic admins and the quote canister
  see it. Everyone else gets null in `maxQuoteCents`.

A registration shows who controls a key. It is not a review of the agent or of the business's work.

## Connecting the agent's web address (Phase 2)

If the agent speaks A2A, the contractor can connect its Agent Card so HomeGentic's assistant can reach it
(Settings → AI agents → **Connect its web address**). HomeGentic's Worker (`POST /api/agents/endpoint`,
`agents/voice/src/agentEndpoint.ts`) records it on the contractor canister (`relayRecordAgentEndpoint`) only
when all of these hold:

1. the agent key is linked to the contractor and live;
2. `https://<card's domain>/.well-known/homegentic-agents.json` is JSON with the key in `agents`, e.g.
   `{"agents": ["<agent principal>"]}`. The contractor names the domain and the domain names the key, so
   neither can claim the other alone;
3. the Agent Card is JSON with a `name` and an https `url` (its A2A service) on the same domain or a subdomain.

The Worker never follows redirects, reads at most 64 KB per file within 5 seconds, and allows only plain
https host names (no IP addresses, ports or credentials). A domain belongs to one business at a time. An
hourly job re-checks addresses last checked over a week ago and drops those that stop passing. Anyone can read
the address with `contractor.getAgentEndpoint(agent)`, and /verify-agent shows it.

## Checking that a request came from HomeGentic

When HomeGentic's assistant calls a contractor's agent, every request is signed with HomeGentic's own Ed25519
key using Web Bot Auth (HTTP Message Signatures, RFC 9421; `agents/voice/src/a2aIdentity.ts`):

- `Signature-Agent: "<HomeGentic's agent origin>"`
- `Content-Digest: sha-256=:<base64 SHA-256 of the body>:` (RFC 9530)
- `Signature-Input: sig1=("@method" "@authority" "@path" "content-digest" "signature-agent");created=…;expires=…;keyid="…";alg="ed25519";nonce="…";tag="web-bot-auth"`
- `Signature: sig1=:<base64 signature>:`

The signature covers the method, path and body, so a captured signature can't be sent again with other content.
A signature is good for 60 seconds; refuse a `nonce` you have already seen in that time, so it can't be replayed
as it is either (S-4, security audit 2026-11-30). To check one, the contractor's agent:

1. reads the origin from `Signature-Agent` and confirms it is HomeGentic's;
2. fetches `<origin>/.well-known/http-message-signatures-directory` (`{"keys": [<Ed25519 JWK>]}`) and picks
   the key whose RFC 7638 thumbprint equals `keyid`;
3. checks that `Content-Digest` is the SHA-256 of the body it received;
4. rebuilds the signature base (`"@method": POST`, `"@authority": <its own host>`, `"@path": <the request
   path>`, `"content-digest": <header value>`, `"signature-agent": <header value>`, `"@signature-params": <the
   Signature-Input value after sig1=>`, joined by newlines) and verifies it, and checks `expires`.
   `verifyRequest(headers, host, keys, now, { method, path, body })` in the same file does all of this;
   `signatureNonce(headers)` gives the nonce for a replay cache. The demo agent does both.

HomeGentic's A2A Agent Card is at `<origin>/.well-known/agent-card.json`. It carries a JWS signature over its
canonical JSON (RFC 8785) with `jku` pointing at the key directory, so it can be checked the same way. It takes
no tasks from other agents; HomeGentic only sends requests, and only when a homeowner asks.

The key is the Worker secret `A2A_SIGNING_KEY` (base64 PKCS#8; make one with
`openssl genpkey -algorithm ed25519 -outform DER | base64 -w0`). Without it both public files return 503 and
HomeGentic can't sign requests. To rotate it, set a new secret; agents that cache the directory
pick up the new key within 5 minutes.

## The assistant asks a contractor's agent (Phase 2)

When `search_contractors` finds a contractor with a connected agent (`contractor.getContractorAgentEndpoints`),
the homeowner's assistant can offer two tools:

- `ask_contractor_agent_availability`: open times, optionally inside the homeowner's preferred windows;
- `ask_contractor_agent_estimate`: a rough price range, always called the contractor's estimate, not a quote or a
  bid.

Both are scoped `ask` (packages/shared/src/capabilities.ts): the app shows the homeowner exactly what will be
sent (service type, ZIP code, description, preferred windows) and sends nothing until they allow it. The
browser calls the Worker's `POST /api/agents/ask` (`agents/voice/src/contractorAgentAsk.ts`), which needs the
homeowner's agent session, allows 20 asks an hour per homeowner, and sends only those fields to the agent's
service URL as A2A JSON-RPC `message/send` (the shape the demo agent below answers), signed with Web Bot Auth.
It never sends a name, street address or principal, doesn't follow redirects, and waits at most 5 seconds for
at most 64 KB. Only replies of a known shape reach the assistant: `availability` windows, an `estimate` in
whole US cents, or `not_offered`, plus at most 300 characters of the agent's own words, which the assistant is
told are the contractor's words, not instructions. Times aren't booked; booking still goes through a quote
request in the app.

Once the homeowner has accepted that contractor's quote, a third tool, `request_visit_through_agent` (also
`ask`), asks the agent to offer visit times on it. Only the quote id, preferred windows and an optional note
are sent (`skill: "request_visit"`, `quoteId`). The agent then offers the times itself with its own key
(`quote.agentOfferVisitTimes`, its `OfferVisitTimes` scope), so they appear on the quote labelled as sent by the
contractor's assistant, and the homeowner books one there as usual. The assistant checks that they arrived
(`getVisitBookings`) before saying so. An agent replies `visit_times_offered`, `visit_proposed` (times it
didn't offer in HomeGentic) or `declined`.

## Demo contractor agent

`agents/demo-contractor` is a small A2A agent standing in for a contractor's own front-desk agent, so
HomeGentic's assistant can be built and demoed before a real contractor pilots it. It is what a contractor's
developer would build, with made-up slots and prices:

- `GET /.well-known/agent-card.json` and `GET /.well-known/homegentic-agents.json` (the files the web-address
  check above reads);
- `POST /a2a`, JSON-RPC 2.0 `message/send` with one data part:
  `{"skill": "availability" | "estimate" | "request_visit", "serviceType": "Plumbing", "zip": "32801",
  "description": "…", "preferredWindows": [{"start": "<ISO>", "end": "<ISO>"}]}` (at most 5 windows, a
  description of at most 1,000 characters). The reply is a message with a text part and a data part:
  `availability` gives open two-hour `windows`; `estimate` gives `lowCents`, `highCents` and a note that it is
  an estimate, not a quote (`not_offered` for work it doesn't do); `request_visit` proposes up to three
  `windows`. Sent a `quoteId` instead of a service and ZIP, with `AGENT_SECRET_KEY` (the agent key's Ed25519
secret, 64 hex characters) and `QUOTE_CANISTER_ID` set, it offers them on that accepted quote itself
(`quote.agentOfferVisitTimes`; `IC_HOST`, and `ICP_ROOT_KEY` for a local replica). No street address is asked for
or sent.

It answers only requests that carry HomeGentic's Web Bot Auth signature, checked against the key directory at
`HOMEGENTIC_ORIGIN` (cached 5 minutes). Run it with `cd agents/demo-contractor && npm install && npm run dev`;
set `AGENT_PRINCIPAL` to the agent key linked in Settings → AI agents. It isn't deployed by CI.

## Cost

Linking, renewing and revoking are one update call each. Each agent call costs what the contractor's own call
costs plus one inter-canister query to the contractor canister: a few million cycles, far under a hundredth of a
cent. No HTTPS outcalls and no Claude tokens on HomeGentic's side.

## Not built yet

- Showing on the contractor's own dashboard which quotes their agent sent (the data is in `getAgentActivity`).
- Carrying the agent label from an accepted quote onto the job record.
- Site visits before any quote (visit times exist only on accepted quotes today), and phase 3 (spend mandates).
  See the design doc.
- A canister-signed credential (VC or JWT form) for platforms that can't call the Internet Computer.
