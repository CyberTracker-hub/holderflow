#!/usr/bin/env bash
# Builds and starts (or updates) everything on the APP server, then runs the preflight check.
#   ./scripts/app-up.sh
source "$(dirname "$0")/lib.sh"
need docker
[ -f .env.production ] || die "Run ./scripts/app-init.sh first."
compose() { docker compose --env-file .env.production -f infrastructure/deployment/compose.app.yml "$@"; }
compose up -d --build
say "Waiting for the API…"
for _ in $(seq 1 60); do
  status="$(docker inspect --format '{{.State.Health.Status}}' "$(compose ps -q api)" 2>/dev/null || echo starting)"
  [ "$status" = "healthy" ] && break
  sleep 3
done
[ "${status:-}" = "healthy" ] || { compose logs --tail 40 api | grep -v '^api-1  |     at ' ; die "The API did not start. The log above says why."; }
for service in worker indexer; do
  for _ in $(seq 1 20); do
    status="$(docker inspect --format '{{.State.Health.Status}}' "$(compose ps -q "$service")" 2>/dev/null || echo starting)"
    [ "$status" = "healthy" ] && break
    sleep 3
  done
  [ "$status" = "healthy" ] || { compose logs --tail 30 "$service"; die "The $service did not become ready. The log above says why."; }
done
say "Running the preflight check"
"$ROOT/scripts/preflight.sh" "$@" || die "Preflight found problems. Nothing has been spent; fix them and run ./scripts/app-up.sh again."
