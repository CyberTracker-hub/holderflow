#!/usr/bin/env bash
# DEVNET ONLY. Keeps a TEST server in step with the main branch of its git remote, so fixes can be
# tried without logging in. Refuses to install or run on mainnet: there, whoever can push to the
# repository would control a server that holds real funds.
#   sudo ./scripts/devnet-autoupdate.sh install    start checking every 5 minutes
#   sudo ./scripts/devnet-autoupdate.sh remove     stop
#   sudo ./scripts/devnet-autoupdate.sh run        check once now
source "$(dirname "$0")/lib.sh"

UNIT=holderflow-autoupdate
LOG=/root/holderflow-update.log

main() {
  local role network
  if [ -f .env.production ]; then
    role=app; network="$(sed -n 's/^NEXT_PUBLIC_SOLANA_NETWORK=//p' .env.production | head -1)"
  elif [ -f .env.signer ]; then
    role=signer; network="$(sed -n 's/^SIGNER_NETWORK=//p' .env.signer | head -1)"
  else
    die "This server is not set up yet (no .env.production or .env.signer)."
  fi
  if [ "$network" != "devnet" ]; then
    # A server that was devnet and is now something else must not keep updating itself.
    [ "${1-}" = "run" ] && command -v systemctl >/dev/null 2>&1 && systemctl disable --now "$UNIT.timer" >/dev/null 2>&1 || true
    die "Automatic updates are for devnet test servers only. This server is on \"$network\"."
  fi

  case "${1-}" in
    install)
      need systemctl
      cat > "/etc/systemd/system/$UNIT.service" <<UNITFILE
[Unit]
Description=HOLDERFLOW devnet test server: follow the main branch
[Service]
Type=oneshot
Environment=HOME=/root COMPOSE_PARALLEL_LIMIT=1
WorkingDirectory=$ROOT
ExecStart=$ROOT/scripts/devnet-autoupdate.sh run
UNITFILE
      cat > "/etc/systemd/system/$UNIT.timer" <<UNITFILE
[Unit]
Description=HOLDERFLOW devnet test server: check for updates
[Timer]
OnBootSec=5min
OnUnitInactiveSec=5min
[Install]
WantedBy=timers.target
UNITFILE
      systemctl daemon-reload
      systemctl enable --now "$UNIT.timer"
      say "This devnet $role server now follows the main branch (checked every 5 minutes)."
      ;;
    remove)
      need systemctl
      systemctl disable --now "$UNIT.timer" >/dev/null 2>&1 || true
      rm -f "/etc/systemd/system/$UNIT.service" "/etc/systemd/system/$UNIT.timer"
      systemctl daemon-reload
      say "Automatic updates are off."
      ;;
    run)
      need git
      exec 9>"/tmp/$UNIT.lock"
      flock -n 9 || { note "An update is already running."; exit 0; }
      git fetch --quiet --depth 1 origin main
      local have want
      have="$(git rev-parse HEAD)"; want="$(git rev-parse FETCH_HEAD)"
      [ "$have" = "$want" ] && exit 0
      {
        printf '\n=== %s  %s -> %s (%s)\n' "$(date -u +%FT%TZ)" "${have:0:7}" "${want:0:7}" "$role"
        # Tracked files only: .env.*, secrets/ and backups/ are untracked and stay as they are.
        git reset --quiet --hard FETCH_HEAD
        if "${AUTOUPDATE_UP:-$ROOT/scripts/$role-up.sh}"; then echo "=== updated to ${want:0:7}"; else echo "=== UPDATE FAILED at ${want:0:7}; the previous containers keep running where they could"; fi
      } >> "${AUTOUPDATE_LOG:-$LOG}" 2>&1
      ;;
    *) die "Usage: devnet-autoupdate.sh install | remove | run" ;;
  esac
}

# The whole file is read before anything runs, because "run" replaces this file on disk.
main "$@"; exit
