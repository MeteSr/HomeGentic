# shellcheck shell=bash
# Every canister keeps its stable state in a mops migration chain at
# backend/<name>/migrations (adopted 2026-12-16, before the first mainnet
# install; see the migrating-motoko-actors skill). mops build passes it to moc
# from mops.toml; scripts that run moc themselves source this file.

# migration_args <main.mo> — prints --enhanced-migration=<dir> when the
# canister at <main.mo> (a path relative to the current directory, or absolute)
# has a migrations/ directory next to it; prints nothing otherwise.
migration_args() {
  local dir
  dir="$(dirname "$1")/migrations"
  [ -d "$dir" ] && printf -- '--enhanced-migration=%s\n' "$dir"
  return 0
}
