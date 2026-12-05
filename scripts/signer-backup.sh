#!/usr/bin/env bash
# Copies the ENCRYPTED vault key files out of the signer's volume into ./backups/.
# The archive is useless without the master key, which is deliberately not in it.
# Run after every new campaign at the latest; daily from cron is better:
#   0 3 * * *  cd /opt/holderflow && ./scripts/signer-backup.sh >> backups/backup.log 2>&1
source "$(dirname "$0")/lib.sh"
need docker
mkdir -p backups
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
file="signer-keys-$stamp.tgz"
docker run --rm --network none -v holderflow-signer_signerdata:/data:ro -v "$ROOT/backups:/out" --user 0 holderflow-services \
  sh -c 'n=$(ls /data/keys 2>/dev/null | wc -l); [ "$n" -gt 0 ] || { echo "No vault keys exist yet; nothing to back up."; exit 3; }; tar czf "/out/'"$file"'" -C /data keys audit.jsonl 2>/dev/null || tar czf "/out/'"$file"'" -C /data keys; echo "$n key file(s) archived"'
chmod 600 "backups/$file"
say "Wrote backups/$file"
note "Copy it off this server now (it is encrypted; the master key is not inside):"
note "  scp $(hostname):$ROOT/backups/$file ."
