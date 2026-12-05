#!/usr/bin/env bash
# Checks the running deployment against the live services it uses. Reads only.
#   ./scripts/preflight.sh            connectivity and configuration
#   ./scripts/preflight.sh <mint>     also checks one token end to end
source "$(dirname "$0")/lib.sh"
need docker
docker compose --env-file .env.production -f infrastructure/deployment/compose.app.yml exec -T -w /repo/apps/worker api /repo/node_modules/.bin/tsx src/preflight.ts "$@"
