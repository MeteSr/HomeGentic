# shellcheck shell=bash
# CD-23 (cycle-drain audit 2026-12-16): is the voice Worker's R2 photo bucket
# (binding PHOTOS) bound for this environment in agents/voice/wrangler.toml?
# Once it is, the apps upload photos off-chain and deploy.sh turns the photo
# canister's on-chain uploads off. Mainnet ("ic") reads [[r2_buckets]],
# testnet [[env.testnet.r2_buckets]]; local dev has no bucket.
# Usage: photos_bucket_bound <env> [wrangler.toml]  (exit 0 = bound)
photos_bucket_bound() {
  local env="$1" toml="${2:-agents/voice/wrangler.toml}" section
  case "$env" in
    ic) section='[[r2_buckets]]' ;;
    testnet) section='[[env.testnet.r2_buckets]]' ;;
    *) return 1 ;;
  esac
  [ -f "$toml" ] || return 1
  awk -v want="$section" '
    /^[[:space:]]*#/ { next }
    /^[[:space:]]*\[/ { gsub(/[[:space:]]/, ""); cur = $0; next }
    cur == want && /^[[:space:]]*binding[[:space:]]*=[[:space:]]*"PHOTOS"/ { found = 1 }
    END { exit found ? 0 : 1 }
  ' "$toml"
}
