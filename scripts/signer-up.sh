#!/usr/bin/env bash
# Builds and starts (or updates) the signing service on the SIGNER server.
#   sudo ./scripts/signer-up.sh
source "$(dirname "$0")/lib.sh"
need docker
[ -f .env.signer ] || die "Run ./scripts/signer-init.sh first."
compose() { docker compose --env-file .env.signer -f infrastructure/deployment/compose.signer.yml "$@"; }
compose up -d --build
say "Waiting for the signer to report healthy…"
for _ in $(seq 1 40); do
  status="$(docker inspect --format '{{.State.Health.Status}}' "$(compose ps -q signer)" 2>/dev/null || echo starting)"
  [ "$status" = "healthy" ] && { say "Signer is running."; compose logs --tail 3 signer; exit 0; }
  sleep 3
done
compose logs --tail 40 signer | grep -v '^signer-1  |  *\(at \|throw \|\^\)' | sort -u | tail -12
die "The signer did not become healthy. The log above says why."
