#!/usr/bin/env bash
# Makes the signing service burn-only. Run on the SIGNER server.
#   ./scripts/signer-burn-only.sh        shows the current setting
#   ./scripts/signer-burn-only.sh on     the signer never signs a transfer of a vault's tokens to another wallet
#   ./scripts/signer-burn-only.sh off    the signer signs payouts to round recipients again
#
# With "on", tokens a vault has bought can leave it in exactly one way: by being burned. Use it
# together with ./scripts/recipient-mode.sh burn on the app server. Nothing changes until
# ./scripts/signer-up.sh has run.
source "$(dirname "$0")/lib.sh"
[ -f .env.signer ] || die "Run ./scripts/signer-init.sh first."

current="$(sed -n 's/^SIGNER_BURN_ONLY=//p' .env.signer | tail -1)"
choice="${1-}"
if [ -z "$choice" ]; then
  [ "$current" = true ] && say "Burn-only: on" || say "Burn-only: off"
  exit 0
fi
case "$choice" in on) value=true ;; off) value=false ;; *) die "Choose 'on' or 'off'. You wrote: $choice" ;; esac

if grep -q '^SIGNER_BURN_ONLY=' .env.signer; then
  sed -i "s/^SIGNER_BURN_ONLY=.*/SIGNER_BURN_ONLY=$value/" .env.signer
else
  printf '\n# true: never sign a transfer of a vault'"'"'s tokens to another wallet; they can only be burned. Change it with ./scripts/signer-burn-only.sh\nSIGNER_BURN_ONLY=%s\n' "$value" >> .env.signer
fi
say "Burn-only: $choice"
note "Now run ./scripts/signer-up.sh — the change takes effect when it has finished."
