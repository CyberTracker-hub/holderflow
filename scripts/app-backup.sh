#!/usr/bin/env bash
# Dumps the database into ./backups/. Run daily from cron:
#   15 3 * * *  cd /opt/holderflow && ./scripts/app-backup.sh >> backups/backup.log 2>&1
source "$(dirname "$0")/lib.sh"
need docker
mkdir -p backups
file="backups/db-$(date -u +%Y%m%dT%H%M%SZ).sql.gz"
docker compose --env-file .env.production -f infrastructure/deployment/compose.app.yml exec -T postgres sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" pg_dump -h 127.0.0.1 -U holderflow --no-owner holderflow' | gzip > "$file"
[ "$(gzip -dc "$file" | head -c 200 | wc -c)" -gt 100 ] || die "The dump is empty."
chmod 600 "$file"
# Keep two weeks.
find backups -name 'db-*.sql.gz' -mtime +14 -delete
say "Wrote $file"
