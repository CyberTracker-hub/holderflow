#!/usr/bin/env bash
# Chooses who campaigns pay. Run on the APP server.
#   ./scripts/recipient-mode.sh            shows the current choice
#   ./scripts/recipient-mode.sh holders    every wallet holding a campaign's token is paid, in proportion to its balance
#   ./scripts/recipient-mode.sh enrolled   only wallets that enrolled on the site are paid
# The choice is written to .env.production. Nothing changes until ./scripts/app-up.sh has run.
source "$(dirname "$0")/lib.sh"
[ -f .env.production ] || die "Run ./scripts/app-init.sh first."

current="$(sed -n 's/^RECIPIENT_MODE=//p' .env.production | tail -1)"
current="${current:-enrolled}"
mode="${1-}"
if [ -z "$mode" ]; then
  say "Campaigns currently pay: $current"
  exit 0
fi
case "$mode" in holders | enrolled) ;; *) die "Choose 'holders' or 'enrolled'. You wrote: $mode" ;; esac

if [ "$mode" = holders ]; then
  # Paying holders needs a signing service that understands one amount per recipient. An older
  # one would refuse every payout, so this is checked before anything is switched.
  need curl
  signer="$(sed -n 's/^SIGNER_SERVICE_URL=//p' .env.production | tail -1)"
  [ -n "$signer" ] || die "SIGNER_SERVICE_URL is missing from .env.production."
  health="$(curl -s -m 8 "$signer/health" 2>/dev/null || true)"
  [ -n "$health" ] || die "The signer did not answer at $signer. Check that it is running (on the signer server: ./scripts/signer-up.sh) and try again."
  case "$health" in
    *planned-amounts*) ;;
    *) die "The signer runs an older version. On the SIGNER server run:  git pull && ./scripts/signer-up.sh   Then run this again." ;;
  esac
fi

if grep -q '^RECIPIENT_MODE=' .env.production; then
  sed -i "s/^RECIPIENT_MODE=.*/RECIPIENT_MODE=$mode/" .env.production
else
  printf '\n# Who campaigns pay: "enrolled" or "holders". Change it with ./scripts/recipient-mode.sh\nRECIPIENT_MODE=%s\n' "$mode" >> .env.production
fi
say "Campaigns will pay: $mode"
note "Now run ./scripts/app-up.sh — the change takes effect when it has finished."
