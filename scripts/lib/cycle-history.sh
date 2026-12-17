# shellcheck shell=bash
# HomeGentic — cycle history for the Cycle Watchdog (CD-21, cycle-drain audit
# 2026-12-16). Sourced by top-up-canisters.sh after scripts/lib/cycles.sh.
#
# The watchdog used to refill a draining canister every hour with no ceiling,
# turning "a canister froze" into "the wallet emptied", and runway (measured
# from idle burn) never showed a drain. This keeps two logs, one line each
# "<epoch seconds> <canister> <cycles>", restored between runs from the
# Actions cache (.github/workflows/cycle-watchdog.yml):
#   balances.log  every canister's balance at each run
#   topups.log    every top-up made
# and answers: how much has a canister been topped up in 24 hours, and is it
# burning faster than it should?

MAX_TOPUP_PER_DAY=5000000000000      # 5T per canister per 24 hours, then alert instead
BURN_ALERT_PER_DAY=1000000000000     # 1T a day (~$1.35) from one canister is always worth a look
BURN_SPIKE_FACTOR=3                  # or 3x its average over the last week...
BURN_SPIKE_MIN=200000000000          # ...once that is at least 0.2T a day
HISTORY_KEEP_SECONDS=$(( 8 * 86400 ))

hist_init() {
  HIST_DIR="${CYCLE_HISTORY_DIR:-.cycle-watchdog}"
  HIST_NOW="${WATCHDOG_NOW:-$(date +%s)}"
  mkdir -p "$HIST_DIR"
  local f
  for f in balances topups; do
    touch "$HIST_DIR/$f.log"
    awk -v cut=$(( HIST_NOW - HISTORY_KEEP_SECONDS )) 'NF == 3 && $1 >= cut' "$HIST_DIR/$f.log" > "$HIST_DIR/$f.tmp"
    mv "$HIST_DIR/$f.tmp" "$HIST_DIR/$f.log"
  done
}

# hist_topped_since <canister> <epoch> — cycles topped up after <epoch>.
hist_topped_since() {
  awk -v c="$1" -v t="$2" '$2 == c && $1 > t { s += $3 } END { printf "%.0f\n", s + 0 }' "$HIST_DIR/topups.log"
}

hist_topped_24h() { hist_topped_since "$1" $(( HIST_NOW - 86400 )); }

hist_record_topup()   { echo "$HIST_NOW $1 $2" >> "$HIST_DIR/topups.log"; }
hist_record_balance() { echo "$HIST_NOW $1 $2" >> "$HIST_DIR/balances.log"; }

# _hist_burn <canister> <balance now> <min age> <max age> <pick: newest|oldest>
# — prints "<burn> <age seconds>" from the chosen past balance, or nothing.
_hist_burn() {
  local row t b age topped burn
  row=$(awk -v c="$1" -v lo=$(( HIST_NOW - $4 )) -v hi=$(( HIST_NOW - $3 )) -v pick="$5" '
    $2 == c && $1 >= lo && $1 <= hi {
      if (!found || (pick == "newest" ? $1 > t : $1 < t)) { t = $1; b = $3; found = 1 }
    }
    END { if (found) print t, b }' "$HIST_DIR/balances.log")
  [ -z "$row" ] && return 0
  read -r t b <<<"$row"
  age=$(( HIST_NOW - t ))
  topped=$(hist_topped_since "$1" "$t")
  burn=$(( b + topped - $2 ))
  [ "$burn" -lt 0 ] && burn=0
  echo "$burn $age"
}

# hist_burn_check <canister> <balance now> — sets BURN_MSG when the canister
# burned too much: over the last day (a balance 20-48 hours old, scaled to a
# day) above BURN_ALERT_PER_DAY, or above BURN_SPIKE_FACTOR x its average
# since a balance 3-8 days old. Call before hist_record_balance.
hist_burn_check() {
  BURN_MSG=""
  local day week day_burn day_age day_rate week_burn week_age week_rate
  day=$(_hist_burn "$1" "$2" 72000 172800 newest)
  [ -z "$day" ] && return 0
  read -r day_burn day_age <<<"$day"
  day_rate=$(( day_burn * 86400 / day_age ))
  if [ "$day_rate" -gt "$BURN_ALERT_PER_DAY" ]; then
    BURN_MSG="$1 burned $(cycles_t "$day_rate") in the last day (alert above $(cycles_t "$BURN_ALERT_PER_DAY"))"
    return 0
  fi
  week=$(_hist_burn "$1" "$2" 259200 "$HISTORY_KEEP_SECONDS" oldest)
  [ -z "$week" ] && return 0
  read -r week_burn week_age <<<"$week"
  week_rate=$(( week_burn * 86400 / week_age ))
  if [ "$day_rate" -gt "$BURN_SPIKE_MIN" ] && [ "$day_rate" -gt $(( week_rate * BURN_SPIKE_FACTOR )) ]; then
    BURN_MSG="$1 burned $(cycles_t "$day_rate") in the last day, over ${BURN_SPIKE_FACTOR}x its $(cycles_t "$week_rate")/day average"
  fi
}
