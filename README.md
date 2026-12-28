# DAM.FUN (repository name: holderflow)

**Pump launches it. DAM builds it.** A launch platform for Pump.fun tokens on Solana. Every token gets a dam: a share of its creator fees funds buybacks, adds liquidity and fills a reserve, and each verified permanent LP lock adds a section to the dam. Every step leaves a receipt.

```bash
pnpm install
pnpm demo        # the whole site on fixed test data: http://localhost:3000
```

`pnpm demo` needs no `.env`, database, RPC endpoint or wallet, and cannot sign or send anything. In the demo, a token's page has four views (Dam, Terminal, Intelligence, Rewards), and there are pages for the Explorer, Verify launch, Connect existing token, the Market Simulator and My wallet: all on simulated data, see [docs/DAM-V2-STATUS.md](./docs/DAM-V2-STATUS.md). The X Layer tokens on the front page have the same views (Token, Terminal, Intelligence, Rewards) and their own Explorer, Verify, Connect, Tax calculator and My wallet, see [docs/DAM-V2-XLAYER.md](./docs/DAM-V2-XLAYER.md). See [docs/DAM.md](./docs/DAM.md) for what is simulated, what is verified and what is missing before production.

DAM.FUN is the rebuild of Igloo. Tokens launched before it keep their vault, their locked fee split and their history, shown as they are. The Igloo buy-and-burn engine described below still runs those vaults; the DAM cycle (buyback, liquidity, Reservoir) is built and tested in simulation and is switched off for real chains.

> **Status: one small live run before the rebuild; the DAM engine has not executed on any chain.** On mainnet, one token was launched through the site and one round (a bonding-curve purchase and a distribution to one enrolled wallet) has completed. Not yet run with real money: automatic collection of creator fees, the fee lock, buy-lock-burn (`RECIPIENT_MODE=burn`), paying holders, purchases through Jupiter, and everything in the DAM cycle (cost-aware buybacks, liquidity deposits, LP locks). The DAM cycle is covered by tests against a deterministic simulation and is switched off for real chains. There has been no independent security review. DAM.FUN is an independent brand, not affiliated with or endorsed by Pump, and there is no token called DAM. Read [docs/DAM.md](./docs/DAM.md) and [IMPLEMENTATION_STATUS.md](./IMPLEMENTATION_STATUS.md) first.

The engine can also hand what it buys to enrolled wallets or to holders (`RECIPIENT_MODE=enrolled|holders|burn`). That code and its API are unchanged, but the DAM.FUN site presents the burn mode only.

## Documents

| | |
| --- | --- |
| [docs/DAM.md](./docs/DAM.md) | DAM.FUN handover: start command, what is simulated, migration and rollback, steps before production |
| [docs/DAM-STATUS.md](./docs/DAM-STATUS.md) | Working log of the rebuild: decisions, files, last passed check |
| [docs/DAM-V2-STATUS.md](./docs/DAM-V2-STATUS.md) | DAM V2 (Explorer, Terminal, Intelligence, Shield, Rewards, Connect): what exists per module, what is simulated, what is missing |
| [docs/DAM-V2-XLAYER.md](./docs/DAM-V2-XLAYER.md) | DAM V2 on X Layer with OKB: the same modules on Flap's contracts, trading from the visitor's own wallet, what is simulated, and what to check on the chain first |
| [docs/BIG-DAM-VAULT.md](./docs/BIG-DAM-VAULT.md) | The Big DAM on X Layer as a vault the server runs: the key in the signer, what it may sign, the buy-and-burn pass, the switches |
| [docs/VERCEL.md](./docs/VERCEL.md) | Running the X Layer site on Vercel with the register in Supabase: what runs where, the settings, the limits |
| [docs/API-V2.md](./docs/API-V2.md) | The read API: routes, example answers, paging, limits, errors |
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
pnpm demo             # the site on fixed test data, no services needed
pnpm demo:e2e         # Playwright browser tests, needs `pnpm demo` running
pnpm --filter @holderflow/api run openapi  # print the OpenAPI document
```

## Layout

```
apps/      web  admin  api  worker  indexer  signer
packages/  core  dam  analytics  config  types  security  blockchain  database  engine  ui  testing
programs/  campaign-vault          (design only)
infrastructure/  docker  deployment  monitoring
scripts/   signer-init  signer-up  signer-backup  signer-restore  app-init  app-up  preflight  app-backup
```

## What this software will not do

No wash trading, self-trading or volume generation. No distributions to wallets that did not opt in. No fabricated metrics: unknown values are shown as unknown. No promise of price, holders or returns.

Token distribution may be regulated where you operate. This repository is software, not legal or financial advice.
