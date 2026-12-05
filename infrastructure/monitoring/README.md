# Monitoring

What exists today:

- `GET /v1/health` (API): database, Redis, RPC, execution gate, worker/indexer heartbeats, inactive integrations. Returns 503 when a dependency is down.
- `GET /health` and `GET /ready` on worker (`:4200`) and indexer (`:4300`); `GET /health` on the signer (`:4100`, reports `halted`).
- Structured JSON logs (pino) from every service; `authorization` and `cookie` headers are redacted.
- Operator console: queues, dead-letter jobs, failed transactions, reconciliation discrepancies, signer rejections, audit log.

Alert on, at minimum:

| Signal | Source |
| --- | --- |
| `/v1/health` not 200 for 2 minutes | uptime check |
| worker or indexer heartbeat older than 2 minutes | `/v1/health` → `heartbeats` |
| any `RECONCILIATION_DISCREPANCY` audit entry | log line `reconciliation discrepancy` (level error) |
| any signer rejection | signer log `signing decision` with `outcome: REJECTED`; audit `SIGNER_REJECTED_DISTRIBUTION` |
| campaign in `FAILED` | `/v1/admin/overview` → `campaigns.failed` |
| transactions stuck `AMBIGUOUS` | `/v1/admin/overview` → `transactions.ambiguous` |
| dead-letter jobs > 0 | `/v1/admin/jobs` |
| signer `/health` reports `halted` | uptime check |

Not implemented: Sentry SDK wiring, metrics export (Prometheus/OpenTelemetry), dashboards.
