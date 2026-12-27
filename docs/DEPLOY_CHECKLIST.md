# Deploy checklist

The one ordered list for shipping HomeGentic: what to do, in what order, and
who does it. **You** marks a step the owner does by hand (an account, a
dashboard, a button). **CI** marks a step a workflow does on its own. Each step
links to the section of [DEPLOYMENT.md](DEPLOYMENT.md) or
[SECRETS.md](SECRETS.md) with the details; SECRETS.md has every setting with
how to make it and what stays off without it.

The order is always the same, because each layer must only call code that is
already live:

**canisters → notification relay and IoT gateway → voice Worker → web app → phone app**

`scripts/deploy.sh` keeps the first, third and fourth in that order inside one
run (it fails before the web app if the Worker's `/health` isn't OK). The relays
go out in their own workflow (**Deploy Relays**) and the phone app in **Mobile
Release**, so those two are the steps people forget.

`scripts/ops/test/deploy-docs.test.mjs` fails when a production workflow or the
Worker's `/health` starts reading a setting this file doesn't name.

Contents:

- [A. Every release](#a-every-release) (after launch, and on testnet now)
- [B. Ship what's waiting on testnet](#b-ship-whats-waiting-on-testnet)
- [C. First mainnet launch](#c-first-mainnet-launch), steps 1 to 12
- [D. After launch](#d-after-launch)
- [E. Rules for every PR that touches deploys](#e-rules-for-every-pr-that-touches-deploys)

---

## A. Every release

1. **You:** merge the PR to `main`. CI must be green.
2. **CI:** CI on `main` starts **Deploy Testnet**. The `testnet` environment
   asks for approval: **You** approve it (Actions → Deploy Testnet → the run →
   Review deployments). If an older run is still waiting, cancel it first:
   runs queue one at a time, so a forgotten one blocks every later deploy.
3. **CI:** Deploy Testnet runs the upgrade gate (PocketIC upgrade from the
   build tagged `testnet-*`), then `deploy.sh testnet`: snapshot and upgrade
   all 20 canisters in dependency order, wire them, grant the service
   principals, deploy the voice Worker and check `/health`, build and deploy
   the web app, set canister settings, smoke test, check that every running
   module hash matches the build, and tag `testnet-YYYYMMDD-HHMMSS`. The
   email Worker deploys alongside.
4. **CI:** **Deploy Relays** starts after each successful **Deploy Testnet**
   and deploys the notification relay and IoT gateway to their `-testnet` Fly
   apps (skipped with a notice while `FLY_API_TOKEN` isn't set on `testnet`).
5. **You:** try the change on testnet. Use the release's cases in
   [MANUAL_TEST_PLAN.md](MANUAL_TEST_PLAN.md) (the smoke cases at least).
6. **You:** run **Deploy Mainnet** (Actions → Deploy Mainnet → Run workflow,
   branch `main`) and approve the `production` environment. It reruns all of
   CI as a gate, then does what step 3 did on mainnet and publishes a GitHub
   release with the merged PRs and every canister's module hash.
7. **You:** run **Deploy Relays** with `environment: production` (Actions →
   Deploy Relays → Run workflow, branch `main`). Mainnet never deploys the
   relays by itself.
8. **You, only if the release changed `mobile/`:** bump `expo.version` in
   `mobile/app.json` in a PR, merge it, then push the tag
   `mobile-v<version>`. **Mobile Release** builds on EAS and submits to
   TestFlight and the Play internal track; promote it in App Store Connect
   and the Play Console. A change to a native module (such as the speech
   recognition the phone assistant uses) always needs this new store build:
   the app has no over-the-air updates.

Inputs you might need on steps 2 and 6: `allow_upgrade_break` (a planned
reinstall or interface break; mainnet never reinstalls), `allow_candid_break`
(an interface break whose clients ship in the same release) and, on testnet
only, `start_frontend_canister_first` (recovers an IC0508 "canister is
stopped" failure). Rollback is in [UPGRADE_RUNBOOK.md](UPGRADE_RUNBOOK.md).

## B. Ship what's waiting on testnet

Testnet runs tag `testnet-20261216-202247` (#871 to #874: icp-cli 1.11, moc
2.3.1 and the migration chains, with data wiped by the reinstall). Merged
since and not deployed anywhere: #875 (public subnets note), #876 to #878
and #880, #881 (assistant you can talk or type to, everywhere; phone voice
and approval cards), #879 (cycle-drain fixes A to F, including a new
`market` migration and per-recipient caps in the notification relay).

1. **You:** in Actions → Deploy Testnet, cancel the run from 16 December
   (commit `c124940`) that is still waiting for approval, then approve the
   newest run (commit `b825227` or later). See A.2.
2. **CI:** canisters → voice Worker → web app, as A.3. `market` runs its new
   migration file on upgrade; nothing is reinstalled.
3. **CI:** Deploy Relays deploys the relay with #879's caps, as A.4.
4. **You:** check `https://<testnet Worker>/health` is `{"ok":true}`, then
   the assistant cases AI-05, AI-09, AI-10 and AI-11 in
   [MANUAL_TEST_PLAN.md](MANUAL_TEST_PLAN.md).
5. **You:** photos on testnet are still stored on-chain until the R2 bucket
   exists: do C.4 for testnet (`homegentic-photos-testnet`), then move any
   photos already on-chain ([UPGRADE_RUNBOOK.md → Moving existing photos
   off-chain](UPGRADE_RUNBOOK.md#moving-existing-photos-off-chain)).
6. **You:** the phone changes (#881) reach a phone only through a new EAS
   build, which needs C.11 first.

If a relay image build fails pulling `node:22-slim` with a Docker Hub
`401 Unauthorized` (it happened once on 16 December; the next runs passed),
it's Docker Hub, not the code: re-run the failed job.

## C. First mainnet launch

Mainnet has no canisters yet. Do testnet first (section B) so every step
below has been seen working once. HomeGentic launches on ordinary public IC
subnets paid in cycles, not on a cloud engine (CLAUDE.md → Hosting).

### 1. Accounts and repository settings (You)

- [ ] **Tag ruleset.** Stop anyone moving or deleting the `testnet-*` and
      `mainnet-*` tags that rollback and the upgrade gate rely on:
      `gh api -X POST repos/MeteSr/homegentic/rulesets --input .github/rulesets/release-tags.json`
      ([VERIFY_BUILD.md → Applying the tag ruleset](VERIFY_BUILD.md#applying-the-tag-ruleset)).
- [ ] **`production` environment** (Settings → Environments): required
      reviewer (you), deployment branch `main` only.
- [ ] **`mobile-production` environment**: required reviewer (you).
- [ ] Optional: make the `main` ruleset require CI's checks. Then the
      account behind `CI_PUSH_TOKEN` must be on the ruleset's bypass list, or
      the deploy can't commit `canister_ids.json`.
- [ ] Accounts in live mode: Cloudflare (Workers, R2, Turnstile, Email
      Routing), Stripe (live keys, Connect, Identity, ACH), Anthropic, Resend
      (verified sending domain), Fly.io, Twilio (optional, needs A2P 10DLC),
      Apple Developer, Google Play Console, Expo, Firebase (Android push).

### 2. Identities and cycles (You)

- [ ] **Deploy identity** for mainnet, separate from testnet's:
      `icp identity new homegentic-mainnet-deploy`, then
      `icp identity export homegentic-mainnet-deploy` → `MAINNET_IDENTITY_PEM`.
- [ ] **Cycles wallet** for that identity → `MAINNET_WALLET_ID`
      ([DEPLOYMENT.md → One-time setup: fund the CI cycles wallet](DEPLOYMENT.md#one-time-setup-fund-the-ci-cycles-wallet)).
      The first deploy creates 21 canisters (20 plus the web app), and its
      pre-flight (`scripts/check-wallet-balance.sh`) wants 2T + 21 × 2.5T =
      **54.5T cycles** in the wallet, about $75. Keep 10T or more there
      afterwards for top-ups. (The deploy workflow still checks a dfx cycles
      wallet; the icp-cli skill's way, cycles held by the identity itself,
      also works for `deploy.sh` but not yet for that pre-flight.)
- [ ] **Backup controller**: your own identity, ideally hardware-backed:
      `icp identity principal` → `BACKUP_CONTROLLER_PRINCIPAL`.
- [ ] **Voice Worker key**: `openssl genpkey -algorithm ed25519 -out worker.pem`;
      its principal → `VOICE_WORKER_PRINCIPAL` (import it with
      `icp identity import voice-worker --from-pem worker.pem`, then
      `icp identity principal --identity voice-worker`).
- [ ] **Photo cron key**: a second Ed25519 PEM the same way →
      `PHOTO_CRON_PRINCIPAL`.
- [ ] **A2A signing key** (optional, for asking contractors' AI agents):
      `openssl genpkey -algorithm ed25519 -outform DER | base64 -w0`.
- [ ] Keep every PEM and seed in your password manager, never in the repo.

### 3. GitHub `production` environment (You)

Settings → Secrets and variables → Actions → `production`. Details for each in
[SECRETS.md → GitHub Actions](SECRETS.md#github-actions).

Secrets, required: `MAINNET_IDENTITY_PEM`, `MAINNET_WALLET_ID`,
`BACKUP_CONTROLLER_PRINCIPAL`, `ANTHROPIC_API_KEY`, `VOICE_AGENT_API_KEY` and
`VITE_VOICE_AGENT_API_KEY` (one value, `openssl rand -hex 16`),
`VITE_VOICE_AGENT_URL` (`https://homegentic-voice-agent.<subdomain>.workers.dev`
or a custom domain), `STRIPE_SECRET_KEY` (`sk_live_…`; the deploy refuses
`sk_test_…` on mainnet), `VITE_STRIPE_PUBLISHABLE_KEY` (`pk_live_…`),
`CLOUDFLARE_API_TOKEN` (permissions: Workers Scripts Edit, Workers KV Storage
Edit, Workers R2 Storage Edit; the "Edit Cloudflare Workers" template has all
three, and the Worker deploy creates its KV namespaces itself).

Repository secret: `CI_PUSH_TOKEN` (commits `canister_ids.json` and pushes the
release tag).

Variables, required: `VOICE_WORKER_PRINCIPAL`, `PHOTO_CRON_PRINCIPAL`.

Leave for later (they come from steps 8 to 10): `NOTIFIER_PRINCIPAL`,
`BIDTOLIST_WORKER_PRINCIPAL`,
`IOT_GATEWAY_PRINCIPAL`, `VITE_NOTIFICATIONS_URL`, `VITE_IOT_GATEWAY_URL`,
`FLY_API_TOKEN`, `VITE_INBOX_DOMAIN`, `APPLE_TEAM_ID`, `ANDROID_CERT_SHA256`,
`VITE_AI_CONNECTORS`, and the ops ones in step 10.

`ICP_MCP_DISABLED`: leave unset. A mainnet build publishes
`/.well-known/ic-architecture`, which opts HomeGentic into DFINITY's ICP MCP
and accepts its App Operator Terms (you said yes on 2 November 2026). Set it
to `1` only to switch that off.

### 4. Photo storage on R2 (You, then a one-line PR)

Do this before the first mainnet deploy, so no photo is ever stored on-chain.

- [ ] `cd agents/voice && npx wrangler r2 bucket create homegentic-photos`
      (and `homegentic-photos-testnet` for testnet).
- [ ] Uncomment the `[[r2_buckets]]` block (and `[[env.testnet.r2_buckets]]`)
      in `agents/voice/wrangler.toml` in a PR, or ask Claude to. Only after
      the bucket exists: wrangler fails to deploy a binding to a missing
      bucket.
- [ ] **CI:** from then on every deploy runs
      `photo.setOnChainUploadsEnabled(false)` (`scripts/lib/photos-bucket.sh`),
      and the apps upload to R2 through the Worker.

### 5. Stripe, Turnstile and the voice Worker's settings (You)

The Worker's URL is known before it exists
(`https://homegentic-voice-agent.<subdomain>.workers.dev`), so these can be
made first.

- [ ] Stripe live products and prices: Pro $59/year, ContractorPro monthly
      and yearly, optional credit packs ([DEPLOYMENT.md → Stripe Setup](DEPLOYMENT.md#stripe-setup)).
- [ ] Stripe webhook at `https://<worker>/api/stripe/webhook` with these
      events: `checkout.session.completed`,
      `checkout.session.async_payment_succeeded`,
      `checkout.session.async_payment_failed`, `checkout.session.expired`,
      `invoice.paid`, `invoice.payment_succeeded`, `invoice.payment_failed`,
      `customer.subscription.updated`, `customer.subscription.deleted`,
      `identity.verification_session.verified`, `payment_intent.succeeded`,
      `charge.refunded`, `charge.dispute.created`.
      A second endpoint at the same URL for **connected accounts**, event
      `account.updated`.
- [ ] Stripe Connect (Express, `transfers`), ACH Direct Debit and Identity on.
- [ ] For the pilot's 90-day free trial (no card up front): Stripe →
      Settings → Billing → Subscriptions and emails → turn on the reminder
      email before a free trial ends, and → Customer portal → allow
      customers to update payment methods (Settings' "Add a card" opens it).
      Then set `TRIAL_INVITE_SECRET` (step 7) and make each invited person's
      link with `scripts/ops/trial-invites.mjs` (each link lasts 30 days,
      `--days` to change; to stop one, add its id to `TRIAL_REVOKED_IDS`).
- [ ] Turnstile widget allowing the web app's hostname and the Worker's
      hostname; put its site key in `TURNSTILE_SITE_KEY` in
      `agents/voice/wrangler.toml` (a PR).

### 6. First Deploy Mainnet run (You start it, CI runs it)

- [ ] **You:** Actions → Deploy Mainnet → Run workflow (branch `main`, no
      inputs), approve `production`.
- [ ] **CI:** the CI gate passes; the upgrade gate skips (no `mainnet-*` tag
      yet); the wallet pre-flight checks the 54.5T; `deploy.sh ic` creates
      the 21 canisters, installs them (each migration chain runs from
      empty), makes the deploy identity admin, wires them, grants the
      Worker and photo cron principals, and sets the production threshold
      keys (`setVetkdKeyName("key_1")` on `quote` and `market`,
      `setAttestationKeyName("key_1")` on `report`).
- [ ] **Expected:** this first run stops at the voice Worker's `/health`
      check (503), because the Worker's secrets need the canister IDs this
      run just made. The web app isn't deployed yet. **CI** still commits
      `canister_ids.json` and `.icp/data/mappings/` to `main` (that step
      always runs), so the next run reuses the canisters.

### 7. Voice Worker secrets (You)

`cd agents/voice` and `npx wrangler secret put <NAME>` for each, with the IDs
from the `ic` entries of `canister_ids.json`. The full list with what each
turns on: [SECRETS.md → Voice Worker](SECRETS.md#voice-worker-cloudflare).

- [ ] What `/health` needs (it answers 503 until all are set):
      `ANTHROPIC_API_KEY`, `VOICE_AGENT_API_KEY` (same value as the GitHub
      secret), `FRONTEND_ORIGIN` (`https://homegentic.app`), `STRIPE_SECRET_KEY`,
      `STRIPE_WEBHOOK_SECRET`, `DFX_IDENTITY_PEM` (the `worker.pem` contents),
      `CANISTER_ID_AUTH`, `CANISTER_ID_PAYMENT`.
- [ ] The rest marked Req there: the Stripe price IDs,
      `CANISTER_ID_JOB`, `_PROPERTY`, `_PHOTO`, `_CONTRACTOR`, `_FEE`,
      `_LISTING`, `_QUOTE`, and `TURNSTILE_SECRET_KEY` (without it free
      accounts get no AI).
- [ ] Recommended: `STRIPE_CONNECT_WEBHOOK_SECRET`, `PHOTO_CRON_IDENTITY_PEM`,
      `CANISTER_ID_MONITORING`, `RESEND_API_KEY` and `RESEND_FROM`,
      `A2A_SIGNING_KEY`, `GOOGLE_PLACES_API_KEY`, `RENTCAST_API_KEY`,
      and `TRIAL_INVITE_SECRET` for the pilot's free-trial invites.

### 8. Second Deploy Mainnet run (You start it, CI runs it)

- [ ] **You:** run Deploy Mainnet again.
- [ ] **CI:** canisters upgrade in place (each gets a pre-upgrade snapshot),
      the Worker deploys and passes `/health`, the web app builds with the
      canister IDs and deploys, every canister gets the 90-day freezing
      threshold, the 3 GiB memory limit and your backup controller, the
      smoke test and module-hash check pass, and the run tags `mainnet-…`
      and publishes the release.
- [ ] **You:** open `https://<frontend canister id>.icp0.io` and sign in.

### 9. Custom domain `homegentic.app` (You)

The build already serves `/.well-known/ic-domains` (`homegentic.app`) and lists
`https://homegentic.app` in `ii-alternative-origins`, so users sign in with
the same principal on both addresses. In your DNS (on Cloudflare: **DNS only**,
not proxied, and no Cloudflare certificate on that name):

- [ ] `homegentic.app` CNAME (or ALIAS/flattened CNAME at the apex) →
      `homegentic.app.icp1.io`
- [ ] `_canister-id.homegentic.app` TXT → the `frontend` canister ID (exactly
      one such record)
- [ ] `_acme-challenge.homegentic.app` CNAME →
      `_acme-challenge.homegentic.app.icp2.io`
- [ ] Check, then register:
      `curl -sL "https://icp.net/custom-domains/v1/homegentic.app/validate"`, then
      `curl -sL -X POST "https://icp.net/custom-domains/v1/homegentic.app"`;
      follow with `curl -sL "https://icp.net/custom-domains/v1/homegentic.app"`
      until it says the certificate is ready.

### 10. Relays on Fly.io, then a third deploy (You, then CI)

[DEPLOYMENT.md → Hosting on Fly.io](DEPLOYMENT.md#hosting-on-flyio) has the commands.

- [ ] Create the apps and their 1 GB volumes: `homegentic-notifications`
      (volume `notifications_data`) and `homegentic-iot-gateway` (volume
      `iot_gateway_data`), region `iad`.
- [ ] Relay secrets (`fly secrets set --app homegentic-notifications --stage …`):
      at least `INTERNAL_API_KEY`, `RELAY_IDENTITY_SEED`, `FRONTEND_ORIGIN`,
      `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, and the
      `CANISTER_ID_*` of auth, job, quote, listing, property, contractor,
      payment, monitoring, report and agent; for email `RESEND_API_KEY` and
      `NOTIFICATIONS_PUBLIC_URL`. It refuses to start in production without
      the first ones ([SECRETS.md → Notification relay](SECRETS.md#notification-relay-flyio)).
- [ ] Gateway secrets: `SENSOR_CANISTER_ID`, `GATEWAY_IDENTITY_SEED`,
      `ADMIN_TOKEN`, `FRONTEND_ORIGIN`, `IOT_GATEWAY_PUBLIC_URL`, plus each
      vendor's keys you have ([SECRETS.md → IoT gateway](SECRETS.md#iot-gateway-flyio)).
- [ ] `fly tokens create org` → `FLY_API_TOKEN` on the `production` (and
      `testnet`) environment, then Actions → Deploy Relays → Run workflow,
      `environment: production`.
- [ ] Copy what they log at startup into the `production` environment:
      `relay principal: …` → `NOTIFIER_PRINCIPAL`, `gatewayPrincipal` →
      `IOT_GATEWAY_PRINCIPAL`; and their URLs → `VITE_NOTIFICATIONS_URL`
      (a secret) and `VITE_IOT_GATEWAY_URL`.
- [ ] Run Deploy Mainnet a third time: **CI** grants the relay
      `addNotifier` (auth, property, job, quote, listing, contractor) and
      `monitoring.addReporter`, grants the gateway `sensor.addGateway`, and
      rebuilds the web app with the relay URLs. Until then the relay logs
      `NotAuthorized` and sends nothing.
- [ ] Email Worker: `cd agents/email`, `npx wrangler secret put RESEND_API_KEY`
      and `ROUTE_CONFIG` ([DEPLOYMENT.md → Email Relay](DEPLOYMENT.md#email-relay-cloudflare-workers)).
      Deploy Mainnet deploys it.

### 11. Phone app (You, then CI)

[DEPLOYMENT.md → Mobile App](DEPLOYMENT.md#mobile-app) and
[SECRETS.md → Mobile app](SECRETS.md#mobile-app-eas).

- [ ] `cd mobile && npx eas-cli init`, and commit the `extra.eas.projectId` it
      writes to `app.json`.
- [ ] `EXPO_TOKEN` as a repository secret.
- [ ] EAS environment variables for `production` (and `preview`): the
      `EXPO_PUBLIC_*_CANISTER_ID` values from `canister_ids.json` (`ic`),
      `EXPO_PUBLIC_ICP_HOST=https://icp-api.io`,
      `EXPO_PUBLIC_VOICE_AGENT_URL`, `EXPO_PUBLIC_WEB_URL`,
      `EXPO_PUBLIC_NOTIFICATIONS_URL`.
- [ ] Store credentials in EAS (App Store Connect API key, Play service
      account JSON), the real `APPLE_ID`, `ASC_APP_ID` and `APPLE_TEAM_ID` in
      `mobile/eas.json`, the first Android build uploaded to Play by hand,
      and `google-services.json` for Android push.
- [ ] `APPLE_TEAM_ID` and `ANDROID_CERT_SHA256` variables on `production`, then
      a Deploy Mainnet run to publish them. Phone sign-in returns through a
      `homegentic.app` link that needs both, so do this before the store build.
- [ ] Tag `mobile-v1.0.0` (matching `expo.version`) → **CI** builds and
      submits; approve `mobile-production`.

### 12. Ops (You)

- [ ] Enable **Cycle Watchdog** (Actions → Cycle Watchdog → Enable workflow;
      it's disabled until mainnet exists). It reads `MAINNET_IDENTITY_PEM`,
      `MAINNET_WALLET_ID`, `VITE_VOICE_AGENT_URL`, `VITE_NOTIFICATIONS_URL`,
      `VITE_IOT_GATEWAY_URL`.
- [ ] Alerts: `RESEND_API_KEY` (secret), `OPS_ALERT_EMAIL` and optional
      `RESEND_FROM_ADDRESS` (variables).
- [ ] Backups (**Off-chain Backup**): an R2 bucket and token →
      `BACKUP_DEST`, `BACKUP_S3_ENDPOINT`, `BACKUP_AGE_RECIPIENT` (variables)
      and `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`
      (secrets); keep the `age` private key offline. It also backs up the
      relays' data with `FLY_API_TOKEN`. Run one by hand and do a restore
      drill (`scripts/ops/restore-drill.sh`).
- [ ] `ASSISTANT_EVAL_ANTHROPIC_KEY` repository secret, so prompt and tool
      changes run the prompt-injection evals.
- [ ] **Wind-down reserve**: keep about 15 months of cycle burn (and of the
      Cloudflare Workers + R2 bill) set aside, so the shutdown promise in the
      Terms can be kept ([WIND_DOWN.md](WIND_DOWN.md)).

## D. After launch

Each is off until you turn it on; none blocks the launch.

- **Bid to List** is closed until HomeGentic, Inc.'s Florida brokerage
  licence shows on DBPR. Then, as a listing admin:
  `icp canister call listing setHomeGenticBrokerage '("HomeGentic, Inc.", "<CQ licence>", "<broker of record>")' -e ic`,
  `setAffiliatedBrokerages` with each brokerage the broker of record also
  owns (`vec { record { licenseNumber = "<CQ>"; name = "<name>" } }`), then
  `setBidToListOpen '(true)'`. Each brokerage that signs up waits for you:
  `icp canister call agent getAllBrokerages --query -e ic` (unverified first), check
  its licence on DBPR, then `verifyBrokerage '("<licence>")'`. A broker must
  first be a verified agent under that broker licence.
- **Verifying an agent (or a broker):** check the licence on DBPR, then
  `icp canister call agent startLicenceCheck '(principal "<agent>")' -e ic`
  and send the code it returns to the email or phone **DBPR lists** for that
  licence (never the contact on the profile). Once the agent has entered it
  (`getLicenceCheck` shows `confirmed = true`), `verifyAgent '(principal "<agent>")'`.
  Codes last 30 days; a new `startLicenceCheck` replaces one.

- **Forwarded invoices:** Email Routing catch-all to the Worker, `INBOX_DOMAIN`
  in `wrangler.toml` and `VITE_INBOX_DOMAIN` on `production`
  ([DEPLOYMENT.md → Forwarded invoices](DEPLOYMENT.md#forwarded-invoices-email-routing)).
- **ChatGPT and Claude:** `VITE_AI_CONNECTORS=1` once the ICP MCP manifest
  is live on mainnet; register with DFINITY (mcp@dfinity.org). HomeGentic's
  own app: Worker secrets `MCP_ORIGIN`, `CANISTER_ID_BILLS`,
  `_MAINTENANCE`, `_RECURRING`, `_SENSOR`, then
  [MCP_DIRECTORY_SUBMISSION.md](MCP_DIRECTORY_SUBMISSION.md).
- **Jobber import:** `JOBBER_CLIENT_ID`, `JOBBER_CLIENT_SECRET` on the Worker.
- **SMS:** Twilio secrets on the relay, Fraud Guard and US/Canada geo
  permissions in Twilio.
- **Sentry** for the phone app: `EXPO_PUBLIC_SENTRY_DSN` and the source-map
  settings in EAS.

## E. Rules for every PR that touches deploys

- A new stable field, renamed field or changed type goes in a new migration
  file (`backend/<name>/migrations/`, CLAUDE.md → Migration chain). An
  intentional stable break needs the `allow-stable-break` label and, on
  mainnet, can't be deployed at all (mainnet never reinstalls).
- A removed method, new required argument, dropped result field or new
  result variant tag needs the `allow-candid-break` label and the clients
  shipped first.
- A new secret, variable or binding goes in [SECRETS.md](SECRETS.md) (and in
  this file if a production workflow reads it) in the same PR.
- A PR that needs a by-hand step at deploy time says so in its description,
  and adds it to this file.
