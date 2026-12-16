#!/usr/bin/env bash
# Builds canister Wasm for the PocketIC upgrade tests (tests/upgrade/).
#
#   .dfx/local/canisters/<name>/<name>.wasm   this checkout (what the tests upgrade to)
#   .dfx/base/canisters/<name>/<name>.wasm    BASE, when given (what they upgrade from)
#   .dfx/deployed/canisters/<name>/<name>.wasm DEPLOYED_REF, when set (the build
#                                              running on the network; see
#                                              upgrade-from-deployed.sh)
#
# Compiles with moc directly (same flags as mops.toml), so no replica or dfx is
# needed. Canisters missing at BASE are skipped there.
#
# Each tree is compiled with the moc its own mops.toml pins, so across a
# compiler change (moc 1 -> moc 2) the base is the build that actually ran.
#
# Usage: scripts/ci/build-upgrade-wasms.sh [base-ref] [canister...]
#   MOC=/path/to/moc   one moc binary for every tree (default: each tree's
#                      `mops toolchain bin moc`)
#   DEPLOYED_REF=<ref> also build that ref into .dfx/deployed/
#   With no canister names, builds every canister in mops.toml.
set -euo pipefail

BASE_REF="${1:-}"
shift || true
REPO_ROOT="$(git rev-parse --show-toplevel)"
cd "$REPO_ROOT"

MOC_OVERRIDE="${MOC:-}"
source "$REPO_ROOT/scripts/lib/moc-migration.sh"   # migration_args

tree_moc() {        # $1 tree — the moc that tree's mops.toml pins (or $MOC)
  local moc="$MOC_OVERRIDE"
  [ -n "$moc" ] || moc=$(cd "$1" && mops toolchain bin moc 2>/dev/null || true)
  [ -x "$moc" ] || { echo "❌ moc not found for $1 (set MOC or run: mops toolchain use moc <version>)" >&2; return 2; }
  printf '%s\n' "$moc"
}
MOC=$(tree_moc "$REPO_ROOT") || exit 2

ALL=$(awk -F'"' '/^\[canisters\./{n=$0; sub(/^\[canisters\./,"",n); sub(/\].*/,"",n)} n!="" && /^main *=/{print n" "$2; n=""}' mops.toml)
if [ $# -gt 0 ]; then
  ALL=$(echo "$ALL" | awk -v want=" $* " 'index(want, " "$1" ")')
fi
[ -n "$ALL" ] || { echo "❌ no matching Motoko canisters in mops.toml"; exit 2; }

package_flags() {   # $1 tree — resolved in that tree so a mops.toml change is honoured
  (cd "$1" && { [ -d .mops ] || mops install >/dev/null 2>&1 || true; } && mops sources) | tr '\n' ' '
}

build_tree() {      # $1 tree, $2 output root
  local tree="$1" out="$2" pkgs moc mig
  pkgs=$(package_flags "$tree")
  moc=$(tree_moc "$tree") || exit 2
  echo "  moc: $("$moc" --version 2>/dev/null | head -1 || echo "$moc")"
  while read -r name main; do
    if [ ! -f "$tree/$main" ]; then
      printf '  %-12s not in this tree — skipped\n' "$name"; continue
    fi
    mkdir -p "$out/$name"
    # A canister on a migration chain is built with it, and marked so the
    # upgrade tests can tell a pre-chain base (which can't upgrade to it).
    mig=$(cd "$tree" && migration_args "$main")
    rm -f "$out/$name/migration-chain"
    [ -n "$mig" ] && touch "$out/$name/migration-chain"
    # shellcheck disable=SC2086
    if ! log=$(cd "$tree" && "$moc" --actor-idl did/ $pkgs $mig "$main" -o "$out/$name/$name.wasm" 2>&1); then
      echo "❌ $name failed to compile in $tree"; echo "$log" | grep -v -e 'warning \[' -e '^help:'; exit 1
    fi
    printf '  %-12s ✓\n' "$name"
  done <<< "$ALL"
}

echo "Building $(git rev-parse --short HEAD) → .dfx/local/canisters"
build_tree "$REPO_ROOT" "$REPO_ROOT/.dfx/local/canisters"

# Test doubles for canisters HomeGentic calls but doesn't own (the ICP ledger,
# the exchange rate canister): tests/upgrade/mocks/<name>.mo →
# .dfx/local/canisters/mock_<name>/mock_<name>.wasm. Only this checkout's.
if [ $# -eq 0 ]; then
  MOCK_PKGS=$(package_flags "$REPO_ROOT")
  for src in "$REPO_ROOT"/tests/upgrade/mocks/*.mo; do
    [ -f "$src" ] || continue
    name="mock_$(basename "$src" .mo)"
    mkdir -p "$REPO_ROOT/.dfx/local/canisters/$name"
    # shellcheck disable=SC2086
    if ! log=$("$MOC" $MOCK_PKGS "$src" -o "$REPO_ROOT/.dfx/local/canisters/$name/$name.wasm" 2>&1); then
      echo "❌ $name failed to compile"; echo "$log"; exit 1
    fi
    printf '  %-12s ✓\n' "$name"
  done
fi

WORK=$(mktemp -d)
trap 'for t in "$WORK"/*/; do git worktree remove --force "$t" >/dev/null 2>&1; done; rm -rf "$WORK"' EXIT

build_ref() {       # $1 ref, $2 label, $3 output dir (under .dfx)
  local sha
  sha=$(git rev-parse --verify "$1^{commit}") || { echo "❌ unknown $2 ref: $1"; exit 2; }
  git worktree add --detach --quiet "$WORK/$2" "$sha"
  echo "Building $2 $(git rev-parse --short "$sha") → .dfx/$3/canisters"
  build_tree "$WORK/$2" "$REPO_ROOT/.dfx/$3/canisters"
}

if [ -n "$BASE_REF" ]; then build_ref "$BASE_REF" base base; fi
if [ -n "${DEPLOYED_REF:-}" ]; then build_ref "$DEPLOYED_REF" deployed deployed; fi
