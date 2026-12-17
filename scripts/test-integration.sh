#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# test-integration.sh — run frontend integration tests against the local replica
#
# Usage:
#   npm run test:integration           # uses canister IDs from .env
#   npm run test:integration -- bills  # filter to specific test file
#
# Prerequisites:
#   dfx start --background   (replica must be running)
#   make deploy              (all canisters must be deployed)
#
# What it does:
#   1. Checks the local replica is reachable
#   2. Reads canister IDs written by dfx to canister_ids.json / .env
#   3. Exports them as CANISTER_ID_* env vars
#   4. Runs vitest with the integration config
# ─────────────────────────────────────────────────────────────────────────────

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
FRONTEND_DIR="$ROOT_DIR/frontend"

# ── 1. Replica health check ───────────────────────────────────────────────────

_INT_COUNTS=$(node -e "
const fs = require('fs'), path = require('path');
const dir = '$FRONTEND_DIR/src/__tests__/integration';
const files = fs.readdirSync(dir).filter(f => f.endsWith('.test.ts'));
let total = 0;
for (const f of files) {
  const txt = fs.readFileSync(path.join(dir, f), 'utf8');
  total += (txt.match(/^\s*(it|test)\(/mg) || []).length;
}
process.stdout.write(files.length + ' files · ' + total + ' tests');
" 2>/dev/null || echo "? files")

echo "============================================"
echo "  HomeGentic — Frontend Integration Tests"
echo "  ${_INT_COUNTS}"
echo "============================================"
echo ""
echo "▶ Checking local replica…"
if ! curl -sf http://localhost:4943/api/v2/status >/dev/null 2>&1; then
  echo ""
  echo "  ✗ Local replica is not running."
  echo "    Start it with:  dfx start --background"
  echo "    Then deploy:    make deploy"
  echo ""
  exit 1
fi
echo "  ✓ Replica is up"

# ── 2. Read canister IDs from dfx ────────────────────────────────────────────

CANISTER_IDS_FILE="$ROOT_DIR/.dfx/local/canister_ids.json"

if [ ! -f "$CANISTER_IDS_FILE" ]; then
  echo ""
  echo "  ✗ No canister IDs found at $CANISTER_IDS_FILE"
  echo "    Deploy first with: make deploy"
  echo ""
  exit 1
fi

echo "▶ Reading canister IDs from $CANISTER_IDS_FILE…"

# Export CANISTER_ID_<NAME> for each deployed canister
# Also set the service-level names the frontend services expect (e.g. BILLS_CANISTER_ID)
while IFS='=' read -r key value; do
  export "$key=$value"
done < <(
  node -e "
    const ids = require('$CANISTER_IDS_FILE');
    for (const [name, nets] of Object.entries(ids)) {
      const id = nets.local || nets.ic || '';
      if (id) {
        const upper = name.toUpperCase().replace(/-/g,'_');
        console.log('CANISTER_ID_' + upper + '=' + id);
        // Also set the flat name that service files read (e.g. BILLS_CANISTER_ID)
        console.log(upper + '_CANISTER_ID=' + id);
      }
    }
  " 2>/dev/null || true
)

# Print which canisters are available
echo "  Deployed canisters:"
env | grep "CANISTER_ID_" | sort | while IFS='=' read -r k v; do
  echo "    $k = $v"
done

# ── 3. Grant test identities subscriptions ───────────────────────────────────
# Fixed Ed25519 principals derived from seeded keys (computed offline):
#   HOMEOWNER     seed[0]=42  qxmov-...  ContractorPro — unlimited properties (the
#                 suites register more than Pro's 20), same as ci.yml grants
#   WORKFLOW_USER seed[0]=55  zcku7-...  Pro     — Flows 1 & 2 (isolated from homeowner)
#   TIER_USER     seed[0]=77  lodek-...  Free    — exercises 1-property limit
#   QUOTA_USER    seed[0]=88  fz27l-...  Free    — exercises 3-open-quote limit
# CONTRACTOR seed[0]=99 stays at ContractorFree (no grant needed).
#
# WORKFLOW_USER is separate from HOMEOWNER so cross-canister flows don't accumulate
# properties on the shared seed=42 identity (Pro cap = 20 properties).

echo ""
echo "▶ Granting test identity subscriptions…"
if command -v dfx >/dev/null 2>&1 && [ -n "${CANISTER_ID_PAYMENT:-}" ]; then
  dfx canister call payment grantSubscription \
    "(principal \"qxmov-duod5-ahrw6-wydp4-lppe4-ljtvj-7zvu3-qke5i-umwsv-vcb7g-mqe\", variant { ContractorPro })" \
    2>/dev/null \
    && echo "  ✓ ContractorPro → HOMEOWNER (seed=42)" \
    || echo "  ⚠  Could not grant ContractorPro to HOMEOWNER"

  dfx canister call payment grantSubscription \
    "(principal \"zcku7-cgbhv-44pdq-d2as6-7hidi-qiuwm-nk4tt-uoqqw-lguim-hwozi-tqe\", variant { Pro })" \
    2>/dev/null \
    && echo "  ✓ Pro     → WORKFLOW_USER (seed=55)" \
    || echo "  ⚠  Could not grant Pro to WORKFLOW_USER"

  dfx canister call payment grantSubscription \
    "(principal \"lodek-xkcn2-ylhrl-ianfq-xzlz4-kexxd-2hc33-rutxg-tvyxb-hpypf-zqe\", variant { Free })" \
    2>/dev/null \
    && echo "  ✓ Free      → TIER_USER     (seed=77)" \
    || echo "  ⚠  Could not grant Free to TIER_USER"

  dfx canister call payment grantSubscription \
    "(principal \"fz27l-323vu-kqihx-wpazo-5xly5-vkrbv-zz4ee-2eppx-n56of-6qtd6-mqe\", variant { Free })" \
    2>/dev/null \
    && echo "  ✓ Free      → QUOTA_USER    (seed=88)" \
    || echo "  ⚠  Could not grant Free to QUOTA_USER"

  # Workflow test identities (seeds 201-204) used by workflows.integration.test.ts.
  # Compute principals using the same SDK as the tests (@icp-sdk/core/identity),
  # run from the frontend directory so Node.js resolves frontend/node_modules.
  echo ""
  echo "▶ Computing workflow identity principals…"
  _WF_PRINCIPALS=$(cd "$FRONTEND_DIR" && node --input-type=module 2>/dev/null <<'__JSEOF__'
import { Ed25519KeyIdentity } from '@icp-sdk/core/identity';
for (const s of [160, 201, 202, 203, 204, 211, 212, 213]) {
  const b = new Uint8Array(32);
  b[0] = s;
  process.stdout.write('SEED_' + s + '=' + Ed25519KeyIdentity.generate(b).getPrincipal().toText() + '\n');
}
__JSEOF__
  )

  if [ -z "$_WF_PRINCIPALS" ]; then
    echo "  ⚠  Could not compute workflow principals — skipping seeds 201-204 grants"
  else
    eval "$_WF_PRINCIPALS"
    echo "  seed=160 → ${SEED_160:-<empty>}"
    echo "  seed=201 → ${SEED_201:-<empty>}"
    echo "  seed=202 → ${SEED_202:-<empty>}"
    echo "  seed=203 → ${SEED_203:-<empty>}"
    echo "  seed=204 → ${SEED_204:-<empty>}"

    # TEST_ADMIN (seed=160, helpers.ts ADMIN_SEED): admin on property,
    # contractor, monitoring and sensor, for the admin steps the suites need
    # (verifying a property before a report or a contractor profile before it
    # signs, the tracked-canister registry, recording sensor readings).
    if [ -n "${SEED_160:-}" ]; then
      dfx canister call property   addAdmin "(principal \"$SEED_160\", \"\")" >/dev/null 2>&1 \
        && dfx canister call contractor addAdmin "(principal \"$SEED_160\", \"\")" >/dev/null 2>&1 \
        && dfx canister call monitoring addAdmin "(principal \"$SEED_160\", \"\")" >/dev/null 2>&1 \
        && dfx canister call sensor     addAdmin "(principal \"$SEED_160\", \"\")" >/dev/null 2>&1 \
        && echo "  ✓ property, contractor, monitoring + sensor admin → TEST_ADMIN (seed=160)" \
        || echo "  ⚠  Could not make TEST_ADMIN an admin"
    fi

    [ -n "${SEED_201:-}" ] && \
      dfx canister call payment grantSubscription "(principal \"$SEED_201\", variant { Pro })" 2>/dev/null \
        && echo "  ✓ Pro          → WF_ONBOARD    (seed=201)" \
        || echo "  ⚠  Could not grant Pro to WF_ONBOARD"

    [ -n "${SEED_202:-}" ] && \
      dfx canister call payment grantSubscription "(principal \"$SEED_202\", variant { Free })" 2>/dev/null \
        && echo "  ✓ Free           → WF_HO         (seed=202)" \
        || echo "  ⚠  Could not grant Free to WF_HO"

    [ -n "${SEED_203:-}" ] && \
      dfx canister call payment grantSubscription "(principal \"$SEED_203\", variant { ContractorFree })" 2>/dev/null \
        && echo "  ✓ ContractorFree → WF_CONTRACTOR (seed=203)" \
        || echo "  ⚠  Could not grant ContractorFree to WF_CONTRACTOR"

    [ -n "${SEED_204:-}" ] && \
      dfx canister call payment grantSubscription "(principal \"$SEED_204\", variant { Free })" 2>/dev/null \
        && echo "  ✓ Free           → WF_QUOTA      (seed=204)" \
        || echo "  ⚠  Could not grant Free to WF_QUOTA"

    # Quote homeowners (seeds 211-213, quote.integration.test.ts): quote takes
    # 20 new requests a day from one homeowner (cycle-drain CD-16), so the
    # quote suite spreads its ~35 requests over three of them.
    for _s in 211 212 213; do
      _p_var="SEED_$_s"; _p="${!_p_var:-}"
      [ -n "$_p" ] && \
        dfx canister call payment grantSubscription "(principal \"$_p\", variant { ContractorPro })" 2>/dev/null \
          && echo "  ✓ ContractorPro  → QUOTE_HO      (seed=$_s)" \
          || echo "  ⚠  Could not grant ContractorPro to seed $_s"
    done
  fi
else
  echo "  ⚠  dfx not found or payment canister not deployed — skipping grants"
fi

# NOTE: Properties are immutable (no deleteProperty). If tests fail with
# "Pro plan limit of 20 properties reached", the local replica has accumulated
# too many properties across runs. Fix: make clean && make deploy, then re-run.

# ── 4. Run vitest with integration config ─────────────────────────────────────

echo ""
echo "▶ Running integration tests…"
echo ""

cd "$FRONTEND_DIR"

# Signal to the test suite that identities have been provisioned with the correct
# tiers. describe.skipIf(!integrationReady) guards in *.integration.test.ts check
# for this flag so that `npm run test:unit` never runs them even when canisters
# are deployed.
export INTEGRATION_READY=1

# Pass any extra args (e.g. test file filter) through to vitest
npx vitest run \
  --config vitest.integration.ts \
  --reporter=verbose \
  "$@"

echo ""
echo "✓ Integration tests complete"
