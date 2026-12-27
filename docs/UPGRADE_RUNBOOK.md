# Canister Upgrade Runbook

**14.4.3 — Stable memory schema migration safety**

This document describes how HomeGentic canisters are upgraded safely and the schema versioning convention for `ReportSnapshot`.

## How upgrades preserve state

Every canister is a persistent actor (a plain `actor` on moc 2) using Motoko's **enhanced orthogonal persistence (EOP)**. All `var`s are stable by default and survive upgrades as-is — there are no `preupgrade`/`postupgrade` hooks and no serialisation step. `transient` declarations reset on every upgrade (caches, install-time constants). The per-minute rate-limit maps are stable, not transient; turning one transient would drop a stable var, so they stay as they are.

**Initial values come from the migration chain.** Each canister's stable fields are declared without initializers in `main.mo`; their values come from `backend/<name>/migrations/`, a chain of timestamped files that runs in full on a fresh install and, on an upgrade, runs only the files the canister hasn't applied yet (the `migrating-motoko-actors` skill). The chains were adopted on 2026-12-16 and start from an empty canister. A default set in the first migration (`maxUpdatesPerMin = 30`, `platformFeeCents`, the vetKD key names, …) is applied once: change it on a deployed canister with its admin setter, or with a new migration file that sets the new value.

EOP checks compatibility when the new Wasm is installed: if the new stable types can't accept the old data (a new non-optional field on a record stored in a `Map`, a changed field type, a narrowed variant), the upgrade is **rejected** with `RTS error: Memory-incompatible program upgrade` and the canister keeps running the old version. The only way past that is a reinstall, which wipes the canister's data.

**Safeguards:**
- **`stable-compat-check` (CI).** `scripts/ci/check-stable-compat.sh` compiles every canister at the PR's base and head with `moc --stable-types` and fails the PR if `moc --stable-compatible` reports a break. An intentional break needs the `allow-stable-break` label.
- **`scripts/deploy.sh`.** On testnet, an upgrade that fails with the error above is retried as a reinstall only for canisters listed in `TESTNET_REINSTALL_OK` (empty by default; all 20 were listed once, for the 2026-12-16 deploy that moved testnet to the migration chains). On mainnet it never reinstalls.
- **Upgrade gate (deploy workflows).** Before deploying, the `upgrade-gate` job in `deploy-testnet.yml` and `deploy-mainnet.yml` runs `scripts/ci/upgrade-from-deployed.sh`. It builds the commit that is actually running (the newest `testnet-*` / `mainnet-*` tag, pushed after each deploy whose smoke test passed) and runs the PocketIC upgrade suites from it, including the one-time `postupgrade` data moves and the Candid check below. The PR checks only upgrade from the PR's base, so this is what catches a jump across several merges. If the gate fails, read its log before deploying. For a planned reinstall or interface break, dispatch the workflow with **allow_upgrade_break**. There is no tag before the first deploy through these workflows, and until then the gate skips.
- **Candid compatibility (CI).** `candid-compat.upgrade.test.ts` checks each canister's new interface against the old build with the Candid subtyping rules (`opt` checked strictly). It fails on a removed method, a new required argument, a result field removed, or a new variant tag in a result. Store builds of the mobile app and the separately deployed Workers keep the old declarations, so update them first, then label the PR `allow-candid-break`.

---

## Schema Versioning

`ReportSnapshot` carries a `schemaVersion: ?Nat` field (added in 14.4.3):

| Version | Meaning |
|---------|---------|
| `null`  | Pre-14.4.3 snapshots (rooms field may be null) |
| `?1`    | Pre-1.4.7 snapshots migrated from V0 stable arrays |
| `?2`    | Current (14.4.3+) — includes `rooms` and `schemaVersion` |

The canister-level `SNAPSHOT_SCHEMA_VERSION : Nat` constant (a `transient let`, so a new value takes effect on upgrade) is stamped onto every new snapshot. Increment it any time `ReportSnapshot` gains a new required field.

**Rule:** A change to a stored record type, even adding an optional `?T` field, is rejected by EOP unless a migration converts the data. Every canister has a migration chain (`backend/<name>/migrations`, CLAUDE.md → Migration chain): write the conversion as the next migration file (the `migrating-motoko-actors` skill), or keep new data in a new stable var, whose initial value also comes from a migration file.

---

## Upgrade Procedure

All commands use icp-cli; swap `-e ic` for `-e testnet` / `-e local` as needed.

### Step 1 — Verify current state

```bash
make status                                     # canister IDs and cycle balances
icp canister call report getMetrics --query -e ic       # record current report/link counts
```

### Step 2 — Confirm the change is stable-compatible

The PR's `stable-compat-check` job must be green (or the break deliberate and labelled). To check locally against `main`:

```bash
bash scripts/ci/check-stable-compat.sh origin/main
```

### Step 3 — Stop accepting traffic (optional for low-risk upgrades)

```bash
icp canister call report pause '(null)' -e ic
```

### Step 4 — Deploy the upgrade

```bash
bash scripts/deploy.sh ic      # everything, in dependency order (preferred)
```

For each canister that already exists, `deploy.sh` stops it, takes a snapshot (replacing the previous pre-deploy snapshot, so there is one per canister), installs the new Wasm and starts it again. If the snapshot can't be taken, that canister is not upgraded and the deploy fails at the end. The snapshot IDs are printed under "Pre-upgrade snapshots".

On mainnet, while Bid to List auctions are live (`listing.liveAuctionCount() > 0`), the listing canister is handled differently, because a snapshot holds every sealed bid and a controller can download it. If listing's code is unchanged, `deploy.sh` leaves it alone: no stop, no snapshot. If its code changes, the deploy stops unless the operator allows it (`allow_live_auction_upgrade`, `ALLOW_LIVE_AUCTION_UPGRADE=1`), and the log records it. `make deploy-one CANISTER=listing NETWORK=ic` goes through the same check (`scripts/deploy-one.sh`).

To upgrade one canister by hand, do the same steps:

```bash
icp canister stop report -e ic
icp canister snapshot create report -e ic          # note the snapshot ID
icp deploy report -e ic
icp canister start report -e ic
```

The runtime swaps the Wasm and keeps the existing stable memory. If the types are incompatible the install is refused and the old version keeps running — nothing is lost, but the change has to be made compatible (or the canister reinstalled deliberately).

### Step 5 — Verify post-upgrade

```bash
icp canister call report getMetrics --query -e ic
# Confirm report/link counts match pre-upgrade values
icp canister call report getReport '("<a known token>")' -e ic
# Confirm an existing report still returns correctly
```

### Step 6 — Unpause (if paused in Step 3)

```bash
icp canister call report unpause -e ic
```

---

## Rollback Procedure

Every successful mainnet deploy is tagged `mainnet-YYYYMMDD-HHMMSS` on the commit it ran (`git tag -l 'mainnet-*'`), so the last good version is always known.

### Option A — restore the pre-upgrade snapshot (code and data)

Use this when an upgrade broke a canister or corrupted its data. It puts back the Wasm **and** the state exactly as they were before the deploy, so anything written since the upgrade is lost.

```bash
icp canister snapshot list report -e ic            # the pre-deploy snapshot
icp canister stop report -e ic
icp canister snapshot restore report <snapshot-id> -e ic
icp canister start report -e ic
```

### Option B — redeploy the previous code (keeps current data)

```bash
git checkout <last mainnet-* tag>
bash scripts/deploy.sh ic     # or: icp deploy report -e ic for one canister
```

1. Rolling back is itself an upgrade, so EOP applies: it succeeds only if the **old** types can accept the data as the new version left it.
2. If the new version only added new stable vars, rollback is usually safe (the old code drops them). Run `check-stable-compat.sh` with the old commit as HEAD to confirm before deploying.
3. If the new version wrote data the old types can't represent, the rollback is refused. Use Option A, or fix forward.

**Never remove or rename a stable variable** unless you intend to drop its data.

### A deploy that failed part-way

`deploy.sh` keeps going after a canister fails to install, then exits non-zero, so the other canisters are on the new version and the failed one is on the old one. Read the failed canister's log in the deploy output, fix it, and run `deploy.sh` again (it is safe to re-run; already-upgraded canisters just upgrade to the same code). If the mix of versions breaks the app in the meantime, restore the canisters that did upgrade with Option A.

### The voice Worker

```bash
cd agents/voice
npx wrangler deployments list      # recent versions
npx wrangler rollback              # back to the previous version
```

Add `--env testnet` for the testnet Worker. Worker secrets are not rolled back.

---

## Moving existing photos off-chain

Photos uploaded before off-chain storage existed keep their bytes in the photo canister. The voice Worker's hourly cron copies them to R2 while an admin has turned the migration on. For each photo it writes the bytes, reads them back and checks their SHA-256 before it asks the canister to empty its copy (`confirmOffChain`), so a photo is never emptied unless R2 really holds it. Records, sizes and quota use don't change, and the apps already load photos with empty on-chain bytes from the Worker.

Before you start, the Worker's `PHOTOS` bucket must be bound and `/photos-config` must answer `{"offChain":true}`.

The cron runs under its own key, not the Worker's request-path one (security review 2026-11-11, X-1). Generate it once, store it as a Worker secret and grant it:

```bash
openssl genpkey -algorithm ed25519 -out photo-cron.pem
npx wrangler secret put PHOTO_CRON_IDENTITY_PEM < photo-cron.pem      # add --env testnet for testnet
icp identity import photo-cron --from-pem photo-cron.pem
icp canister call photo addCronRelay "(principal \"$(icp identity principal --identity photo-cron)\")" -e ic
```

Set the same principal as the `PHOTO_CRON_PRINCIPAL` variable in the GitHub environment so `deploy.sh` keeps the grant. The canister also caps, per UTC day, how many photos `confirmOffChain` may empty (20,000) and `dropUnuploadedPhotos` may drop (1,000). Over the cap the cron logs `run incomplete` and carries on the next day. Change the caps with `setCronDailyLimits(confirms, drops)`. `confirmOffChain` also checks each hash against the SHA-256 of the bytes it holds, so the cron can't attach a hash of its choosing.

```bash
# The way back (Option A above). A canister holds one snapshot here, so this
# replaces the pre-deploy one; don't deploy photo again until the move is checked.
icp canister stop photo -e ic
icp canister snapshot create photo --replace "$(icp canister snapshot list photo -q -e ic | head -1)" -e ic
icp canister start photo -e ic
icp canister call photo setOffChainMigrationEnabled '(true)' -e ic
icp canister call photo getOffChainMigrationStatus --query -e ic       # onChainPhotos falls each hour
```

Each run moves about 60 MB. The Worker logs `photo-migration` with `moved`, `failed` and `rehashed` counts. `rehashed` counts photos whose recorded hash didn't match their bytes. Those were uploaded on-chain, where the hash was never checked, and they now carry their real hash. A `failed` photo stays on-chain and is tried again on the next run. When `onChainPhotos` reaches 0, turn the migration off:

```bash
icp canister call photo setOffChainMigrationEnabled '(false)' -e ic
icp canister call photo setOnChainUploadsEnabled '(false)' -e ic   # retire the on-chain path
```

Current apps already upload off-chain whenever the Worker stores photos, and a failed upload asks the user to try again instead of falling back on-chain. Turning on-chain uploads off stops older app versions too, and `scripts/deploy.sh` turns them off again on every deploy while the `PHOTOS` bucket is bound (CD-23). Turn it back on only if R2 is down for a long time, and unbind the bucket in `wrangler.toml` if that lasts past the next deploy.

**Orphans.** The same cron sweeps leftovers every hour. Bytes in `photos/` whose photo record is gone move to `orphans/<id>` and are deleted 30 days later. To put one back, copy `orphans/<id>` to `photos/<id>` (`npx wrangler r2 object get` / `put`). Off-chain records whose bytes never arrived are deleted after 7 days (`photo.dropUnuploadedPhotos`). If most of a page looks orphaned, the sweep leaves it alone and logs `photo-sweep … stopped`; that usually means the Worker points at the wrong canister or bucket.

Keep the snapshot until a sample of moved photos loads in the app. Add `-e testnet` (and `--env testnet` for wrangler) to do the same on testnet first.

---

## Incidents

See `docs/INCIDENT_RUNBOOK.md`: severity, containment, telling users,
restoring from the off-chain backups, key rotation and data-breach notices.

---

## Adding a New Field to ReportSnapshot

1. Either add it to `ReportSnapshot` and convert the stored snapshots in a new migration file in `backend/report/migrations/`, or add a new stable `Map` from snapshot ID to the new value (declared without an initializer; the migration file supplies `Map.empty()`), so snapshots made before the change simply have no entry.
2. Write the entry in `generateReport`.
3. Read it back wherever the snapshot is returned (`getReport`, `applyDisclosure`), and include it in the API type the frontend sees if it needs it.
4. Increment `SNAPSHOT_SCHEMA_VERSION` in the constants section.
5. Make sure `stable-compat-check` is green on the PR.
6. Update this document with the new version row in the Schema Versioning table above.
