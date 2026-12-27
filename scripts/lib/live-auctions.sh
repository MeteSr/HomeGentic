# shellcheck shell=bash
# HomeGentic — Bid to List bids stay sealed from the people who run the app.
#
# The listing canister gives admins no view of sealed bids, but a controller
# can still install code that reads them. So on mainnet a deploy that would
# change listing's code while auctions are live (liveAuctionCount > 0) stops,
# unless the operator allows it in writing: ALLOW_LIVE_AUCTION_UPGRADE=1, the
# deploy workflow's allow_live_auction_upgrade input. The public deploy log
# then records the upgrade and how many auctions were live. Sourced by
# deploy.sh after module-hash.sh (built_hash, running_hash).

# live_auction_guard <env> — returns 1 to stop the deploy.
live_auction_guard() {
  local env="$1" built running out live
  [ "$env" = "ic" ] || return 0
  built=$(built_hash listing)
  running=$(running_hash listing -e "$env")
  # Not deployed yet, or the same code: nothing about the bids changes.
  [ -n "$running" ] || return 0
  [ "$built" = "$running" ] && return 0
  if ! out=$(icp canister call listing liveAuctionCount '()' --query -e "$env" 2>&1); then
    echo "  ✗ Couldn't read listing.liveAuctionCount: $out"
    echo "    Not upgrading listing without knowing whether Bid to List bids are sealed."
    return 1
  fi
  live=$(tr -dc '0-9' <<<"${out%%:*}")
  live=${live:-0}
  [ "$live" -gt 0 ] || return 0
  if [ "${ALLOW_LIVE_AUCTION_UPGRADE:-}" = "1" ]; then
    echo "  ⚠️  Upgrading listing while $live Bid to List auctions are live (allowed by the operator)."
    echo "     Running $running, installing $built."
    return 0
  fi
  echo "  ✗ $live Bid to List auctions are live, and this deploy changes the listing canister's code."
  echo "    Wait for them to close, or re-run the deploy with allow_live_auction_upgrade"
  echo "    (ALLOW_LIVE_AUCTION_UPGRADE=1) to upgrade anyway; the log will record it."
  return 1
}

# listing_untouched_while_sealed <env> — returns 0 when deploy.sh should leave
# listing alone: on mainnet, its code is unchanged, and auctions are live (or
# the count can't be read). A pre-upgrade snapshot holds every sealed bid in
# plain form and a controller can download it, so none is taken while bids
# are sealed unless the code really changes (which live_auction_guard has
# already stopped unless the operator allowed it).
listing_untouched_while_sealed() {
  local env="$1" built running out live
  [ "$env" = "ic" ] || return 1
  built=$(built_hash listing)
  running=$(running_hash listing -e "$env")
  [ -n "$running" ] && [ "$built" = "$running" ] || return 1
  if out=$(icp canister call listing liveAuctionCount '()' --query -e "$env" 2>&1); then
    live=$(tr -dc '0-9' <<<"${out%%:*}")
    [ "${live:-0}" -gt 0 ] || return 1
  fi
  echo "unchanged, and Bid to List bids are sealed: not stopped, no snapshot taken."
  return 0
}
