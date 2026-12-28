#!/usr/bin/env bash
# Copies the ENCRYPTED vault key files out of the signer's volume into ./backups/.
# That is the Solana vault keys (keys/) and, when it exists, The Big DAM's vault on X Layer (xlayer/).
# The archive is useless without the master key, which is deliberately not in it.
# Run after every new campaign at the latest; daily from cron is better:
#   0 3 * * *  cd /opt/holderflow && ./scripts/signer-backup.sh >> backups/backup.log 2>&1
source "$(dirname "$0")/lib.sh"
need docker
mkdir -p backups
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
file="signer-keys-$stamp.tgz"
docker run --rm --network none -v holderflow-signer_signerdata:/data:ro -v "$ROOT/backups:/out" --user 0 holderflow-services \
  sh -c 'n=$(ls /data/keys 2>/dev/null | wc -l); x=0; [ -f /data/xlayer/big-dam.json ] && x=1; [ "$((n + x))" -gt 0 ] || { echo "No vault keys exist yet; nothing to back up."; exit 3; }; what=""; for item in keys xlayer audit.jsonl; do [ -e "/data/$item" ] && what="$what $item"; done; tar czf "/out/'"$file"'" -C /data $what; echo "$n Solana key file(s) archived"; [ "$x" -eq 1 ] && echo "The X Layer vault (The Big DAM) is in the archive" || echo "No X Layer vault exists yet"'
chmod 600 "backups/$file"
say "Wrote backups/$file"
note "Copy it off this server now (it is encrypted; the master key is not inside):"
note "  scp $(hostname):$ROOT/backups/$file ."
