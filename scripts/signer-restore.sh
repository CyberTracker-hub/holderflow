#!/usr/bin/env bash
# Restores vault keys from a backup made by signer-backup.sh onto a freshly initialised signer server.
#   sudo ./scripts/signer-restore.sh backups/signer-keys-<date>.tgz
# You need the ORIGINAL master key (the one written down when the old server was set up).
source "$(dirname "$0")/lib.sh"
need docker
archive="${1-}"
[ -f "$archive" ] || die "Give the backup file: ./scripts/signer-restore.sh backups/signer-keys-<date>.tgz"
[ -f .env.signer ] || die "Run ./scripts/signer-init.sh first, then this script."
compose() { docker compose --env-file .env.signer -f infrastructure/deployment/compose.signer.yml "$@"; }

ask OLD_MASTER_KEY "The ORIGINAL master key (from when the old signer was set up)"
[ "$(printf '%s' "$OLD_MASTER_KEY" | base64 -d 2>/dev/null | wc -c)" -eq 32 ] || die "That is not a master key (it should be 44 characters ending in =)."

compose build signer >/dev/null
compose down >/dev/null 2>&1 || true
docker volume create holderflow-signer_signerdata >/dev/null
abs="$(cd "$(dirname "$archive")" && pwd)/$(basename "$archive")"
# Keys already on this server are never overwritten. The one exception is a repeat of this same
# restore (for example after a mistyped master key): then the files are identical and only the key changes.
state="$(docker run --rm --network none -v holderflow-signer_signerdata:/data:ro -v "$abs:/backup.tgz:ro" --user 0 holderflow-services sh -c '
  have="$(ls /data/keys 2>/dev/null | sort)"; want="$(tar tzf /backup.tgz | sed -n "s|^keys/\\(.*\\.json\\)$|\\1|p" | sort)"
  if [ -z "$have" ]; then echo empty; elif [ "$have" = "$want" ]; then echo same; else echo different; fi')"
[ "$state" != "different" ] || die "This server already holds other vault keys. Restoring over them is refused."

umask 077
chmod 600 secrets/signer_master.key 2>/dev/null || true
printf '%s\n' "$OLD_MASTER_KEY" > secrets/signer_master.key
chown 1000:1000 secrets/signer_master.key 2>/dev/null || true
chmod 400 secrets/signer_master.key

if [ "$state" = "empty" ]; then
  docker run --rm --network none -v holderflow-signer_signerdata:/data -v "$abs:/backup.tgz:ro" --user 0 holderflow-services \
    sh -c 'tar xzf /backup.tgz -C /data && chown -R node:node /data && chmod 700 /data/keys && { [ ! -d /data/xlayer ] || chmod 700 /data/xlayer; } && ls /data/keys | wc -l' | { read -r n; say "Restored $n key file(s)."; }
else
  say "The key files are already in place; trying them with the master key you gave."
fi

# The signer refuses to start unless the master key opens every key on disk.
"$ROOT/scripts/signer-up.sh"
