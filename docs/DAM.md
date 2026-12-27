# DAM.FUN: handover

What the rebuild of Igloo into DAM.FUN contains, what is simulated, what is verified, and what has to happen before any of it runs against real funds. The working log with every decision is in [DAM-STATUS.md](./DAM-STATUS.md).

## Start it

```bash
pnpm install
pnpm demo            # http://localhost:3000  (simulation API on :4000)
```

`pnpm demo` needs no `.env`, no database, no Redis, no RPC endpoint and no wallet. It starts a simulation API and the site, with fixed test data. Nothing in it can sign or send a transaction: there is no signer in those two processes. `pnpm demo -- --fresh` starts from the fixed test data again; `pnpm demo -- --build` serves a production build of the site.

With the demo running, the browser tests are `PLAYWRIGHT_CHANNEL=chrome pnpm demo:e2e` (leave the variable out if Playwright's own Chromium is installed).

## What a visitor can do in the demo

- Home: the headline, **Launch a token**, **Explore dams**, a dam whose logs open receipts, the searchable list.
- **Simulate launch** on `/launch`: three steps (token created, split written, split final). Interrupt it anywhere and come back: the same token continues, no second one is made.
- A dam page (`/dam/<mint>`): Overview, Buybacks, Liquidity, Receipts. **Simulate 100 SOL of creator fees** runs one whole cycle and the new log is pulled into place. The market for the next fees can be set to Normal liquidity, Low liquidity or Waiting for pool (simulation only).
- Every event has a receipt (`/dam/<mint>/receipt/<id>`) with the trail of what funded it and what followed; a fee receipt links to the 20% as it arrived at The Big DAM.
- `/how-it-works`: the 100 SOL flow for both liquidity levels, **Replay build** for the three scenarios, the rules, and the comparison with Igloo's single-order strategy on identical data.
- `/river` (map and list), `/my-dams`, `/race`, `/big-dam`, `/brand`, `/docs`.

Test data: Timber (7 sections), Low Tide (the low-liquidity example: five buys, two waits), Sapling (waiting for pool), Log and Logjam (two different tokens, both `$LOG`), Driftwood (fee setup incomplete), Old Frost (a token from before DAM: legacy 70/30 and three Igloo blocks), Hollow Reed (split unverified), and the main token whose dam is The Big DAM.

## How it is built

| Part | Where | Notes |
| --- | --- | --- |
| Engine | `packages/dam` | Pure TypeScript, integers in the smallest unit, no I/O. Split, liquidity level, buyback planner, LP deposit sizing, lock classification, ledger, cycle runner. |
| Simulation | `packages/dam/src/sim` | Deterministic chain (`SimChain`), the demo world, the replay, the strategy comparison. |
| Storage | `packages/engine/src/dam.ts` | `PgDamStore` (PostgreSQL), `LegacyDamSource` (reads the existing Igloo tables, changes nothing), `CompositeDamStore`. |
| API | `apps/api/src/routes/dam.ts` | `/v1/dam/*`. In the real API these are read-only; the routes that change anything exist only in the demo server (`apps/api/src/demo.ts`). |
| Site | `apps/web` | New pages and artwork; old addresses redirect. |
| Artwork | `apps/web/src/components/dam/art.tsx`, exported to `apps/web/public/brand/*.svg` | Regenerate with `pnpm --filter @holderflow/web run brand`. |

The ledger is a projection of an append-only event log. Each event has a unique key, so a repeated delivery, a restarted worker or two workers at once cannot count anything twice. A job writes the transaction signature down before it broadcasts, never resends when the result is unknown, and settles from what the chain says.

## The numbers

- Level 1, new DAM launches: 80% of the creator fees covered to the token's own dam, 20% to The Big DAM (8,000 / 2,000 bps). Pump pays both receivers directly; no job divides again what Pump already divided. "80/20 locked" is shown only after both receivers and the finality of the config were read back. A split locked before DAM is shown as **Legacy split** with its real figures; anything that cannot be read is **Unverified**.
- Level 2, the dam's own share: normal liquidity 50% buyback / 40% liquidity / 10% Reservoir; low liquidity 25% / 65% / 10%. For 100 SOL: 20 + 40 + 32 + 8, or 20 + 20 + 52 + 8. Rounding remainders go to a named line (the own dam at level 1, the Reservoir at level 2), so the lines always add up.
- These are configurable starting values for testing, in `packages/dam/src/split.ts`, `regime.ts`, `buyback.ts` and `runner.ts`. None of them is a promise of savings, a price floor or a return, and the site says so.

## Simulated, verified, missing

**Simulated (everything in `pnpm demo`):** launches, creator fees, pools, price impact, buys, burns, liquidity deposits and LP locks. Simulated events are marked as such in the data, on every page and on every receipt, have no transaction link, and use addresses that begin with `Sim`.

**Verified by tests in this repository:** the arithmetic (exact 100 SOL examples, zero, one unit, odd amounts, large numbers), legacy 70/30 next to new 80/20, the low-liquidity plan (five buys approved, two deferred), waiting on stale data / high cost / missing pool, a failed lock giving zero permanent sections, a crash after the swap and after the deposit, duplicates, unknown results, two concurrent workers (also against PostgreSQL), same-ticker tokens kept apart, and the whole visitor journey in a browser at 390, 768 and 1440 px.

**Checked against Pump's public documentation (read, not executed):** the fee-sharing config is set once and its admin is then revoked; distribution is permissionless and pro rata; after migration the creator-fee sweeps must come first in the same transaction; PumpSwap's `deposit` instruction and LP mint derivation; a pool's recorded LP supply is not reduced by a direct burn, which is why an LP burn can be verified as permanent. The documentation does not say how LP is locked other than by burning, and does not say whether Pump itself can still change shareholders.

**Not verified:** nothing new was run on devnet or mainnet. The real API's dam routes were exercised against an embedded PostgreSQL with fixture data, not against a live RPC endpoint.

**Missing before DAM can execute on a chain:**

1. A real `DamChain` adapter (PumpSwap buy, deposit and LP burn transactions, and the reads that settle them).
2. Signer intents and policies for the liquidity deposit and the LP burn. The signer today only knows Igloo's buy and burn.
3. Wiring the cycle runner into the worker, with the per-token and global pause flags in the operator console.
4. A price-impact probe that takes the measurements the liquidity level is decided from.
5. A run on devnet, then a review of the new transaction builders, before any mainnet switch.

Until then `executionEnabled` and `mainnetExecution` are `false` and the real API only reads.

## Migration and rollback

- **Database:** one additive migration, `packages/database/prisma/migrations/20261227000000_dam/migration.sql`. Five new tables (`DamConfig`, `DamEvent`, `DamJob`, `DamLock`, `DamFlag`). No existing table is altered, renamed or backfilled, and no data is searched and replaced. Applied by the existing runner (`pnpm db:deploy`). To take it out: the two statements in the file's header. Dropping the tables undoes nothing that happened on a chain.
- **Existing tokens:** shown from the existing tables as they are. Their mints, vaults, fee splits, blocks and receipts are unchanged; their old addresses (`/coin/<mint>`, `/coin/<mint>/block/<n>`) redirect to the dam and its receipt. Igloo blocks are listed apart from DAM sections and never counted as sections.
- **Followers:** the browser's list from "My Village" is read as it is by My Dams.
- **Code:** everything is on the local branch `dam-fun-rebuild`; `main` is untouched. Rolling back the code is deploying `main`.
- **What cannot be rolled back, ever:** a fee split made final on Pump, a burn, and a permanent LP lock. That is true today and stays true.

## Before production

1. Decide the domain. Nothing here assumes ownership of `dam.fun`; the redirects from old addresses are temporary (307) so they can be changed, and `NEXT_PUBLIC_APP_URL` decides every absolute link.
2. Check the production environment for three settings.
   - `RECIPIENT_MODE`: the DAM.FUN site presents the burn mode only, so it should be `burn`.
   - `NEXT_PUBLIC_BRAND_NAME`: if it is set to the old name, page titles keep it. Remove it or set `DAM.FUN`.
   - `CENTRAL_FEE_SHARE_BPS`: the default is now `2000` (80/20), was `3000`, in the code, in `infrastructure/deployment/compose.app.yml` and in `infrastructure/docker/Dockerfile.next` (the site is built with the same value the services run with; the two must never differ). If the server's `.env.production` sets the variable, production keeps that value until it is changed there. If it does not, fee locks made after this code is deployed are 80/20. That is the intended change, and it is the one behaviour change that deploying this branch brings to real transactions (the lock is signed by the creator in their own wallet, as before). Splits that are already locked never change. `pnpm preflight` prints the share in force.
3. Deploy to staging, apply the migration, and read through a few real tokens' dams against Solscan.
4. Build the five missing pieces above, run them on devnet, and have the new transaction builders reviewed.
5. Keep DAM execution off on mainnet until all of that is done; turn it on per token first.

## Decisions left to the owner

- The domain and the X account (the footer link is empty until one is set in `NEXT_PUBLIC_BRAND_X_URL`).
- Whether tokens registered before DAM should stay on the Igloo buy-and-burn engine (as now) or be offered a move to the DAM engine for their own share. Their fee split cannot change either way.
- How LP is locked: the engine counts an LP burn as permanent. A lock program can be added, but a time lock is shown as timed and adds no section.
- The level-2 percentages and the buyback limits.
