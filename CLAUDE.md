# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

### Development
```bash
make dev          # Start local ICP network, deploy all canisters, run frontend (all-in-one)
make dev-full     # Network + canisters + frontend + voice agent + admin dashboard
make start        # icp network start -d (network only)
make deploy       # bash scripts/deploy.sh (all 20 backend canisters + frontend)
make deploy-one CANISTER=payment   # Deploy a single canister
make frontend     # cd frontend && npm run dev (Vite dev server at :3000)
make check-motoko # Compile-check every canister with `icp build` (no network needed)
```

Shipping to testnet or mainnet (and the first mainnet launch) follows `docs/DEPLOY_CHECKLIST.md`: canisters → relays → voice Worker → web app → phone app, with each manual step marked. `scripts/ops/test/deploy-docs.test.mjs` fails when a production workflow reads a setting the checklist doesn't name, or the deploy docs drift from `deploy.sh`.

The canister CLI is **icp-cli** (`npm install -g @icp-sdk/icp-cli@1.11.0`; `icp.yaml` is the project config). CI, the deploy scripts and `docs/VERIFY_BUILD.md` pin icp-cli, ic-wasm, mops and moc, and `scripts/ops/test/toolchain-pins.test.mjs` fails when any pin drifts from the others (`scripts/ops/package.json` holds the icp-cli version, `mops.toml` the moc version). Since icp-cli 1.9 a build's wasm is at `.icp/cache/artifacts/.modules/<sha256>.wasm`, named by `.refs/<canister>` (`scripts/lib/module-hash.sh` reads it), and since 1.10 `--mode auto` skips a canister already running the same wasm. `dfx.json` is still present for the PocketIC upgrade tests (which build with `dfx build`), and the bash canister test suites (`backend/*/test.sh`, which call `dfx canister call`).

The voice agent runs separately (Cloudflare Workers via wrangler):
```bash
cd agents/voice && npm install && npm run dev   # wrangler dev at :8787
```

### Lint and static checks
```bash
npm run lint                  # oxlint over every TS/JS project (config: .oxlintrc.json); npm run lint:fix applies safe fixes
npm run knip                  # fails on frontend files nothing in the app imports (tests don't count as users)
npm run knip:exports          # fails on a new unused export; scripts/ci/knip-exports-baseline.json only shrinks (--update regenerates it)
npm run check:motoko-warnings # fails on moc warnings not in scripts/ci/motoko-warnings-allowed.txt (needs moc)
npx prettier --write <file>   # CI checks Prettier only on files a PR adds; existing files aren't reformatted yet
```
**TDD gates.** New code ships with a test written first, and CI checks the floor:
- `scripts/ci/diff-coverage.mjs` (test-frontend, PRs only) fails when under 80% of the executable lines a PR changes in `frontend/src` or `packages/shared/src` are run by a unit test.
- `tests/upgrade/method-inventory.canister.test.ts` fails when a new canister method has no test that names it. `method-inventory-allowlist.json` only shrinks; regenerate it with `UPDATE_INVENTORY=1`.
- `tests/upgrade/apidoc.canister.test.ts` fails when `getApiDoc()` names a method that doesn't exist, shows the wrong argument count, or leaves out a new one. `apidoc-undocumented.json` only shrinks; regenerate it with `UPDATE_APIDOC=1`.
- `frontend/src/__tests__/services/errorModelGate.test.ts` fails on `new Error(JSON.stringify(...))`. Throw `canisterError(result.err)`.
- Mobile `npm run ci` enforces a coverage floor (`coverageThreshold` in `mobile/package.json`).

oxlint is used instead of ESLint because typescript-eslint needs the TypeScript JS API, which TypeScript 7 doesn't ship. Lint errors fail CI's `lint` job; warnings (currently `react-hooks/exhaustive-deps`) are shown but don't. Delete code you replace rather than leaving it for its tests: knip fails the build on a file only tests import.

### Testing
```bash
# Unit tests (Vitest)
cd frontend && npm run test:unit
cd frontend && npm run test:unit:watch
cd frontend && npm run test:unit:coverage

# E2E tests (Playwright — requires running replica + frontend)
npm run test:e2e
npm run test:e2e:ui

# Visual regression (Playwright pixel diffs, mock mode — no replica)
npm run test:visual
npm run test:visual:update   # regenerate baselines

# Backend canister tests (bash, requires deployed canisters)
make test                  # alias for bash scripts/test-backend.sh
```

Local visual baselines don't match CI (different fonts/Chromium build), so don't commit locally regenerated PNGs. When a PR intentionally changes the UI, CI's `test-visual` fails and `test-visual-heal` commits baselines regenerated on the CI runner back to the branch — review those images.

### ICP skills (IMPORTANT)

`.claude/skills/` holds DFINITY's ICP skills (https://skills.internetcomputer.org). A `SessionStart` hook (`.claude/settings.json` → `.claude/sync-ic-skills.sh`) refreshes them each session, and the weekly `Sync ICP skills` workflow opens a PR when they change. Before Motoko, canister, upgrade or icp-cli work, read the matching skill (`writing-motoko`, `reviewing-motoko`, `migrating-motoko-actors`, `stable-memory`, `mops-cli`, `icp-cli`, …) and follow it. Where this repo's setup can't follow a skill yet, say so rather than silently diverging.

**Migration chain (adopted 2026-12-16).** Every canister keeps its stable state in a mops migration chain, as the skills assume: `backend/<name>/migrations/<YYYYMMDD_HHMMSS>.mo`, declared under `[canisters.<name>.migrations]` in `mops.toml` (and as `--enhanced-migration` in `dfx.json`). Stable fields in `main.mo` are typed declarations with **no initializer**; their values come from the chain. The chains start from an empty canister (`OldActor = {}`) because mainnet held no data when they were adopted. Follow `migrating-motoko-actors`: a new stable field, a renamed field or a changed type goes in a new migration file (one pending file per release; fold later changes into it until it has been deployed), the file inlines every type it uses and imports only `mo:` packages, and an applied file is never edited, renamed or deleted. `scripts/ops/test/migration-chain.test.mjs` checks the layout. Scripts that run moc themselves pass the chain with `migration_args` from `scripts/lib/moc-migration.sh`. auth's first admin comes from its install argument, which a migration can't see, so the actor body seeds it once (`deployerSeeded`). No canister has a `preupgrade` or `postupgrade` hook (motoko-commandments 6; `migration-chain.test.mjs` fails on one): a one-time data change goes in the pending migration. The pre-chain side maps and their drain hooks were dropped by the `20261224_120000` migrations.

**Hosting: public Application subnets, not a Cloud Engine (decided 2026-12-16).** HomeGentic launches on ordinary IC subnets paid in cycles, not on an OpenCloud cloud engine, so the `cloud-engine-canisters` and `deploy-to-cloud-engine` skills don't apply: keep `(with cycles = …)` on the XRC, vetKD and Schnorr calls and call the management canister directly. An engine costs a flat node rent far above our cycle spend, runs fewer nodes than a 13-node subnet, and still pays cycles for threshold keys through its proxy. Moving later means new canister IDs and new derived keys (the engine proxy prefixes the caller to every derivation path and vetKD context), which would orphan sealed bids, the encrypted score and report attestation keys, so don't start that move without the owner's go-ahead. Revisit if a partner needs data kept in one country or cycle burn passes about $200 a month. Research: `audits/icp-ecosystem-2026-12-16.md` in the project files.

### Stable-memory compatibility (IMPORTANT)

Canisters use enhanced orthogonal persistence: an upgrade whose stable types aren't compatible with the running version (e.g. any new field, even an optional one, on a record held in a stable var or a `Map`) is rejected with `Memory-incompatible program upgrade`, and the only way out is a reinstall that wipes data. The `stable-compat-check` CI job (`scripts/ci/check-stable-compat.sh`) compares every canister's stable types against the PR's base and fails on a break. To change a stored record type, or add a stable var, write a migration file (see Migration chain above); the stable-compat check compiles each tree with its chain, and moc rejects a stable field with an inline initializer. An intentional break needs the `allow-stable-break` label, and on testnet `scripts/deploy.sh` only reinstalls canisters listed in its `TESTNET_REINSTALL_OK` allow-list (empty, and `testnet-reinstall-list.test.mjs` keeps it so); mainnet never reinstalls. With `ALLOW_STABLE_BREAK=1` the PocketIC upgrade suites skip a base that can only be reinstalled (`tests/upgrade/__helpers__/chainJump.ts`). Each deploy first tests the upgrade from the build actually running (`scripts/ci/upgrade-from-deployed.sh`, newest `testnet-*`/`mainnet-*` tag). Candid interfaces are checked too (`candid-compat.upgrade.test.ts`): don't remove a method, add a required argument, drop a result field or add a result variant tag, since installed mobile apps and the Workers keep the old declarations. A deliberate break needs the `allow-candid-break` label.

### E2E test maintenance (IMPORTANT)

**Always update `tests/e2e/` when changing UI-visible behaviour.** Common triggers:

| Change type | What to check in tests/e2e/ |
|---|---|
| New page or route | Add a new `*.spec.ts` mirroring the pattern of existing specs |
| Rename/move a UI label, heading, or button text | `grep -r "old text" tests/e2e/` and update all matching assertions |
| Add/remove a form field | Update the spec for that page — add/remove `getByLabel`, `fill`, and validation assertions |
| Change validation logic (required fields, enable/disable rules) | Update step-flow tests that submit or advance through the affected form |
| Change auth/routing (new ProtectedRoute, redirect logic) | Ensure relevant specs call `injectTestAuth` in `beforeEach` |
| Add a modal that replaces a navigation | Change `toHaveURL` assertions to check the modal heading instead |

**E2E mock injection pattern** — tests use `window.__e2e_*` globals (set via `addInitScript`) so no canister is needed:
- `window.__e2e_principal` / `__e2e_profile` — auth state (see `helpers/auth.ts`)
- `window.__e2e_properties` / `__e2e_jobs` — property and job data (see `helpers/testData.ts`)
- `window.__e2e_subscription` — payment tier

Run `CI=true npx playwright test` after any frontend change that touches pages, forms, routes, or auth to catch regressions before pushing.

### Canister operations
```bash
make status       # Show canister IDs and health
make upgrade      # Upgrade the core canisters in place (auth, property, job, contractor, quote, payment, photo, monitoring)
make logs         # Tail recent logs for the key canisters
make clean        # Reset local ICP network state
bash scripts/init-test-data.sh   # Seed test users and properties
```

### Frontend build
```bash
cd frontend && npm run build    # Outputs to frontend/dist/ (served by the static-site frontend canister)
bash scripts/ci/check-declarations.sh   # Check packages/shared declarations against the canisters (needs moc)
bash scripts/ci/check-canister-calls.sh # Check every canister-to-canister actor type against the callee's Candid (needs moc)
node scripts/ci/check-build-env.mjs     # Build with made-up canister ids; fail if a process.env.X_CANISTER_ID read isn't baked into the bundle
```

`npm run build` also writes each public page's own HTML (`scripts/prerender.mjs`: `dist/pricing.html` etc., with its title, description, canonical and share tags) and `dist/sitemap.xml`, both from `src/seo/publicRoutes.ts`. Unmatched URLs fall back to `dist/app-shell.html`. A new public page goes in that list and renders `<RouteHead path="/its-path" />`; `publicRoutes.test.ts` fails otherwise. Brand images in `public/` (share image, favicons, touch icons) come from `frontend/scripts/gen-brand-images.mjs`, run by hand.

## Architecture

### Monorepo Layout

```
backend/          20 Motoko canisters (each has main.mo) + shared/ (e.g. ServiceType.mo)
frontend/         React + TypeScript SPA (Vite)
agents/voice/     Claude voice/AI proxy — Cloudflare Worker (src/index.ts); `npm run dev` runs it locally with wrangler
agents/email/     Lead-form email relay (Cloudflare Worker → Resend)
agents/notifications/  Push relay (APNs / FCM / VAPID web push)
agents/iot-gateway/    Smart-home webhook ingestion → sensor canister
agents/demo-contractor/ Demo contractor A2A agent for trying HomeGentic's assistant against (docs/CONTRACTOR_AGENTS.md); not deployed by CI
dashboard/        Standalone monitoring SPA (admin use)
mobile/           Expo React Native app
packages/shared/  Dependency-free TypeScript shared by frontend, mobile, dashboard and agents: Candid declarations, service types, agent-session helpers, logger
tests/e2e/        Playwright tests (functional, visual, a11y)
tests/upgrade/    PocketIC upgrade-persistence tests
scripts/          Bash deploy/upgrade/test scripts; scripts/ci/ holds CI gates
docs/             ARCHITECTURE.md, API.md, SYSTEMS.md, FEATURES.md, DEPLOY_CHECKLIST.md, DEPLOYMENT.md, SECURITY.md, AI_RATE_LIMITS.md, UNIT_ECONOMICS.md, UPGRADE_RUNBOOK.md, VERIFY_BUILD.md, WIND_DOWN.md
```

### ICP Canister Map

All 20 canisters are built with **moc 2** (pinned in `mops.toml`; 2.3.1 or later, since the 2.2.x line had GC and upgrade bugs; see the `migrating-to-moc-2` skill) and are a plain `actor` (Motoko mo:core): on moc 2 every actor is persistent and all variables are implicitly stable, so no `preupgrade`/`postupgrade` hooks are needed. Code is in moc 2 syntax (`mo-fmt.toml` sets `syntax = "moc2"`; unparenthesized `if`/`switch` heads, no `;` after `case` arms), and `scripts/ci/check-motoko-style.sh` (CI's motoko-compile-check) runs `mo-fmt --check` on every non-migration `.mo` file and lintoko with the rules in `lint/` (mo-fmt and lintoko are pinned in `mops.toml`). **Large canisters are split** the way the skills ask: types in `backend/<c>/Types.mo` (main.mo keeps one-line aliases), endpoints in `backend/<c>/mixins/<Feature>.mo`, and main.mo holds the stored state, the helpers several features share, and one `include` per mixin, passing each mixin the state and helpers it uses (property, job, quote, listing, report so far). A mixin declares no stable field, and every `include` argument is declared in main.mo itself: a value private to one mixin passed on to another compiles, but the receiver doesn't get the live value (`scripts/ops/test/mixin-layout.test.mjs`). A value a mixin reads or changes is a `var` field of a record main.mo declares once and passes to each mixin that uses it (motoko-commandments 9): `canisterIds`, `settings` and `counters`, typed in `Types.mo` (moved there by the `20261224_150000` migrations). Never hand a mixin a bare `var` (it keeps the value from when the actor started) or build a record at the `include`. Source-reading checks read the whole canister (`scripts/ci/inspect-gate.mjs` `canisterSource`, `frontend/src/__tests__/helpers/canisterSource.ts`). `transient` is for in-memory structures that should reset on upgrade (caches such as the vetKD public keys). The existing per-minute rate-limit maps (`updateCallLimits` and friends) are plain stable `let`s, bounded by `RateLimit.sweep`; making one transient now drops a stable var, which is a stable break, so leave them. Admin-tunable stable vars (`maxUpdatesPerMin`, `platformFeeCents`, …) keep their first-install value: changing the default in code changes nothing on a deployed canister. Sibling canister IDs are re-read on install and on every upgrade from the `PUBLIC_CANISTER_ID:<name>` variables `icp deploy` stamps into each canister (`syncCanisterIds` at the end of each actor, `Canisters.envId`); the `set*CanisterId` setters stay as the fallback where those variables don't exist (dfx bash suites, PocketIC tests, and testnet and mainnet: `scripts/deploy.sh` installs backends there with `icp canister install`, which sets no variables, so its setter calls are what wire them). A new sibling ID needs both a stored var with a setter and a line in that canister's `syncCanisterIds`. Each exports a `metrics()` query and `pause()`/`unpause()` admin capability.

| Canister | Responsibility |
|---|---|
| **auth** | User profiles, roles (Homeowner / Contractor / Realtor / Builder) |
| **property** | Registration, ownership verification (Unverified → PendingReview → Basic → Premium), 7-day conflict window; also owns room/fixture CRUD (merged from old `room` canister) |
| **job** | Maintenance records, dual-signature verification (homeowner + contractor, or DIY homeowner-only) |
| **contractor** | Profiles, trust scores, rate-limited reviews (10/day/user, composite key deduplication); AI agent keys a verified contractor links to act for them in `quote` (docs/CONTRACTOR_AGENTS.md) |
| **quote** | Quote requests & contractor bids, tier-enforced open-request limits; vetKD-sealed bids |
| **payment** | Subscription tier management & expiry; also owns pricing table queries — `getPricing(tier)` / `getAllPricing()` (merged from old `price` canister) |
| **photo** | Photo records and access checks, SHA-256 deduplication, tier-based quotas, multi-approval for sensitive records; bytes in Cloudflare R2 via the voice Worker (on-chain bytes for older photos and as a fallback) |
| **report** | Immutable report snapshots, share links with visibility levels & revocation |
| **market** | ROI-ranked project recommendations (2024 Remodeling Magazine data); HomeGentic score (returned vetKD-encrypted to the owner) |
| **maintenance** | Predictive scheduling, system lifespan estimates, seasonal task generation |
| **sensor** | IoT device registry (12 device types: Nest, Ecobee, Moen Flo, Ring Alarm, Honeywell Home, Rheem EcoNet, Sense, Emporia Vue, Rachio, SmartThings, Home Assistant, Manual); auto-creates pending jobs for Critical events |
| **monitoring** | Cycles usage, cost metrics, profitability (ARPU/LTV/CAC), alerts, frontend and service errors (read hourly by `scripts/ops/check-ops-alerts.mjs`) |
| **listing** | FSBO listing lifecycle, sealed-bid offers, agent matching |
| **agent** | Realtor profiles, reviews, HomeGentic transaction count |
| **recurring** | Recurring service contracts (HVAC, pest, landscaping) and visit logs |
| **bills** | Utility bill storage per property; 3-month rolling anomaly detection (>20% spike flagged); feeds Activity feed bell drawer |
| **ai_proxy** | Price benchmarks and instant forecasts; its outcall and email methods are retired stubs (permits, property lookups and email moved to the voice Worker) |
| **fee** | Bid to List platform-fee ledger (Owed → Invoiced → Paid / Waived); identities are released only after the fee settles |
| **referrals** | Retired 2026-10-26: neighbour referral credits were removed from the app and payment no longer calls it; still deployed with its data |
| **audit** | Append-only log of privileged (admin) actions, written fire-and-forget by the other canisters |

### Tier System (enforced server-side in multiple canisters)

Two homeowner tiers — **Free** and **Pro ($59/year, annual only)** — plus two contractor tiers. A principal with no subscription is Free. `payment` is the single source of truth: `property`, `quote`, `photo` and `bills` read the caller's tier live with `getTierForPrincipal` (no local caches; fail closed to Free if `payment` isn't wired).

| Tier | Properties | Photos/Job | Documents/Home | Open Quotes | Price |
|---|---|---|---|---|---|
| Free | 1 | 5 | 25 | 3 | $0 |
| Pro | 20 | 30 | 250 | unlimited | $59/yr |
| ContractorFree | 0 | 5 | 25 | unlimited | $0 + 3% referral fee per winning bid, $20 min |
| ContractorPro | unlimited | 50 | 250 | unlimited | $40/mo (or yearly) |

Realtors have no subscription tier: the winning agent in a Bid to List auction pays a one-time platform fee (`listing.getPlatformFee()`, $399 default), tracked in the `fee` canister.

### AI Agent Rate Limits (enforced in the voice agent)

Agent calls (agentic tool-use loop) are counted separately from chat calls, once per question: every round trip of a question carries its `questionId` and only the first is counted (up to 5 round trips; `continueAgentQuestion` in `agents/voice/src/rateLimiter.ts`). Limits live in `agents/voice/agentLimiter.ts` (`TIER_LIMITS`, `TIER_PERIOD`, `CHAT_LIMITS`). See `docs/AI_RATE_LIMITS.md`, and `docs/UNIT_ECONOMICS.md` for the per-user cost model (generated by `scripts/cost-model/`; CI fails when the doc and its assumptions drift).

Because accounts are free to create, every Claude call also passes `agents/voice/src/aiGuard.ts`: free accounts need a one-time Turnstile human check and share a daily token budget (paid accounts skip both), and repeated 429s trigger exponential backoff on the IP and principal. New paid routes (Claude or any metered API) should go through `aiGate` in `src/index.ts` (add them to `AUX_AI_ROUTES` and to the table in `__tests__/workerAiRoutes.test.ts`, which fails on a route that uses `provider` ungated); clients call them through `fetchWithAgentSession` (web) or `aiFetch` (mobile), which handle the check and `Retry-After`.

| Tier | Agent calls | Chat calls/day |
|---|---|---|
| Free | 10/week | 3 |
| Pro | 10/day | 200 |
| ContractorFree | 0 | 3 |
| ContractorPro | 10/day | 200 |

### Frontend Service Layer

`frontend/src/services/actor.ts` creates the ICP `HttpAgent`. In local dev it uses a fixed-seed Ed25519 identity to survive hot-reloads without re-authenticating. In production it uses `@icp-sdk/auth` (Internet Identity). Nothing calls `fetchRootKey()`: the browser reads the root key from the frontend canister's `ic_env` cookie (or the local key vite injects in dev), and the agents take `ICP_ROOT_KEY` for a local host only (`packages/shared/src/rootKey.ts`). On a page served from an alternative origin, sign-in passes `derivationOrigin` (`II_DERIVATION_ORIGIN`, written by `scripts/deploy.sh`) so users keep the same principal.

Each service file (e.g. `job.ts`, `property.ts`) imports its canister's IDL from `@homegentic/shared/declarations/<canister>` (`packages/shared/src/declarations/`) and follows a mock-fallback pattern:
```typescript
if (!CANISTER_ID) return mockData;   // canister not deployed → use mock
```
Canister IDs come from `vite.config.ts` `define` block mapping `CANISTER_ID_*` env vars (written to `.env` by `scripts/deploy.sh`). Read them as `process.env.X_CANISTER_ID` exactly (typed in `src/env.d.ts`): Vite replaces only that text, so an alias such as `const env = process.env` builds to an empty object. Test data Playwright injects is read through `utils/e2eMock.ts` (dev builds only).

**IDL maintenance rule** — whenever you add or rename a method, field or variant in a Motoko `.mo` file, update `packages/shared/src/declarations/<canister>.ts`. It is the single source of truth for each canister's Candid interface, used by the frontend, mobile, dashboard, voice Worker and relays (the frontend, mobile and dashboard import it as `@homegentic/shared/...`; the agents import it by relative path). Edit it by hand. Each factory takes `IDL` as an argument, so the package has no dependencies. `scripts/ci/check-declarations.sh` (run by CI's motoko-compile-check) builds each canister's Candid with moc and fails when a declared method's mode, arguments or results no longer match.

**ICP MCP.** The canisters in `frontend/scripts/icArchitecture.mjs` (`EXPOSED`) are reachable by AI assistants through DFINITY's ICP MCP connector, and publishing that manifest commits HomeGentic to keeping their descriptions accurate. When you add, remove or change a method on one of them, update its `backend/<name>/ApiDoc.mo` (what `getApiDoc()` returns) in the same PR: name every fee and anything that can't be undone, and never write instructions to the assistant there. Adding a canister to `EXPOSED` needs the owner's go-ahead (see docs/ARCHITECTURE.md → AI Assistants).

After updating declarations, run `npm run gen:declaration-types` (writes `packages/shared/src/types/<canister>.ts`; CI's lint job fails if they drift), then regenerate snapshots: `cd frontend && npm run test:unit -- --update` and commit the `.snap` files.

**Typed actors.** Each generated file exports the declaration's named types and a `_SERVICE` interface with the methods it lists. Frontend services pass it to `lazyActor<_SERVICE>()` and mobile services to `actorFor<_SERVICE>()` (`mobile/src/services/canister.ts`), so every call's arguments and results are type-checked; without a type argument the actor has no methods. The types describe what the declaration decodes (which may omit fields the canister has), not the whole canister. Build variants with `variant<T>("Tag")`. Import a canister's types as a namespace (`import type * as JobTypes from "@homegentic/shared/types/job"`) so names like `Error` and `Job` don't collide with the service's own.

**Errors.** Every canister's `Error` is `Errors.Common or { …its own cases }` (`backend/shared/Errors.mo`): `#NotAuthorized`, `#NotFound`, `#InvalidInput : Text`, `#Paused`, `#RateLimited` (per-minute limit only), `#Unavailable : Text` (a callee not wired or not answering). A daily or per-property cap is `#InvalidInput` with a message. Text payloads are written for people. A call to another canister can be rejected (callee stopped for an upgrade, out of cycles, trapped): catch it and return `#Unavailable` (`Canisters.authorize` / `ownerOf` / `tierOf` do this for the common property and payment calls), never let it reach the client as an opaque reject. Never return a paused or rate-limited state as `#InvalidInput` text. A new tag on a callee's `Error` must also go into each caller's declared callee type (`check-canister-calls.sh` fails otherwise) and into the declaration. Clients throw `canisterError(result.err)` (`packages/shared/src/canisterError.ts`, re-exported from `services/candid.ts`; mobile `unwrap()` does it) and show `errorMessage(err, fallback)`, never `err.message` or a bare tag; branch with `hasErrorCode(err, "Duplicate")` and `isRetryable(err)`.

### State Management

Zustand stores in `frontend/src/store/`:
- `authStore` — `isAuthenticated`, `principal`, `profile`, `isLoading`
- `propertyStore` — cached `properties[]`
- `jobStore` — cached `jobs[]`
- `addPropertyStore` — open/close state for the Add Property wizard

Auth flow: `AuthContext.tsx` wraps the app and exposes `login()` / `devLogin()` / `logout()`. `devLogin()` skips Internet Identity (only available when `import.meta.env.DEV`).

### Voice Agent

Production runs the Cloudflare Worker `agents/voice/src/index.ts` (deployed by CI with `wrangler deploy`; rate-limit counters in the `RateLimiterDO` Durable Object, `src/rateLimiterDO.ts`). Locally `npm run dev` serves it with `wrangler dev` on :8787. Main endpoints:
- `POST /api/chat` — SSE streaming chat (max 200 tokens, 2-3 sentence voice responses)
- `POST /api/agent` — Agentic tool-use loop returning tool_calls or final answer
- Plus document/bill extraction, Stripe checkout + webhook, Bid to List routes, and `/health` — see `docs/SYSTEMS.md` §17.

In the app, the assistant is the dashboard's "Ask about your home" bar (`DashboardV3`) and, on every other signed-in page, the header's **Ask** button or Ctrl/⌘+K (`components/assistant/AssistantDock.tsx`, in `Layout`; not for realtors). Both use the `useVoiceAgent` hook (`frontend/src/hooks/useVoiceAgent.ts`) and send the page the user is on as `context.page`. Example requests for "What can I ask?" live with each area in the capability catalogue (`examples` in `packages/shared/src/capabilities.ts`). Other pages hand a question to it with `useAssistantStore().openAssistant(draft)`. The phone's assistant sheet (`mobile/src/components/AssistantSheet.tsx`, `hooks/useAssistant.ts`) sends `context.surface = "mobile"`, gets only the tools in `MOBILE_ASSISTANT_TOOLS`, and runs each change after its own approval card (the same `@homegentic/shared/approvalDetails`; record changes are shared too, `@homegentic/shared/assistantRecordTools`, with web and phone canister calls passed in). Its mic is `expo-speech-recognition`, so a change to it needs a new EAS build. The flow:
1. Web Speech API → user speech captured
2. `buildContext()` fetches live properties + jobs from ICP canisters
3. POST to `/api/agent` with context
4. SSE stream → text chunks rendered in the answer card
5. Browser `SpeechSynthesis` reads the full response aloud
6. Max 5 agentic turns per interaction for safety

Tool definitions for Claude live in `frontend/src/services/agentTools.ts` (frontend side, used for UI; record changes such as bills, the insurance policy, appliances, done tasks and service visits, and the house-guide safety and selling reads, are in `assistantRecordTools.ts`) and `agents/voice/tools.ts` (server side, sent to Claude API). Each tool needs a scope in `packages/shared/src/capabilities.ts`, and an entry in `services/approvalDetails.ts` if it asks first. The model is set by `AI_MODEL` in `agents/voice/wrangler.toml`. Requires `ANTHROPIC_API_KEY`.

**Evals:** `agents/voice/evals/` plants prompt-injection text everywhere outsiders can write and checks the model makes no write the user didn't ask for (`npm run eval:assistant`, live model, needs a key; the Assistant evals workflow runs it when prompts, tools or `AI_MODEL` change). Text from outside the household goes through `quoteUntrusted` (`packages/shared/src/untrustedText.ts`) before the model sees it. See docs/SECURITY.md → In-app assistant.

**MCP server:** `src/mcp/` serves HomeGentic to ChatGPT and Claude (OAuth sign-in, `/connect` in the frontend for the Internet Identity delegation, encrypted grants of at most 30 days). Off until `MCP_ORIGIN` is set. A new tool goes in `src/mcp/tools.ts` with `readOnlyHint`/`destructiveHint` set honestly, and anything it can't undo needs the owner's go-ahead. See docs/ARCHITECTURE.md → HomeGentic's own MCP server.

**Jobber import:** `src/jobber.ts` (contractors connect Jobber; completed jobs become job proposals the homeowner approves, sent from the browser). Off until `JOBBER_CLIENT_ID`/`JOBBER_CLIENT_SECRET` are set. See docs/ARCHITECTURE.md → Jobber import.

**Caller identity:** the Worker never trusts a principal or tier the browser asserts. The frontend gets a session token from `auth.issueAgentSession()` (`services/agentSession.ts`) and sends it as `x-agent-session`; the Worker resolves it via the auth canister (`src/session.ts`), then reads the tier from `payment` (`src/tier.ts`).

### Design System

No CSS framework — styling is inline React styles plus a few global classes in `frontend/src/index.css`. Two token sets:

- **`frontend/src/theme.ts`** — app-wide `V2_COLORS` (cobalt `#2B34FF` primary, yellow `#FFD23F` highlight, `#0B0D1A` ink), `V2_FONTS` (Bricolage Grotesque display, Hanken Grotesk body, JetBrains Mono labels), `V2_RADIUS` (pill 100, card 16, input 10).
- **`.hg-v3` tokens** (`frontend/src/components/dashboardV3/dashboardV3.css`) — the v3 palette as CSS custom properties (`--hg-bg`, `--hg-ink`, `--hg-line`, `--hg-blue`, `--hg-yel`, …) with light (default, `data-theme="light"`) and dark modes. Neutral black/white with cobalt and yellow accents.

**App shell.** `/dashboard` renders `DashboardV3` (top bar + left chip rail + panels + ask bar). Every other authenticated page is wrapped in `Layout.tsx`, whose desktop chrome uses the same top bar and chip rail; `dashboardV3/chrome.tsx` (`BrandMark`, `railChipStyle`, `RailChipCount`, `SHELL_PAGE_MIN_HEIGHT`) is shared by both so they can't drift. The active rail chip is solid yellow. Mobile keeps its own header, bottom nav and FAB.

Google Fonts are loaded in `frontend/index.html`.

### E2E Testing Notes

Playwright tests use `window.__e2e_properties` and similar globals to inject mock data — the service layer checks for these before making canister calls. See `tests/e2e/helpers/testData.ts` for the injection pattern.

### Environment Variables

Copy `.env.example` to `.env`. Key vars:
```
DFX_NETWORK=local
ANTHROPIC_API_KEY=sk-ant-...     # Required for voice agent (local .env; Worker secrets in production)
FRONTEND_ORIGIN=http://localhost:3000
VITE_VOICE_AGENT_URL=http://localhost:8787
```
Canister IDs (`CANISTER_ID_AUTH`, etc.) are auto-populated by `scripts/deploy.sh`.

`docs/SECRETS.md` is the one list of every secret and setting for deployed environments (GitHub, Workers, Fly relays, EAS), with the order to set them. A new env var, secret, binding or workflow `secrets.`/`vars.` read goes in it in the same PR: `scripts/ops/test/secrets-doc.test.mjs` fails on a name it doesn't list, and on a listed name nothing reads.
