#!/usr/bin/env bash
set -euo pipefail

DEPLOY_SCRIPT_VERSION="1.13.0"
ENV=${1:-local}
source scripts/lib/module-hash.sh   # verify_module_hashes (run from the repo root)
source scripts/lib/live-auctions.sh # live_auction_guard

echo "============================================"
echo "  HomeGentic — Deployment ($ENV) v${DEPLOY_SCRIPT_VERSION}"
echo "============================================"

# ── Identity setup ────────────────────────────────────────────────────────────
if [ "$ENV" != "local" ] && [ -n "${DFX_IDENTITY_PEM:-}" ]; then
  # CI / non-local: load identity from secret
  echo "▶ Loading ICP identity from DFX_IDENTITY_PEM secret..."
  IDENTITY_FILE=$(mktemp /tmp/icp-identity-XXXXXX.pem)
  printf '%s' "$DFX_IDENTITY_PEM" > "$IDENTITY_FILE"
  icp identity import ci-deploy --from-pem "$IDENTITY_FILE" --storage plaintext 2>/dev/null || true
  icp identity default ci-deploy
  rm -f "$IDENTITY_FILE"
  echo "  ✓ Identity loaded"
else
  # Local: icp-cli has no auto-created default identity like dfx does.
  # If the current identity is anonymous (2vxsx-fae), create a persistent
  # local identity so admin/wiring calls are not rejected by inspect_message.
  _PRINCIPAL=$(icp identity principal 2>/dev/null || echo "2vxsx-fae")
  if [ "$_PRINCIPAL" = "2vxsx-fae" ]; then
    echo "▶ Creating local deploy identity (homegentic-local)..."
    # --storage plaintext is required on headless Linux (no keyring daemon).
    # Fall back to openssl PEM import if `new` is not supported by this build.
    if ! icp identity new homegentic-local --storage plaintext 2>/dev/null && \
       ! icp identity new homegentic-local 2>/dev/null; then
      _ID_PEM=$(mktemp /tmp/hg-deploy-XXXXXX.pem)
      openssl genpkey -algorithm Ed25519 -out "$_ID_PEM" 2>/dev/null
      icp identity import homegentic-local --from-pem "$_ID_PEM" --storage plaintext \
        2>/dev/null || true
      rm -f "$_ID_PEM"
    fi
    if ! icp identity default homegentic-local 2>/dev/null; then
      echo "  ERROR: failed to create or activate identity 'homegentic-local'"
      echo "  Fix: icp identity new homegentic-local --storage plaintext"
      exit 1
    fi
    echo "  ✓ Identity: $(icp identity principal)"
  fi
fi

# ── Optional: start a stopped frontend canister before deploying ─────────────
# Recovery path for IC0508 ("canister is stopped and therefore does not have
# a CallContextManager") deploy failures — see the frontend canister
# pre-flight check further down, which is what actually catches this case.
# Set via the "Start frontend canister first" input on Deploy Testnet's
# manual workflow_dispatch, or by exporting the var for a local run.
if [ "${START_FRONTEND_CANISTER_FIRST:-false}" = "true" ] && [ "$ENV" != "local" ]; then
  echo "▶ Starting frontend canister before deploy (recovery mode)..."
  if icp canister start frontend -e "$ENV" >/dev/null 2>&1; then
    echo "  ✓ Frontend canister started"
  else
    echo "  (start call did not succeed — already running, or not yet created; continuing)"
  fi
fi

# ── Ensure mops toolchain (moc) is initialized ───────────────────────────────
# icp-cli's motoko recipe resolves the compiler via `mops toolchain bin moc`.
# mops toolchain use moc 2.3.1 is idempotent — safe to run every time.
echo "▶ Initializing mops toolchain..."
mops toolchain use moc 2.3.1 2>/dev/null || true
echo "  ✓ mops toolchain initialized"

# Pre-warm moc binary BEFORE parallel builds.
# mops toolchain bin moc downloads + extracts the tarball on first call.
# Without this, 17 parallel icp build processes race to download the same
# file simultaneously, causing ENOENT failures and old-moc fallbacks.
echo "▶ Pre-warming moc compiler..."
MOC_BIN=$(mops toolchain bin moc 2>/dev/null) || MOC_BIN=""
if [ -z "$MOC_BIN" ]; then
  echo "  First call failed — clearing tmp cache and retrying..."
  rm -rf .mops/_tmp
  mops toolchain use moc 2.3.1 2>/dev/null || true
  MOC_BIN=$(mops toolchain bin moc) || { echo "  ERROR: cannot resolve moc binary"; exit 1; }
fi
echo "  ✓ moc ready: $MOC_BIN"

# Ensure ic-wasm is available — the @dfinity/motoko recipe writes metadata with it.
echo "▶ Checking ic-wasm..."
if ! command -v ic-wasm >/dev/null 2>&1; then
  # dfx bundles ic-wasm; check common install paths before downloading
  for _dfx_bin in "$HOME/.local/share/dfx/bin" "$HOME/.dfinity/bin"; do
    if [ -x "$_dfx_bin/ic-wasm" ]; then
      export PATH="$_dfx_bin:$PATH"
      break
    fi
  done
fi
if ! command -v ic-wasm >/dev/null 2>&1; then
  echo "  ic-wasm not found — downloading 1.0.0..."
  _IC_WASM_TMP=$(mktemp -d)
  curl -sSfL \
    "https://github.com/dfinity/ic-wasm/releases/download/1.0.0/ic-wasm-x86_64-unknown-linux-musl.tar.xz" \
    -o "$_IC_WASM_TMP/ic-wasm.tar.xz"
  tar -xJf "$_IC_WASM_TMP/ic-wasm.tar.xz" -C "$_IC_WASM_TMP"
  mkdir -p "$HOME/.local/bin"
  _IC_WASM_FILE=$(find "$_IC_WASM_TMP" -name "ic-wasm" -type f | head -1)
  cp "$_IC_WASM_FILE" "$HOME/.local/bin/ic-wasm"
  chmod +x "$HOME/.local/bin/ic-wasm"
  rm -rf "$_IC_WASM_TMP"
  export PATH="$HOME/.local/bin:$PATH"
fi
echo "  ✓ ic-wasm: $(ic-wasm --version 2>/dev/null | head -1)"

if [ "$ENV" = "local" ]; then
  echo "▶ Starting local ICP network..."
  if icp network ping local >/dev/null 2>&1; then
    echo "  ✓ Local network is already running"
  else
    # icp network start -d starts PocketIC in detached (background) mode.
    # The managed local network automatically provides system canisters
    # including Internet Identity — no separate deps pull needed.
    icp network stop 2>/dev/null || true
    icp network start -d
    echo "  ✓ Local network started"
  fi

fi

# ── Pre-flight checks (non-local networks only) ──────────────────────────────────
if [ "$ENV" != "local" ]; then
  echo ""
  echo "============================================"
  echo "  Pre-flight Checks ($ENV)"
  echo "============================================"
  PREFLIGHT_FAILED=0

  # PROD.1 — ANTHROPIC_API_KEY must be set
  if [ -z "${ANTHROPIC_API_KEY:-}" ]; then
    echo "  ✗ ANTHROPIC_API_KEY is not set — Claude API calls will fail"
    PREFLIGHT_FAILED=1
  else
    echo "  ✓ ANTHROPIC_API_KEY is set"
  fi

  # PROD.2 — VOICE_AGENT_API_KEY must be set
  if [ -z "${VOICE_AGENT_API_KEY:-}" ]; then
    echo "  ✗ VOICE_AGENT_API_KEY is not set — voice agent endpoints will be unprotected"
    PREFLIGHT_FAILED=1
  else
    echo "  ✓ VOICE_AGENT_API_KEY is set"
  fi

  # BACKUP_CONTROLLER — required on all non-local deploys.
  # A second principal (your personal identity) is added as co-controller on
  # every canister so you can recover them if CI's PEM is ever lost.
  # Get yours with: icp identity principal  (or: dfx identity get-principal)
  if [ -z "${BACKUP_CONTROLLER_PRINCIPAL:-}" ]; then
    echo "  ✗ BACKUP_CONTROLLER_PRINCIPAL is not set"
    echo "    Without it, losing the CI identity PEM orphans all canisters permanently."
    echo "    Set it to your personal principal: icp identity principal"
    PREFLIGHT_FAILED=1
  else
    echo "  ✓ BACKUP_CONTROLLER_PRINCIPAL: $BACKUP_CONTROLLER_PRINCIPAL"
  fi

  if [ -z "${VITE_VOICE_AGENT_API_KEY:-}" ]; then
    echo "  ✗ VITE_VOICE_AGENT_API_KEY is not set — frontend will send no auth header to voice agent"
    PREFLIGHT_FAILED=1
  else
    echo "  ✓ VITE_VOICE_AGENT_API_KEY is set"
  fi

  # PROD.4 — STRIPE_SECRET_KEY must be set
  if [ -z "${STRIPE_SECRET_KEY:-}" ]; then
    echo "  ✗ STRIPE_SECRET_KEY is not set — payment processing will fail"
    PREFLIGHT_FAILED=1
  else
    echo "  ✓ STRIPE_SECRET_KEY is set"
  fi

  # PROD.5 — VITE_STRIPE_PUBLISHABLE_KEY must be set
  if [ -z "${VITE_STRIPE_PUBLISHABLE_KEY:-}" ]; then
    echo "  ✗ VITE_STRIPE_PUBLISHABLE_KEY is not set — Stripe.js will fail to initialize"
    PREFLIGHT_FAILED=1
  else
    echo "  ✓ VITE_STRIPE_PUBLISHABLE_KEY is set"
  fi

  # PROD.6 — Reject test Stripe key on mainnet
  if [ "$ENV" = "ic" ] && [[ "${STRIPE_SECRET_KEY:-}" == sk_test_* ]]; then
    echo "  ✗ Test Stripe key (sk_test_*) used on mainnet — use a live key for ic deploys"
    PREFLIGHT_FAILED=1
  fi

  # PROD.7 — Identity must not be anonymous
  CURRENT_PRINCIPAL=$(icp identity principal 2>/dev/null || echo "2vxsx-fae")
  if [ "$CURRENT_PRINCIPAL" = "2vxsx-fae" ]; then
    echo "  ✗ ICP identity is anonymous — switch with: icp identity default <name>"
    PREFLIGHT_FAILED=1
  else
    echo "  ✓ ICP identity principal: $CURRENT_PRINCIPAL"
  fi

  # PROD.8 — Network must be reachable
  # icp network ping operates on network names, not icp.yaml environment
  # names. testnet and ic are both environments that resolve to the same
  # built-in "ic" network (see icp.yaml's environments: block) — there is
  # no network literally named "testnet", so pinging $ENV directly always
  # fails for a testnet deploy even though the real network is reachable.
  case "$ENV" in
    testnet|ic) PING_NETWORK="ic" ;;
    *)          PING_NETWORK="$ENV" ;;
  esac
  echo -n "  Checking network reachability ($ENV -> $PING_NETWORK)... "
  if icp network ping "$PING_NETWORK" >/dev/null 2>&1; then
    echo "✓"
  else
    echo "✗"
    echo "  ✗ ICP network '$PING_NETWORK' is not reachable — check your connection or icp.yaml"
    PREFLIGHT_FAILED=1
  fi

  if [ "$PREFLIGHT_FAILED" -ne 0 ]; then
    echo ""
    echo "❌ Pre-flight failed. Set the missing secrets and retry."
    exit 1
  fi
  echo ""
fi

# ── DRY_RUN short-circuit ────────────────────────────────────────────────────
if [ "${DRY_RUN:-0}" = "1" ]; then
  echo ""
  echo "✅ DRY_RUN=1 — env and network validation passed. Exiting without deploying."
  exit 0
fi

# ── Canister deployment ───────────────────────────────────────────────────────────
# Two paths:
#   local  — icp deploy <canister> (all-in-one: create+build+install). icp canister
#             create requires a funded cycles balance even with --cycles 0; icp deploy
#             bypasses this by using a different PocketIC code path.
#   non-local — three-phase: create (sequential) → build (sequential) → install
#               (sequential). Sequential builds avoid concurrent writes to local.ids.json.

# Install order matters on upgrades: a canister is upgraded before the ones
# that call its new methods, so a caller on the new build never waits on a
# callee still on the old one. The pairs (and how they were found) are in
# scripts/ops/test/deploy-order.test.mjs: payment before property, property
# before everything that checks access with it, fee before job and quote,
# job and quote before contractor, sensor, job and market before report,
# listing before agent.
CANISTERS=(auth payment fee property job quote contractor photo market sensor report maintenance monitoring listing agent recurring bills ai_proxy audit referrals)
LOG_DIR=$(mktemp -d /tmp/icp-deploy-XXXXXX)
BG_LOG_DIR=$(mktemp -d /tmp/icp-deploy-bg-XXXXXX)
trap 'rm -rf "$LOG_DIR" "$BG_LOG_DIR"' EXIT
DEPLOY_PRINCIPAL=$(icp identity principal)

# ── Background canister calls ────────────────────────────────────────────────
# The wiring calls run in parallel. A bare `wait` returns 0 whatever they
# returned, so a failed call (say property.setPaymentCanisterId, which leaves
# every paying user on Free) used to pass silently. bg_call records each PID
# and wait_for_background fails the deploy if any of them failed.
BG_PIDS=()
BG_LOGS=()
bg_call() {
  local log="$BG_LOG_DIR/$1.$2.${#BG_PIDS[@]}.log"
  icp canister call "$@" >"$log" 2>&1 &
  BG_PIDS+=($!)
  BG_LOGS+=("$log")
}
wait_for_background() {
  local failed=() i call
  for i in "${!BG_PIDS[@]}"; do
    call=$(basename "${BG_LOGS[$i]}" .log); call="${call%.*}"
    if ! wait "${BG_PIDS[$i]}"; then
      failed+=("$call")
      echo "  ✗ $call failed:"
      sed 's/^/      /' "${BG_LOGS[$i]}"
    elif grep -q "variant { err" "${BG_LOGS[$i]}"; then
      echo "  ⚠️  $call returned: $(tr -s '[:space:]' ' ' < "${BG_LOGS[$i]}")"
    fi
  done
  BG_PIDS=()
  BG_LOGS=()
  if [ ${#failed[@]} -gt 0 ]; then
    echo "❌ $1: ${#failed[@]} call(s) failed: ${failed[*]}"
    exit 1
  fi
  echo "  ✓ $1 done"
}

# ── Seed icp-cli state from canister_ids.json ────────────────────────────────
# icp canister install resolves names via .icp/data/mappings/<env>.ids.json,
# which icp-cli treats as the source of truth. canister_ids.json (dfx format)
# is kept for the scripts that still read it. Merge the two: an ID already in
# the mappings file wins, a disagreement is printed, and IDs only in
# canister_ids.json are added, so installs work without re-creating slots.
if [ "$ENV" != "local" ] && [ -f "canister_ids.json" ] && command -v python3 >/dev/null 2>&1; then
  mkdir -p ".icp/data/mappings"
  ENV="$ENV" python3 - <<'PYEOF'
import json, os, sys
env = os.environ.get("ENV", "")
src = json.load(open("canister_ids.json"))
flat = {k: v[env] for k, v in src.items() if isinstance(v, dict) and v.get(env)}
dest = f".icp/data/mappings/{env}.ids.json"
mapped = json.load(open(dest)) if os.path.exists(dest) else {}
for name, cid in flat.items():
    if name in mapped and mapped[name] != cid:
        print(f"  ⚠️  {name}: {dest} has {mapped[name]}, canister_ids.json has {cid}; using {dest}")
merged = {**flat, **mapped}
json.dump(merged, open(dest, "w"), indent=2)
print(f"  ✓ {len(merged)} canister IDs in {dest}")
PYEOF
fi

# ── Determine which canisters need new slot creation ─────────────────────────
# Read the merged mappings file (seeded above) to skip creation for canisters
# already deployed. Upgrade deploys (all IDs known) cost 0 cycles.
CANISTERS_TO_CREATE=()
_MAPPINGS=".icp/data/mappings/$ENV.ids.json"
if [ "$ENV" != "local" ] && [ -f "$_MAPPINGS" ] && command -v python3 >/dev/null 2>&1; then
  # Check every backend canister plus frontend (deployed separately but also needs a slot)
  for _c in "${CANISTERS[@]}" frontend; do
    _id=$(python3 -c "import json,sys; d=json.load(open('$_MAPPINGS')); print(d.get('$_c',''))" 2>/dev/null || echo "")
    [ -z "$_id" ] && CANISTERS_TO_CREATE+=("$_c")
  done
else
  CANISTERS_TO_CREATE=("${CANISTERS[@]}" frontend)
fi

if [ ${#CANISTERS_TO_CREATE[@]} -eq 0 ]; then
  echo "▶ All canister IDs found in $_MAPPINGS — upgrade deploy, skipping slot creation"
else
  echo "▶ ${#CANISTERS_TO_CREATE[@]} new canister slot(s) needed: ${CANISTERS_TO_CREATE[*]}"
fi

# ── Fund the deploy identity's cycles (non-local fresh deploy only) ─────────
# Only needed when creating new canister slots. Upgrade deploys skip this.
# icp-cli skill, "Funding an identity for mainnet": each creation takes 2T plus
# the cycles-ledger fee (100M) from the identity's balance; add 10% margin.
# Order: already enough → nothing to do; else mint the gap from the identity's
# ICP; else the legacy dfx cycles wallet (DFX_WALLET_ID + DFX_IDENTITY_PEM);
# else stop and say how much is missing.
if [ "$ENV" != "local" ] && [ ${#CANISTERS_TO_CREATE[@]} -gt 0 ]; then
  _NEED=$(( ${#CANISTERS_TO_CREATE[@]} * 2100000000000 * 11 / 10 ))
  _HAVE=$(icp cycles balance -n ic -q 2>/dev/null | tr -dc '0-9' || true)
  _HAVE=${_HAVE:-0}
  echo "▶ Cycles for ${#CANISTERS_TO_CREATE[@]} new canister(s): need ${_NEED}, deploy identity has ${_HAVE}"
  if [ "$_HAVE" -lt "$_NEED" ]; then
    _GAP=$(( _NEED - _HAVE ))
    if icp cycles mint --cycles "$_GAP" -n ic >/dev/null 2>&1; then
      echo "  ✓ Minted ${_GAP} cycles from the deploy identity's ICP"
    elif [ -n "${DFX_WALLET_ID:-}" ] && [ -n "${DFX_IDENTITY_PEM:-}" ]; then
      # Legacy path (icp-cli skill pitfall 1: dfx is being retired here).
      # Remove once the deploy identity holds ICP or cycles of its own.
      echo "▶ No ICP to mint from; depositing ${_GAP} cycles from dfx wallet $DFX_WALLET_ID..."
      _DFX_PEM=$(mktemp /tmp/dfx-pem-XXXXXX.pem)
      printf '%s' "$DFX_IDENTITY_PEM" > "$_DFX_PEM"
      dfx identity import --storage-mode=plaintext ci-deploy "$_DFX_PEM" 2>/dev/null || true
      dfx identity use ci-deploy
      dfx identity set-wallet "$DFX_WALLET_ID" --network ic
      rm -f "$_DFX_PEM"
      if dfx canister call um5iw-rqaaa-aaaaq-qaaba-cai deposit \
        "(record { to = record { owner = principal \"$DEPLOY_PRINCIPAL\"; subaccount = null }; memo = null; created_at_time = null })" \
        --with-cycles "$_GAP" \
        --wallet "$DFX_WALLET_ID" \
        --network ic; then
        echo "  ✓ Cycles ledger funded"
      else
        echo "  ERROR: cycles ledger deposit from wallet $DFX_WALLET_ID failed (short ${_GAP} cycles)."
        exit 1
      fi
    else
      echo "  ERROR: the deploy identity $DEPLOY_PRINCIPAL is short ${_GAP} cycles and holds no ICP to mint from."
      echo "     Send it ICP and run: icp cycles mint --cycles ${_GAP} -n ic"
      echo "     or buy cycles with a card: icp cycles buy --cycles ${_GAP} -n ic"
      exit 1
    fi
  fi
fi

if [ "$ENV" = "local" ]; then
  # PocketIC starts with 0 cycles — mint enough for all 18 canisters (2T each)
  # plus generous headroom for storage and inter-canister calls.
  echo "▶ Minting local cycles..."
  if ! icp cycles mint --cycles 500000000000000 -e local; then
    echo "  ERROR: icp cycles mint failed — cycles balance is 0, deploy will fail."
    echo "  Try: icp identity default homegentic-local && icp cycles mint --cycles 500000000000000 -e local"
    exit 1
  fi
  CYCLES_BALANCE=$(icp cycles balance -e local 2>/dev/null | grep -oE '[0-9]+' | head -1 || echo "unknown")
  echo "  ✓ Cycles minted — current balance: ${CYCLES_BALANCE}"

  # ── Local: all-in-one icp deploy ────────────────────────────────────────────
  echo ""
  echo "▶ Deploying all canisters (local)..."
  _DEPLOY_TOTAL_START=$(date +%s)
  declare -A _DEPLOY_TIMES
  for canister in "${CANISTERS[@]}"; do
    echo -n "  $canister... "
    _T0=$(date +%s)
    if [ "$canister" = "auth" ]; then
      if icp deploy auth \
          --args "(principal \"$DEPLOY_PRINCIPAL\")" \
          --yes \
          -e "$ENV" \
          >"$LOG_DIR/auth.deploy.log" 2>&1; then
        _DEPLOY_TIMES[$canister]=$(( $(date +%s) - _T0 ))
        echo "✓ (${_DEPLOY_TIMES[$canister]}s)"
      else
        echo "FAILED"
        echo ""
        echo "── auth deploy log ──────────────────────────"
        cat "$LOG_DIR/auth.deploy.log"
        rm -rf "$LOG_DIR"
        exit 1
      fi
    else
      if icp deploy "$canister" --yes -e "$ENV" >"$LOG_DIR/$canister.deploy.log" 2>&1; then
        _DEPLOY_TIMES[$canister]=$(( $(date +%s) - _T0 ))
        echo "✓ (${_DEPLOY_TIMES[$canister]}s)"
      else
        echo "FAILED"
        echo ""
        echo "── $canister deploy log ──────────────────────────"
        cat "$LOG_DIR/$canister.deploy.log"
        rm -rf "$LOG_DIR"
        exit 1
      fi
    fi
  done
  _DEPLOY_TOTAL=$(( $(date +%s) - _DEPLOY_TOTAL_START ))
  echo ""
  echo "  Slowest: $(for c in "${!_DEPLOY_TIMES[@]}"; do echo "${_DEPLOY_TIMES[$c]} $c"; done | sort -rn | head -3 | awk '{print $2 "(" $1 "s)"}'| tr '\n' '  ')"
  echo "  Total deploy time: ${_DEPLOY_TOTAL}s"

else
  # ── Non-local: three-phase deploy (create → build → install) ────────────────
  # Phase 1: Create canister slots (skipped for already-deployed canisters)
  echo ""
  echo "▶ Phase 1/3 — Creating canister slots..."
  for canister in "${CANISTERS[@]}"; do
    echo -n "  $canister... "
    # Check canister_ids.json first — if the ID is recorded, no slot creation needed.
    _known_id=""
    if [ -f "canister_ids.json" ] && command -v python3 >/dev/null 2>&1; then
      _known_id=$(python3 -c "import json,sys; d=json.load(open('canister_ids.json')); print(d.get('$canister',{}).get('$ENV',''))" 2>/dev/null || echo "")
    fi
    if [ -n "$_known_id" ]; then
      echo "exists ($_known_id)"
      continue
    fi
    if icp canister create "$canister" -e "$ENV" >"$LOG_DIR/$canister.create.log" 2>&1; then
      _new_id=$(icp canister status "$canister" -e "$ENV" --id-only 2>/dev/null || echo "")
      if [ -n "$_new_id" ]; then
        ENV="$ENV" CANISTER="$canister" ID="$_new_id" python3 -c "
import json,os
f='canister_ids.json'
d=json.load(open(f)) if os.path.exists(f) and os.path.getsize(f)>2 else {}
d.setdefault(os.environ['CANISTER'],{})[os.environ['ENV']]=os.environ['ID']
json.dump(d,open(f,'w'),indent=2)
" 2>/dev/null || true
      fi
      echo "created"
    else
      EXISTING_ID=$(icp canister status "$canister" -e "$ENV" --id-only 2>/dev/null || echo "")
      if [ -n "$EXISTING_ID" ]; then
        ENV="$ENV" CANISTER="$canister" ID="$EXISTING_ID" python3 -c "
import json,os
f='canister_ids.json'
d=json.load(open(f)) if os.path.exists(f) and os.path.getsize(f)>2 else {}
d.setdefault(os.environ['CANISTER'],{})[os.environ['ENV']]=os.environ['ID']
json.dump(d,open(f,'w'),indent=2)
" 2>/dev/null || true
        echo "exists ($EXISTING_ID)"
      else
        echo "FAILED"
        echo ""
        # Check for cycles shortage and emit a human-readable diagnosis
        _CREATE_LOG=$(cat "$LOG_DIR/$canister.create.log")
        _REQUESTED=$(echo "$_CREATE_LOG" | grep -oE 'Requested: [0-9_]+' | grep -oE '[0-9_]+' | tr -d '_' || echo "")
        _AVAILABLE=$(echo "$_CREATE_LOG" | grep -oE 'available balance: [0-9_]+' | grep -oE '[0-9_]+' | tr -d '_' || echo "")
        if [ -n "$_REQUESTED" ] && [ -n "$_AVAILABLE" ]; then
          _SHORTAGE=$(( _REQUESTED - _AVAILABLE ))
          _CREATED=$(ENV="$ENV" python3 -c "
import json,os
f='canister_ids.json'
d=json.load(open(f)) if os.path.exists(f) else {}
print(sum(1 for v in d.values() if isinstance(v,dict) and v.get(os.environ['ENV'],'')))
" 2>/dev/null || echo 0)
          _REMAINING=$(( ${#CANISTERS[@]} - _CREATED ))
          _TOTAL_NEEDED=$(( _REMAINING * _REQUESTED ))
          echo "  ✗ Cycles shortage creating '$canister':"
          echo "    Needed per canister : $( echo "$_REQUESTED" | awk '{printf "%0.2fT\n", $1/1e12}' )"
          echo "    Available balance   : $( echo "$_AVAILABLE" | awk '{printf "%0.2fT\n", $1/1e12}' )"
          echo "    Shortfall           : $( echo "$_SHORTAGE"  | awk '{printf "%0.2fT\n", $1/1e12}' ) (this canister)"
          echo "    Remaining canisters : $_REMAINING (approx $( echo "$_TOTAL_NEEDED" | awk '{printf "%0.1fT", $1/1e12}' ) more needed)"
          echo ""
          echo "  Top up your cycles ledger at https://nns.ic0.app and re-run."
          echo "  Already-created canisters are recorded in canister_ids.json and will be skipped."
        else
          echo "── $canister create log ──────────────────────────"
          echo "$_CREATE_LOG"
        fi
        rm -rf "$LOG_DIR"
        exit 1
      fi
    fi
  done

  # Phase 2: Build all canisters sequentially
  echo ""
  echo "▶ Phase 2/3 — Compiling all canisters..."
  BUILD_FAILED=()
  for canister in "${CANISTERS[@]}"; do
    echo -n "  $canister... "
    if icp build "$canister" >"$LOG_DIR/$canister.build.log" 2>&1; then
      echo "✓"
    else
      echo "✗"
      BUILD_FAILED+=("$canister")
    fi
  done

  if [ ${#BUILD_FAILED[@]} -gt 0 ]; then
    echo ""
    echo "❌ Build failed for: ${BUILD_FAILED[*]}"
    for canister in "${BUILD_FAILED[@]}"; do
      echo ""
      echo "── $canister build log ──────────────────────────"
      cat "$LOG_DIR/$canister.build.log"
    done
    rm -rf "$LOG_DIR"
    exit 1
  fi

  # Bid to List bids stay sealed from whoever deploys: on mainnet, listing's
  # code doesn't change while auctions are live without the operator's say-so.
  echo ""
  echo "▶ Checking for live Bid to List auctions..."
  if ! live_auction_guard "$ENV"; then
    rm -rf "$LOG_DIR"
    exit 1
  fi

  # Phase 3: Install canisters sequentially
  echo ""
  echo "▶ Phase 3/3 — Installing canisters..."
  # Every canister that already existed is stopped, snapshotted, upgraded and
  # started again. The snapshot is the rollback for an upgrade that installs
  # cleanly but damages data (a logic bug in a postupgrade move, a bad admin
  # path): `icp canister stop X -e $ENV && icp canister snapshot restore X <id>
  # -e $ENV && icp canister start X -e $ENV` — see docs/UPGRADE_RUNBOOK.md.
  # One rolling pre-deploy snapshot per canister; it counts toward the
  # canister's storage cost. No canister is upgraded without one.
  INSTALL_FAILED=()
  SNAPSHOTS=()
  for canister in "${CANISTERS[@]}"; do
    echo -n "  $canister... "
    _existed=1
    for _c in "${CANISTERS_TO_CREATE[@]+"${CANISTERS_TO_CREATE[@]}"}"; do
      [ "$_c" = "$canister" ] && _existed=0
    done
    if [ "$canister" = "listing" ] && [ "$_existed" = 1 ] && listing_untouched_while_sealed "$ENV"; then
      continue
    fi
    if [ "$_existed" = 1 ]; then
      : >"$LOG_DIR/$canister.snapshot.log"
      _old_snap=$(icp canister snapshot list "$canister" -q -e "$ENV" 2>>"$LOG_DIR/$canister.snapshot.log" | head -1 || true)
      _snap=""
      if icp canister stop "$canister" -e "$ENV" >>"$LOG_DIR/$canister.snapshot.log" 2>&1; then
        _snap=$(icp canister snapshot create "$canister" -q ${_old_snap:+--replace "$_old_snap"} \
                  -e "$ENV" 2>>"$LOG_DIR/$canister.snapshot.log" | tail -1 || true)
      fi
      if [ -z "$_snap" ]; then
        icp canister start "$canister" -e "$ENV" >>"$LOG_DIR/$canister.snapshot.log" 2>&1 || true
        echo "✗ (no pre-upgrade snapshot — not upgraded)"
        cat "$LOG_DIR/$canister.snapshot.log" >"$LOG_DIR/$canister.install.log"
        INSTALL_FAILED+=("$canister")
        continue
      fi
      SNAPSHOTS+=("$canister $_snap")
      echo -n "snapshot $_snap, "
    fi
    # auth takes the deployer principal as its init argument. It must go
    # through the same upgrade-then-guarded-reinstall path as every other
    # canister (a separate auth branch once skipped the reinstall guard), so
    # only the argument differs. A reinstall re-runs init, so it needs it too.
    INSTALL_ARGS=()
    if [ "$canister" = "auth" ]; then
      INSTALL_ARGS=(--args "(principal \"$DEPLOY_PRINCIPAL\")")
    fi
    # --yes accepts a reviewed, backward-incompatible Candid interface
    # change (e.g. an intentional signature change landed via PR + CI)
    # without an interactive prompt, which CI can never answer. Without
    # it, ANY breaking interface change blocks every future upgrade
    # deploy here, not just the first one after it merges.
    #
    # Always try an in-place upgrade first. If a canister's stable memory
    # has drifted too far for Motoko's enhanced orthogonal persistence to
    # reinterpret ("RTS error: Memory-incompatible program upgrade", which
    # --yes cannot bypass), the IC rolls the failed upgrade back and the
    # old version keeps running. Only then, only on testnet, and only for a
    # canister listed here, is it reinstalled — which deletes its data.
    # Because the reinstall needs the upgrade to have just failed, it can't
    # repeat once the canister is back in step, and mainnet never reinstalls:
    # there the deploy fails instead. The stable-compat CI check keeps new
    # breaks from merging.
    #
    # Empty by default. For a deliberate break (a PR merged with the
    # allow-stable-break label), add the canister names here — space-
    # separated, with a leading and trailing space — plus a comment saying
    # why and that its testnet data is disposable. Empty the list again once
    # testnet has deployed cleanly.
    #
    # scripts/ops/test/testnet-reinstall-list.test.mjs fails while the list
    # is non-empty, so a one-off reinstall needs that test changed too.
    TESTNET_REINSTALL_OK=""
    # icp-cli >= 1.10: --mode auto installs nothing when the canister already
    # runs this exact wasm (it exits 0 and says so), so an unchanged canister
    # isn't upgraded and post_upgrade doesn't re-run. That's safe here: sibling
    # IDs are wired by the setter calls below, not on upgrade. --args (auth)
    # still forces an upgrade, and still installs into an empty canister.
    if icp canister install "$canister" ${INSTALL_ARGS[@]+"${INSTALL_ARGS[@]}"} \
        --mode auto \
        --yes \
        -e "$ENV" \
        >"$LOG_DIR/$canister.install.log" 2>&1; then
      echo "✓"
    elif [ "$ENV" = "testnet" ] \
        && [[ "$TESTNET_REINSTALL_OK" == *" $canister "* ]] \
        && grep -q "Memory-incompatible program upgrade" "$LOG_DIR/$canister.install.log"; then
      echo -n "memory-incompatible — reinstalling (testnet data discarded)... "
      if icp canister install "$canister" ${INSTALL_ARGS[@]+"${INSTALL_ARGS[@]}"} \
          --mode reinstall \
          --yes \
          -e "$ENV" \
          >>"$LOG_DIR/$canister.install.log" 2>&1; then
        echo "✓"
      else
        echo "✗"
        INSTALL_FAILED+=("$canister")
      fi
    else
      echo "✗"
      INSTALL_FAILED+=("$canister")
    fi
    if [ "$_existed" = 1 ] && ! icp canister start "$canister" -e "$ENV" >>"$LOG_DIR/$canister.install.log" 2>&1; then
      echo "  ✗ $canister did not start again after the upgrade"
      INSTALL_FAILED+=("$canister")
    fi
  done

  if [ ${#SNAPSHOTS[@]} -gt 0 ]; then
    echo ""
    echo "  Pre-upgrade snapshots (canister id):"
    printf '    %s\n' "${SNAPSHOTS[@]}"
  fi

  if [ ${#INSTALL_FAILED[@]} -gt 0 ]; then
    echo ""
    echo "❌ Install failed for: ${INSTALL_FAILED[*]}"
    for canister in "${INSTALL_FAILED[@]}"; do
      echo ""
      echo "── $canister install log ──────────────────────────"
      cat "$LOG_DIR/$canister.install.log"
    done
    rm -rf "$LOG_DIR"
    exit 1
  fi

  # Prove each canister now runs exactly the wasm this checkout built: the
  # module hash the IC reports must equal the sha256 of the module icp build
  # wrote (.icp/cache/artifacts/.refs/<name> names it; scripts/lib/
  # module-hash.sh). F2, ICPSwap-style audit 2026-12-11; docs/VERIFY_BUILD.md.
  echo ""
  echo "▶ Checking each installed module is the one just built..."
  if ! verify_module_hashes "$ENV" "${CANISTERS[@]}"; then
    echo ""
    echo "❌ A canister is running a module other than the one this deploy built. Stop and investigate before re-running."
    rm -rf "$LOG_DIR"
    exit 1
  fi
fi

rm -rf "$LOG_DIR"

echo ""
echo "============================================"
echo "  Deployed Canister IDs"
echo "============================================"
for canister in "${CANISTERS[@]}"; do
  ID=$(icp canister status "$canister" -e "$ENV" --id-only 2>/dev/null || echo "not deployed")
  echo "  $canister: $ID"
done

echo ""
echo "============================================"
echo "  Validating Canister IDs"
echo "============================================"
CANISTER_ID_FAILED=0
for canister in "${CANISTERS[@]}"; do
  ID=$(icp canister status "$canister" -e "$ENV" --id-only 2>/dev/null || echo "")
  if [ -z "$ID" ]; then
    echo "  ✗ $canister: no canister ID — deploy may be incomplete"
    CANISTER_ID_FAILED=1
  else
    echo "  ✓ $canister: $ID"
  fi
done

if [ "$CANISTER_ID_FAILED" -ne 0 ]; then
  echo ""
  echo "❌ One or more canister IDs are missing. Re-run deploy or check logs above."
  exit 1
fi

# ── Write canister IDs to .env for the frontend build ────────────────────────
# icp-cli does not have dfx's output_env_file feature; write CANISTER_ID_* vars
# manually so Vite can substitute them during npm run build.
echo ""
echo "============================================"
echo "  Writing Canister IDs to .env"
echo "============================================"
for canister in "${CANISTERS[@]}"; do
  ID=$(icp canister status "$canister" -e "$ENV" --id-only 2>/dev/null || echo "")
  VAR_NAME="CANISTER_ID_$(echo "$canister" | tr '[:lower:]' '[:upper:]')"
  # Update or append the variable in .env
  if grep -q "^${VAR_NAME}=" .env 2>/dev/null; then
    sed -i "s|^${VAR_NAME}=.*|${VAR_NAME}=${ID}|" .env
  else
    echo "${VAR_NAME}=${ID}" >> .env
  fi
  echo "  ✓ ${VAR_NAME}=${ID}"
done
# Also write DFX_NETWORK for any code that still reads it
if grep -q "^DFX_NETWORK=" .env 2>/dev/null; then
  sed -i "s|^DFX_NETWORK=.*|DFX_NETWORK=${ENV}|" .env
else
  echo "DFX_NETWORK=${ENV}" >> .env
fi

# Internet Identity derivation origin: the frontend canister's own address.
# II gives each origin its own principals; pinning them to the canister address
# means homegentic.app (listed in public/.well-known/ii-alternative-origins)
# signs users into the same accounts, and a domain change never orphans them
# (internet-identity skill). The frontend needs it at build time, so create the
# frontend canister now if this is its first deploy.
if [ "$ENV" != "local" ]; then
  FRONTEND_ID_FOR_II=$(icp canister status frontend -e "$ENV" --id-only 2>/dev/null || echo "")
  if [ -z "$FRONTEND_ID_FOR_II" ]; then
    icp canister create frontend -e "$ENV" >/dev/null 2>&1 || true
    FRONTEND_ID_FOR_II=$(icp canister status frontend -e "$ENV" --id-only 2>/dev/null || echo "")
  fi
  if [ -z "$FRONTEND_ID_FOR_II" ]; then
    echo "❌ Could not resolve the frontend canister id for II_DERIVATION_ORIGIN"
    exit 1
  fi
  II_ORIGIN="https://${FRONTEND_ID_FOR_II}.icp0.io"
  if grep -q "^II_DERIVATION_ORIGIN=" .env 2>/dev/null; then
    sed -i "s|^II_DERIVATION_ORIGIN=.*|II_DERIVATION_ORIGIN=${II_ORIGIN}|" .env
  else
    echo "II_DERIVATION_ORIGIN=${II_ORIGIN}" >> .env
  fi
  echo "  ✓ II_DERIVATION_ORIGIN=${II_ORIGIN}"
fi

# Post-deploy cycles check + auto top-up — see scripts/lib/cycles-balance-check.sh.
# Split out so it can be tested directly (with a stubbed `icp`) instead of via
# static text-proximity checks against this file.
source "$(dirname "${BASH_SOURCE[0]}")/lib/cycles-balance-check.sh"
echo "============================================"
echo "  Bootstrapping Canister Admins"
echo "============================================"
DEPLOYER=$(icp identity principal)
echo "  Deployer principal: $DEPLOYER"

# All canisters with an admin list use a bootstrap-nonce pattern (H-20 fix):
# setBootstrapNonce must be called before addAdmin/initAdmins on first deploy,
# so a caller racing the deploy can't self-appoint as admin and lock out the
# real deployer. One nonce is shared across all of them for simplicity — it's
# single-use per canister and only useful in the narrow window before this
# script's own addAdmin/initAdmins call lands.
BOOTSTRAP_NONCE=$(openssl rand -hex 16)

# Every bootstrap step must end with the deployer as admin. A failure here
# means someone else may own the canister, so it stops the deploy instead of
# being swallowed (setBootstrapNonce is controller-only, so this should only
# fail on a broken canister or a wrong identity).
BOOTSTRAP_FAILED=()
verify_admin() {
  # addAdmin(deployer) succeeds only when the caller is already an admin.
  local canister="$1"; shift
  local out
  out=$(icp canister call "$canister" addAdmin "$@" -e "$ENV" 2>&1) || true
  if echo "$out" | grep -q "variant { ok }"; then
    echo "  ✓ $canister: deployer is admin"
  else
    echo "  ❌ $canister: deployer is NOT admin ($out)"
    BOOTSTRAP_FAILED+=("$canister")
  fi
}

# property/job/photo and the other nonce canisters take (principal, nonce) via addAdmin.
NONCE_ADMIN_CANISTERS=(property job photo contractor quote report maintenance market sensor listing recurring bills monitoring audit referrals ai_proxy)
for canister in "${NONCE_ADMIN_CANISTERS[@]}"; do
  echo "  $canister: setting bootstrap nonce..."
  icp canister call "$canister" setBootstrapNonce "(\"$BOOTSTRAP_NONCE\")" -e "$ENV" >/dev/null 2>&1 || true
  verify_admin "$canister" "(principal \"$DEPLOYER\", \"$BOOTSTRAP_NONCE\")"
done

# payment/agent/fee take (vec principal, nonce) via initAdmins; on an upgrade
# initAdmins returns NotAuthorized, so success is checked with addAdmin.
for canister in payment agent fee; do
  echo "  $canister: setting bootstrap nonce..."
  icp canister call "$canister" setBootstrapNonce "(\"$BOOTSTRAP_NONCE\")" -e "$ENV" >/dev/null 2>&1 || true
  icp canister call "$canister" initAdmins "(vec { principal \"$DEPLOYER\" }, \"$BOOTSTRAP_NONCE\")" -e "$ENV" >/dev/null 2>&1 || true
  verify_admin "$canister" "(principal \"$DEPLOYER\")"
done

if [ ${#BOOTSTRAP_FAILED[@]} -gt 0 ]; then
  echo "❌ Admin bootstrap failed for: ${BOOTSTRAP_FAILED[*]}. Investigate before using these canisters."
  exit 1
fi

if [ "$ENV" != "ic" ]; then
  echo "  payment: granting deployer Pro subscription for test compatibility..."
  icp canister call payment grantSubscription "(principal \"$DEPLOYER\", variant { Pro })" -e "$ENV" \
    2>/dev/null || echo "  ⚠️  grantSubscription failed"
fi

echo ""
echo "============================================"
echo "  Wiring Inter-Canister IDs"
echo "============================================"

JOB_ID=$(icp canister status job -e "$ENV" --id-only 2>/dev/null || echo "")
PAYMENT_ID=$(icp canister status payment -e "$ENV" --id-only 2>/dev/null || echo "")
CONTRACTOR_ID=$(icp canister status contractor -e "$ENV" --id-only 2>/dev/null || echo "")
PROPERTY_ID=$(icp canister status property -e "$ENV" --id-only 2>/dev/null || echo "")
PHOTO_ID=$(icp canister status photo -e "$ENV" --id-only 2>/dev/null || echo "")
QUOTE_ID=$(icp canister status quote -e "$ENV" --id-only 2>/dev/null || echo "")
SENSOR_ID=$(icp canister status sensor -e "$ENV" --id-only 2>/dev/null || echo "")
REPORT_ID=$(icp canister status report -e "$ENV" --id-only 2>/dev/null || echo "")
LISTING_ID=$(icp canister status listing -e "$ENV" --id-only 2>/dev/null || echo "")
AGENT_ID=$(icp canister status agent -e "$ENV" --id-only 2>/dev/null || echo "")
FEE_ID=$(icp canister status fee -e "$ENV" --id-only 2>/dev/null || echo "")
MARKET_ID=$(icp canister status market -e "$ENV" --id-only 2>/dev/null || echo "")
BILLS_ID=$(icp canister status bills -e "$ENV" --id-only 2>/dev/null || echo "")
AUTH_ID=$(icp canister status auth -e "$ENV" --id-only 2>/dev/null || echo "")
AUDIT_ID=$(icp canister status audit -e "$ENV" --id-only 2>/dev/null || echo "")
MONITORING_ID=$(icp canister status monitoring -e "$ENV" --id-only 2>/dev/null || echo "")

if [ -n "$JOB_ID" ]      && [ -n "$PAYMENT_ID" ];    then
  echo "  Wiring payment -> job..."
  bg_call job      setPaymentCanisterId    "(\"$PAYMENT_ID\")"          -e "$ENV"
fi
if [ -n "$PROPERTY_ID" ] && [ -n "$PAYMENT_ID" ];    then
  echo "  Wiring payment -> property..."
  bg_call property setPaymentCanisterId    "(principal \"$PAYMENT_ID\")" -e "$ENV"
fi
if [ -n "$PROPERTY_ID" ] && [ -n "$QUOTE_ID" ];      then
  # A sale tells quote, which stops the seller reading that home's requests (S-6).
  echo "  Wiring quote -> property..."
  bg_call property setQuoteCanisterId      "(principal \"$QUOTE_ID\")"   -e "$ENV"
fi
if [ -n "$PHOTO_ID" ]    && [ -n "$PAYMENT_ID" ];    then
  echo "  Wiring payment -> photo..."
  bg_call photo    setPaymentCanisterId    "(principal \"$PAYMENT_ID\")" -e "$ENV"
fi
if [ -n "$QUOTE_ID" ]    && [ -n "$PAYMENT_ID" ];    then
  echo "  Wiring payment -> quote..."
  bg_call quote    setPaymentCanisterId    "(principal \"$PAYMENT_ID\")" -e "$ENV"
fi
if [ -n "$CONTRACTOR_ID" ] && [ -n "$PAYMENT_ID" ];  then
  echo "  Wiring payment -> contractor..."
  bg_call contractor setPaymentCanisterId  "(principal \"$PAYMENT_ID\")" -e "$ENV"
fi

if [ -n "$BILLS_ID" ]    && [ -n "$PAYMENT_ID" ];    then
  echo "  Wiring payment -> bills..."
  bg_call bills    setPaymentCanisterId    "(\"$PAYMENT_ID\")"          -e "$ENV"
fi
if [ -n "$BILLS_ID" ]    && [ -n "$PROPERTY_ID" ];   then
  echo "  Wiring property -> bills..."
  bg_call bills    setPropertyCanisterId   "(\"$PROPERTY_ID\")"         -e "$ENV"
fi
# Retired canister (referral credits were removed): payment no longer calls it,
# but its own code-redemption guard still reads tiers from payment.
REFERRALS_ID=$(icp canister status referrals -e "$ENV" --id-only 2>/dev/null || echo "")
if [ -n "$REFERRALS_ID" ] && [ -n "$PAYMENT_ID" ]; then
  bg_call referrals setPaymentCanisterId  "(\"$PAYMENT_ID\")"   -e "$ENV"
fi
if [ -n "$JOB_ID" ]      && [ -n "$CONTRACTOR_ID" ]; then
  echo "  Wiring contractor -> job..."
  bg_call job      setContractorCanisterId "(\"$CONTRACTOR_ID\")"       -e "$ENV"
fi
if [ -n "$JOB_ID" ]      && [ -n "$PROPERTY_ID" ];   then
  echo "  Wiring property -> job..."
  bg_call job      setPropertyCanisterId   "(\"$PROPERTY_ID\")"         -e "$ENV"
fi
if [ -n "$PHOTO_ID" ]    && [ -n "$PROPERTY_ID" ];   then
  echo "  Wiring property -> photo..."
  bg_call photo    setPropertyCanisterId   "(principal \"$PROPERTY_ID\")" -e "$ENV"
fi
if [ -n "$PHOTO_ID" ]    && [ -n "$JOB_ID" ];        then
  echo "  Wiring job -> photo (#716 contractor lien waiver uploads)..."
  bg_call photo    setJobCanisterId        "(principal \"$JOB_ID\")"    -e "$ENV"
fi
if [ -n "$QUOTE_ID" ]    && [ -n "$PROPERTY_ID" ];   then
  echo "  Wiring property -> quote..."
  bg_call quote    setPropertyCanisterId   "(principal \"$PROPERTY_ID\")" -e "$ENV"
fi
if [ -n "$QUOTE_ID" ]    && [ -n "$CONTRACTOR_ID" ]; then
  echo "  Wiring contractor -> quote..."
  bg_call quote    setContractorCanisterId "(principal \"$CONTRACTOR_ID\")" -e "$ENV"
fi
MAINTENANCE_ID=$(icp canister status maintenance -e "$ENV" --id-only 2>/dev/null || echo "")
if [ -n "$MAINTENANCE_ID" ] && [ -n "$PROPERTY_ID" ]; then
  echo "  Wiring property -> maintenance..."
  bg_call maintenance setPropertyCanisterId "(principal \"$PROPERTY_ID\")" -e "$ENV"
fi
RECURRING_ID=$(icp canister status recurring -e "$ENV" --id-only 2>/dev/null || echo "")
if [ -n "$RECURRING_ID" ] && [ -n "$PROPERTY_ID" ]; then
  echo "  Wiring property -> recurring (owner/manager checks)..."
  bg_call recurring setPropertyCanisterId "(principal \"$PROPERTY_ID\")" -e "$ENV"
fi
# Grants for the off-chain services. Both calls are idempotent, so they run on
# every deploy; they run in the foreground so a failure is reported, but it
# doesn't stop the deploy.
#   NOTIFIER_PRINCIPAL      — the notification relay (its RELAY_IDENTITY_SEED;
#                             agents/notifications logs it on start). Allowlisted
#                             to read notification events (job, quote), email
#                             addresses and Home Pulse recipients (auth), and the
#                             Home Pulse property summaries and jobs (property, job).
#   VOICE_WORKER_PRINCIPAL  — the voice Worker's DFX_IDENTITY_PEM. Made a payment
#                             Stripe relay so it can activate subscriptions after checkout.
#                             Also a photo relay, for photoAccess checks on /photos/*,
#                             and the job inbox relay, which files forwarded invoices
#                             as drafts (job.relayAddEmailDraft).
grant() {  # grant <canister> <method> <principal> <description>
  local out
  echo "  $4 on $1..."
  if out=$(icp canister call "$1" "$2" "(principal \"$3\")" -e "$ENV" 2>&1) \
      && [[ "$(tr -s '[:space:]' ' ' <<<"$out")" == *"variant { ok"* ]]; then
    echo "    ✓ $1.$2"
  else
    echo "    ⚠️  $1.$2 failed: $out"
    echo "       Run it by hand as an admin of $1 once the cause is fixed."
  fi
}
if [ -n "${NOTIFIER_PRINCIPAL:-}" ]; then
  for c in auth property job quote listing contractor; do
    grant "$c" addNotifier "$NOTIFIER_PRINCIPAL" "Allowlisting notification relay"
  done
  grant monitoring addReporter "$NOTIFIER_PRINCIPAL" "Letting the notification relay report failed sends"
fi
if [ -n "${VOICE_WORKER_PRINCIPAL:-}" ]; then
  # A Stripe relay can only activate paid subscriptions and grant credits, not
  # administer payment. If an older deploy made the Worker an admin, remove
  # it by hand: icp canister call payment removeAdmin '(principal "<worker>")'.
  grant payment addStripeRelay "$VOICE_WORKER_PRINCIPAL" "Letting the voice Worker activate Stripe-paid subscriptions and credits"
  grant monitoring addReporter "$VOICE_WORKER_PRINCIPAL" "Letting the voice Worker report errors and cycle checks"
  grant agent addContactReader "$VOICE_WORKER_PRINCIPAL" "Letting the voice Worker read agent emails for Bid to List mail"
  grant photo addPhotoRelay "$VOICE_WORKER_PRINCIPAL" "Letting the voice Worker check who may read off-chain photos"
  grant job addInboxRelay "$VOICE_WORKER_PRINCIPAL" "Letting the voice Worker file forwarded invoices as drafts"
  grant contractor addLicenseRelay "$VOICE_WORKER_PRINCIPAL" "Letting the voice Worker record Florida DBPR licence lookups"
  grant fee addReferralRelay "$VOICE_WORKER_PRINCIPAL" "Letting the voice Worker save referral-fee cards, record charges and take Bid to List platform fees"
  grant quote addPaymentRelay "$VOICE_WORKER_PRINCIPAL" "Letting the voice Worker open in-app payments to contractors and record Stripe events"
  grant property addIdentityRelay "$VOICE_WORKER_PRINCIPAL" "Letting the voice Worker record Stripe Identity results"
  grant listing addShowingRelay "$VOICE_WORKER_PRINCIPAL" "Letting the voice Worker file buyers' FSBO showing requests"
fi
# BIDTOLIST_WORKER_PRINCIPAL — the identity of the voice Worker's
# BIDTOLIST_IDENTITY_SEED (the Bid to List email routes). A bid reader sees who
# bid and each bid's status, never the terms; it is not an admin. If an older
# setup made it a listing admin, remove that by hand:
# icp canister call listing removeAdmin '(principal "<it>")'.
if [ -n "${BIDTOLIST_WORKER_PRINCIPAL:-}" ]; then
  grant listing addBidStatusReader "$BIDTOLIST_WORKER_PRINCIPAL" "Letting the Bid to List email routes read bid statuses"
fi
# CD-23 (cycle-drain audit 2026-12-16): once the Worker has its R2 photo
# bucket, the apps upload off-chain, so turn on-chain uploads (bytes in the
# photo canister's heap) off on every deploy; a reinstall can't then leave
# them on. Until the bucket is bound the apps still need them. On the first
# release that binds the bucket, uploads fail for the few minutes between
# this step and the Worker deploy.
source "$(dirname "${BASH_SOURCE[0]}")/lib/photos-bucket.sh"
if photos_bucket_bound "$ENV"; then
  echo "  photo: R2 bucket bound, turning on-chain uploads off..."
  if out=$(icp canister call photo setOnChainUploadsEnabled '(false)' -e "$ENV" 2>&1) \
      && [[ "$(tr -s '[:space:]' ' ' <<<"$out")" == *"variant { ok"* ]]; then
    echo "    ✓ photo.setOnChainUploadsEnabled(false)"
  else
    echo "    ⚠️  photo.setOnChainUploadsEnabled(false) failed: $out"
  fi
elif [ "$ENV" != "local" ]; then
  echo "  ⚠️  No R2 photo bucket bound for $ENV in agents/voice/wrangler.toml: photos stay on-chain (500 MB a day cap)"
fi
if [ -n "${PHOTO_CRON_PRINCIPAL:-}" ]; then
  # X-1 (security review 2026-11-11): the photo migration and orphan sweep can
  # empty on-chain bytes and drop records, so they run under their own key
  # (the Worker's PHOTO_CRON_IDENTITY_PEM), never the request-path one.
  grant photo addCronRelay "$PHOTO_CRON_PRINCIPAL" "Letting the photo cron move photos off-chain and sweep orphans"
fi
if [ -n "${IOT_GATEWAY_PRINCIPAL:-}" ]; then
  # Once a gateway is registered, sensor refuses self-asserted registerDevice
  # for the vendor-OAuth platforms (Ecobee, Honeywell, LG ThinQ, GE SmartHQ).
  grant sensor addGateway "$IOT_GATEWAY_PRINCIPAL" "Letting the IoT gateway bind vendor-verified devices and record events"
else
  echo "  ⚠️  IOT_GATEWAY_PRINCIPAL not set: sensor accepts self-asserted device IDs for every platform"
fi
if [ -n "$CONTRACTOR_ID" ] && [ -n "$JOB_ID" ]; then
  echo "  Wiring job -> contractor..."
  bg_call contractor setJobCanisterId        "(\"$JOB_ID\")"               -e "$ENV"
fi
if [ -n "$CONTRACTOR_ID" ] && [ -n "$QUOTE_ID" ]; then
  echo "  Wiring quote -> contractor (who may see a contractor's email)..."
  bg_call contractor setQuoteCanisterId      "(\"$QUOTE_ID\")"             -e "$ENV"
fi
if [ -n "$SENSOR_ID" ]     && [ -n "$JOB_ID" ]; then
  echo "  Wiring job -> sensor..."
  bg_call sensor     setJobCanisterId        "(\"$JOB_ID\")"               -e "$ENV"
fi
if [ -n "$SENSOR_ID" ]     && [ -n "$PROPERTY_ID" ]; then
  echo "  Wiring property -> sensor (H-15: ownership check on registerDevice)..."
  bg_call sensor     setPropertyCanisterId   "(\"$PROPERTY_ID\")"          -e "$ENV"
fi
if [ -n "$REPORT_ID" ]     && [ -n "$PROPERTY_ID" ]; then
  echo "  Wiring property -> report..."
  bg_call report     setPropertyCanisterId   "(\"$PROPERTY_ID\")"          -e "$ENV"
fi
if [ -n "$REPORT_ID" ]     && [ -n "$SENSOR_ID" ]; then
  echo "  Wiring sensor -> report..."
  bg_call report     setSensorCanisterId     "(\"$SENSOR_ID\")"            -e "$ENV"
  # report reads devices and events for the insurance risk profile.
  grant sensor addTrustedReader "$REPORT_ID" "Letting report read a home's sensors for its risk profile"
fi
if [ -n "$REPORT_ID" ]     && [ -n "$JOB_ID" ]; then
  echo "  Wiring job -> report..."
  bg_call report     setRiskJobCanisterId    "(\"$JOB_ID\")"              -e "$ENV"
fi
if [ -n "$LISTING_ID" ]    && [ -n "$PROPERTY_ID" ]; then
  echo "  Wiring property -> listing (trust signals)..."
  bg_call listing    setPropertyCanisterId   "(\"$PROPERTY_ID\")"         -e "$ENV"
fi
if [ -n "$LISTING_ID" ]    && [ -n "$JOB_ID" ]; then
  echo "  Wiring job -> listing (trust signals)..."
  bg_call listing    setJobCanisterId        "(\"$JOB_ID\")"              -e "$ENV"
fi
if [ -n "$LISTING_ID" ]    && [ -n "$REPORT_ID" ]; then
  echo "  Wiring report -> listing (trust signals)..."
  bg_call listing    setReportCanisterId     "(\"$REPORT_ID\")"           -e "$ENV"
fi
if [ -n "$LISTING_ID" ]    && [ -n "$MARKET_ID" ]; then
  echo "  Wiring market -> listing (on-chain score)..."
  bg_call listing    setMarketCanisterId     "(\"$MARKET_ID\")"           -e "$ENV"
fi
if [ -n "$LISTING_ID" ]    && [ -n "$AGENT_ID" ]; then
  echo "  Wiring agent -> listing (bid-to-list licence check)..."
  bg_call listing    setAgentCanisterId      "(\"$AGENT_ID\")"            -e "$ENV"
fi
if [ -n "$LISTING_ID" ]    && [ -n "$FEE_ID" ]; then
  echo "  Wiring fee -> listing (bid-to-list fee record)..."
  bg_call listing    setFeeCanisterId        "(\"$FEE_ID\")"              -e "$ENV"
fi
if [ -n "$LISTING_ID" ]    && [ -n "$PHOTO_ID" ]; then
  echo "  Wiring photo -> listing (listing photos must be the property's own)..."
  bg_call listing    setPhotoCanisterId      "(\"$PHOTO_ID\")"            -e "$ENV"
fi
if [ -n "$AGENT_ID" ]      && [ -n "$LISTING_ID" ]; then
  echo "  Wiring listing -> agent (recordListingClose trust)..."
  bg_call agent      setListingCanisterId    "(\"$LISTING_ID\")"          -e "$ENV"
fi
if [ -n "$FEE_ID" ]        && [ -n "$LISTING_ID" ]; then
  echo "  Wiring listing -> fee (recordFeeOwed trust)..."
  bg_call fee        setListingCanisterId    "(\"$LISTING_ID\")"          -e "$ENV"
fi
# Contractor Free referral fee: quote and job report bids, acceptances and
# verified jobs to fee, and fee only accepts them from those two canisters.
if [ -n "$FEE_ID" ]        && [ -n "$QUOTE_ID" ]; then
  echo "  Wiring quote <-> fee (referral fee bids and acceptances)..."
  bg_call fee        setQuoteCanisterId      "(\"$QUOTE_ID\")"            -e "$ENV"
  bg_call quote      setFeeCanisterId        "(principal \"$FEE_ID\")"    -e "$ENV"
fi
if [ -n "$FEE_ID" ]        && [ -n "$JOB_ID" ]; then
  echo "  Wiring job <-> fee (referral fee on verified jobs)..."
  bg_call fee        setJobCanisterId        "(\"$JOB_ID\")"              -e "$ENV"
  bg_call job        setFeeCanisterId        "(\"$FEE_ID\")"              -e "$ENV"
fi
if [ -n "$MARKET_ID" ]     && [ -n "$PROPERTY_ID" ]; then
  echo "  Wiring property -> market (score computation)..."
  bg_call market     setPropertyCanisterId   "(\"$PROPERTY_ID\")"         -e "$ENV"
fi
if [ -n "$MARKET_ID" ]     && [ -n "$JOB_ID" ]; then
  echo "  Wiring job -> market (score computation)..."
  bg_call market     setJobCanisterId        "(\"$JOB_ID\")"              -e "$ENV"
fi
if [ -n "$MARKET_ID" ]     && [ -n "$REPORT_ID" ]; then
  echo "  Wiring market <-> report (on-chain certificate score)..."
  bg_call market     setReportCanisterId     "(\"$REPORT_ID\")"           -e "$ENV"
  bg_call report     setMarketCanisterId     "(\"$MARKET_ID\")"           -e "$ENV"
fi
if [ -n "$PROPERTY_ID" ]   && [ -n "$JOB_ID" ]; then
  echo "  Wiring job -> property (contractor job addresses)..."
  bg_call property   setJobCanisterId        "(principal \"$JOB_ID\")"   -e "$ENV"
fi
if [ -n "$MARKET_ID" ]     && [ -n "$LISTING_ID" ]; then
  echo "  Wiring listing -> market (FSBO score lookups)..."
  bg_call market     setListingCanisterId    "(\"$LISTING_ID\")"          -e "$ENV"
fi
if [ -n "$PROPERTY_ID" ]   && [ -n "$LISTING_ID" ]; then
  echo "  Wiring property -> listing (a claimed transfer takes the FSBO listing down)..."
  bg_call property   setListingCanisterId    "(principal \"$LISTING_ID\")"   -e "$ENV"
fi
if [ -n "$PROPERTY_ID" ]   && [ -n "$PHOTO_ID" ]; then
  echo "  Wiring photo -> property and job (a transfer keeps personal papers private; close-out papers are checked)..."
  bg_call property   setPhotoCanisterId      "(principal \"$PHOTO_ID\")"   -e "$ENV"
fi
if [ -n "$PROPERTY_ID" ]   && [ -n "$BILLS_ID" ]; then
  echo "  Wiring bills -> property (a sale drops the seller's mortgage and other recurring costs)..."
  bg_call property   setBillsCanisterId      "(principal \"$BILLS_ID\")"   -e "$ENV"
fi
if [ -n "$PROPERTY_ID" ]   && [ -n "$REPORT_ID" ]; then
  echo "  Wiring report -> property (a hand-over ends the previous owner's report links)..."
  bg_call property   setReportCanisterId     "(principal \"$REPORT_ID\")"  -e "$ENV"
fi
if [ -n "$JOB_ID" ]        && [ -n "$PHOTO_ID" ]; then
  bg_call job        setPhotoCanisterId      "(\"$PHOTO_ID\")"             -e "$ENV"
fi
if [ -n "$MONITORING_ID" ] && [ -n "$PROPERTY_ID" ] && [ -n "$JOB_ID" ] && [ -n "$QUOTE_ID" ] && [ -n "$PAYMENT_ID" ]; then
  echo "  Wiring product metrics -> monitoring..."
  bg_call monitoring setProductCanisterIds \
    "(\"$PROPERTY_ID\", \"$JOB_ID\", \"$QUOTE_ID\", \"$PAYMENT_ID\")" \
    -e "$ENV"
fi

wait_for_background "Inter-canister wiring"

echo ""
echo "============================================"
echo "  Wiring Trusted Canister Lists"
echo "============================================"

if [ -n "$JOB_ID" ]      && [ -n "$PAYMENT_ID" ]; then
  echo "  payment: trusting job ($JOB_ID)..."
  bg_call payment addTrustedCanister "(principal \"$JOB_ID\")"      -e "$ENV"
fi
if [ -n "$PROPERTY_ID" ] && [ -n "$PAYMENT_ID" ]; then
  echo "  payment: trusting property ($PROPERTY_ID)..."
  bg_call payment addTrustedCanister "(principal \"$PROPERTY_ID\")" -e "$ENV"
fi
if [ -n "$PHOTO_ID" ]    && [ -n "$PAYMENT_ID" ]; then
  echo "  payment: trusting photo ($PHOTO_ID)..."
  bg_call payment addTrustedCanister "(principal \"$PHOTO_ID\")"    -e "$ENV"
fi
if [ -n "$QUOTE_ID" ]    && [ -n "$PAYMENT_ID" ]; then
  echo "  payment: trusting quote ($QUOTE_ID)..."
  bg_call payment addTrustedCanister "(principal \"$QUOTE_ID\")"    -e "$ENV"
fi
if [ -n "$JOB_ID" ] && [ -n "$CONTRACTOR_ID" ]; then
  echo "  contractor: trusting job ($JOB_ID)..."
  bg_call contractor addTrustedCanister "(principal \"$JOB_ID\")"   -e "$ENV"
fi
if [ -n "$JOB_ID" ]    && [ -n "$PROPERTY_ID" ]; then
  echo "  property: trusting job ($JOB_ID)..."
  bg_call property addTrustedCanister "(principal \"$JOB_ID\")"     -e "$ENV"
fi
if [ -n "$PHOTO_ID" ]  && [ -n "$PROPERTY_ID" ]; then
  echo "  property: trusting photo ($PHOTO_ID)..."
  bg_call property addTrustedCanister "(principal \"$PHOTO_ID\")"   -e "$ENV"
fi
if [ -n "$QUOTE_ID" ]  && [ -n "$PROPERTY_ID" ]; then
  echo "  property: trusting quote ($QUOTE_ID)..."
  bg_call property addTrustedCanister "(principal \"$QUOTE_ID\")"   -e "$ENV"
fi
if [ -n "$REPORT_ID" ] && [ -n "$PROPERTY_ID" ]; then
  echo "  property: trusting report ($REPORT_ID)..."
  bg_call property addTrustedCanister "(principal \"$REPORT_ID\")"  -e "$ENV"
fi
if [ -n "$SENSOR_ID" ] && [ -n "$JOB_ID" ]; then
  echo "  job: trusting sensor ($SENSOR_ID)..."
  bg_call job addTrustedCanister "(principal \"$SENSOR_ID\")"       -e "$ENV"
fi
if [ -n "$PHOTO_ID" ] && [ -n "$JOB_ID" ]; then
  echo "  job: trusting photo ($PHOTO_ID) (photo asks which contractor may upload a job's lien waiver)..."
  bg_call job addTrustedCanister "(principal \"$PHOTO_ID\")"        -e "$ENV"
fi
if [ -n "$REPORT_ID" ] && [ -n "$JOB_ID" ]; then
  echo "  job: trusting report ($REPORT_ID) (reports read jobs from the job canister)..."
  bg_call job addTrustedCanister "(principal \"$REPORT_ID\")"       -e "$ENV"
fi
if [ -n "$CONTRACTOR_ID" ] && [ -n "$JOB_ID" ]; then
  echo "  job: trusting contractor ($CONTRACTOR_ID) (review cross-check)..."
  bg_call job addTrustedCanister "(principal \"$CONTRACTOR_ID\")"   -e "$ENV"
fi
if [ -n "$JOB_ID" ] && [ -n "$PROPERTY_ID" ]; then
  echo "  job: trusting property ($PROPERTY_ID) (contractor job addresses)..."
  bg_call job addTrustedCanister "(principal \"$PROPERTY_ID\")"    -e "$ENV"
fi
if [ -n "$MARKET_ID" ] && [ -n "$JOB_ID" ]; then
  echo "  job: trusting market ($MARKET_ID) (score inputs are private job snapshots)..."
  bg_call job addTrustedCanister "(principal \"$MARKET_ID\")"      -e "$ENV"
fi

# Wire audit canister: register source canisters as trusted writers, then give
# each source canister the audit canister ID so it can call log().
if [ -n "$AUDIT_ID" ]; then
  [ -n "$AUTH_ID" ]     && bg_call audit addTrustedCanister "(principal \"$AUTH_ID\")"     -e "$ENV" || true
  [ -n "$PAYMENT_ID" ]  && bg_call audit addTrustedCanister "(principal \"$PAYMENT_ID\")"  -e "$ENV" || true
  [ -n "$PROPERTY_ID" ] && bg_call audit addTrustedCanister "(principal \"$PROPERTY_ID\")" -e "$ENV" || true
  [ -n "$REPORT_ID" ]   && bg_call audit addTrustedCanister "(principal \"$REPORT_ID\")"   -e "$ENV" || true
  [ -n "$PHOTO_ID" ]    && bg_call audit addTrustedCanister "(principal \"$PHOTO_ID\")"    -e "$ENV" || true
  # PT-4 (security review 2026-12-27): Bid to List admin actions.
  [ -n "$LISTING_ID" ]  && bg_call audit addTrustedCanister "(principal \"$LISTING_ID\")"  -e "$ENV" || true
  [ -n "$AGENT_ID" ]    && bg_call audit addTrustedCanister "(principal \"$AGENT_ID\")"    -e "$ENV" || true
  [ -n "$FEE_ID" ]      && bg_call audit addTrustedCanister "(principal \"$FEE_ID\")"      -e "$ENV" || true

  [ -n "$AUTH_ID" ]     && bg_call auth     setAuditCanisterId "(principal \"$AUDIT_ID\")" -e "$ENV" || true
  [ -n "$PAYMENT_ID" ]  && bg_call payment  setAuditCanisterId "(principal \"$AUDIT_ID\")" -e "$ENV" || true
  [ -n "$PROPERTY_ID" ] && bg_call property setAuditCanisterId "(principal \"$AUDIT_ID\")" -e "$ENV" || true
  [ -n "$REPORT_ID" ]   && bg_call report   setAuditCanisterId "(principal \"$AUDIT_ID\")" -e "$ENV" || true
  [ -n "$PHOTO_ID" ]    && bg_call photo    setAuditCanisterId "(principal \"$AUDIT_ID\")" -e "$ENV" || true
  [ -n "$LISTING_ID" ]  && bg_call listing  setAuditCanisterId "(principal \"$AUDIT_ID\")" -e "$ENV" || true
  [ -n "$AGENT_ID" ]    && bg_call agent    setAuditCanisterId "(principal \"$AUDIT_ID\")" -e "$ENV" || true
  [ -n "$FEE_ID" ]      && bg_call fee      setAuditCanisterId "(principal \"$AUDIT_ID\")" -e "$ENV" || true
fi

wait_for_background "Trusted canister lists"

# The audit log names each writer from this registry, not from what the caller
# claims; it must run after the addTrustedCanister calls above have landed.
if [ -n "$AUDIT_ID" ]; then
  for pair in "auth:$AUTH_ID" "payment:$PAYMENT_ID" "property:$PROPERTY_ID" "report:$REPORT_ID" "photo:$PHOTO_ID" \
              "listing:$LISTING_ID" "agent:$AGENT_ID" "fee:$FEE_ID"; do
    name="${pair%%:*}"; id="${pair#*:}"
    [ -n "$id" ] && bg_call audit setTrustedCanisterName "(principal \"$id\", \"$name\")" -e "$ENV" || true
  done
  wait_for_background "Audit writer names"
fi

# ── vetKD master key ─────────────────────────────────────────────────────────
# quote (sealed bids) and market (score encryption) default to the IC's test
# key; mainnet must use the production key. Stored in the canisters, so this
# takes effect on the next call without a reinstall.
if [ "$ENV" = "ic" ]; then
  for canister in quote market; do
    echo "  $canister: vetKD key → key_1"
    icp canister call "$canister" setVetkdKeyName '("key_1")' -e "$ENV" >/dev/null \
      || { echo "❌ could not set the vetKD key on $canister"; exit 1; }
  done
fi

# ── Report signing key ───────────────────────────────────────────────────────
# report signs report links and score certificates with threshold Ed25519
# (Schnorr). It defaults to the test key; mainnet must use key_1. Then cache
# the public key so /verify-record can show it (best effort: signing still
# works without it, and the first signature fetches it).
if [ "$ENV" = "ic" ]; then
  echo "  report: signing key → key_1"
  icp canister call report setAttestationKeyName '("key_1")' -e "$ENV" >/dev/null \
    || { echo "❌ could not set the signing key on report"; exit 1; }
fi
# icp prints a result with a value over several lines; squeeze it to one.
if out=$(icp canister call report refreshAttestationKey '()' -e "$ENV" 2>&1) \
    && [[ "$(tr -s '[:space:]' ' ' <<<"$out")" == *"variant { ok"* ]]; then
  echo "  ✓ report signing key published"
else
  echo "  ⚠️  report.refreshAttestationKey failed (records still get signed): $out"
fi

# ── AI Proxy canister — wire API keys from environment ────────────────────────
AI_PROXY_ID=$(icp canister status ai_proxy -e "$ENV" --id-only 2>/dev/null || echo "")

if [ -n "$AI_PROXY_ID" ]; then
  echo ""
  echo "============================================"
  echo "  Wiring AI Proxy Canister"
  echo "============================================"

  # ai_proxy's admin is already bootstrapped above (nonce-gated, alongside the
  # other ADMIN_CANISTERS) — nothing to do here.

  # Third-party keys no longer live in canister memory (node operators can
  # read it). Resend, ATTOM and OpenPermit calls run in the voice Worker:
  #   wrangler secret put RESEND_API_KEY / ATTOM_API_KEY / OPENPERMIT_API_KEY
  for k in RESEND_API_KEY OPEN_PERMIT_API_KEY ATTOM_API_KEY; do
    if [ -n "${!k:-}" ]; then
      echo "  ⚠️  $k is set here but is now a voice Worker secret; it is not sent to ai_proxy."
    fi
  done
fi

# ── Voice Worker (deploy workflows only) ─────────────────────────────────────
# Canisters → voice Worker → frontend: the Worker goes out after every canister
# it calls is upgraded and wired, and before the frontend that calls it, so an
# older Worker never meets a newer frontend (PR #742's waiver uploads, the
# routes #737–#739 added). The workflows set DEPLOY_VOICE_WORKER=1 together
# with CLOUDFLARE_API_TOKEN and VOICE_AGENT_URL; local deploys leave it unset.
if [ "${DEPLOY_VOICE_WORKER:-}" = "1" ]; then
  if ! bash "$(dirname "${BASH_SOURCE[0]}")/deploy-voice-worker.sh" "$ENV"; then
    echo "❌ Voice Worker deploy or /health check failed; the frontend was not deployed."
    exit 1
  fi
fi

# Internet Identity is managed by icp-cli via ii: true in icp.yaml.
# icp network start -d deploys it automatically. Local URL: http://id.ai.localhost:8000

echo ""
echo "============================================"
echo "  Frontend Canister Pre-flight"
echo "============================================"
# Catches a stopped frontend canister before spending time on a build that
# would only fail later with an opaque IC0508 ("canister is stopped and
# therefore does not have a CallContextManager") from `icp deploy frontend`.
if [ "$ENV" != "local" ]; then
  FRONTEND_STATUS_OUT=$(icp canister status frontend -e "$ENV" 2>&1 || echo "")
  FRONTEND_STATE=$(printf '%s\n' "$FRONTEND_STATUS_OUT" | grep "Status:" | awk '{print $2}' || echo "")
  if [ "$FRONTEND_STATE" = "Stopped" ]; then
    echo "  ✗ Frontend canister is STOPPED — deploying now would fail with IC0508"
    echo "    (\"canister is stopped and therefore does not have a CallContextManager\")."
    echo ""
    echo "    Fix:"
    echo "      icp canister start frontend -e $ENV"
    echo "      icp deploy frontend -e $ENV"
    echo ""
    echo "    Or re-run the 'Deploy Testnet' GitHub Actions workflow manually with"
    echo "    the 'Start frontend canister first' option checked."
    exit 1
  elif [ -z "$FRONTEND_STATE" ]; then
    echo "  ⬜ Frontend canister not yet created — this deploy will create it."
  else
    echo "  ✓ Frontend canister is $FRONTEND_STATE"
  fi
else
  echo "  (skipped — local network)"
fi

echo ""
echo "============================================"
echo "  Building Frontend"
echo "============================================"
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export DFX_NETWORK="$ENV"
# The voice/AI Worker URL is baked into the bundle (and the CSP connect-src in
# index.html). Unset, every voice/Stripe call falls back to localhost:8787 and
# the CSP blocks it — so refuse to ship that to a real network.
if [ "$ENV" != "local" ]; then
  VOICE_URL="${VITE_VOICE_AGENT_URL:-$( { grep -E '^VITE_VOICE_AGENT_URL=' "$REPO_ROOT/.env" 2>/dev/null || true; } | tail -1 | cut -d= -f2-)}"
  case "$VOICE_URL" in
    https://*) echo "  Voice agent URL: $VOICE_URL" ;;
    *)
      echo "  ✗ VITE_VOICE_AGENT_URL must be set to the voice Worker's https:// URL for $ENV (got '${VOICE_URL}')."
      echo "    Set it as a GitHub secret for the deploy workflow, or in .env for a manual deploy."
      exit 1
      ;;
  esac
fi
# Error reports carry the release; on a real network the build refuses to
# produce a bundle with an empty canister ID (it would quietly show mock or
# empty data instead of failing).
export VITE_APP_VERSION="${VITE_APP_VERSION:-$(git -C "$REPO_ROOT" rev-parse --short=12 HEAD 2>/dev/null || echo unknown)}"
if [ "$ENV" != "local" ]; then export REQUIRE_CANISTER_IDS=1; fi
echo "▶ npm run build (frontend, release $VITE_APP_VERSION)..."
if (cd "$REPO_ROOT/frontend" && npm run build); then
  echo "  ✓ Frontend built (dist/ + _headers ready)"
else
  echo "  ✗ Frontend build failed — aborting"
  exit 1
fi

echo ""
echo "============================================"
echo "  Deploying Frontend Canister"
echo "============================================"
# One-time move from the legacy asset canister (@dfinity/asset-canister) to the
# certified-assets canister (@dfinity/static-site, icp.yaml). The two have
# unrelated interfaces and stable memory, so an upgrade would leave a canister
# that serves nothing (static-site skill, pitfall 10): reinstall it instead.
# The frontend canister holds only build output, which the deploy re-uploads.
FRONTEND_MODE=()
if icp canister metadata frontend candid:service -e "$ENV" 2>/dev/null | grep -q "commit_batch"; then
  echo "  ↻ frontend still runs the legacy asset canister — reinstalling it as the certified-assets canister"
  FRONTEND_MODE=(--mode reinstall)
fi
echo "▶ icp deploy frontend ${FRONTEND_MODE[*]} -e $ENV..."
if icp deploy frontend "${FRONTEND_MODE[@]}" --yes -e "$ENV"; then
  FRONTEND_ID=$(icp canister status frontend -e "$ENV" --id-only 2>/dev/null || echo "unknown")
  echo "  ✓ Frontend canister deployed ($FRONTEND_ID)"
  # Persist frontend ID so future deploys recognise it as an existing canister.
  if [ "$FRONTEND_ID" != "unknown" ] && command -v python3 >/dev/null 2>&1; then
    python3 - <<PYEOF
import json
d = json.load(open("canister_ids.json")) if __import__("os").path.exists("canister_ids.json") else {}
d.setdefault("frontend", {})["$ENV"] = "$FRONTEND_ID"
json.dump(d, open("canister_ids.json", "w"), indent=2)
print("  ✓ canister_ids.json updated with frontend ID: $FRONTEND_ID")
PYEOF
  fi
else
  echo "  ✗ Frontend canister deploy failed"
  exit 1
fi

# ── Canister settings: backup controller, freezing threshold, memory limit ──
# Runs after the frontend deploy so the frontend canister gets them too. Both
# used to call an `update-settings` subcommand that icp-cli doesn't have, and
# counted the error as "skipped", so neither was ever applied (testnet log,
# 2026-10-07: "0 ok, 20 skipped"). Now a failure stops the deploy.
#   Backup controller — a second principal that can recover every canister if
#     the CI identity PEM is lost.
#   Freezing threshold (90 days) — the IC rejects new calls once a canister
#     has less than 90 days of idle burn left, which keeps its code and data
#     from being deleted while the cycle watchdog tops it up.
if [ "$ENV" != "local" ]; then
  echo ""
  echo "============================================"
  echo "  Canister Settings"
  echo "============================================"
  SETTINGS_FAILED=()
  for canister in "${CANISTERS[@]}" frontend; do
    echo -n "  $canister... "
    # CD-21: an explicit Wasm memory limit (the IC's default for new canisters,
    # written down so it can't drift): a heap that grows past it fails the
    # call that grows it instead of billing more storage.
    _args=(--freezing-threshold 90d --wasm-memory-limit 3gib)
    if [ -n "${BACKUP_CONTROLLER_PRINCIPAL:-}" ] \
       && ! icp canister settings show "$canister" -e "$ENV" 2>/dev/null | grep -q "$BACKUP_CONTROLLER_PRINCIPAL"; then
      _args+=(--add-controller "$BACKUP_CONTROLLER_PRINCIPAL")
    fi
    if _out=$(icp canister settings update "$canister" "${_args[@]}" --force -e "$ENV" 2>&1); then
      echo "✓ (${_args[*]})"
    else
      echo "✗"
      printf '%s\n' "$_out" | sed 's/^/      /'
      SETTINGS_FAILED+=("$canister")
    fi
  done
  if [ ${#SETTINGS_FAILED[@]} -gt 0 ]; then
    echo "❌ Canister settings failed for: ${SETTINGS_FAILED[*]}"
    exit 1
  fi
fi

# A failed top-up is a warning: everything above is deployed (see cycles.sh).
cycles_report_topup_failures "$ENV" "${CYCLES_TOPUP_FAILED:-}"

echo ""
echo "✅ Deployment complete!"
