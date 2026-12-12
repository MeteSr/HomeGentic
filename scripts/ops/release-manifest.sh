#!/usr/bin/env bash
# Prints what is running in an environment: one line per canister with its ID,
# the module hash the IC reports and the sha256 of the wasm this checkout built
# (TSV; "-" where there is no build, e.g. the frontend's prebuilt asset
# canister). The mainnet deploy attaches it to the GitHub release for the
# deploy's tag, so a module hash seen in `icp canister status` can be traced to
# the commit that built it (docs/VERIFY_BUILD.md).
#
#   ICP_ENV=ic bash scripts/ops/release-manifest.sh > release-manifest.tsv
#
# VERIFY=1 exits 1 when a backend canister runs anything other than its build.
set -uo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR/../.."
source scripts/lib/cycles.sh        # ALL_CANISTERS, canister_id
source scripts/lib/module-hash.sh   # built_hash, running_hash
ICP_ENV="${ICP_ENV:-ic}"
read -r -a NET <<<"${ICP_NETWORK_ARGS:--n ic}"

failed=0
printf 'canister\tcanister_id\tmodule_hash\tbuilt_hash\n'
for name in "${ALL_CANISTERS[@]}"; do
  id=$(canister_id "$name" "$ICP_ENV")
  [ -n "$id" ] || continue
  hash=$(running_hash "$id" "${NET[@]}")
  built=$(built_hash "$name")
  printf '%s\t%s\t%s\t%s\n' "$name" "$id" "${hash:-unknown}" "${built:--}"
  if [ "${VERIFY:-}" = 1 ] && [ "$name" != frontend ] && [ "${hash:-unknown}" != "${built:--}" ]; then
    echo "::error::$name is running ${hash:-unknown}, not the build ${built:--}" >&2
    failed=1
  fi
done
exit "$failed"
