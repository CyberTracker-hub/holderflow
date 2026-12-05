# Deployment

The walkthrough for the operator is [`LANSERING.md`](../LANSERING.md) (Norwegian). This document is the reference behind it.

**What was verified.** The three images were built, both compose files were started with the scripts in `scripts/`, and the stack was exercised end to end in a container environment: migrations, health checks, the reverse proxy, the signer reached over a private address with file secrets, vault creation, backup, and a full lose-the-server-and-restore drill. The base images used there were local stand-ins, because the build environment could not pull from Docker Hub: an Ubuntu 24.04 root filesystem with Node 22 in place of `node:22-bookworm-slim`, and distribution packages of PostgreSQL 16, Redis 7 and Caddy 2.6 in place of the official images. **The official images, TLS certificate issuance, and every call to Solana, Pump.fun, Jupiter and Pinata were not exercised.**

## Topology

Two servers on a shared private network.

| Server | Runs | Reachable from |
| --- | --- | --- |
| App | Caddy, web, admin, api, worker, indexer, PostgreSQL, Redis (`infrastructure/deployment/compose.app.yml`) | Internet on 80/443 through Caddy only. Database and Redis publish no ports |
| Signer | The signing service only (`compose.signer.yml`) | The app server, on one private address, port 4100 |

Sizing: the app server needs about 4 GB of memory and 40 GB of disk (the three images are about 2.5 GB each unpacked); the signer is comfortable with 2 GB. Run exactly one indexer and one signer. The API and worker can be scaled; campaign locks make concurrent workers safe.

The API's cookies are `SameSite=Strict`, so web, admin and API are served under one registrable domain: `example.com`, `api.example.com`, `admin.example.com`. Put an IP allowlist in front of the admin site if you can (a `remote_ip` matcher in the Caddyfile).

## Before you start

- Docker Engine with the compose plugin on both servers (`curl -fsSL https://get.docker.com | sh`).
- Firewall: signer accepts SSH from your address and nothing else from the internet; app accepts 80/443.
- Three DNS records pointing at the app server.
- Two RPC endpoints (app, signer), a Jupiter API key for mainnet, an owner wallet address.

## Installing

```bash
# signer server
sudo ./scripts/signer-init.sh      # writes .env.signer and secrets/; prints the master key ONCE
sudo ./scripts/signer-up.sh

# app server
./scripts/app-init.sh              # writes .env.production
./scripts/app-up.sh                # build, start, wait for health, preflight
```

`app-up.sh` and `signer-up.sh` are also the update commands: unpack the new source over the old and run them again. `.env.production`, `.env.signer`, `secrets/` and `backups/` are never part of the source archive or of an image (`.dockerignore`).

What the scripts decide for you: every password and token is generated; the signer refuses a non-private bind address and a second initialisation; secrets are files owned by the container user, not environment variables; all spending switches are off.

## Activating spending

Separate, deliberate steps. Any one missing keeps execution blocked, and `./scripts/preflight.sh` and `GET /v1/health` say which.

**Devnet**

1. `.env.production`: `DISTRIBUTION_EXECUTION_ENABLED=true`, then `./scripts/app-up.sh`.

**Mainnet** — a fresh installation, never a converted devnet one:

1. `signer-init.sh` with `mainnet-beta` requires typing `I_UNDERSTAND_THIS_SIGNS_REAL_SOL`.
2. `.env.production`: `DISTRIBUTION_EXECUTION_ENABLED=true`, `MAINNET_EXECUTION_ENABLED=true`, `MAINNET_EXECUTION_ACK=I_UNDERSTAND_THIS_SPENDS_REAL_SOL`; `./scripts/app-up.sh`.
3. An OWNER signs in to the operator console → Emergency controls → authorizes mainnet execution. This is recorded in the audit log.
4. First round: your own token, 0.1 SOL. Compare the campaign ledger with the explorer. Close the campaign and confirm the refund.

## Limits

| Setting | Template value | Meaning |
| --- | --- | --- |
| `MAX_ROUND_SOL` (app) / `SIGNER_MAX_TX_SOL` (signer) | 5 | Largest round and largest single transaction. Keep them equal; the signer's is the one that cannot be bypassed |
| `MAX_DAILY_SOL` (app) / `SIGNER_MAX_DAILY_SOL` (signer) | `unlimited` | Rolling 24-hour ceiling per campaign / per vault. A number in SOL switches it on |
| `MAX_SLIPPAGE_BPS`, `MAX_PRICE_IMPACT_BPS` | 300, 500 | Ceilings for campaign settings |
| `OPERATIONAL_RESERVE_SOL` | 0.02 | Left in each vault so it can pay for its next transaction |

Creators can set stricter values per campaign, never looser ones.

## Migrations

- `migrate` runs before every start (`packages/database/src/migrate.ts`, also `pnpm db:deploy`): it applies pending SQL files in order, each in a transaction, under an advisory lock, and records them in `_hf_migrations`. It is the runner the test suite uses.
- Changes must be backward compatible with the previous release (expand → migrate → contract).
- Never edit an applied migration. Never bypass the append-only triggers; corrections are `ADJUSTMENT` ledger entries.
- New migrations: change `schema.prisma`, add a new numbered folder with the SQL for the difference (`pnpm db:sql` prints the full DDL to compare against).
- Run `./scripts/app-backup.sh` before an update that contains a migration.

## Rollback

1. **Stop spending first:** operator console → Global execution pause. In-flight rounds are reconciled, not abandoned.
2. Put the previous source back and run `./scripts/app-up.sh`. Rounds resume from persisted state; signatures already broadcast are looked up, never resent.
3. Restore the database only if a migration was not backward compatible — then let the indexer run: it re-derives deposits from chain history. Ledger entries for transactions sent after the dump must be rebuilt from chain before execution is re-enabled (not scripted).

## Backup and recovery

| Data | Method | If lost |
| --- | --- | --- |
| **Signer key files** | `scripts/signer-backup.sh` after every new campaign and nightly; copy the archive off the server. It is encrypted | **The SOL and tokens in those vaults are unrecoverable** |
| **Signer master key** | Written down at installation, kept away from the server and away from the key backups | Same as above |
| PostgreSQL | `scripts/app-backup.sh` nightly (two weeks kept); copy off the server | Deposits and on-chain history can be re-derived; consents, settings and selection snapshots cannot |
| Signer `audit.jsonl` | Included in the key backup | Audit trail gap |
| Redis | AOF on its volume | Queued jobs lost; the scheduler and indexer re-create them |

Restoring the signer: `signer-init.sh` on the new server, then `signer-restore.sh <archive>` with the original master key. The signer will not start unless that key opens every key file. Either keep the old access token (`secrets/signer_auth.token`) or put the new one in `.env.production` and run `app-up.sh`.

## Runbook

**Stop everything now**
1. Operator console → Global execution pause. Refunds to creators still work.
2. If the application itself is suspect: `POST /v1/halt` on the signer (bearer token), or create `HALT` in the signer's data volume. Nothing is signed — refunds included — until that file is removed by hand on the signer server.

**Wind down**
Operator console → Campaigns → "Close and refund creator" (OWNER only). Each vault's SOL and tokens go to that campaign's creator.

**Campaign in FAILED**
Read the round's note and the audit log. `RECONCILIATION_DISCREPANCY`: compare `/v1/admin/campaigns/:id/accounting` with the explorer; find the transaction the ledger does not know. `SIGNER_REJECTED_DISTRIBUTION`: read the signer's log for the reason. Do not move the campaign out of FAILED until the cause is understood (a manual database change today; there is no button for it on purpose). A FAILED campaign can be closed, which refunds the creator.

**Refund did not arrive**
`docker compose -p holderflow logs worker | grep refund`. A refund fails cleanly when the vault holds tokens but too little SOL to move them (send the missing amount to the vault and press "Return remaining funds now"), or when the signer is halted or unreachable. It is retried every five minutes while the vault holds more than 0.002 SOL.

**Transactions stuck AMBIGUOUS**
The worker re-checks them. A signature the RPC cannot find after its blockhash expired is treated as expired on the next run.

**Rotate secrets**
`SESSION_SECRET`: change it and restart → all sessions end. Signer token: replace `secrets/signer_auth.token` (owner uid 1000, mode 400), `signer-up.sh`, then `SIGNER_AUTH_TOKEN` in `.env.production`, `app-up.sh`. `HELIUS_WEBHOOK_SECRET`: update the webhook's `authHeader` and the variable together. Master key rotation is not scripted.

## Local development

`docker compose up -d` (root `docker-compose.yml`) starts PostgreSQL and Redis only; `pnpm dev` runs the services from source. See the README.
