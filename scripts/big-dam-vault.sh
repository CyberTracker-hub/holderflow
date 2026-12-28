#!/usr/bin/env bash
# The Big DAM's vault on X Layer. Run on the APP server.
#   ./scripts/big-dam-vault.sh            shows the vault, or makes it if there is none
#
# The vault's key is made inside the signing service and never leaves it. This script only asks
# the signer for the vault's ADDRESS and writes it to .env.production as XLAYER_BIG_DAM_ADDRESS.
#
# That address is written into every token launched on the site, and nobody here can change it
# for a token afterwards. So: make the vault, BACK UP THE SIGNER, and only then open launching.
source "$(dirname "$0")/lib.sh"
need curl
[ -f .env.production ] || die "Run ./scripts/app-init.sh first."
value_of() { sed -n "s/^$1=//p" .env.production | tail -1; }

signer="$(value_of SIGNER_SERVICE_URL)"
token="$(value_of SIGNER_AUTH_TOKEN)"
[ -n "$signer" ] || die "SIGNER_SERVICE_URL is missing from .env.production."
[ -n "$token" ] || die "SIGNER_AUTH_TOKEN is missing from .env.production."

health="$(curl -fsS --max-time 10 "$signer/health")" || die "The signing server did not answer at $signer."
case "$health" in
  *xlayer-vault*) ;;
  *) die "The signing server runs an older version without the X Layer vault. On the SIGNER server: git pull, then ./scripts/signer-up.sh. Then run this again." ;;
esac

answer="$(curl -fsS --max-time 20 -X POST -H "Authorization: Bearer $token" "$signer/v1/x/vault")" || die "The signing server refused to make or show the vault. Is it halted?"
address="$(printf '%s' "$answer" | sed -n 's/.*"address":"\(0x[0-9a-fA-F]\{40\}\)".*/\1/p')"
[ -n "$address" ] || die "The signing server's answer held no address."

current="$(value_of XLAYER_BIG_DAM_ADDRESS)"
lower() { printf '%s' "$1" | tr 'A-F' 'a-f'; }
if [ -n "$current" ] && [ "$(lower "$current")" != "$(lower "$address")" ]; then
  note "XLAYER_BIG_DAM_ADDRESS is now: $current"
  note "The signer's vault is:        $address"
  note "Tokens already launched keep paying the address they were launched with. Changing it only affects tokens launched from now on."
  [ "${1-}" = "--change" ] || die "To switch to the signer's vault anyway, run:  ./scripts/big-dam-vault.sh --change"
fi

if grep -q '^XLAYER_BIG_DAM_ADDRESS=' .env.production; then
  sed -i "s/^XLAYER_BIG_DAM_ADDRESS=.*/XLAYER_BIG_DAM_ADDRESS=$address/" .env.production
else
  printf '\n# The Big DAM on X Layer: the vault the signing service holds. Set with ./scripts/big-dam-vault.sh\nXLAYER_BIG_DAM_ADDRESS=%s\n' "$address" >> .env.production
fi

say "The Big DAM's vault: $address"
note "1. On the SIGNER server, back it up NOW:  ./scripts/signer-backup.sh   and copy the file off the server."
note "   Without that backup and the master key, OKB sent to the vault is lost if the signer's disk is."
note "2. Here:  ./scripts/app-up.sh   The site then shows this address as The Big DAM, and launching opens."
note "The vault only gathers until the buyback is switched on. See docs/BIG-DAM-VAULT.md."
