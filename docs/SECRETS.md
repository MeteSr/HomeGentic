# Secrets and settings

The one list of everything an operator sets to run HomeGentic: GitHub secrets and
variables, the Cloudflare Workers' secrets and vars, the Fly.io relays' secrets,
and the mobile app's EAS variables. [DEPLOY_CHECKLIST.md](DEPLOY_CHECKLIST.md)
is the ordered list of deploy steps that uses them, and
[DEPLOYMENT.md](DEPLOYMENT.md) explains each service's setup in more depth.
This file is the reference for every setting.

`scripts/ops/test/secrets-doc.test.mjs` keeps it complete: CI fails when code, a
workflow, a `wrangler.toml`, a `fly.toml` or `eas.json` reads a name this file
doesn't list, and when this file lists a name nothing reads any more. A new
variable goes here in the same PR, with where it's set, what it does, how to make
it and what stays off without it.

**Legend.** **Req** = the deploy, or the service, fails without it. **Opt** = a
feature stays off (the last column says which). Names written `A` / `B` are set
in both places with the same value.

## Order of setup

Do it in this order the first time, per environment (`testnet` first, then
`production`). Each step needs values the one before produced.

1. **Identities.** Make the deploy identity and its cycles wallet
   (`DFX_IDENTITY_PEM` / `MAINNET_IDENTITY_PEM`, `DFX_WALLET_ID` /
   `MAINNET_WALLET_ID`), your own `BACKUP_CONTROLLER_PRINCIPAL`, and the voice
   Worker's two Ed25519 keys (`DFX_IDENTITY_PEM`, `PHOTO_CRON_IDENTITY_PEM` on the
   Worker). Note each one's principal.
2. **GitHub environment** (`testnet` / `production`): the Req rows of
   [GitHub](#github-actions), including the principals from step 1 in
   `VOICE_WORKER_PRINCIPAL` and `PHOTO_CRON_PRINCIPAL`.
3. **Deploy once** (Actions → Deploy Testnet / Deploy Mainnet). This creates the
   canisters, commits `canister_ids.json` and deploys the voice Worker, then
   stops at the Worker's `/health` check, because the Worker has no secrets
   yet. That first failure is expected; the frontend goes out on the next run.
   The order is always canisters → voice Worker → frontend.
4. **Voice Worker secrets** ([below](#voice-worker-cloudflare)), with the
   `CANISTER_ID_*` values from `canister_ids.json`. `https://<worker>/health`
   answers 503 until the required ones are set. Then deploy again.
5. **Fly relays** ([notification relay](#notification-relay-flyio),
   [IoT gateway](#iot-gateway-flyio)): create the apps, set their secrets,
   then set `FLY_API_TOKEN` so Deploy Relays runs. Copy the principals they log
   at startup into `NOTIFIER_PRINCIPAL` and `IOT_GATEWAY_PRINCIPAL`, and their
   URLs into `VITE_NOTIFICATIONS_URL` and `VITE_IOT_GATEWAY_URL`.
6. **Deploy again**, so `deploy.sh` grants the new principals on the canisters
   and the frontend is rebuilt with the relay URLs.
7. **Mobile** ([EAS](#mobile-app-eas)): the canister IDs and URLs from the steps
   above, then `EXPO_TOKEN`.
8. **Ops**: backups, alert email, the assistant evals key.

## GitHub Actions

Set under **Settings → Secrets and variables → Actions**. "Repository" means a
repository secret; `testnet` and `production` are the GitHub environments the
deploy workflows run in (`deploy-testnet.yml`, `deploy-mainnet.yml`, and
`backup.yml` / `cycle-watchdog.yml` pick one by input). Secrets are hidden;
variables (vars) are not, so use them only for public values. Principals may be
either: the workflows read `vars.X || secrets.X`.

### Repository secrets

| Name | Req | What it does | How to make it | Without it |
|---|---|---|---|---|
| `CI_PUSH_TOKEN` | Req | Pushes `canister_ids.json` after each deploy and the visual baselines `test-visual-heal` regenerates | Fine-grained PAT on this repo only, Contents: read and write, from an account allowed to bypass the `main` ruleset | Deploys fail at "Commit canister IDs"; baselines aren't healed |
| `STRIPE_SECRET_KEY` | Opt | CI's Stripe integration tests (test mode). Must be `sk_test_…` here | Stripe dashboard → Developers → API keys (test mode) | Those tests are skipped with a warning |
| `STRIPE_WEBHOOK_SECRET` | Opt | Same tests | Stripe test-mode webhook endpoint → signing secret (`whsec_…`) | As above |
| `STRIPE_PRICE_PRO_YEARLY`, `STRIPE_PRICE_CONTRACTOR_PRO_MONTHLY`, `STRIPE_PRICE_CONTRACTOR_PRO_YEARLY` | Opt | Same tests | Test-mode price IDs (`price_…`) | As above |
| `ASSISTANT_EVAL_ANTHROPIC_KEY` | Opt | The Assistant evals workflow (prompt-injection suite against the live model) | A separate Anthropic key with a low spend limit | The evals pass with a notice that they were skipped |
| `EXPO_TOKEN` | Opt | Mobile Release builds on EAS (also readable from the `mobile-production` environment) | expo.dev → Account settings → Access tokens | Mobile builds are skipped with a notice |

### `testnet` and `production` environment secrets

`DFX_IDENTITY_PEM` / `DFX_WALLET_ID` are the testnet names; production uses
`MAINNET_IDENTITY_PEM` / `MAINNET_WALLET_ID`.

| Name | Env | Req | What it does | How to make it | Without it |
|---|---|---|---|---|---|
| `DFX_IDENTITY_PEM` | testnet | Req | Deploy identity: controller and admin of every testnet canister; backups and the cycle watchdog use it too | `icp identity new homegentic-deploy` then `icp identity export homegentic-deploy` (Ed25519 or secp256k1) | No testnet deploy |
| `DFX_WALLET_ID` | testnet | Req | Cycles wallet that funds canister creation and top-ups | Your cycles wallet canister ID | No testnet deploy |
| `MAINNET_IDENTITY_PEM` | production | Req | As `DFX_IDENTITY_PEM`, for mainnet. Rotate per DEPLOYMENT.md → Controller Hardening | As above, a separate identity | No mainnet deploy |
| `MAINNET_WALLET_ID` | production | Req | As `DFX_WALLET_ID`, for mainnet | Funded cycles wallet | No mainnet deploy |
| `BACKUP_CONTROLLER_PRINCIPAL` | both | Req | Second controller added to every canister, so a lost CI key doesn't orphan them | `icp identity principal` of your own (ideally hardware-backed) identity | `deploy.sh` pre-flight fails |
| `ANTHROPIC_API_KEY` | both | Req | Pre-flight check only (the Worker holds its own copy) | console.anthropic.com → API keys | Pre-flight fails |
| `VOICE_AGENT_API_KEY` / `VITE_VOICE_AGENT_API_KEY` | both | Req | Public client ID the frontend sends as `x-api-key`; not a secret, callers are identified by their session token. Same value as the Worker's `VOICE_AGENT_API_KEY` | `openssl rand -hex 16` | Pre-flight fails |
| `VITE_VOICE_AGENT_URL` | both | Req | Voice Worker's `https://` URL: baked into the frontend and its CSP, and health-checked after the Worker deploy and by the watchdog | `https://homegentic-voice-agent[-testnet].<subdomain>.workers.dev` or your custom domain | `deploy.sh` refuses to build the frontend |
| `STRIPE_SECRET_KEY` | both | Req | Pre-flight; must be `sk_live_…` on production, `sk_test_…` on testnet | Stripe → API keys | Pre-flight fails |
| `VITE_STRIPE_PUBLISHABLE_KEY` | both | Req | Stripe.js in the frontend (`pk_live_…` / `pk_test_…`) | Stripe → API keys | Pre-flight fails |
| `CLOUDFLARE_API_TOKEN` | both | Req | Deploys the voice and email Workers; wrangler creates the Worker's KV namespaces on its first deploy | Cloudflare → My Profile → API Tokens → "Edit Cloudflare Workers" template, scoped to your account. It must keep Workers Scripts Edit, Workers KV Storage Edit and Workers R2 Storage Edit | Worker deploy fails, so the frontend isn't deployed |
| `RESEND_API_KEY` | both | Opt | Alert emails from the Cycle Watchdog and Backup workflows | resend.com → API Keys (sending access) | Alerts only show as failed runs |
| `VITE_NOTIFICATIONS_URL` | both | Opt | Notification relay URL for the frontend build and CSP; the watchdog checks its `/health` | The Fly app's URL | Push, email and SMS rows hidden in Settings |
| `FLY_API_TOKEN` | both | Opt | Deploy Relays, and the relays' data in backups | `fly tokens create org` | Relay deploys are skipped |
| `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY` | both | Opt | Write access to the R2 backup bucket | Cloudflare R2 → Manage API tokens, Object Read & Write on the backup bucket only | Daily backup fails |

### `testnet` and `production` environment variables

| Name | Req | What it does | How to make it | Without it |
|---|---|---|---|---|
| `VOICE_WORKER_PRINCIPAL` | Req | `deploy.sh` grants it the relay roles on payment, monitoring, agent, photo, job, contractor, fee, quote, property and listing | Principal of the Worker's `DFX_IDENTITY_PEM` | Stripe activation, photos, licence checks, invoice inbox, fees and identity results all fail |
| `BIDTOLIST_WORKER_PRINCIPAL` | Opt | `listing.addBidStatusReader` for the Bid to List email routes: who bid and each bid's status, never the terms | Principal of the Worker's `BIDTOLIST_IDENTITY_SEED` key | Bid to List emails to sellers and bidders aren't sent |
| `PHOTO_CRON_PRINCIPAL` | Opt | `photo.addCronRelay` for the Worker's photo cron | Principal of the Worker's `PHOTO_CRON_IDENTITY_PEM` | Photo migration and orphan sweep don't run |
| `NOTIFIER_PRINCIPAL` | Opt | `addNotifier` on auth, property, job, quote, listing and contractor; `addReporter` on monitoring | The relay logs `relay principal: …` at startup | Relay sends nothing |
| `IOT_GATEWAY_PRINCIPAL` | Opt | `sensor.addGateway` | The gateway logs `gatewayPrincipal` at startup | Sensor accepts self-asserted device IDs |
| `VITE_IOT_GATEWAY_URL` | Opt | IoT gateway URL for the device sign-in popup and CSP; watchdog health check | The Fly app's URL | "Connect account" hidden |
| `VITE_INBOX_DOMAIN` | Opt | Domain of homeowners' invoice forwarding addresses; same as the Worker's `INBOX_DOMAIN` | A subdomain with Cloudflare Email Routing | Forwarding address hidden |
| `VITE_AI_CONNECTORS` | Opt | `1` shows Settings → AI assistants and the "ask in ChatGPT or Claude" links. Production only, once the ICP MCP manifest is live | `1` | Those links hidden |
| `ICP_MCP_DISABLED` | Opt | `1` stops publishing `/.well-known/ic-architecture` (the ICP MCP off switch) | `1` | Manifest is published |
| `APPLE_TEAM_ID` | Opt | iOS universal links (`apple-app-site-association`) | Apple Developer → Membership | Links open the web app, not the iOS app; phone sign-in on production can't return to it |
| `ANDROID_CERT_SHA256` | Opt | Android app links (`assetlinks.json`), comma-separated if several | Play Console → App integrity → App signing certificate SHA-256 | Links open the web app, not the Android app; phone sign-in on production can't return to it |
| `OPS_ALERT_EMAIL` | Opt | Where Cycle Watchdog and Backup failures are emailed | Your ops inbox | Alerts only show as failed runs |
| `RESEND_FROM_ADDRESS` | Opt | Sender of those alerts (default `noreply@homegentic.app`) | An address on a Resend-verified domain | Default sender |
| `BACKUP_DEST` | Opt | Backup bucket, e.g. `s3://homegentic-backups` | Create an R2 bucket | No backups |
| `BACKUP_S3_ENDPOINT` | Opt | `https://<account>.r2.cloudflarestorage.com` | Cloudflare R2 overview | No backups |
| `BACKUP_AGE_RECIPIENT` | Opt | Public key backups are encrypted to; the private key stays offline | `age-keygen -o backup.key` (keep `backup.key` off GitHub) | No backups |

## Voice Worker (Cloudflare)

`agents/voice`. Secrets: `npx wrangler secret put <NAME>` in `agents/voice`
(add `--env testnet` for testnet, with test-mode Stripe values and testnet
canister IDs). Vars live in `wrangler.toml` `[vars]` (and `[env.testnet.vars]`).

### Secrets

| Name | Req | What it does | How to make it | Without it |
|---|---|---|---|---|
| `ANTHROPIC_API_KEY` | Req | Every Claude call | console.anthropic.com | `/health` 503; no AI |
| `VOICE_AGENT_API_KEY` | Req | Must equal the frontend's `VITE_VOICE_AGENT_API_KEY` | Same value as the GitHub secret | `/health` 503 |
| `FRONTEND_ORIGIN` | Req | Exact web app origin, no trailing slash (CORS; Jobber's callback is `FRONTEND_ORIGIN/contractor/jobber`) | e.g. `https://homegentic.app` | `/health` 503; browser calls blocked |
| `DFX_IDENTITY_PEM` | Req | Ed25519 key the Worker signs canister calls with; its principal is `VOICE_WORKER_PRINCIPAL` | `openssl genpkey -algorithm ed25519 -out worker.pem` | `/health` 503; payments not activated |
| `CANISTER_ID_AUTH` | Req | Resolves `x-agent-session` tokens | `canister_ids.json` | `/health` 503; chat and agent 401 |
| `CANISTER_ID_PAYMENT` | Req | Tiers, Stripe activation, agent credits | `canister_ids.json` | `/health` 503 |
| `STRIPE_SECRET_KEY` | Req | Checkout, subscriptions, Identity, Connect | Stripe → API keys | `/health` 503 |
| `STRIPE_WEBHOOK_SECRET` | Req | Verifies Stripe webhooks to `/api/stripe/webhook` | Stripe → Webhooks → endpoint → signing secret | `/health` 503 |
| `STRIPE_CONNECT_WEBHOOK_SECRET` | Opt | Second endpoint (same URL, "events on connected accounts") for contractors' payout accounts | As above, Connect endpoint | Contractor payout status never updates |
| `STRIPE_PRICE_PRO_YEARLY` | Req | $59/year Pro price | Stripe → Products | Pro checkout fails |
| `STRIPE_PRICE_CONTRACTOR_PRO_MONTHLY`, `STRIPE_PRICE_CONTRACTOR_PRO_YEARLY` | Req | ContractorPro prices | Stripe → Products | ContractorPro checkout fails |
| `TRIAL_INVITE_SECRET` | Opt | Signs the pilot's 90-day free-trial invite codes (each lasts 30 days unless made with `--days`); make codes with `node --experimental-strip-types scripts/ops/trial-invites.mjs` and the same value | `openssl rand -hex 32` (at least 32 characters) | `/trial` invite links say free trials aren't open |
| `TRIAL_REVOKED_IDS` | Opt | Free-trial invite ids that may no longer start a trial, comma separated (a code sent to the wrong person, or one not yet used that should stop working). Set it as a secret so the ids stay out of the repo; rotating `TRIAL_INVITE_SECRET` stops every code at once | Your list of invite ids | Every unexpired, unused code still works |
| `STRIPE_PRICE_PRO_MONTHLY` | Opt | Accepted but unused (Pro is yearly only) | | Nothing |
| `STRIPE_PRICE_CREDITS_25`, `STRIPE_PRICE_CREDITS_100` | Opt | Agent-credit packs | Stripe → Products | Credit packs can't be bought |
| `CANISTER_ID_JOB` | Req | Contractor invites, forwarded invoices, MCP tools | `canister_ids.json` | Those features fail |
| `CANISTER_ID_PROPERTY` | Req | Stripe Identity results, MCP tools | `canister_ids.json` | Identity verification never clears |
| `CANISTER_ID_PHOTO` | Req | Access checks for off-chain photos (`/photos/*`) | `canister_ids.json` | Off-chain photos 503 |
| `CANISTER_ID_CONTRACTOR` | Req | DBPR licence lookups, contractor agent keys | `canister_ids.json` | Licence check and agent asks fail |
| `CANISTER_ID_FEE` | Req | ContractorFree 3% referral fees | `canister_ids.json` | Referral cards and charges fail |
| `CANISTER_ID_LISTING` | Req | FSBO showing requests | `canister_ids.json` | "Request a showing" fails |
| `CANISTER_ID_QUOTE` | Req | Payments on accepted quotes, contractor agents, MCP tools | `canister_ids.json` | Those fail |
| `CANISTER_ID_MONITORING` | Opt | Reports Worker failures for the watchdog | `canister_ids.json` | Failures only in the Worker log |
| `CANISTER_ID_BILLS`, `CANISTER_ID_MAINTENANCE`, `CANISTER_ID_RECURRING`, `CANISTER_ID_SENSOR` | Opt | The ChatGPT/Claude app's tools (with `MCP_ORIGIN`) | `canister_ids.json` | Those MCP tools fail |
| `PHOTO_CRON_IDENTITY_PEM` | Opt | Second Ed25519 key, only for the hourly photo migration and orphan sweep; its principal is `PHOTO_CRON_PRINCIPAL` | `openssl genpkey -algorithm ed25519 -out photo-cron.pem` | Photo cron off |
| `TURNSTILE_SECRET_KEY` | Req (prod) | One-time human check before free accounts' AI calls; site key is the `TURNSTILE_SITE_KEY` var | Cloudflare → Turnstile → add widget (frontend and Worker hostnames) | Free accounts get no AI in production |
| `RESEND_API_KEY`, `RESEND_FROM` | Opt | Transactional email (invites, broker leads); `RESEND_FROM` like `HomeGentic <noreply@homegentic.app>` | resend.com | Those emails aren't sent |
| `LOCAL_BROKER_EMAIL` | Opt | Recipient of `/api/email/broker-lead` | An inbox | Broker-lead form fails |
| `ATTOM_API_KEY` | Opt | Property-record lookups | api.attomdata.com | No property prefill from ATTOM |
| `RENTCAST_API_KEY` | Opt | Add Property prefill (year built, square feet) | app.rentcast.io → API access | Wizard skips prefill |
| `OPENPERMIT_API_KEY` | Opt | Permit imports | openpermit.org | No permit import |
| `GOOGLE_PLACES_API_KEY` | Opt | Address suggestions; a server key with only Places API (New) | Google Cloud console | Address field is plain text |
| `A2A_SIGNING_KEY` | Opt | Signs HomeGentic's requests to contractors' AI agents and its Agent Card | `openssl genpkey -algorithm ed25519 -outform DER \| base64 -w0` | Agent Card and key directory 503; no outbound agent asks |
| `MCP_ORIGIN` | Opt | Turns on the HomeGentic app for ChatGPT and Claude; this Worker's public https origin | e.g. `https://agent.homegentic.app` | `/mcp` and OAuth routes 404 |
| `JOBBER_CLIENT_ID`, `JOBBER_CLIENT_SECRET` | Opt | Jobber import for contractors | Jobber Developer Center app; callback `FRONTEND_ORIGIN/contractor/jobber` | Import page says it isn't available |
| `ADMIN_API_KEY` | Opt | `x-admin-key` for `/admin/*` | `openssl rand -hex 32` | `/admin/*` disabled |
| `BIDTOLIST_FRONTEND_ORIGIN`, `BIDTOLIST_RESEND_API_KEY`, `BIDTOLIST_LISTING_CANISTER_ID`, `BIDTOLIST_AGENT_CANISTER_ID`, `BIDTOLIST_IDENTITY_SEED` | Opt | Bid to List's separate site: CORS, its email, its canisters and its signing seed (`openssl rand -hex 32`) | See the comment block in `wrangler.toml` | Bid to List site routes off |

### Vars (`wrangler.toml`)

Already set in the file except where noted; change them there.

| Name | What it does |
|---|---|
| `AI_MODEL` | Claude model ID |
| `NODE_ENV` | `production` |
| `DFX_NETWORK` | `ic` on both Workers |
| `TURNSTILE_SITE_KEY` | **Fill in**: Turnstile widget's site key (public) |
| `INBOX_DOMAIN` | **Fill in** to turn on forwarded invoices; same as `VITE_INBOX_DOMAIN`, plus an Email Routing catch-all to the Worker |
| `FREE_AI_DAILY_TOKEN_BUDGET` | Weighted tokens per UTC day across all free accounts |
| `NEW_ACCOUNT_AUX_DAILY_LIMIT` | Aux AI calls per day for a free account's first week |
| `BIDTOLIST_RESEND_FROM`, `BIDTOLIST_ICP_HOST` | Bid to List sender and IC host |

Optional overrides, set as vars only if needed: `ATTOM_DAILY_BUDGET` (default
300), `ADDRESS_DAILY_BUDGET` (5000), `PERMIT_DAILY_BUDGET` (1000),
`INVITE_EMAIL_DAILY_BUDGET`, `DBPR_DAILY_DOWNLOADS` (200),
`DBPR_LICENSE_FILE_URL` and `HPI_STATE_CSV_URL` (if those public files move),
`IC_HOST` / `ICP_ROOT_KEY` (local replica only), `ANTHROPIC_BASE_URL` (load
tests only).

### Bindings (`wrangler.toml`)

| Name | What it is | To do |
|---|---|---|
| `RATE_LIMIT` | KV for rate limits | Created on first deploy |
| `RATE_LIMITER` | Durable Object for atomic counters | Created on first deploy |
| `OAUTH_KV` | KV for ChatGPT/Claude app grants | Created on first deploy |
| `JOBBER_KV` | KV for Jobber sign-in states (tokens live in the RATE_LIMITER Durable Object) | Created on first deploy |
| `PHOTOS` | R2 bucket for photo bytes | **Not created for you.** `npx wrangler r2 bucket create homegentic-photos[-testnet]` first, then uncomment the `[[r2_buckets]]` (or `[[env.testnet.r2_buckets]]`) block in a PR: wrangler fails to deploy a binding to a missing bucket. Until then `/photos/*` is 503 and photos stay on-chain (capped at 500 MB a day); once it's bound, every deploy turns the photo canister's on-chain uploads off |

## Email relay (Cloudflare)

`agents/email`, deployed by both deploy workflows. `npx wrangler secret put
<NAME> [--env testnet]`.

| Name | Req | What it does | Without it |
|---|---|---|---|
| `RESEND_API_KEY` | Req | Sends lead-form emails | No lead emails |
| `ROUTE_CONFIG` | Req | JSON array of `{origin, toEmail, fromEmail, fromName}` per site allowed to post | Every request rejected |
| `TURNSTILE_SECRET_KEY` | Opt | Requires a Turnstile token on `/send` | No bot check |
| `RATE_LIMIT_KV` | Opt | KV binding for a cross-isolate per-IP limit | Per-isolate limit only |

## Notification relay (Fly.io)

`agents/notifications`, app `homegentic-notifications[-testnet]`. `fly secrets
set --app <app> NAME=value`. Run one machine only. `NODE_ENV`,
`NOTIFICATIONS_PORT`, `NOTIFICATIONS_DATA_FILE` and `TRUST_PROXY_HOPS` are
already in `fly.toml`.

| Name | Req | What it does | How to make it | Without it |
|---|---|---|---|---|
| `INTERNAL_API_KEY` | Req | Gates `POST /api/push/send`; default unsubscribe-link key | `openssl rand -hex 32` | Won't start in production |
| `RELAY_IDENTITY_SEED` | Req | The relay's ICP identity; keep it stable (its principal is `NOTIFIER_PRINCIPAL`) | `openssl rand -hex 32` | Won't start in production |
| `FRONTEND_ORIGIN` | Req | CORS | Web app origin | Browser calls blocked |
| `CANISTER_ID_AUTH` | Req | Session tokens, users' email | `canister_ids.json` | Won't start in production |
| `CANISTER_ID_JOB`, `CANISTER_ID_QUOTE`, `CANISTER_ID_LISTING`, `CANISTER_ID_PROPERTY` | Req | Outboxes it sends from | `canister_ids.json` | Those notifications aren't sent |
| `CANISTER_ID_CONTRACTOR` | Req | New-lead matching, contractors' email | `canister_ids.json` | No lead alerts |
| `CANISTER_ID_PAYMENT` | Opt | Contractor tiers (Pro gets leads first) | `canister_ids.json` | Every contractor treated as Free |
| `CANISTER_ID_MONITORING` | Opt | Reports failed sends to the watchdog | `canister_ids.json` | Failures only in the log |
| `CANISTER_ID_REPORT` | Opt | Buyer report alerts from `/check` | `canister_ids.json` | "Notify me" fails |
| `CANISTER_ID_AGENT` | Opt | "Thinking of selling?" note in Home Pulse | `canister_ids.json` | Note left out |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Req | Web push; subject like `mailto:admin@homegentic.app`. Don't rotate (it drops every browser subscription) | `node -e "console.log(require('web-push').generateVAPIDKeys())"` in `agents/notifications` | No web push |
| `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY`, `APNS_BUNDLE_ID` | Opt | iOS push (`.p8` key contents; bundle ID defaults to `app.homegentic.mobile`) | Apple Developer → Keys → APNs | No iOS push |
| `FCM_PROJECT_ID`, `FCM_SERVICE_ACCOUNT_JSON` | Opt | Android push | Firebase → Project settings → Service accounts | No Android push |
| `RESEND_API_KEY` | Opt | Turns notification email on | resend.com | No email |
| `NOTIFY_EMAIL_FROM` | Opt | Sender (default `HomeGentic <notifications@homegentic.app>`) | Resend-verified domain | Default sender |
| `NOTIFICATIONS_PUBLIC_URL` | Opt | Relay's public URL, for unsubscribe links | The Fly app URL | Weekly Home Pulse email off |
| `APP_URL` | Opt | Web app origin for links in emails and texts (default `https://homegentic.app`) | | Default |
| `UNSUBSCRIBE_SECRET` | Opt | Signs unsubscribe links (default `INTERNAL_API_KEY`); changing it breaks sent links | `openssl rand -hex 32` | Uses `INTERNAL_API_KEY` |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_VERIFY_SERVICE_SID`, and `TWILIO_MESSAGING_SERVICE_SID` or `TWILIO_FROM_NUMBER` | Opt | SMS alerts and confirmation codes (needs A2P 10DLC for US long codes) | Twilio console | No SMS |
| `SMS_GLOBAL_HOURLY_LIMIT`, `SMS_GLOBAL_DAILY_LIMIT`, `SMS_ALLOWED_COUNTRY_CODES` | Opt | SMS caps (50/hour, 300/day) and extra calling codes | | Defaults; US and Canada only |
| `NOTIFY_EMAIL_DAILY_LIMIT`, `NOTIFY_SMS_DAILY_LIMIT` | Opt | Relay-wide daily caps on notification emails (5,000) and texts (300); per-recipient caps are fixed in `sendCaps.ts` | | Defaults |
| `POLL_INTERVAL_MS`, `PULSE_HOUR_UTC`, `PULSE_SEND_INTERVAL_MS`, `REPORT_ALERT_INTERVAL_MS` | Opt | Timing overrides | | Defaults |
| `IC_HOST`, `ICP_ROOT_KEY` | Opt | IC host (default `https://icp-api.io`); root key for a local replica only, never on testnet or mainnet | | Defaults |

## IoT gateway (Fly.io)

`agents/iot-gateway`, app `homegentic-iot-gateway[-testnet]`. `fly secrets set
--app <app> NAME=value`. `NODE_ENV`, `IOT_GATEWAY_PORT`, `ICP_HOST`,
`TRUST_PROXY_HOPS` and the token-file paths (`ECOBEE_TOKENS_FILE`,
`HONEYWELL_TOKENS_FILE`, `GE_TOKENS_FILE`, `TESLA_SESSION_FILE`) are already in
`fly.toml`.

| Name | Req | What it does | How to make it | Without it |
|---|---|---|---|---|
| `SENSOR_CANISTER_ID` | Req | Where events are written | `canister_ids.json` | No events recorded |
| `GATEWAY_IDENTITY_SEED` | Req | The gateway's ICP identity; keep it stable (its principal is `IOT_GATEWAY_PRINCIPAL`) | `openssl rand -hex 32` | New identity each start, which sensor rejects |
| `ADMIN_TOKEN` | Req | `x-admin-token` on the credential proxy and OAuth start | `openssl rand -hex 32` | Those routes disabled |
| `FRONTEND_ORIGIN` | Req | Device-picker `postMessage` target | Web app origin | Device linking fails |
| `IOT_GATEWAY_PUBLIC_URL` | Req | Base of every OAuth `redirect_uri` | The Fly app URL | Won't start in production |
| `NEST_WEBHOOK_SECRET` | Opt | Nest (Google SDM) webhook | Your Pub/Sub push config | Nest off |
| `ECOBEE_CLIENT_ID`, `ECOBEE_ACCESS_TOKEN`, `ECOBEE_REFRESH_TOKEN`, `ECOBEE_THERMOSTAT_ID`, `ECOBEE_WEBHOOK_SECRET` | Opt | Ecobee polling and webhook (thermostat ID optional) | Ecobee developer portal | Ecobee off |
| `MOEN_FLO_WEBHOOK_SECRET` | Opt | Moen Flo webhook | Moen | Moen off |
| `HONEYWELL_CLIENT_ID`, `HONEYWELL_CLIENT_SECRET` (`HONEYWELL_ACCESS_TOKEN`, `HONEYWELL_REFRESH_TOKEN`, `HONEYWELL_LOCATION_ID` optional) | Opt | Honeywell Home / Resideo OAuth app | Honeywell developer portal | Honeywell off |
| `GE_CLIENT_ID`, `GE_CLIENT_SECRET` (`GE_ACCESS_TOKEN`, `GE_REFRESH_TOKEN` optional) | Opt | GE SmartHQ OAuth app | GE developer portal | GE off |
| `LG_THINQ_CLIENT_ID`, `LG_THINQ_CLIENT_SECRET`, `LG_THINQ_PAT` (`LG_THINQ_API_BASE` optional) | Opt | LG ThinQ | LG ThinQ developer portal | LG off |
| `SMARTTHINGS_WEBHOOK_SECRET`, `SMARTTHINGS_CONFIRMATION_URL` | Opt | SmartThings webhook and its one-time confirmation | SmartThings developer workspace | SmartThings off |
| `SOLAREDGE_API_KEY`, `SOLAREDGE_SITE_ID` | Opt | SolarEdge polling | SolarEdge monitoring portal | SolarEdge off |
| `ENPHASE_ENVOY_IP`, `ENPHASE_ENVOY_TOKEN`, `ENPHASE_SERIAL` | Opt | Enphase (local network only) | Enlighten token | Enphase off |
| `TESLA_EMAIL`, `TESLA_PASSWORD`, `TESLA_GATEWAY_IP`, `TESLA_POWERWALL_SERIAL`, `TESLA_ACCESS_TOKEN` | Opt | Tesla Powerwall (local network only) | Your gateway's login | Tesla off |
| `RHEEM_SYSTEM_KEY` | Opt | Rheem EcoNet API system key | Rheem | Rheem off |
| `WEBHOOK_MAX_AGE_SEC` | Opt | Webhook replay window (default 600) | | Default |

Don't set `RHEEM_ACCESS_TOKEN`, `SENSE_ACCESS_TOKEN` or `EMPORIA_ACCESS_TOKEN`:
the gateway fills them in itself when an admin links the account through `POST
/accounts/:platform`. `IOT_GATEWAY_DRY_RUN=1` is for local runs only and is
ignored in production.

## Mobile app (EAS)

expo.dev → project → Environment variables, for each of the `development`,
`preview` and `production` environments (they're inlined at build time, so
none of them is secret except `SENTRY_AUTH_TOKEN`).

| Name | Req | What it does | Without it |
|---|---|---|---|
| `EXPO_PUBLIC_ICP_HOST` | Req | `https://icp-api.io` | App can't reach canisters |
| `EXPO_PUBLIC_AUTH_CANISTER_ID`, `EXPO_PUBLIC_PROPERTY_CANISTER_ID`, `EXPO_PUBLIC_JOB_CANISTER_ID`, `EXPO_PUBLIC_QUOTE_CANISTER_ID`, `EXPO_PUBLIC_PHOTO_CANISTER_ID`, `EXPO_PUBLIC_CONTRACTOR_CANISTER_ID`, `EXPO_PUBLIC_RECURRING_CANISTER_ID`, `EXPO_PUBLIC_MAINTENANCE_CANISTER_ID` | Req | Canister IDs from `canister_ids.json` | Those screens use mock data |
| `EXPO_PUBLIC_PAYMENT_CANISTER_ID` | Req | Tiers | Every user reads as Free |
| `EXPO_PUBLIC_SENSOR_CANISTER_ID`, `EXPO_PUBLIC_BILLS_CANISTER_ID`, `EXPO_PUBLIC_LISTING_CANISTER_ID` | Opt | Sensors, bills, My listing | Those features hidden or unavailable |
| `EXPO_PUBLIC_VOICE_AGENT_URL` | Req | Voice Worker URL | No assistant, checkout or photos off-chain |
| `EXPO_PUBLIC_WEB_URL` | Opt | Web origin for sign-in (`/mobile-auth`) and shared links (default `https://homegentic.app`) | Default |
| `EXPO_PUBLIC_NOTIFICATIONS_URL` | Opt | Notification relay URL | No push registration |
| `EXPO_PUBLIC_SENTRY_DSN`, `EXPO_PUBLIC_APP_ENV` | Opt | Crash reports and their environment name | Crash reporting off |
| `SENTRY_ORG`, `SENTRY_PROJECT`, `SENTRY_AUTH_TOKEN` (secret), `SENTRY_DISABLE_AUTO_UPLOAD=false` | Opt | Source-map upload. `eas.json` sets `SENTRY_DISABLE_AUTO_UPLOAD` to `true` until these exist | Crash stacks without source lines |

Also: `EXPO_TOKEN` (above), `npx eas-cli init` for the project ID, App Store
Connect API key and Play service-account JSON as EAS credentials, and real
`APPLE_ID` / `ASC_APP_ID` / `APPLE_TEAM_ID` in `eas.json`'s submit profile. See
DEPLOYMENT.md → Mobile App.

## Set automatically (don't set by hand)

| Name | Set by |
|---|---|
| `CANISTER_ID_AUTH`, `CANISTER_ID_PROPERTY`, `CANISTER_ID_JOB`, `CANISTER_ID_CONTRACTOR`, `CANISTER_ID_QUOTE`, `CANISTER_ID_PAYMENT`, `CANISTER_ID_PHOTO`, `CANISTER_ID_REPORT`, `CANISTER_ID_MARKET`, `CANISTER_ID_MAINTENANCE`, `CANISTER_ID_SENSOR`, `CANISTER_ID_MONITORING`, `CANISTER_ID_LISTING`, `CANISTER_ID_AGENT`, `CANISTER_ID_RECURRING`, `CANISTER_ID_BILLS`, `CANISTER_ID_AI_PROXY`, `CANISTER_ID_FEE`, `CANISTER_ID_REFERRALS`, `CANISTER_ID_INTERNET_IDENTITY` (frontend build) | `scripts/deploy.sh` writes them to the root `.env` before building the frontend. The Worker and relays need theirs set by hand (above) |
| `II_DERIVATION_ORIGIN` | `scripts/deploy.sh`, from the frontend canister ID |
| `VITE_APP_VERSION` | `scripts/deploy.sh`, the git commit |
| `REQUIRE_CANISTER_IDS` | `scripts/deploy.sh` sets `1` so a build missing an ID fails |
| `DFX_NETWORK` | The workflows (`ic`) and `wrangler.toml` |

Workflow plumbing that isn't a setting you make: `NOTIFIER_PRINCIPAL` and the
other principals are passed through to `deploy.sh`; `VOICE_AGENT_URL` there is
`VITE_VOICE_AGENT_URL`.

## Local development and tests only

Never set these on a deployed service.

| Name | What it does |
|---|---|
| `LOCAL_IC_HOST`, `LOCAL_IC_ROOT_KEY` | Frontend dev server against a local replica |
| `ICP_ROOT_KEY`, `IC_HOST` | Agents against a local replica |
| `IC_API_URL`, `IC_ROOT_KEY` | Admin dashboard against a local replica (`dashboard/`, not deployed) |
| `LOG_LEVEL` | Shared logger verbosity |
| `CHROMIUM_PATH` | `frontend/scripts/gen-brand-images.mjs` |
| `IC_ASSETS_DIST` | `frontend/scripts/gen-ic-assets.mjs` output folder |
| `NODE_ENV` | `production` on deployed services (already in `wrangler.toml` and `fly.toml`) |

The demo contractor agent (`agents/demo-contractor`, not deployed by CI) reads
`HOMEGENTIC_ORIGIN`, `AGENT_PRINCIPAL`, `AGENT_SECRET_KEY`, `QUOTE_CANISTER_ID`,
`BUSINESS_NAME`, `IC_HOST` and `ICP_ROOT_KEY`; see docs/CONTRACTOR_AGENTS.md.
