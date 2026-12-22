# IGLOO (repository name: holderflow)

A launch platform for Pump.fun coins on Solana. Every coin gets its own vault. The coin's creator fees are locked to it, and the vault buys the coin back and burns it by a fixed rule (seal / fracture). 30% of every coin's creator fees go to the central vault, which is the main token's own vault and works the same way.

The same code can instead hand what it buys to enrolled wallets or to holders (`RECIPIENT_MODE=enrolled|holders|burn`); the site, the documentation it shows and the preflight follow the mode. Who receives is one deployment-wide choice (`RECIPIENT_MODE`): wallets that opted in and do not hold the token yet, each once per campaign; or every wallet that already holds the token, in proportion to its balance, in every round, with an opt-out. Every step is an on-chain transaction, and the dashboards are built from those transactions.

> **Status: one small live run, not proven at scale.** The engine, signer, API and apps are built and covered by 258 automated tests on main plus 10 browser tests. On mainnet, one token was launched through the site and one round (a bonding-curve purchase and a distribution to one enrolled wallet) has completed. Not yet run with real money: automatic collection of creator fees, the 70/30 fee lock, buy-lock-burn (`RECIPIENT_MODE=burn`), paying holders (`RECIPIENT_MODE=holders`), and purchases through Jupiter. The 70/30 lock transaction has been simulated against mainnet (read-only) and accepted by Pump.fun's programs. Closing a campaign and refunding its creator is built but switched off: what enters a vault stays in the coin. There has been no independent security review. Read [IMPLEMENTATION_STATUS.md](./IMPLEMENTATION_STATUS.md) first.

## Documents

| | |
| --- | --- |
| [LANSERING.md](./LANSERING.md) | Step-by-step launch guide for the operator (Norwegian) |
| [IMPLEMENTATION_STATUS.md](./IMPLEMENTATION_STATUS.md) | What works, what is unverified, what is missing |
| [ARCHITECTURE.md](./ARCHITECTURE.md) | Processes, packages, the round runner |
| [SECURITY.md](./SECURITY.md) | Custody statement, controls, threat model |
| [INTEGRATIONS.md](./INTEGRATIONS.md) | Verified and unverified integrations, program IDs |
| [BUILD_PLAN.md](./BUILD_PLAN.md) | Phases, gates, open decisions |
| [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md) | Environments, deploy, rollback, backup, runbook |
| [docs/TESTING.md](./docs/TESTING.md) | Test suites and how to run them |
| [docs/PRODUCTION_READINESS.md](./docs/PRODUCTION_READINESS.md) | Checklist before real funds |
| [.env.example](./.env.example) | Every environment variable, documented |

## Deploying

Two servers: one for the site, one that only holds the vault keys. `LANSERING.md` walks through it (Norwegian); `docs/DEPLOYMENT.md` is the reference.

```bash
sudo ./scripts/signer-init.sh && sudo ./scripts/signer-up.sh    # signer server
./scripts/app-init.sh && ./scripts/app-up.sh                    # app server; ends with a preflight check
```

Nothing spends until three separate switches are turned on.

## Quick start (local)

Requirements: Node 22+, pnpm 10, and either Docker or nothing (an embedded PostgreSQL is provided).

```bash
pnpm install
pnpm db:generate

# Data stores: either
docker compose up -d && pnpm db:deploy
# or, without Docker (PostgreSQL only; run redis-server yourself):
pnpm --filter @holderflow/testing run dev-db        # prints its DATABASE_URL

cp .env.example .env                                 # set SESSION_SECRET at least
pnpm dev                                             # api :4000, web :3000, admin :3100, worker, indexer
```

With the defaults nothing can spend: `SIGNER_PROVIDER=disabled` and `DISTRIBUTION_EXECUTION_ENABLED=false`. Deposits are still detected and recorded.

To see the whole pipeline with data, without any network:

```bash
export NEXT_PUBLIC_SOLANA_NETWORK=localnet DATABASE_URL=<a fresh database>
pnpm --filter @holderflow/testing run local-pipeline
```

This runs three real distribution rounds in a local Solana VM and writes them to the database. The site then shows them under a "local test network" banner.

## Commands

```bash
pnpm typecheck        pnpm lint        pnpm test        pnpm build
pnpm db:generate      # Prisma client
pnpm db:sql           # regenerate DDL from the schema (cross-check for migrations)
pnpm db:deploy        # apply pending SQL migrations (the runner the tests use)
pnpm preflight [mint] # read-only check of a configured deployment against its live services
pnpm --filter @holderflow/web run e2e      # Playwright, needs a running stack
pnpm --filter @holderflow/api run openapi  # print the OpenAPI document
```

## Layout

```
apps/      web  admin  api  worker  indexer  signer
packages/  core  analytics  config  types  security  blockchain  database  engine  ui  testing
programs/  campaign-vault          (design only)
infrastructure/  docker  deployment  monitoring
scripts/   signer-init  signer-up  signer-backup  signer-restore  app-init  app-up  preflight  app-backup
```

## What this software will not do

No wash trading, self-trading or volume generation. No distributions to wallets that did not opt in. No fabricated metrics: unknown values are shown as unknown. No promise of price, holders or returns.

Token distribution may be regulated where you operate. This repository is software, not legal or financial advice.
