#!/usr/bin/env bash
# Motoko style gate (motoko-commandments 2 and 12), run by CI's
# motoko-compile-check job:
#   - mo-fmt (mo-fmt.toml: moc 2 syntax) must leave every .mo file unchanged.
#     Migration files are skipped: an applied one is frozen and never edited.
#   - lintoko must find nothing with the rules in lint/.
# Both binaries are the ones mops.toml pins. Fix locally with:
#   mops format   (then revert any applied migration file it touched)
#   mops lint --fix
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

FMT=$(mops toolchain bin mo-fmt)
LINT=$(mops toolchain bin lintoko)

mapfile -t ALL < <(git ls-files '*.mo')
mapfile -t CODE < <(printf '%s\n' "${ALL[@]}" | grep -v '/migrations/')

status=0
echo "▶ mo-fmt --check (${#CODE[@]} files, migrations skipped)"
"$FMT" --check "${CODE[@]}" || { echo "❌ Run mops format (and keep applied migration files as they are)"; status=1; }

echo "▶ lintoko -r lint (${#ALL[@]} files)"
"$LINT" -r lint "${ALL[@]}" || { echo "❌ Run mops lint --fix"; status=1; }

[ "$status" -eq 0 ] && echo "✅ Motoko formatting and lint clean"
exit "$status"
