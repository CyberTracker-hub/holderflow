#!/usr/bin/env bash
# Sets the platform's main token. Run on the APP server.
#   ./scripts/main-token.sh                 shows the current setting
#   ./scripts/main-token.sh <mint address>  sets the main token
#
# The main token's campaign vault is the central vault. The main token locks 100% of its
# creator fees to it; every other coin's "lock fees" button sends CENTRAL_FEE_SHARE_BPS there (default 20%) and the rest to the
# coin's own vault. Until a main token is set AND registered on the site, the button refuses
# to lock anything, because Pump.fun makes a lock permanent.
#
# Set this BEFORE anyone locks fees, and do not change it afterwards: coins that already
# locked keep paying the vault they locked to. Nothing changes until ./scripts/app-up.sh has run.
source "$(dirname "$0")/lib.sh"
[ -f .env.production ] || die "Run ./scripts/app-init.sh first."

current="$(sed -n 's/^MAIN_TOKEN_MINT=//p' .env.production | tail -1)"
mint="${1-}"
if [ -z "$mint" ]; then
  say "Main token: ${current:-not set}"
  exit 0
fi
case "$mint" in
  *[!1-9A-HJ-NP-Za-km-z]*) die "That is not a Solana address: $mint" ;;
esac
[ "${#mint}" -ge 32 ] && [ "${#mint}" -le 44 ] || die "That is not a Solana address: $mint"
if [ -n "$current" ] && [ "$current" != "$mint" ]; then
  note "The main token is currently $current."
  note "Coins that already locked their fees keep paying that token's vault. Changing it only affects coins that lock from now on."
  [ "${2-}" = "--change" ] || die "To change it anyway, run:  ./scripts/main-token.sh $mint --change"
fi

if grep -q '^MAIN_TOKEN_MINT=' .env.production; then
  sed -i "s/^MAIN_TOKEN_MINT=.*/MAIN_TOKEN_MINT=$mint/" .env.production
else
  printf '\n# The main token; its campaign vault is the central vault. Change it with ./scripts/main-token.sh\nMAIN_TOKEN_MINT=%s\n' "$mint" >> .env.production
fi
say "Main token set to: $mint"
note "Now run ./scripts/app-up.sh — the change takes effect when it has finished."
note "Then register the token on the site (if it is not already) and lock its fees with the button on its page."
