#!/usr/bin/env bash
# HomeGentic — deploy one canister: `make deploy-one CANISTER=<name> [NETWORK=<env>]`.
# On mainnet the listing canister goes through the same live-auction guard as
# scripts/deploy.sh, so Bid to List bids stay sealed from whoever deploys.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/module-hash.sh  # built_hash, running_hash
source scripts/lib/live-auctions.sh # live_auction_guard

CANISTER="${1:?Usage: scripts/deploy-one.sh <canister> [env]}"
ENV="${2:-local}"

if [ "$CANISTER" = "listing" ] && [ "$ENV" = "ic" ]; then
  icp build listing -e "$ENV"
  live_auction_guard "$ENV" || exit 1
fi
icp deploy "$CANISTER" -e "$ENV"
