#!/usr/bin/env bash
# HomeGentic — Cycle Top-Up (issue #55 / #421)
#
# Tops up every canister whose balance is within TOPUP_MARGIN_DAYS of its
# freezing threshold (or under the 2T floor) back up to the target in
# scripts/lib/cycles.sh. Cycles come from the active icp identity's cycles
# ledger balance (`icp canister top-up`). When that balance is short and
# DFX_WALLET_ID is set, the shortfall is first moved from the dfx cycles
# wallet into the ledger — the same deposit deploy.sh makes.
#
# CD-21 (cycle-drain audit 2026-12-16): a canister gets at most
# MAX_TOPUP_PER_DAY in any 24 hours, and the run fails (so the watchdog
# emails) when that cap stops a top-up or a canister burns too fast. The
# history behind both lives in $CYCLE_HISTORY_DIR (scripts/lib/cycle-history.sh).
#
# Usage:
#   ICP_ENV=ic bash scripts/top-up-canisters.sh
#   ICP_ENV=ic bash scripts/top-up-canisters.sh --dry-run   # report only
#
# Environment:
#   ICP_ENV        — ic or testnet (default: $DFX_NETWORK, else ic)
#   DFX_WALLET_ID  — optional cycles wallet to refill the ledger balance from
#                    (needs the same identity imported into dfx)
#   CYCLE_HISTORY_DIR — balance and top-up history (default .cycle-watchdog)

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR/.."
source "$SCRIPT_DIR/lib/cycles.sh"
source "$SCRIPT_DIR/lib/cycle-history.sh"

DRY_RUN=false
[[ "${1:-}" == "--dry-run" ]] && DRY_RUN=true

ICP_ENV="${ICP_ENV:-${DFX_NETWORK:-ic}}"
CYCLES_LEDGER="um5iw-rqaaa-aaaaq-qaaba-cai"

echo "============================================"
echo "  HomeGentic — Cycle Top-Up"
echo "  Environment : $ICP_ENV"
echo "  Top up when : < ${TOPUP_MARGIN_DAYS} days before the ${FREEZE_DAYS}-day freezing threshold, or < $(cycles_t "$MIN_TOPUP_CYCLES")"
$DRY_RUN && echo "  Mode        : DRY RUN (no changes)"
echo "  Cap         : $(cycles_t "$MAX_TOPUP_PER_DAY") per canister per 24 hours"
echo "============================================"
hist_init

# ── Work out what each canister needs ─────────────────────────────────────────
NEED_NAMES=(); NEED_IDS=(); NEED_AMOUNTS=()
UNKNOWN=(); CAPPED=(); BURNING=()
for CANISTER in "${ALL_CANISTERS[@]}"; do
  CANISTER_ID=$(canister_id "$CANISTER" "$ICP_ENV")
  [ -z "$CANISTER_ID" ] && continue
  STATUS_OUT=$(icp canister status "$CANISTER_ID" -n ic 2>&1 || true)
  if ! cycles_read "$STATUS_OUT"; then
    echo "  ❓  $CANISTER — balance unknown (not a controller, or unreachable)"
    UNKNOWN+=("$CANISTER")
    continue
  fi
  cycles_policy "$CYC_BALANCE" "$CYC_IDLE_PER_DAY"
  hist_burn_check "$CANISTER" "$CYC_BALANCE"
  if [ -n "$BURN_MSG" ]; then echo "  🔥  $BURN_MSG"; BURNING+=("$BURN_MSG"); fi
  $DRY_RUN || hist_record_balance "$CANISTER" "$CYC_BALANCE"
  if [ "$CYC_BALANCE" -lt "$CYC_TOPUP_AT" ]; then
    AMOUNT=$(( CYC_TARGET - CYC_BALANCE ))
    LEFT=$(( MAX_TOPUP_PER_DAY - $(hist_topped_24h "$CANISTER") ))
    [ "$LEFT" -lt 0 ] && LEFT=0
    if [ "$AMOUNT" -gt "$LEFT" ]; then
      CAPPED+=("$CANISTER was topped up $(cycles_t "$MAX_TOPUP_PER_DAY") in 24 hours, the most allowed; it still needs $(cycles_t $(( AMOUNT - LEFT ))). Look for a drain before topping up by hand")
      AMOUNT=$LEFT
    fi
    echo "  🔴  $CANISTER — $(cycles_t "$CYC_BALANCE") → needs $(cycles_t $(( CYC_TARGET - CYC_BALANCE ))), topping up $(cycles_t "$AMOUNT")"
    if [ "$AMOUNT" -gt 0 ]; then
      NEED_NAMES+=("$CANISTER"); NEED_IDS+=("$CANISTER_ID"); NEED_AMOUNTS+=("$AMOUNT")
    fi
  else
    echo "  🟢  $CANISTER — $(cycles_t "$CYC_BALANCE") (${CYC_RUNWAY_DAYS} days before freezing)"
  fi
done

TOTAL=0
for A in "${NEED_AMOUNTS[@]+"${NEED_AMOUNTS[@]}"}"; do TOTAL=$(( TOTAL + A )); done

FAILED=()
if [ ${#NEED_NAMES[@]} -gt 0 ] && ! $DRY_RUN; then
  # ── Fund the identity's cycles ledger account from the wallet ───────────────
  # Whatever isn't spent below stays in the ledger account for the next run.
  echo ""
  echo "  Needed: $(cycles_t "$TOTAL")"
  if [ -n "${DFX_WALLET_ID:-}" ]; then
    PRINCIPAL=$(icp identity principal)
    echo "  ▶ Moving $(cycles_t "$TOTAL") from wallet $DFX_WALLET_ID into the cycles ledger..."
    if ! dfx canister call "$CYCLES_LEDGER" deposit \
        "(record { to = record { owner = principal \"$PRINCIPAL\"; subaccount = null }; memo = null; created_at_time = null })" \
        --with-cycles "$TOTAL" --wallet "$DFX_WALLET_ID" --network ic; then
      echo "  ✗ Wallet deposit failed — the top-ups below use the existing ledger balance"
    fi
  fi

  for i in "${!NEED_NAMES[@]}"; do
    if icp canister top-up "${NEED_IDS[$i]}" --amount "${NEED_AMOUNTS[$i]}" -n ic; then
      echo "  ✅  Topped up ${NEED_NAMES[$i]} with $(cycles_t "${NEED_AMOUNTS[$i]}")"
      hist_record_topup "${NEED_NAMES[$i]}" "${NEED_AMOUNTS[$i]}"
    else
      echo "  ❌  Top-up failed for ${NEED_NAMES[$i]}"
      FAILED+=("${NEED_NAMES[$i]}")
    fi
  done
fi

echo ""
echo "  Needing top-up: ${#NEED_NAMES[@]}   Failed: ${#FAILED[@]}   Unknown: ${#UNKNOWN[@]}   Capped: ${#CAPPED[@]}   Burning fast: ${#BURNING[@]}"
for m in "${CAPPED[@]+"${CAPPED[@]}"}"; do echo "❌  $m"; done
for m in "${BURNING[@]+"${BURNING[@]}"}"; do echo "❌  $m"; done
if [ ${#FAILED[@]} -gt 0 ] || [ ${#UNKNOWN[@]} -gt 0 ] || [ ${#CAPPED[@]} -gt 0 ] || [ ${#BURNING[@]} -gt 0 ]; then
  [ ${#FAILED[@]} -gt 0 ] && echo "❌  Top-up failed: ${FAILED[*]} — fund the identity's cycles ledger or wallet"
  [ ${#UNKNOWN[@]} -gt 0 ] && echo "❌  Could not read: ${UNKNOWN[*]}"
  exit 1
fi
echo "✅  Cycle top-up complete"
exit 0
