# shellcheck shell=bash
# HomeGentic — prove the code running is the code built (F2, ICPSwap-style
# audit 2026-12-11).
#
# A canister's module hash (`icp canister status`) is the sha256 of the wasm
# that was installed. `icp build` leaves each canister's wasm at
# .icp/cache/artifacts/<name>, and `icp canister install` installs that file,
# so after a deploy the two hashes must be equal. Sourced by deploy.sh and
# scripts/ops/release-manifest.sh.

ICP_ARTIFACT_DIR="${ICP_ARTIFACT_DIR:-.icp/cache/artifacts}"

# built_hash <name> — 0x + sha256 of the built wasm, or nothing if there is none.
built_hash() {
  local f="$ICP_ARTIFACT_DIR/$1"
  [ -f "$f" ] || return 0
  printf '0x%s\n' "$(sha256sum "$f" | awk '{print $1}')"
}

# running_hash <canister> <icp args...> — the module hash the IC reports, lower
# case, or nothing if the status can't be read.
running_hash() {
  local target="$1"
  shift
  icp canister status "$target" "$@" 2>/dev/null \
    | awk -F': *' 'tolower($1) ~ /module hash/ {print tolower($2); exit}'
}

# verify_module_hashes <env> <canister...> — one ✓/✗ line per canister;
# returns 1 if any canister runs something other than its build.
verify_module_hashes() {
  local env="$1" name built running failed=0
  shift
  for name in "$@"; do
    built=$(built_hash "$name")
    if [ -z "$built" ]; then
      echo "  ✗ $name: no build output at $ICP_ARTIFACT_DIR/$name"
      failed=1
      continue
    fi
    running=$(running_hash "$name" -e "$env")
    if [ -z "$running" ]; then
      echo "  ✗ $name: running module hash unknown (status unreadable)"
      failed=1
    elif [ "$running" != "$built" ]; then
      echo "  ✗ $name: running $running, built $built"
      failed=1
    else
      echo "  ✓ $name $built"
    fi
  done
  return "$failed"
}
