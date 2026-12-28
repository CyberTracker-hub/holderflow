#!/usr/bin/env bash
# Prints one line that identifies the settings a website image is built with. GitHub computes
# it when it builds the images and the server computes it from .env.production; an image is
# only used when the two are the same, so a site never runs with other settings than its server.
#   ./scripts/settings-hash.sh                reads the values from the environment
#   ./scripts/settings-hash.sh .env.production   reads them from a file
set -euo pipefail
value() {
  local name="$1" fallback="${2:-}" found=""
  if [ -n "${FILE:-}" ]; then
    # The last assignment wins; a trailing comment and surrounding quotes are not part of the value.
    found="$(sed -n "s/^${name}=//p" "$FILE" | tail -1 | sed -e 's/[[:space:]]\+#.*$//' -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/" -e 's/[[:space:]]*$//')"
  else
    found="${!name:-}"
  fi
  printf '%s' "${found:-$fallback}"
}
FILE="${1:-}"
[ -z "$FILE" ] || [ -f "$FILE" ] || { echo "No such file: $FILE" >&2; exit 1; }
{
  printf 'app=%s\n' "$(value NEXT_PUBLIC_APP_URL)"
  printf 'api=%s\n' "$(value NEXT_PUBLIC_API_URL)"
  printf 'network=%s\n' "$(value NEXT_PUBLIC_SOLANA_NETWORK)"
  printf 'rpc=%s\n' "$(value NEXT_PUBLIC_SOLANA_RPC_URL)"
  printf 'mode=%s\n' "$(value RECIPIENT_MODE enrolled)"
  printf 'refunds=%s\n' "$(value CREATOR_REFUNDS_ENABLED false)"
  printf 'main=%s\n' "$(value MAIN_TOKEN_MINT)"
  printf 'share=%s\n' "$(value CENTRAL_FEE_SHARE_BPS 2000)"
  printf 'verify=%s\n' "$(value NEXT_PUBLIC_VERIFY_RPC_URLS)"
  printf 'igloo=%s\n' "$(value IGLOO_DOMAIN)"
  printf 'iglooapi=%s\n' "$(value IGLOO_API_DOMAIN)"
  printf 'xonly=%s\n' "$(value NEXT_PUBLIC_XLAYER_ONLY 1)"
} | sha256sum | cut -c1-32
