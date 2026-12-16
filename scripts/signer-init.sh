#!/usr/bin/env bash
# Run ONCE on the SIGNER server. Creates the master key, the access token and .env.signer.
#   sudo ./scripts/signer-init.sh
source "$(dirname "$0")/lib.sh"
need openssl
[ -e .env.signer ] && die ".env.signer already exists. This server is already set up; a new master key would make every existing vault key unreadable."
[ -e secrets/signer_master.key ] && die "secrets/signer_master.key already exists. Not overwriting it."

say "Signing service setup"
ask SIGNER_NETWORK "Network (devnet or mainnet-beta)" "devnet"
case "$SIGNER_NETWORK" in devnet|mainnet-beta) ;; *) die "Network must be devnet or mainnet-beta." ;; esac
ask SIGNER_RPC_URL "Solana RPC address for the signer (https://…)"
[[ "$SIGNER_RPC_URL" == https://* ]] || die "The RPC address must start with https://"
ask SIGNER_BIND_IP "This server's PRIVATE network IP (the app server will call it here, e.g. 10.0.0.3)"
if [ "$SIGNER_BIND_IP" = "auto" ]; then SIGNER_BIND_IP="$(private_ip)" || die "No private network address (10.x) found on this server."; fi
[[ "$SIGNER_BIND_IP" =~ ^(10\.|172\.(1[6-9]|2[0-9]|3[01])\.|192\.168\.|127\.) ]] || die "$SIGNER_BIND_IP is not a private address. The signer must never listen on a public IP."
ask SIGNER_MAX_TX_SOL "Largest single transaction the signer will sign, in SOL" "5"

SIGNER_MAINNET_ACK=""
if [ "$SIGNER_NETWORK" = "mainnet-beta" ]; then
  say "This signer will sign transactions that move real SOL."
  ask MAINNET_CONFIRM "Type I_UNDERSTAND_THIS_SIGNS_REAL_SOL to confirm"
  [ "$MAINNET_CONFIRM" = "I_UNDERSTAND_THIS_SIGNS_REAL_SOL" ] || die "Not confirmed."
  SIGNER_MAINNET_ACK="$MAINNET_CONFIRM"
fi

# Unattended test installations: the app server fetches the access token itself, once, over
# the private network (see POST /v1/pair in apps/signer). Never on mainnet.
if [ "${SIGNER_PAIRING-}" = "1" ] && [ "$SIGNER_NETWORK" = "mainnet-beta" ]; then die "Pairing is not available on mainnet: carry the token to the app server yourself."; fi

umask 077
mkdir -p secrets backups
MASTER_KEY="$(random_base64 32)"
AUTH_TOKEN="$(random_hex 32)"
printf '%s\n' "$MASTER_KEY" > secrets/signer_master.key
printf '%s\n' "$AUTH_TOKEN" > secrets/signer_auth.token
# The container runs as uid 1000 and must be the only reader.
chown 1000:1000 secrets/signer_master.key secrets/signer_auth.token 2>/dev/null || note "(could not chown the secret files to uid 1000 — run this script with sudo)"
chmod 400 secrets/signer_master.key secrets/signer_auth.token

cat > .env.signer <<ENV
# Signing service. Secrets are NOT in this file: they are in ./secrets/ and mounted as files.
SIGNER_NETWORK=$SIGNER_NETWORK
SIGNER_MAINNET_ACK=$SIGNER_MAINNET_ACK
SOLANA_RPC_URL=$SIGNER_RPC_URL
SIGNER_BIND_IP=$SIGNER_BIND_IP
# Largest single transaction. Must be at least MAX_ROUND_SOL on the app server.
SIGNER_MAX_TX_SOL=$SIGNER_MAX_TX_SOL
# Rolling 24-hour ceiling per vault. "unlimited" switches it off.
SIGNER_MAX_DAILY_SOL=unlimited
SIGNER_MAX_PRIORITY_FEE_MICROLAMPORTS=200000
ENV
chmod 600 .env.signer

if [ "${SIGNER_PAIRING-}" = "1" ]; then
  : > .pairing-requested
  say "Done (unattended test installation)."
  note "The master key is in secrets/signer_master.key on this server and was not printed."
  note "The app server will fetch the access token once from http://$SIGNER_BIND_IP:4100 within two hours of start."
  note "Start the signer:  sudo ./scripts/signer-up.sh"
  exit 0
fi

say "Done. Two things to do NOW:"
cat <<MSG

  1. WRITE DOWN THE MASTER KEY and keep it somewhere that is not this server
     (a password manager, or paper in a safe). Without it, a backup of the vault
     keys cannot be opened and the money in every vault is lost for good.
     It is shown once:

         $MASTER_KEY

  2. The app server needs these two values (scripts/app-init.sh asks for them):

         Signer address:  http://$SIGNER_BIND_IP:4100
         Signer token:    $AUTH_TOKEN

  Then start the signer:  sudo ./scripts/signer-up.sh
MSG
