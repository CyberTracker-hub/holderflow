# Architecture

## Processes

```
            ┌────────────┐    ┌────────────┐
 browser ──▶│ apps/web   │    │ apps/admin │◀── operators (separate origin + cookie)
            └─────┬──────┘    └─────┬──────┘
                  │  REST + SSE     │
                  ▼                 ▼
            ┌──────────────────────────────┐        ┌───────────┐
 Helius ───▶│ apps/api  (Fastify)          │──jobs─▶│  Redis    │ queues, nonces, pub/sub, cache
            └───────────────┬──────────────┘        └─────┬─────┘
                            │                             │
            ┌───────────────▼──────────────┐   ┌──────────▼─────────┐   ┌──────────────┐
            │ PostgreSQL (ledger, state)   │◀──│ apps/worker        │──▶│ apps/signer  │ keys live only here
            └───────────────▲──────────────┘   │ (BullMQ consumers) │   └──────┬───────┘
                            │                  └──────────┬─────────┘          │
            ┌───────────────┴──────────────┐              │                    │
            │ apps/indexer (poll loops)    │──────────────┴──── Solana RPC ◀───┘
            └──────────────────────────────┘
```

| App | Responsibility | Holds keys |
| --- | --- | --- |
| `apps/web` | Public site (Next.js App Router) | no |
| `apps/admin` | Operator console (separate Next.js app) | no |
| `apps/api` | REST, SSE, auth, webhook intake | no |
| `apps/worker` | Deposit verification jobs, distribution rounds, scheduler | no |
| `apps/indexer` | Vault reconciliation by RPC, wallet activity, balance snapshots, analytics, data pruning | no |
| `apps/signer` | Creates vault keys, validates and signs transactions | **yes** |

## Packages

| Package | Contents | Depends on chain / DB |
| --- | --- | --- |
| `core` | Integer money, spendable balance, limits, round planning, state machine, eligibility, selection, quote checks, deposit classification | neither (pure) |
| `analytics` | Retention, cost metrics, historical valuation | neither (pure) |
| `config` | Environment schema, execution gate, branding | — |
| `types` | API schemas (zod), event and queue names | — |
| `security` | Challenge/response auth, sessions, webhook auth, **transaction instruction policies** | web3 (decoding only) |
| `blockchain` | `ChainReader`, mint inspection, Pump state, swap adapters, executor, distribution batches, signing core, launch | chain |
| `database` | Prisma schema, migrations, ledger/lock/transition helpers | DB |
| `engine` | Deposits, eligibility snapshots, **round runner**, registration, recipients, analytics; runtime wiring | both |
| `ui` | Design tokens and components | — |
| `testing` | Shared fixtures, dev database, local pipeline run | both |

`core` and `engine` are additions to the layout in the brief: `core` keeps financial logic free of I/O so it can be tested exhaustively, and `engine` keeps the apps thin and lets the full flow be tested without HTTP or queues.

## Money

All on-chain amounts are `bigint` in base units end to end: BIGINT columns for lamports, DECIMAL(40,0) for token units (u64 exceeds BIGINT), decimal strings in JSON. `parseFloat` is banned by lint. Charts convert to numbers for pixel positions only.

## The round runner (`packages/engine/src/rounds.ts`)

A loop over the persisted campaign state. Each iteration reads the state, performs one stage and commits that stage's writes together with a compare-and-swap transition, so a crash at any point leaves a state the next invocation can continue from.

```
AWAITING_FUNDS/READY ─plan──▶ QUOTING ─sign+persist──▶ PURCHASING ─settle──▶ PURCHASE_CONFIRMED
        ▲                        │ rejected                 │ expired/failed            │
        └────────────────────────┴──────────────────────────┘                           ▼
COMPLETED ◀─reconcile── RECONCILING ◀─all batches resolved── DISTRIBUTING ◀─select── SELECTING_RECIPIENTS
    │                        │ shortfall
    ▼                        ▼
READY / AWAITING_FUNDS     FAILED (operator review)          PAUSED / CLOSED at round boundaries only
```

`CLOSED` is terminal for rounds but not for the vault: a closed campaign's remaining SOL and tokens are returned to its creator by `packages/engine/src/refunds.ts`, and the worker repeats that whenever a closed vault holds more than 0.002 SOL again (fee sharing on Pump.fun may keep paying into it). A refund follows the same four rules below — lock, persist the signature before broadcast, never resend on doubt, book from the landed transaction — and its only possible destination is the creator address bound to the vault key inside the signer.

Rules that make it safe:

1. **Lock + CAS.** A per-campaign lock row and `UPDATE … WHERE state = <expected>` transitions. Two workers cannot both advance a campaign.
2. **Persist before broadcast.** A transaction's signature is committed (with the state transition) before it is sent.
3. **Never resend on doubt.** Unknown outcome ⇒ look up the signature. Confirmed ⇒ settle from the landed transaction. Not found *and* the blockhash can no longer land ⇒ provably dead, safe to rebuild. Otherwise wait.
4. **Settle from chain facts.** SOL spent, fees, rent and tokens received come from the confirmed transaction's balance changes, never from the quote.
5. **Reconcile.** After each round, on-chain SOL and token balances must be ≥ the ledger's. If not, the campaign goes to FAILED.

## Deposits

Source of truth: the indexer walks each vault's finalized signature history from a cursor. Webhooks only add speed, by queueing signatures for the same verification. A deposit is one `FeeDeposit` row (unique per campaign + signature) plus one ledger entry with a deterministic idempotency key.

## Eligibility and selection

Two modes, chosen per deployment with `RECIPIENT_MODE` (`scripts/recipient-mode.sh`):

**`enrolled` (default).** Candidates are wallets with active, unexpired consent — nothing else is ever considered. A snapshot records which were eligible and how many were excluded for each reason. After the purchase confirms, consent is re-checked, then recipients are chosen by `sha256(seed | wallet)` ordering where the seed includes the purchase signature. Snapshot, hash and seed are stored on the round.

**`holders`.** When a round is planned, every token account of the campaign mint is read from chain (`ChainReader.getTokenHoldings`: `getProgramAccounts` on the mint's token program, filtered by mint, fetching only owner and amount) and summed per owner. Left out: owners that are not on the ed25519 curve (the bonding curve, pools and other program addresses), the coin's creator, every campaign vault, wallets whose latest word is a signed opt-out, and denylisted or flagged wallets. The largest `maxRecipientsPerRound` remain. `planHolderRound` then drops any holder whose share of the purchase would be worth less than its delivery cost (its share of network fees, plus token-account rent if it holds the token outside its associated token account) and repeats until nobody else falls out. After the purchase confirms, opt-outs are re-checked and the tokens in the vault are split with `allocateProRata`: `floor(tokens × balance / sum of balances)`, on the balances recorded *before* the purchase. Rounding leftovers stay in the vault. There is no random draw; the snapshot (wallets and balances) and its hash are stored on the round, and each recipient row carries its own amount. The activity, age and minimum-value settings of a campaign are not used in this mode.

A holder round needs a signer that understands one amount per recipient. The engine asks the signer (`GET /health` → `features`) before it buys anything, and defers with `SIGNER_NEEDS_UPDATE` if it does not.

## Realtime

Engine publishes events → Redis `INCR` sequence + capped backlog list + pub/sub → each API instance fans out to its SSE clients. Clients resume with `Last-Event-ID`. Per-IP and global connection caps; slow consumers are dropped.

## Vault architectures

**Implemented (MVP):** restricted custodial wallets via the isolated signer. See SECURITY.md.

**Evaluated, not built:** `programs/campaign-vault` — PDA vaults with campaign-scoped authority. See `programs/campaign-vault/README.md` for the design and the reasons it is not shipped.

## Decisions worth knowing

- **Vault is created at confirmation, not before.** The brief's wizard shows the vault before the confirmation step; creating keys for campaigns that are never confirmed would leave orphan keys, so the vault step comes last.
- **Jupiter `/build`, not `/order`.** We never sign a transaction serialized by a third party.
- **One campaign per mint.**
- **Deferral over dust.** A round that cannot deliver drops worth their delivery cost does not run.
- **No market data.** Rather than guess price, market cap, liquidity or volume, the product shows them as unavailable.
- **Prisma 7 with the `pg` driver adapter.** Migrations in this repository were generated by `packages/database/scripts/schema-to-sql.ts` from Prisma's own schema model, because the build environment could not download Prisma's schema engine. A test compares every model column against the migrated database. Diff against `prisma migrate diff` where the engine is available.

## Deployment shape

Two servers (`infrastructure/deployment/`):

```
            internet
               │ 80/443
        ┌──────▼───────────────────────────────┐        private network        ┌──────────────────────┐
        │ APP SERVER   compose.app.yml         │      one address, port 4100   │ SIGNER SERVER        │
        │  caddy ─ web, admin, api             │ ────────────────────────────▶ │  compose.signer.yml  │
        │  worker, indexer, migrate (one-shot) │   bearer token; requests are  │  signer (vault keys) │
        │  postgres, redis (no published ports)│   re-validated on arrival     │  read-only, no caps  │
        └──────────────────────────────────────┘                               └──────────────────────┘
```

Only Caddy publishes ports on the app server. The signer publishes one port on its private address and has no route to the database or Redis. api, worker, indexer and the migration runner share one image (`Dockerfile.service`) and run TypeScript through `tsx`; web and admin are built per environment because `NEXT_PUBLIC_*` values are compiled in. Migrations are applied by the same runner the tests use (`packages/database/src/migrate.ts`), under an advisory lock, before any service starts.
