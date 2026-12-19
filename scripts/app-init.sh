#!/usr/bin/env bash
# Run ONCE on the APP server. Asks a few questions and writes .env.production.
#   ./scripts/app-init.sh
source "$(dirname "$0")/lib.sh"
need openssl
[ -e .env.production ] && die ".env.production already exists. Edit it directly, or move it away to start over."

say "App server setup"
ask NETWORK "Network (devnet or mainnet-beta)" "devnet"
case "$NETWORK" in devnet|mainnet-beta) ;; *) die "Network must be devnet or mainnet-beta." ;; esac
ask DOMAIN "Your domain, without https:// (e.g. example.com)"
[[ "$DOMAIN" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]] || die "\"$DOMAIN\" does not look like a domain name."
ask ACME_EMAIL "Email for TLS certificate notices"
ask RPC_URL "Solana RPC address for the servers (https://…, keep this one private)"
[[ "$RPC_URL" == https://* ]] || die "The RPC address must start with https://"
if [ "$NETWORK" = "mainnet-beta" ]; then public_default="https://api.mainnet-beta.solana.com"; else public_default="https://api.devnet.solana.com"; fi
ask BROWSER_RPC_URL "Solana RPC address the website may show to visitors (never a private key)" "$public_default"
[[ "$BROWSER_RPC_URL" == https://* ]] || die "The website's RPC address must start with https:// (press Enter to accept the suggested one)."
ask JUPITER_API_KEY "Jupiter API key (leave empty on devnet)" " "
ask PINATA_JWT "Pinata JWT for image and metadata upload (optional, press Enter to skip)" " "
ask HELIUS_WEBHOOK_SECRET "Helius webhook secret (press Enter to generate one)" "$(random_hex 24)"
ask SIGNER_URL "Signer address from signer-init (http://10.x.x.x:4100)"
[[ "$SIGNER_URL" =~ ^http://(10\.|172\.(1[6-9]|2[0-9]|3[01])\.|192\.168\.|127\.|signer) ]] || die "The signer address must be a private-network address."
if [ "${SIGNER_PAIR-}" = "1" ] && [ -z "${SIGNER_TOKEN-}" ]; then
  [ "$NETWORK" = "mainnet-beta" ] && die "Pairing is not available on mainnet: paste the token from signer-init."
  need curl
  say "Fetching the access token from the signer (one-time pairing)…"
  for _ in $(seq 1 120); do
    # One request per attempt: body, then the status code on the last line.
    answer="$(curl -s -m 8 -w '\n%{http_code}' -X POST "$SIGNER_URL/v1/pair" 2>/dev/null || true)"
    status="$(printf '%s' "$answer" | tail -n 1)"
    if [ "$status" = "200" ]; then
      SIGNER_TOKEN="$(printf '%s' "$answer" | sed -n 's/.*"token":"\([0-9a-f]\{32,\}\)".*/\1/p')"
      break
    fi
    # 410: the window is closed or already used. Waiting will not help.
    [ "$status" = "410" ] && die "The signer's pairing window is closed or was already used. Set up a fresh signer, or paste the token by hand."
    sleep 15
  done
  [ -n "$SIGNER_TOKEN" ] || die "The signer at $SIGNER_URL did not answer within 30 minutes."
  note "Paired."
fi
ask SIGNER_TOKEN "Signer token from signer-init"
[ "${#SIGNER_TOKEN}" -ge 32 ] || die "That token is too short; copy it exactly as signer-init printed it."
ask OWNER_WALLET "Your own Solana wallet address (becomes the OWNER of the operator console)"
[[ "$OWNER_WALLET" =~ ^[1-9A-HJ-NP-Za-km-z]{32,44}$ ]] || die "That is not a Solana address."
ask MAX_ROUND_SOL "Largest single round, in SOL (must not exceed the signer's limit)" "5"
# Test installations may start with execution on. It spends devnet SOL only, which has no value.
EXECUTION=false
if [ "${DEVNET_EXECUTION-}" = "1" ]; then
  [ "$NETWORK" = "devnet" ] || die "DEVNET_EXECUTION only applies to devnet. On mainnet, turn spending on by hand as LANSERING.md describes."
  EXECUTION=true
fi

umask 077
cat > .env.production <<ENV
# HOLDERFLOW app server. Written by scripts/app-init.sh. Never commit or share this file.
NODE_ENV=production
LOG_LEVEL=info

# --- Addresses ---------------------------------------------------------------------
APP_DOMAIN=$DOMAIN
API_DOMAIN=api.$DOMAIN
ADMIN_DOMAIN=admin.$DOMAIN
ACME_EMAIL=$ACME_EMAIL
NEXT_PUBLIC_APP_URL=https://$DOMAIN
NEXT_PUBLIC_API_URL=https://api.$DOMAIN
ADMIN_APP_URL=https://admin.$DOMAIN

# --- Solana ------------------------------------------------------------------------
NEXT_PUBLIC_SOLANA_NETWORK=$NETWORK
SOLANA_RPC_URL=$RPC_URL
SOLANA_RPC_FALLBACK_URL=
# Compiled into the website: anyone can read it. Use a public endpoint or a key locked to your domain.
NEXT_PUBLIC_SOLANA_RPC_URL=$BROWSER_RPC_URL

# --- Integrations ------------------------------------------------------------------
JUPITER_API_URL=https://api.jup.ag/swap/v2
JUPITER_API_KEY=$(echo "$JUPITER_API_KEY" | tr -d ' ')
# Lets "Launch a token" upload the image and metadata. Empty: creators paste their own metadata link.
PINATA_JWT=$(echo "$PINATA_JWT" | tr -d ' ')
HELIUS_API_KEY=
# Use exactly this value as the webhook's authHeader in the Helius dashboard.
HELIUS_WEBHOOK_SECRET=$HELIUS_WEBHOOK_SECRET

# --- Signing service (runs on its own server) -----------------------------------------
SIGNER_PROVIDER=remote
SIGNER_SERVICE_URL=$SIGNER_URL
SIGNER_AUTH_TOKEN=$SIGNER_TOKEN

# --- Secrets generated for this server ------------------------------------------------
SESSION_SECRET=$(random_base64 48)
POSTGRES_PASSWORD=$(random_hex 24)
REDIS_PASSWORD=$(random_hex 24)

# --- Operators ----------------------------------------------------------------------
ADMIN_WALLETS=$OWNER_WALLET:OWNER

# --- Spending switches: everything is OFF until you turn it on (see LANSERING.md) -------
DISTRIBUTION_EXECUTION_ENABLED=$EXECUTION
MAINNET_EXECUTION_ENABLED=false
MAINNET_EXECUTION_ACK=

# --- Limits -------------------------------------------------------------------------
MAX_ROUND_SOL=$MAX_ROUND_SOL
# No ceiling per 24 hours. Put a number here (in SOL) to add one.
MAX_DAILY_SOL=unlimited
MAX_SLIPPAGE_BPS=300
MAX_PRICE_IMPACT_BPS=500
OPERATIONAL_RESERVE_SOL=0.02
MAX_PRIORITY_FEE_MICROLAMPORTS=200000
WORKER_CONCURRENCY=5
DEMO_MODE=false
ENV
chmod 600 .env.production

say "Wrote .env.production"
note "DNS: point $DOMAIN, api.$DOMAIN and admin.$DOMAIN at this server's public IP before the next step."
note "Then:  ./scripts/app-up.sh"
