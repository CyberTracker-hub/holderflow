#!/usr/bin/env bash
# Builds and starts (or updates) everything on the APP server, then runs the preflight check.
#   ./scripts/app-up.sh           builds the images here, on this server
#   ./scripts/app-up.sh --pull    fetches the images GitHub built for exactly this version (much faster)
source "$(dirname "$0")/lib.sh"
need docker
[ -f .env.production ] || die "Run ./scripts/app-init.sh first."
# Building the images side by side runs small servers out of memory.
export COMPOSE_PARALLEL_LIMIT="${COMPOSE_PARALLEL_LIMIT:-1}"
# The Igloo site runs next to the main site only when a domain is set for it.
igloo_domain="$(sed -n 's/^IGLOO_DOMAIN=//p' .env.production | head -1)"
[ -n "$igloo_domain" ] && export COMPOSE_PROFILES="igloo"
# The Igloo site reads the API under its own name. Without it the site would be built to call nothing.
if [ -n "$igloo_domain" ]; then
  igloo_api="$(sed -n 's/^IGLOO_API_DOMAIN=//p' .env.production | head -1)"
  [ -n "$igloo_api" ] || die "IGLOO_DOMAIN is set but IGLOO_API_DOMAIN is not. Add this line to .env.production and run again:  IGLOO_API_DOMAIN=api.$igloo_domain   (that name must point at this server)"
fi
compose() { docker compose --env-file .env.production -f infrastructure/deployment/compose.app.yml "$@"; }
browser_rpc="$(sed -n 's/^NEXT_PUBLIC_SOLANA_RPC_URL=//p' .env.production | head -1)"
[[ "$browser_rpc" == https://* ]] || die "NEXT_PUBLIC_SOLANA_RPC_URL in .env.production must be an https:// address. It is compiled into the website, so never put a private key there."
if [ "${1:-}" = "--pull" ]; then
  shift
  # Images built by GitHub (.github/workflows/images.yml), named by the commit they were built from.
  # An image is used only if it was built from this exact version and, for the websites, with
  # the same settings as this server's .env.production. Otherwise nothing is changed.
  registry="${HF_REGISTRY:-ghcr.io/cybertracker-hub}"
  version="$(git rev-parse HEAD)"
  settings="$("$ROOT/scripts/settings-hash.sh" .env.production)"
  names="services web admin"
  [ -n "$igloo_domain" ] && names="$names igloo"
  for name in $names; do
    remote="$registry/holderflow-$name:$version"
    docker pull -q "$remote" >/dev/null || die "GitHub has no image of $name for this version yet ($version). Either its build has not finished (the Actions tab of the repository), or the package is not public on GitHub (Packages > the package > Package settings > Change visibility). Or run ./scripts/app-up.sh without --pull."
    if [ "$name" != services ]; then
      built="$(docker inspect --format '{{ index .Config.Labels "holderflow.settings" }}' "$remote")"
      [ "$built" = "$settings" ] || die "The $name image was built with other settings than this server's .env.production. Set the same values as repository variables on GitHub and build again, or run ./scripts/app-up.sh without --pull."
    fi
  done
  for name in $names; do docker tag "$registry/holderflow-$name:$version" "holderflow-$name"; done
  compose up -d --no-build
else
  compose up -d --build
fi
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
