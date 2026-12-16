#!/usr/bin/env bash
# Builds every backend canister a second time, in a fresh git worktree at a
# different path, and fails if any wasm differs from the first build in this
# checkout (the module icp-cli's .icp/cache/artifacts/.refs/<name> names; see
# scripts/lib/module-hash.sh). If two builds of one commit agree,
# anyone can rebuild a release tag and compare it with the module hash running
# on mainnet (docs/VERIFY_BUILD.md). F2, ICPSwap-style audit 2026-12-11.
#
#   icp build <each canister>                 # the first build (CI's compile step)
#   bash scripts/ci/check-reproducible-build.sh
#
# REBUILD_DIR: where to put the second worktree (default: a temp directory).
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"
ROOT="$PWD"
REBUILD_DIR="${REBUILD_DIR:-$(mktemp -d)/rebuild}"

# Canisters from icp.yaml's canisters: block, without the frontend (DFINITY's
# prebuilt asset canister) and internet_identity (a pulled wasm).
mapfile -t CANISTERS < <(awk '/^canisters:/{p=1;next} /^[a-z]/{p=0} p && /^  - name:/{print $3}' icp.yaml \
  | grep -vx frontend | grep -vx internet_identity)

git worktree add --detach --force "$REBUILD_DIR" HEAD >/dev/null 2>&1 \
  || { echo "❌ couldn't create a worktree at $REBUILD_DIR"; exit 1; }
trap 'git -C "$ROOT" worktree remove --force "$REBUILD_DIR" >/dev/null 2>&1 || true' EXIT

echo "▶ Rebuilding ${#CANISTERS[@]} canisters in $REBUILD_DIR..."
(cd "$REBUILD_DIR" && mops install) || { echo "❌ mops install failed in the rebuild"; exit 1; }

source "$ROOT/scripts/lib/module-hash.sh"

failed=0
for name in "${CANISTERS[@]}"; do
  first=$(ICP_ARTIFACT_DIR="$ROOT/.icp/cache/artifacts" built_hash "$name")
  if [ -z "$first" ]; then
    echo "  ✗ $name: no first build at .icp/cache/artifacts/.refs/$name"
    failed=1
    continue
  fi
  if ! (cd "$REBUILD_DIR" && icp build "$name") >/tmp/rebuild-"$name".log 2>&1; then
    echo "  ✗ $name: rebuild failed"
    cat /tmp/rebuild-"$name".log
    failed=1
    continue
  fi
  second=$(ICP_ARTIFACT_DIR="$REBUILD_DIR/.icp/cache/artifacts" built_hash "$name")
  if [ "$first" = "$second" ]; then
    echo "  ✓ $name $first"
  else
    echo "  ✗ $name: first build $first, rebuild ${second:-missing}"
    failed=1
  fi
done

if [ "$failed" = 1 ]; then
  echo "❌ The build isn't reproducible: the same commit gave different wasm."
  exit 1
fi
echo "✅ Every canister rebuilt to the same wasm."
