# HomeGentic — Architecture

HomeGentic is a **home maintenance intelligence platform** built entirely on the
Internet Computer Protocol (ICP). Every record — job, photo hash, score,
report, quote — lives as stable on-chain state inside Motoko canisters.
No traditional database. No centralized server. No single point of failure.

---

## The Big Picture

```
┌─────────────────────────────────────────────────────────────────────────┐
│                         Browser (SPA)                                   │
│                                                                         │
│   React + TypeScript · Vite · Zustand · inline styles (no CSS framework)│
│                                                                         │
│   Public pages         │  Authenticated pages    │  Shared chrome       │
│   /  /pricing          │  /dashboard (v3 rail)   │  Layout (top bar +   │
│   /for-pros            │  /properties/:id        │    chip rail)        │
│   /check               │  /jobs  /contractors    │  Ask bar (voice)     │
│   /home-systems        │  /maintenance  /market  │  Toasts / modals     │
│   /prices              │  /quotes/:id            │                      │
│   /instant-forecast    │  /settings  /people     │                      │
│   /truth-kit           │  /sensors  /warranties  │                      │
│   /report/:token       │  /recurring/:id         │                      │
│   /cert/:token         │  /listing/:id           │                      │
│   /homes               │  /agents/* (realtors)   │                      │
└────────────┬───────────┴──────────┬──────────────┴──────────────────────┘
             │                      │
             │ @dfinity/agent       │ fetch (mocked when no canister)
             │ (Candid RPC)         │
             ▼                      ▼
┌────────────────────┐   ┌──────────────────────────────────────────────┐
│   ICP Local/Main   │   │   Voice / AI proxy — Cloudflare Worker        │
│     network        │   │   (agents/voice/src/index.ts; :8787 locally)  │
│                    │   │                                              │
│  20 Motoko         │   │  POST /api/agent   ── agentic tool-use loop  │
│  canisters         │   │  POST /api/chat    ── SSE streaming chat     │
│  (see below)       │   │  POST /api/extract-document, /api/pulse, …   │
│                    │   │  POST /api/stripe/*  ── checkout + webhook   │
└────────────────────┘   │                                              │
                         │  Calls: Claude API (Anthropic), Stripe, ICP  │
                         └──────────────────────────────────────────────┘
```

Public free tools (price benchmarks, year-built lookup, instant forecast,
buyer report check) call the `ai_proxy` canister directly rather than the
Worker.

---

## System Diagram

GitHub renders these Mermaid diagrams inline. They are drawn from the code:
off-chain edges from the services' canister clients and outbound URLs, and
canister edges from the `actor(...)` cross-calls in each `backend/*/main.mo`.
If you add a cross-canister call or an external integration, update them.

### Components

```mermaid
flowchart TB
  subgraph Clients
    web["Web SPA<br/>frontend/ · React + Vite"]
    mobile["Mobile app<br/>mobile/ · Expo"]
  end

  subgraph ICP["Internet Computer · 20 Motoko canisters"]
    direction LR
    core["domain canisters<br/>property · job · quote · photo · report · …<br/>(see Canister calls)"]
    auth["auth"]
    payment["payment"]
    monitoring["monitoring"]
    ai_proxy["ai_proxy"]
    sensor["sensor"]
  end

  subgraph OffChain["Off-chain services"]
    voice["Voice / AI Worker<br/>agents/voice · Cloudflare"]
    kv[("Workers KV")]
    notify["Notification relay<br/>agents/notifications"]
    iot["IoT gateway<br/>agents/iot-gateway"]
    email["Lead email relay<br/>agents/email"]
  end

  subgraph External["Third-party services"]
    ii["Internet Identity"]
    anthropic["Anthropic Claude API"]
    stripe["Stripe"]
    rentcast["Rentcast"]
    resend["Resend"]
    records["Permit / property-record APIs"]
    push["APNs · FCM · Web Push"]
    twilio["Twilio"]
    devices["Smart-home platforms"]
  end

  web -- "Candid, user identity" --> ICP
  mobile -- "Candid" --> ICP
  web -- "sign in" --> ii
  web -- "x-agent-session" --> voice
  mobile -- "register device" --> notify
  web -- "register browser" --> notify

  voice -- "resolve session" --> auth
  voice -- "tier · grant" --> payment
  voice -- "AI usage" --> monitoring
  voice --- kv
  voice --> anthropic & rentcast
  voice <-- "checkout · webhook" --> stripe

  payment -- "outcall" --> stripe
  ai_proxy -- "outcalls" --> records & resend

  notify -- "read outboxes" --> core
  notify -- "resolve session · contact email" --> auth
  devices --> iot
  iot -- "recordEvent" --> sensor
  notify --> push & resend & twilio
  email --> resend
```

The voice Worker never holds the user's identity. The browser gets a
24-hour session token from `auth.issueAgentSession`, and the Worker resolves
it back to a principal with `auth.resolveAgentSession`. Agent tool calls run
in the browser against the canisters with the user's own identity (see
[Voice Agent](#voice-agent)).

### Canister calls

Each arrow is a canister-to-canister call (`caller --> callee`). Wiring is set
after deploy with each canister's `set<Name>CanisterId` admin method; an
unwired call is skipped. Some callees also accept certain update calls only
from their wired caller: `agent` and `fee` from `listing`, `contractor`
from `job`.

```mermaid
flowchart TB
  listing --> agent & fee & report & market & job & property
  report --> sensor & job & property
  market --> job & property
  quote --> contractor & property & payment
  sensor -- "critical → job" --> job
  sensor --> property
  contractor -- "review check" --> job
  job --> contractor & property
  photo --> property & payment
  bills --> property & payment
  maintenance --> property
  property --> payment

  classDef hub fill:#EEF0FF,stroke:#2B34FF,color:#000
  class property,payment,job hub
```

`property`, `payment` and `job` (highlighted) are the hubs: most canisters
read ownership from `property` and limits from the caller's tier in
`payment`.

Left out to keep the graph readable:

- **`audit`**: `auth`, `payment`, `photo`, `property` and `report` send it
  fire-and-forget log entries for admin actions.
- **`monitoring`**: reads product metrics from `property`, `job`, `quote`
  and `payment`.
- `recurring` and `ai_proxy` make no canister calls.

---

## Canister Map

All 20 canisters are a plain `actor` (Motoko mo:core; on moc 2 every actor is
persistent) — all variables are implicitly stable, so no `preupgrade`/`postupgrade` hooks are needed.
`transient var` is used for in-memory structures that should reset on upgrade
(e.g. rate-limit sliding-window maps). Each canister exports `metrics()`,
`pause()`, and `unpause()` for operational control.

```
┌──────────────────┬─────────────────────────────────────────────────────────┐
│ Canister         │ What it owns                                            │
├──────────────────┼─────────────────────────────────────────────────────────┤
│ auth             │ User profiles, roles (Homeowner / Contractor / Realtor /│
│                  │ Builder)                                                │
│                  │ Internet Identity principal mapping                     │
├──────────────────┼─────────────────────────────────────────────────────────┤
│ property         │ Property registration & ownership verification          │
│                  │ Verification pipeline: Unverified → PendingReview →     │
│                  │   Basic → Premium; 7-day conflict window                │
│                  │ Room / fixture CRUD (merged from former room canister)  │
├──────────────────┼─────────────────────────────────────────────────────────┤
│ job              │ Maintenance records with dual-signature verification:   │
│                  │   homeowner + contractor, or DIY homeowner-only         │
│                  │ Immutable once both parties have signed                 │
├──────────────────┼─────────────────────────────────────────────────────────┤
│ contractor       │ Contractor profiles, trust scores                       │
│                  │ Rate-limited reviews (10/day/user, composite-key dedup) │
├──────────────────┼─────────────────────────────────────────────────────────┤
│ quote            │ Quote requests & contractor bids                        │
│                  │ Tier-enforced open-request limits                       │
│                  │ Sealed bids (vetKD identity-based encryption)           │
├──────────────────┼─────────────────────────────────────────────────────────┤
│ payment          │ Subscription tier management & expiry                   │
│                  │ Pricing table queries: getPricing(tier) / getAllPricing()│
│                  │   (merged from former price canister)                   │
├──────────────────┼─────────────────────────────────────────────────────────┤
│ photo            │ Photo bytes stored on-chain; SHA-256 deduplication      │
│                  │ Tier-based upload quotas                                │
│                  │ Multi-approval workflow for sensitive records           │
├──────────────────┼─────────────────────────────────────────────────────────┤
│ report           │ Immutable report snapshots (point-in-time score + jobs) │
│                  │ Share links with visibility levels & revocation         │
├──────────────────┼─────────────────────────────────────────────────────────┤
│ market           │ ROI-ranked project recommendations                      │
│                  │   (sourced from 2024 Remodeling Magazine cost data)     │
│                  │ HomeGentic score; returned vetKD-encrypted to the owner │
├──────────────────┼─────────────────────────────────────────────────────────┤
│ maintenance      │ Predictive scheduling engine                            │
│                  │ System lifespan estimates, seasonal task generation     │
├──────────────────┼─────────────────────────────────────────────────────────┤
│ sensor           │ IoT device registry (12 device types: Nest, Ecobee,     │
│                  │ Moen Flo, Ring Alarm, Honeywell Home, Rheem EcoNet,     │
│                  │ Sense, Emporia Vue, Rachio, SmartThings, Home Assistant,│
│                  │ Manual). Auto-creates pending jobs for Critical events.  │
├──────────────────┼─────────────────────────────────────────────────────────┤
│ monitoring       │ Cycles usage, cost metrics                              │
│                  │ Profitability signals: ARPU / LTV / CAC; alerting      │
├──────────────────┼─────────────────────────────────────────────────────────┤
│ listing          │ FSBO listing lifecycle, sealed-bid offers, agent match  │
├──────────────────┼─────────────────────────────────────────────────────────┤
│ agent            │ Realtor profiles, reviews, HomeGentic transaction count    │
├──────────────────┼─────────────────────────────────────────────────────────┤
│ recurring        │ Recurring service contracts (HVAC, pest, landscaping)  │
│                  │ Visit logs per contract                                 │
├──────────────────┼─────────────────────────────────────────────────────────┤
│ bills            │ Utility bill records per property (Electric, Gas, Water,│
│                  │ Internet, Telecom). 3-month rolling anomaly detection    │
│                  │ flags bills > 20% above baseline. Anomaly events surface│
│                  │ in the Activity feed bell drawer.                        │
├──────────────────┼─────────────────────────────────────────────────────────┤
│ ai_proxy         │ IC HTTP outcalls: permit imports (ArcGIS / OpenPermit), │
│                  │ property-record lookups, price benchmarks, instant      │
│                  │ forecast, and transactional email via Resend            │
│                  │ (key set on-chain with `setResendApiKey`).              │
├──────────────────┼─────────────────────────────────────────────────────────┤
│ fee              │ Bid to List platform-fee ledger: Owed → Invoiced →      │
│                  │ Paid / Waived. Identities are released only after the   │
│                  │ fee settles (charge, then release).                     │
├──────────────────┼─────────────────────────────────────────────────────────┤
│ referrals        │ Retired 2026-10-26 (referral credits removed from the   │
│                  │ app); still deployed, nothing calls it                  │
├──────────────────┼─────────────────────────────────────────────────────────┤
│ audit            │ Append-only log of privileged (admin) actions; written  │
│                  │ fire-and-forget by the other canisters, admin-read only │
└──────────────────┴─────────────────────────────────────────────────────────┘
```

---

## Subscription Tiers

Enforced server-side inside `payment`, `quote`, `photo`, and `property`.
The frontend reflects tier state but never gates logic unilaterally.

There are two homeowner tiers: **Free** and **Pro at $59/year**. A user
with no subscription record is Free. Free is not fully blocked: it gets
1 property, 5 photos/job and 3 open quote requests, plus job logging, Bid to List access, and the
AI/intelligence feature set (Market Intelligence, Predictive
Maintenance, Warranty Wallet, Recurring Services, Sensors, People) —
only Insurance Defense and Resale Ready stay Pro-only. Free also gets
its own AI agent-call quota (10/week, resetting weekly rather than
daily — see `TIER_PERIOD` in `agents/voice/agentLimiter.ts`), smaller
and differently paced than Pro's 10/day.

```
┌──────────────────┬──────────┬──────────┬───────────────┬───────────────┐
│                  │   Free   │   Pro    │ContractorFree │ ContractorPro │
├──────────────────┼──────────┼──────────┼───────────────┼───────────────┤
│ Price            │ $0       │ $59 / yr │ $0 + 3% fee*  │ $40 / mo      │
│ Properties       │ 1        │ 20       │ 0             │ 0             │
│ Photos / job     │ 5        │ 30       │ 5             │ 50            │
│ Open quote reqs  │ 3        │ unlimited│ unlimited     │ unlimited     │
└──────────────────┴──────────┴──────────┴───────────────┴───────────────┘
 * 3% referral fee per winning bid, $20 minimum
```

Realtors have no subscription tier. The winning agent in a Bid to List
auction pays a one-time platform fee (`listing.getPlatformFee()`, $399
default), recorded in the `fee` canister.

All limits are enforced server-side in the `payment`, `quote`, `photo`, `property`, and `bills` canisters, which read each caller's tier live from `payment`.

---

## Frontend Architecture

### Service Layer

Every service file under `frontend/src/services/` imports its canister's
Candid IDL from `packages/shared/src/declarations/<canister>.ts` and follows the
same fallback contract:

```typescript
if (!CANISTER_ID) return mockData;   // canister not deployed → use fixture
```

Canister IDs are injected at build time via `vite.config.ts` `define` block,
populated from the `.env` written by `scripts/deploy.sh`.

### State Management

Four Zustand stores, kept deliberately lean:

- **`authStore`** — `isAuthenticated`, `principal`, `profile`, `isLoading`
- **`propertyStore`** — cached `properties[]`
- **`jobStore`** — cached `jobs[]`
- **`addPropertyStore`** — open/close state of the Add Property wizard

### App Shell

`/dashboard` renders `DashboardV3`: a top bar, a left rail of panel chips
(Awaiting, Score, Property, Market, Forecast, Maint, Jobs, Pros, Sensors,
Safety, Docs, Rooms, People, Spend, Activity, Billing), a centre stage with
the home brief, and the "Ask about your home" bar. Every other
authenticated page is wrapped in `Layout.tsx`, whose desktop chrome is the
same top bar and chip rail (one chip per destination page). Both import
`components/dashboardV3/chrome.tsx`, so they can't drift apart. Mobile
keeps its own header, bottom nav and FAB.

### Auth Flow

`AuthContext.tsx` wraps the entire app. In production it uses
`@dfinity/auth-client` (Internet Identity). In local dev, `devLogin()`
injects a fixed-seed Ed25519 identity so hot-reloads don't re-authenticate.
E2E tests inject `window.__e2e_principal` via `addInitScript`, which
`AuthContext` detects and uses to skip Identity entirely.

### Code Splitting

Landing, Login, and Pricing are bundled statically (first-paint critical
path). Every other page is `React.lazy()` — loaded on first navigation,
split into separate Vite chunks.

---

## Voice Agent

The voice / AI proxy at `agents/voice/` bridges the browser to the Claude
API. It is intentionally outside ICP — it needs Anthropic SDK streaming and
secret API keys.

**Production hosting**: Cloudflare Workers. The entry point is
`agents/voice/src/index.ts`, deployed by `scripts/deploy-voice-worker.sh` from
`deploy.sh` in `deploy-mainnet.yml` (`wrangler deploy`), after the canisters and before the frontend; rate-limit counters live in
Workers KV. See [DEPLOYMENT.md](DEPLOYMENT.md#voice-agent-cloudflare-workers).

```
User speaks or types in the ask bar
    │
    ▼ Web Speech API (browser)
useVoiceAgent hook
    │  builds context: live properties + jobs from ICP canisters
    ▼
POST /api/agent   ──►  Voice Worker (Cloudflare)
                            │
                            ▼
                       Claude API (AI_MODEL in wrangler.toml)
                       system prompt + tool definitions
                            │
                     ┌──────┴──────────────────────┐
                     │ tool_calls?                 │ answer?
                     ▼                             ▼
              executeTool()                  answer card +
              (frontend dispatches            SpeechSynthesis
               to real canister)             reads text aloud
                     │
                     └──► next turn (max 5 turns)
```

Tool calls are executed on the **frontend** (not the proxy), so they hit
the real ICP canisters with the user's identity. The proxy only sees
serialized context and tool results — never raw canister credentials.

After Stripe payment, the proxy calls the ICP payment canister directly
via `@dfinity/agent` (`agents/voice/paymentCanister.ts`) using an
Ed25519 admin identity — no `dfx` binary at runtime.

Max response: 200 tokens, 2–3 sentences, tuned for speech rhythm.

---

## Notification Relay

A standalone Node/Express server at `agents/notifications/` (port 3002 locally) sends notifications
to users' phones and browsers (push), inboxes (email, through Resend) and phones by text (SMS,
through Twilio).

Canisters *can* make outbound HTTPS requests (`ai_proxy` and `payment` do), but sending stays
off-chain for three reasons. A replicated outcall is made by every node in the subnet, so APNs, FCM,
Resend and Twilio would get duplicate sends. The signing keys and API keys would sit in canister
state, readable by node operators. And each send would cost cycles.

### How events reach the relay

The canisters that raise notification-worthy events keep a small **outbox** (`backend/shared/Notify.mo`):
`job` and `quote` record an event when something happens, keeping the newest 1,000. The relay
reads each outbox every `POLL_INTERVAL_MS` (30 s) with `getNotificationEvents(afterSeq, limit)`,
using its own identity (`RELAY_IDENTITY_SEED`). An admin allowlists that identity's principal on
`job`, `quote` and `auth` with `addNotifier` (on `auth` it lets the relay look up a user's email
with `getNotificationContact`). The relay keeps a cursor per canister and advances it one event
at a time after sending, so a crash resumes at the first unsent event.

| Event | Raised by | Sent to | Push | Email row | SMS |
|---|---|---|---|---|---|
| `job_awaiting_signature` | `job.createJobProposal`, a contractor's `verifyJob` or invite redemption before the homeowner signs | The homeowner | ✓ | Job Updates | ✓ |
| `job_awaiting_contractor_signature` | The homeowner's `verifyJob` on a job with a linked contractor who hasn't signed, or `linkContractor` on a job the homeowner already signed | The linked contractor | ✓ | — | ✓ |
| `job_verified` | The contractor's `verifyJob` or invite redemption that completes both signatures | The homeowner | — | Job Verified | — |
| `sensor_alert` | `job.createSensorJob` (a critical sensor event opened a job) | The homeowner | — | Job Updates | ✓ |
| `bid_accepted` / `bid_declined` | `quote.acceptQuote` | The winning contractor / every other bidder | ✓ | Bid Outcome | accepted only |
| `quote_received` | `quote.submitQuote`, `submitSealedBid` | The homeowner who posted the request | — | Quote Received | — |
| `new_lead` | `quote.createQuoteRequest`, `createSealedBidRequest` | Every contractor with the trade in `specialties` and the request's zip in `alertZips` (or `serviceZips`; none means everywhere), who meets the request's trust thresholds | if `notifyPush` | New Lead | — |

Which kinds go out on which channel is in `channels.ts`.

On its first run the relay starts at each outbox's latest event rather than replaying history. If
an outbox reports a latest seq below the cursor (the canister was reinstalled), it starts again from 0.

### Channels

| Channel | Transport | Store | Sender |
|---|---|---|---|
| Mobile (iOS) | APNs | `store.ts` | `apns.ts` |
| Mobile (Android) | FCM | `store.ts` | `fcm.ts` |
| Browser (any) | VAPID Web Push | `vapidStore.ts` | `vapidDispatcher.ts` |
| Email | Resend | — | `email.ts` |
| SMS | Twilio (Verify for codes, Messages for alerts) | `prefs.ts` (confirmed number) | `sms.ts` |

Registrations, preferences and cursors persist to `NOTIFICATIONS_DATA_FILE`. A device token or
browser endpoint belongs to one user at a time: registering it under a new user removes it from
the previous one.

Email goes to the contractor profile's `notifyEmail` if set, otherwise the address on the user's
auth profile (`auth.getNotificationContact`). Each send carries an `Idempotency-Key` of
`<canister>:<seq>:<principal>`, so a relay that restarts mid-poll doesn't email anyone twice. A
text goes only to a number the user confirmed with a code from Twilio Verify; the relay stores
it, and the API only ever returns it masked (`•••• 0142`). A failed email or text is logged and
skipped — it doesn't hold up the push or the cursor. Email is off without `RESEND_API_KEY`, and
SMS is off without the `TWILIO_*` settings ([DEPLOYMENT.md](DEPLOYMENT.md)); Settings hides the
rows for a channel that's off.

### Endpoints

User endpoints identify the caller from the `x-agent-session` header: the session token the
auth canister issues for the relay (`issueServiceSession(#notifications)`) and the relay resolves
(`resolveServiceSession`). The voice Worker's and the IoT gateway's tokens are refused there, and
the relay's token is refused by them. A principal in the body is ignored.

| Endpoint | Description |
|---|---|
| `GET  /api/push/vapid-public-key` | Returns the VAPID public key for browser `PushManager.subscribe()` |
| `POST /api/push/vapid-subscribe` | Register a browser `PushSubscription` for the session's user (`{ subscription }`). Only the browsers' own push services are accepted (`registrations.ts`) |
| `POST /api/push/vapid-unsubscribe` | Remove a subscription by endpoint URL (`{ endpoint }`) |
| `POST /api/push/register` | Register a native APNs/FCM device token for the session's user (`{ token, platform }`) |
| `POST /api/push/unregister` | Remove a device token (`{ token }`) |
| `GET  /api/prefs` | The session user's preferences and which channels are on: `{ prefs: { push, email, sms: { enabled, phone } }, channels: { email, sms } }` |
| `PUT  /api/prefs` | Change some of them (`{ prefs: { email: { bid_outcome: true } } }`); returns the full set. `sms: { enabled: true }` needs a confirmed number |
| `POST /api/sms/start` | Text a confirmation code to `{ phone }` (E.164). At most 5 codes per user per hour |
| `POST /api/sms/confirm` | `{ phone, code }`: on a match, store the number and turn SMS on; returns the full set |
| `DELETE /api/sms` | Forget the number and turn SMS off |
| `POST /api/push/send` | Internal/manual: send to all of a principal's devices and browsers; requires `x-internal-key` |

The web app turns push on per browser in **Settings → Notifications** (`services/pushNotifications.ts`,
service worker `public/push-sw.js`), and every other row on that tab saves as it changes
(`services/notificationPrefs.ts`). Contractors' new-lead push sets `notifyPush` on their profile;
the bid and signature pushes, the email rows and SMS Alerts are per-user preferences kept by the
relay (`prefs.ts`): pushes on by default, email rows defaulting as in `channels.ts`, SMS off until
a number is confirmed. Preferences apply to all of a user's devices. The mobile app registers its
native device token after sign-in (`hooks/useNotifications.ts`).

### VAPID key setup (first-time only)

```bash
node -e "const wp=require('web-push'); const k=wp.generateVAPIDKeys(); console.log(k)"
```

Add the generated keys to `.env`:
```
VAPID_PUBLIC_KEY=<base64url public key>
VAPID_PRIVATE_KEY=<base64url private key>
VAPID_SUBJECT=mailto:admin@homegentic.io
```

### Job-match emails (#279)

`ai_proxy.sendJobMatchEmail` sends a branded job-match email through Resend, and contractors store
their email preferences with `contractor.updateNotificationPrefs(notifyEmail, notifyPush, alertZips)`.
Nothing calls `sendJobMatchEmail`; new-lead emails come from the notification relay (above).

---

## AI Assistants (ICP MCP)

HomeGentic takes part in [ICP MCP](https://internetcomputer.org/icp-mcp/), DFINITY's connector that lets
ChatGPT, Claude and other MCP clients work with Internet Computer apps (service-discoverability skill). A user
connects the connector once, signs in with Internet Identity, and their assistant can then read and act on
their HomeGentic records as them. The connector calls our canisters directly.

### HomeGentic's own MCP server (2026-12-01)

The voice Worker also serves HomeGentic as its own app for ChatGPT and Claude (`agents/voice/src/mcp/`), so
users can add "HomeGentic" by name rather than going through ICP MCP. It is off until `MCP_ORIGIN` is set.

| Path | What it does |
|---|---|
| `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource/mcp` | OAuth 2.1 metadata (`@cloudflare/workers-oauth-provider`) |
| `/oauth/register`, `/oauth/token` | Dynamic client registration (plus client ID metadata documents) and tokens, PKCE required |
| `/authorize` | The Worker's consent page: names the assistant, what it can and can't do, and 30 days |
| `/connect` (frontend) | Internet Identity delegates, from homegentic.app so the principal is the user's own, to an Ed25519 key the Worker made for this grant (`services/mcpConnect.ts`, `pages/McpConnectPage.tsx`) |
| `/mcp/callback` | Checks the delegation is to that key, unexpired and at most 30 days, and that a canister accepts it; stores key and chain encrypted in the grant |
| `/mcp` | Streamable HTTP MCP (`server.ts`): `list_my_homes`, `get_home_summary`, `query_home_records`, `get_price_range` (reads) and `create_quote_request` (the one write). Calls sign as the grant (`actors.ts`), so each canister's own access check applies. 60 calls a minute per user. Two in-chat screens (MCP Apps, `apps.ts`) are `ui://` resources: a home summary card and a quote request card. They load nothing from the network and draw only the tool result the client hands them |
| `/api/mcp/grants` (GET, DELETE `/<id>`) | Settings → AI assistants lists connected assistants and disconnects one (session required) |

A grant never outlives its delegation: token lifetimes are capped to it, and refresh fails once it ends.

### Jobber import for contractors (2026-12-01)

Jobs a contractor booked in Jobber can join the homeowner's record. The contractor connects Jobber from
`/contractor/jobber` (linked from the contractor dashboard); the voice Worker (`agents/voice/src/jobber.ts`)
holds the Jobber tokens, AES-GCM encrypted, in the `RATE_LIMITER` Durable Object (`JOBBER_KV` keeps only the one-time sign-in states, and tokens from before 2026-12-27 until first use), and lists completed jobs through Jobber's GraphQL API. Jobber rotates refresh tokens, so a refresh runs under a per-account lock and only Jobber refusing the token disconnects (race-conditions audit R-2).
Each job the contractor picks goes through the existing proposal flow (`contractorJobProposal.ts` →
`job.createJobProposal`) from the browser, signed by the contractor, so it joins the record only when the
homeowner approves it. The Worker never writes to a canister or to Jobber. Off until `JOBBER_CLIENT_ID` and
`JOBBER_CLIENT_SECRET` are set; Jobber's callback URL is `FRONTEND_ORIGIN/contractor/jobber`.

What we publish (all generated by `frontend/scripts/icArchitecture.mjs` during a testnet or ic build):

| Path | Content |
|---|---|
| `/.well-known/ic-architecture` | The canisters assistants may reach: property, job, maintenance, recurring, bills, sensor, contractor, quote. The connector refuses every other canister. It probes at most eight per app, so sensor took report's place on 2026-11-15 (owner's go-ahead); reports are made and shared in the app. |
| `/.well-known/ii-derivation-origin` | `II_DERIVATION_ORIGIN` (the frontend canister's `icp0.io` address), so an assistant signs in as the same principal the user has in the browser, including on homegentic.app. |
| `getApiDoc()` on each listed canister (and still on report) | Markdown on units, auth, fees and what can't be undone (`backend/<name>/ApiDoc.mo` + `backend/shared/ApiDoc.mo`). |
| `schema()` + `execute(oql)` on job | The OQL query surface (Layer 4): `schema()` describes the `jobs` entity as JSON, and `execute` runs one JSON query (filter, group, sum, sort, page) over the jobs of the caller's homes, so "what did I spend on HVAC since 2023?" is one free composite-query call. Engine in `backend/shared/Oql.mo` (+ `Json.mo`), catalogue in `backend/job/JobOql.mo`; it never decides access, the canister passes it only rows from homes `property.getAccessRoles` allows. |
| `schema()` + `execute(oql)` on bills and property | The same surface over utility bills and fixed costs (`backend/bills/BillsOql.mo`) and the household's records about each home (`backend/property/PropertyOql.mo`: insurance, inventory, warranty, mortgage, tax, HOA, flood zone, rooms, fixtures, move-in tasks; no house guide). Each entity follows its getter's access rule. The in-app assistant reads them through one tool, `query_home_records` (`packages/shared/src/homeRecords.ts`, used by web and mobile). |
| `schema()` + `execute(oql)` on maintenance, recurring and sensor | Planned tasks (`backend/maintenance/MaintenanceOql.mo`), recurring services with their last visit and an estimated next one, and visit logs (`backend/recurring/RecurringOql.mo`), and smart-home devices and alerts (`backend/sensor/SensorOql.mo`; no vendor device ids or raw payloads). Sensor has been in the manifest since 2026-11-15: its reads return a home's devices and readings only to people with a role on that home (`tests/upgrade/sensor-connector.canister.test.ts`), and readings can only be written by the device gateway. |

Publishing the manifest is HomeGentic's acceptance, as operator, of the
[ICP MCP App Operator Terms](https://internetcomputer.org/icp-mcp/app-operator-terms/) (accepted 2026-11-02).
They require the published descriptions to stay accurate: change `ApiDoc.mo` whenever a listed canister's
methods change, never describe an update as read-only or leave out a fee, and never put instructions to the
assistant in it. Adding a canister to the manifest is a product decision, because assistants can then send it
update calls. Payment, fee, listing and auth are left out deliberately; report (snapshots of records the assistant already reads elsewhere) is left out to stay within the connector's eight. To switch participation off, build
and deploy the frontend with `ICP_MCP_DISABLED=1`, which leaves the manifest out. Ending the agreement is a separate notice to mcp@dfinity.org.

The connector itself refuses financial calls (any update method named with `transfer`, `pay`, `buy` and
similar, so property transfers can't be made through it). Each user's choice of "Questions only" or "Actions &
questions" on Internet Identity's consent screen decides whether update calls are allowed. Some of our reads
are update calls (they check access with `property`), so `getApiDoc` names the composite-query alternatives.

How we plan to get users onto the connector, and the guardrails around it: [AI_CONNECTORS.md](AI_CONNECTORS.md).

---

## Public-Facing Pages (No Login Required)

These pages are designed for buyers, curious homeowners, and SEO — they
load without authentication. The lookup tools read from the `ai_proxy`
canister (price benchmarks, year built, report check); the Buyer's Truth
Kit calls the voice Worker's `/api/buyers-truth-kit`.

| Route                      | What it does                                                    |
|----------------------------|-----------------------------------------------------------------|
| `/check?address=`          | Buyer lookup — checks if a HomeGentic report exists for an address |
| `/report/:token`           | Public report view — shareable snapshot with visibility levels  |
| `/cert/:token`             | Score certificate — embeddable proof of HomeGentic score           |
| `/badge/:token`            | Shareable verified badge                                        |
| `/truth-kit`               | Buyer's Truth Kit — permit records, credibility flags, questions to ask |
| `/homes`, `/for-sale/:id`  | Public FSBO listings                                            |
| `/home-systems`            | System Age Estimator — year built → urgency table for 9 systems |
| `/instant-forecast`        | Instant Forecast — address + year built → 10-yr maintenance budget, per-system override inputs |
| `/prices`                  | Price Intelligence — verified local costs by service + zip (finished, dual-signed jobs owners chose to share; job canister), else the national range |

`/neighborhood/:zipCode` (Neighborhood Health Index) is implemented but not
routed at the moment.

---

## Data Persistence Model

All canisters are plain (persistent, on moc 2) actors with `mo:core/Map` (a B-tree):

```
actor {
  // All vars are implicitly stable — survive upgrades automatically.
  // No preupgrade / postupgrade hooks needed. Values come from the
  // migration chain (backend/<c>/migrations/), not initializers.
  private let records : Map.Map<Text, Record>;

  // transient resets on upgrade (caches such as the vetKD public keys)
  private transient var vetkdKeyCache : ?Blob = null;
}
```

`mo:core/Map` is a mutable B-tree kept on the persistent heap. Reads and writes
(`map.get`, `map.add`, `map.remove`) are O(log n) and change the map in place.

Photo bytes are stored on-chain in the `photo` canister, keyed by a
SHA-256 hash that also drives duplicate detection. See
[IMAGE_STORAGE_COST_ANALYSIS.md](IMAGE_STORAGE_COST_ANALYSIS.md) for the
cycles cost of that choice.

Upgrades use enhanced orthogonal persistence: an upgrade whose stable
types are incompatible with the running version is rejected at deploy
time. The `stable-compat-check` CI job catches that on the PR — see
[UPGRADE_RUNBOOK.md](UPGRADE_RUNBOOK.md).

Reports are immutable snapshots: once generated, the `report` canister
freezes the score + job list at that moment. Subsequent job additions
do not alter existing reports.

---

## Design System

No CSS framework — inline React styles plus a few global classes in
`frontend/src/index.css`. Two token sets:

- **`frontend/src/theme.ts`** — app-wide `V2_COLORS` (cobalt `#2B34FF`
  primary, yellow `#FFD23F` highlight, `#0B0D1A` ink), `V2_FONTS`
  (Bricolage Grotesque display, Hanken Grotesk body, JetBrains Mono
  labels) and `V2_RADIUS` (pill 100, card 16, input 10). The older
  `COLORS` / `FONTS` / `RADIUS` exports are deprecated.
- **`.hg-v3` CSS custom properties**
  (`frontend/src/components/dashboardV3/dashboardV3.css`) — the v3
  palette used by the dashboard, the app shell and the v3-styled pages:
  neutral black/white with cobalt and yellow accents, in light (default)
  and dark modes. The active rail chip is solid yellow.

Google Fonts are loaded once in `frontend/index.html`.

---

## Monorepo Layout

```
backend/
  agent/          ai_proxy/       audit/        auth/
  bills/          contractor/     fee/          job/
  listing/        maintenance/    market/       monitoring/
  payment/        photo/          property/     quote/
  recurring/      referrals/      report/       sensor/
  shared/         — ServiceType.mo (job / quote / contractor), Notify.mo notification outbox (job / quote)
  — each canister has main.mo; most have test.sh

frontend/
  src/
    pages/        — one file per route
    components/   — shared UI (Layout app shell, dashboardV3/, Button, Badge, …)
    declarations/ — Candid IDL per canister
    services/     — canister bindings + mock fallbacks
    hooks/        — useVoiceAgent, useAuth, …
    store/        — authStore, propertyStore, jobStore, addPropertyStore (Zustand)
    contexts/     — AuthContext
  index.html      — Google Fonts, global reset

agents/
  voice/          — Claude voice / AI proxy (Cloudflare Worker)
  email/          — Lead-form email relay (Cloudflare Worker → Resend)
  notifications/  — Notification relay: APNs/FCM + VAPID web push, Resend email, Twilio SMS (port 3002)
  iot-gateway/    — Smart-home webhook ingestion → sensor canister

mobile/           — Expo React Native app

tests/
  e2e/            — Playwright specs: functional, visual (*.visual.spec.ts), a11y
  upgrade/        — PocketIC upgrade-persistence tests

dashboard/        — standalone admin monitoring SPA
scripts/          — deploy.sh, upgrade.sh, test-backend.sh, init-test-data.sh; ci/ gates
docs/             — ARCHITECTURE.md, API.md, SYSTEMS.md, FEATURES.md, DEPLOYMENT.md, SECURITY.md, BACKLOG.md
```

---

## Local Development

```bash
make dev          # local network + all 20 canisters + frontend in one command
make frontend     # Vite dev server only (:3000)
cd agents/voice && npm run dev           # voice Worker via wrangler dev (:8787)
cd agents/notifications && npm run dev   # push notification relay (:3002)

cd frontend && npm run test:unit          # Vitest unit tests
npm run test:e2e                          # Playwright E2E (needs replica + frontend)
make test                                 # backend canister tests
```

`.env` is auto-written by `scripts/deploy.sh` with all `CANISTER_ID_*` vars.
Copy `.env.example` → `.env` and add `ANTHROPIC_API_KEY` to enable the voice agent.
