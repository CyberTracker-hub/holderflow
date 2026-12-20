#!/usr/bin/env bash
# Builds and starts (or updates) everything on the APP server, then runs the preflight check.
#   ./scripts/app-up.sh
source "$(dirname "$0")/lib.sh"
need docker
[ -f .env.production ] || die "Run ./scripts/app-init.sh first."
# Building the images side by side runs small servers out of memory.
export COMPOSE_PARALLEL_LIMIT="${COMPOSE_PARALLEL_LIMIT:-1}"
compose() { docker compose --env-file .env.production -f infrastructure/deployment/compose.app.yml "$@"; }
browser_rpc="$(sed -n 's/^NEXT_PUBLIC_SOLANA_RPC_URL=//p' .env.production | head -1)"
[[ "$browser_rpc" == https://* ]] || die "NEXT_PUBLIC_SOLANA_RPC_URL in .env.production must be an https:// address. It is compiled into the website, so never put a private key there."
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
# Right after a start some services have not reported in yet, so a failed first pass is
# checked again before it is called a problem.
for attempt in 1 2 3; do
  if out="$("$ROOT/scripts/preflight.sh" "$@" 2>&1)"; then printf '%s\n' "$out"; exit 0; fi
  [ "$attempt" = 3 ] || { note "Not everything has reported in yet; checking again in 20 seconds…"; sleep 20; }
done
printf '%s\n' "$out"
die "Preflight found problems. Nothing has been spent; fix them and run ./scripts/app-up.sh again."
