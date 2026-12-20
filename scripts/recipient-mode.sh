#!/usr/bin/env bash
# Chooses what a vault does with the tokens it buys. Run on the APP server.
#   ./scripts/recipient-mode.sh            shows the current choice
#   ./scripts/recipient-mode.sh burn       nothing is handed out: the vault buys, locks and burns (Seal / Fracture)
#   ./scripts/recipient-mode.sh holders    every wallet holding a campaign's token is paid, in proportion to its balance
#   ./scripts/recipient-mode.sh enrolled   only wallets that enrolled on the site are paid
# The choice is written to .env.production. Nothing changes until ./scripts/app-up.sh has run.
source "$(dirname "$0")/lib.sh"
[ -f .env.production ] || die "Run ./scripts/app-init.sh first."

current="$(sed -n 's/^RECIPIENT_MODE=//p' .env.production | tail -1)"
current="${current:-enrolled}"
mode="${1-}"
if [ -z "$mode" ]; then
  say "Current mode: $current"
  exit 0
fi
case "$mode" in burn | holders | enrolled) ;; *) die "Choose 'burn', 'holders' or 'enrolled'. You wrote: $mode" ;; esac

if [ "$mode" = holders ] || [ "$mode" = burn ]; then
  # Both need a signing service that knows the instruction: one amount per recipient for
  # holders, a burn for burn. An older one would refuse, so this is checked before the switch.
  feature=planned-amounts
  [ "$mode" = burn ] && feature='"burn"'
  need curl
  signer="$(sed -n 's/^SIGNER_SERVICE_URL=//p' .env.production | tail -1)"
  [ -n "$signer" ] || die "SIGNER_SERVICE_URL is missing from .env.production."
  health="$(curl -s -m 8 "$signer/health" 2>/dev/null || true)"
  [ -n "$health" ] || die "The signer did not answer at $signer. Check that it is running (on the signer server: ./scripts/signer-up.sh) and try again."
  case "$health" in
    *$feature*) ;;
    *) die "The signer runs an older version. On the SIGNER server run:  git pull && ./scripts/signer-up.sh   Then run this again." ;;
  esac
fi

if grep -q '^RECIPIENT_MODE=' .env.production; then
  sed -i "s/^RECIPIENT_MODE=.*/RECIPIENT_MODE=$mode/" .env.production
else
  printf '\n# What vaults do with what they buy: "burn", "holders" or "enrolled". Change it with ./scripts/recipient-mode.sh\nRECIPIENT_MODE=%s\n' "$mode" >> .env.production
fi
say "Mode set to: $mode"
note "Now run ./scripts/app-up.sh — the change takes effect when it has finished."
