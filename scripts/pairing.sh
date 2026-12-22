#!/usr/bin/env bash
# Coins paired with something other than SOL (USDC, PUMP, ...). Run on the APP server.
#   ./scripts/pairing.sh           shows the current setting
#   ./scripts/pairing.sh test      on, but only the OWNER wallet can launch or register a paired coin
#   ./scripts/pairing.sh public    on for everyone
#   ./scripts/pairing.sh off       off: only SOL-paired coins, exactly as before
# The choice is written to .env.production. Nothing changes until ./scripts/app-up.sh has run.
source "$(dirname "$0")/lib.sh"
[ -f .env.production ] || die "Run ./scripts/app-init.sh first."

value_of() { sed -n "s/^$1=//p" .env.production | tail -1; }
enabled="$(value_of PAIRING_ENABLED)"; enabled="${enabled:-false}"
access="$(value_of PAIRING_ACCESS)"; access="${access:-owner}"
if [ "$enabled" != true ]; then current=off; elif [ "$access" = public ]; then current=public; else current=test; fi

mode="${1-}"
if [ -z "$mode" ]; then
  say "Pairing is: $current"
  exit 0
fi
case "$mode" in off | test | public) ;; *) die "Choose 'test', 'public' or 'off'. You wrote: $mode" ;; esac

if [ "$mode" != off ]; then
  # A paired coin needs three things that a SOL coin does not. Each is checked before the switch.
  [ -n "$(value_of JUPITER_API_KEY)" ] || die "JUPITER_API_KEY is missing from .env.production. Pair tokens are exchanged for SOL through Jupiter."
  [ -n "$(value_of MAIN_TOKEN_MINT)" ] || die "MAIN_TOKEN_MINT is missing from .env.production. The central vault is what exchanges pair tokens."
  owners="$(value_of ADMIN_WALLETS | tr ',' '\n' | grep -c ':OWNER$' || true)"
  [ "$mode" = public ] || [ "${owners:-0}" -ge 1 ] || die "ADMIN_WALLETS in .env.production names no OWNER wallet, so nobody could use the test phase."
  need curl
  signer="$(value_of SIGNER_SERVICE_URL)"
  [ -n "$signer" ] || die "SIGNER_SERVICE_URL is missing from .env.production."
  health="$(curl -s -m 8 "$signer/health" 2>/dev/null || true)"
  [ -n "$health" ] || die "The signer did not answer at $signer. Check that it is running (on the signer server: ./scripts/signer-up.sh) and try again."
  case "$health" in
    *pair-tokens*) ;;
    *) die "The signer runs an older version that does not know pair tokens. Update the SIGNER server first, then run this again." ;;
  esac
fi
if [ "$mode" = public ]; then
  [ "$current" = test ] || die "Run the test phase first:  ./scripts/pairing.sh test   Open it to everyone only after a real paired coin has gone through a whole round."
  note "This lets anyone launch a paired coin and lock its creator fees to a vault. A lock cannot be undone."
  ask PAIRING_CONFIRM "Type OPEN to continue"
  [ "${PAIRING_CONFIRM-}" = OPEN ] || die "Not confirmed. Nothing was changed."
fi

set_value() {
  if grep -q "^$1=" .env.production; then sed -i "s/^$1=.*/$1=$2/" .env.production; else printf '%s=%s\n' "$1" "$2" >> .env.production; fi
}
grep -q '^PAIRING_ENABLED=' .env.production || printf '\n# Coins paired with something other than SOL. Change it with ./scripts/pairing.sh\n' >> .env.production
case "$mode" in
  off) set_value PAIRING_ENABLED false; set_value PAIRING_ACCESS owner ;;
  test) set_value PAIRING_ENABLED true; set_value PAIRING_ACCESS owner ;;
  public) set_value PAIRING_ENABLED true; set_value PAIRING_ACCESS public ;;
esac
say "Pairing set to: $mode (was: $current)"
note "Now run  ./scripts/app-up.sh  for it to take effect."
[ "$mode" = off ] || note "The list of pairs is checked in the background after the start. It takes a few minutes."
