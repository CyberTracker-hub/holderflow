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

**Not verified:** nothing new was run on devnet or mainnet. The Pump programs themselves do not run in the local tests: the repository has no copy of them. What is tested locally is everything around them: what this code reads from a real pool (recorded from mainnet), the instructions Pump's own SDK builds for a deposit, the signer's rules and effect checks for those instructions, and how a landed transaction is read back. Whether a deposit and an LP burn land as expected is a devnet question.

## The DAM engine on a real chain

Built and tested as described above, and switched off until it is turned on per coin:

| Part | Where |
| --- | --- |
| Chain adapter: quotes, purchases through the existing venues, liquidity deposit, LP burn, reading outcomes | `packages/engine/src/damChain.ts`, `packages/blockchain/src/liquidity.ts` |
| Signer: two new requests, `LP_DEPOSIT` and `LP_BURN` | `packages/blockchain/src/signer.ts`, rules in `packages/security/src/txPolicy.ts` |
| Worker pass: configuration, deposits, price-impact measurement, the cycle runner | `packages/engine/src/damRun.ts`, `damLive.ts`, `apps/worker/src/main.ts` |
| Signed transactions kept until their outcome is known | table `DamPrepared` |

How the signer bounds the two new requests:

- It derives the coin's pool and the pool's LP mint itself from the two mints. A request cannot name them.
- A deposit may contain one PumpSwap `deposit` into that pool with the vault as depositor, the vault's own token accounts as source and destination, and for SOL the wrapping of at most the declared amount. No withdrawal, trade, transfer or approval.
- It simulates the transaction and refuses it when more of the coin or of SOL leaves than declared, when fewer LP tokens arrive than declared, or when the per-transaction or daily limit is exceeded.
- An LP burn must destroy exactly the declared LP tokens of that pool, move nothing else and cost no more than a network fee.

Three settings turn it on, in this order:

1. `DAM_ENGINE_MINTS`: the coins the DAM engine runs. A listed coin is no longer run by the Igloo round runner; the two never spend from one vault. With only this set, the engine books deposits, measures and plans, and signs nothing.
2. `DAM_EXECUTION_ENABLED=true`: it may sign, where ordinary execution is on and nothing blocks it.
3. `DAM_MAINNET_EXECUTION=true`: in addition, on mainnet.

Pausing: a coin's own pause (creator or operator) stops new steps for that coin, and the operator console's global pause and emergency stop stop all signing. A transaction that was already sent is still followed to its outcome.

Limits of this version:

- Only coins paired with SOL. A coin paired with another token is skipped.
- Only vaults that have never run an Igloo round. A coin with Igloo history stays on the Igloo engine.
- The permanent lock is an LP burn. No lock program is used.
- A dam's vault needs SOL for network fees and the rent of its token accounts. The Reservoir share stays in the vault and covers this once fees have arrived; a vault with nothing in it cannot act.
- The signing service must be updated (`signer-up.sh`) before it understands the two new requests. The worker logs a warning while it does not.
- There is no DAM panel in the operator console yet. The engine's state is on each dam's page and in the worker's log.

**Still to do before real funds:**

1. Run the whole cycle on devnet with a throwaway coin: purchase, burn, deposit, LP burn.
2. Have the two new signer requests and the chain adapter reviewed by someone other than their author.
3. Turn it on for one coin on mainnet with small amounts before any other.

## X Layer

The owner decided to move the platform to X Layer, OKX's EVM layer 2 (chain 196, gas in OKB). Pump.fun does not exist there, so the X Layer side is built on Flap (flap.sh), which is deployed on X Layer.

**X Layer is the front of the site.** `/` is the X Layer page (the list of tokens launched here), `/x/launch` launches, `/x/<address>` is a token, `/x/how-it-works` explains it. The header's button is "Launch a token"; there is no Solana wallet button outside the Solana section. The Solana dams are one section, under **Solana** (`/solana`, the page that was the front before), with their own row of links: River, My Dams, The Race, The Big DAM, How a dam is built, Launch on Solana. No Solana page was removed and none changed its address; `/x` leads to `/`.

How a launch works:

- The creator fills in the form on `/x/launch`. The site stores the image with Flap (through the API), finds the address Flap requires for a tax token (it must end in `7777`), and tries the launch against X Layer without sending it. A launch that would fail fails there, for free, with the chain's reason.
- The creator reviews what will be signed and signs **one transaction in their own wallet**, straight to Flap's Portal (`newTokenV6`). DAM.FUN deploys no contract and holds no key on X Layer.
- The split is written into the token and carried out by Flap's contracts. **Flap takes its own fee from the tax first** (`feeRate` in the token's tax processor). Of the rest: **20% to The Big DAM**, **40% burned**, **40% added as liquidity with the LP tokens sent to the dead address**. The creator chooses the tax (1%, 3%, 5% or 10% of each trade). No commission is taken for DAM.FUN on top.
- Afterwards the site reports the transaction's hash to the API. The API reads the transaction from X Layer itself and lists the token only if it is a successful launch on Flap's Portal with exactly that split and The Big DAM as receiver. What a browser claims is never stored.

What can change after a launch, from Flap's published `IPortal.sol`:

- Not by the creator and not by DAM.FUN: neither has a function for the tax, the split or the receiver.
- **By Flap's administrators: the address that receives The Big DAM's share, and the address that receives Flap's fee** (`setTokenBeneficiary`, default admin; `updateTaxTokenAddresses`, default admin or tax manager). Flap also sets its own fee profile (`setFlapFeeProfile`).
- The site says this where it shows the split, on the launch review and on `/x/how-it-works`. An earlier version of the site said nobody can change the split; that was wrong about the receiver and was corrected on 2026-12-27.

What a token's page shows ("On X Layer now"): figures asked from the token and its tax processor on X Layer each time, kept for half a minute and never stored: the trading state, the tax, Flap's fee rate, the split in force, **the receiver right now (with a warning if it is no longer The Big DAM)**, what has been paid to the receiver and what waits, what has been added as liquidity, the supply and what the dead address holds. A figure that could not be read is shown as "Not read"; nothing is filled in. `/x/how-it-works` shows The Big DAM's address and its OKB balance. Routes: `GET /v1/x/tokens/:address/chain` (listed tokens only) and `GET /v1/x/big-dam`.

The Big DAM on X Layer is described as what it is today: DAM.FUN's own address, paid 20% of the tax after Flap's fee, and nothing else. **What it is (owner's decision, 2026-12-28):** the same mechanism as the central vault on Igloo. Not a wallet a person holds: a vault whose key the signing service makes and keeps. Half of the OKB it receives buys DAM.FUN's main token, and what is bought is burned, by the worker, without anyone signing by hand. The other half is set aside for the main token's liquidity and waits in the vault: adding it is not built. No contract enforces any of this, and the site says so: it rests on the server. See [`BIG-DAM-VAULT.md`](./BIG-DAM-VAULT.md).

The dam on the front page is the register: one log for each token launched here, and a log opens its token. It measures nothing else, so it has no water gauge.

Where it is: `packages/xlayer` (the launch, the salt, reading a launch back, reading a token's figures; pure), `apps/api/src/routes/xlayer.ts` (the register and the reads), `apps/web/src/app/x` and `apps/web/src/components/dam/x-*.tsx` (the pages), table `XLayerToken`.

To turn it on: set `XLAYER_BIG_DAM_ADDRESS` to an address the owner controls on X Layer and roll out. Empty: the pages say launching is not set up. The address is written into every token at launch; DAM.FUN cannot change it for that token afterwards.

Differences from the Solana side, by necessity:

- No Reservoir: Flap's token has no slot for one. The split is 20 / 40 / 40.
- No cost-aware buybacks and no liquidity levels: Flap's contracts convert the tax on their own schedule.
- No list of each burn and each liquidity deposit, and no receipts per event: that needs an indexer of Flap's events on X Layer, which is not built. The running totals above come from the contracts' own counters.
- Trading happens on Flap; the token's page links there.
- Tokens on Solana stay on Solana. Nothing is moved.

**Not verified, and it matters:** nothing here has been run against X Layer. The build environment cannot reach the chain, and Flap's documentation lists no X Layer testnet. The interface is taken from Flap's own public sources (`IPortal.sol`, `IFlapTaxTokenV3.sol` and `ITaxProcessor.sol` in `flap-sh/FlapVaultExample`, the launch skill in `flap-sh/flap-skills`, and the addresses on docs.flap.sh), which describe BNB Chain in most examples.

- Whether Flap's Portal on X Layer accepts this exact launch (tax token V3, native OKB, the V2 migrator, DEX 0) is shown by the simulation the site runs before it asks for a signature: if it does not, the site stops with the reason and nothing is sent.
- Whether the deployed token and tax processor answer the read functions the page uses is shown on the first real token: a function that is not there shows as "Not read". Flap's fee rate is read as basis points of the tax; that unit is an assumption from the field's neighbours in `PackedFeeConfig` and should be compared with Flap's own page for the token. Token amounts are shown with 18 decimals.
- The first real launch should be a throwaway token with no first buy, checked on the explorer and on Flap before anything is announced. The link format to a token on Flap (`flap.sh/token/<address>?chain=xlayer`) is from a third-party source and should be checked on that first token.

## Two sites: DAM.FUN and Igloo

Owner's decision (2026-12-28): the two sites are not connected. A visitor to one sees no link to, name of or content from the other.

- **DAM.FUN** (`apps/web`) on the main domain: X Layer only. It is built with `NEXT_PUBLIC_XLAYER_ONLY=1` (the default in `compose.app.yml`), so the Solana pages are not in the menu or the footer and their addresses lead to the X Layer page for the same job, or home. The Solana pages are still in the code; `NEXT_PUBLIC_XLAYER_ONLY=0` builds them in.
- **Igloo** (`apps/igloo`) on `IGLOO_DOMAIN`: the Igloo site as it ran before the rebuild, complete. Launching, registering, the fee lock, the wallet button, every igloo, the race, Residents and the rest of V2. It reaches the API under its own name, `IGLOO_API_DOMAIN` (for example `api.igloopad.fun`): the same API, but under that name the sign-in cookie is first-party, and the message a wallet signs names the Igloo site.

Both sites run on one server with one API, one database and one set of vaults. That is not visible to a visitor, but it means one outage takes both down, and the operator console (`ADMIN_DOMAIN`) covers both.

The fee split of a new lock on Solana is `CENTRAL_FEE_SHARE_BPS`, and the Igloo site is built with the same value, so it never shows another split than the lock makes. The services' default is 2000 since the rebuild; a deployment whose Igloo site locks 70/30 must have `CENTRAL_FEE_SHARE_BPS=3000` in `.env.production`.

To run both: point the main domain (with `api.` and `admin.` in front), the Igloo domain and its API name at the app server, set the main domain's six values in `.env.production`, set `IGLOO_DOMAIN` and `IGLOO_API_DOMAIN`, and run `./scripts/app-up.sh`. Without `IGLOO_DOMAIN` the Igloo site is not started; with it and without `IGLOO_API_DOMAIN` the script stops and says so.

Verified locally (2026-12-28): both sites built and opened in a browser against the simulation API. DAM.FUN shows no Igloo, Solana or Pump wording on its pages and redirects the Solana addresses; Igloo shows no DAM wording and no link out, and its launch form, registration and wallet button are back. Not verified: a launch, registration or fee lock from the Igloo site on this branch against mainnet, and wallet sign-in through `IGLOO_API_DOMAIN` on the server.

## Faster rollouts

`.github/workflows/images.yml` builds the server's images on GitHub for every push to `main` and `dam-fun-rebuild`, named by commit. On the server, `./scripts/app-up.sh --pull` fetches the images for exactly the checked-out version instead of building them. It refuses an image built from another version, and a website image built with other settings than the server's `.env.production` (compared with `scripts/settings-hash.sh`); then nothing is changed.

Once, on GitHub: set the repository variables the workflow names to the same values as in `.env.production` (they are compiled into the public website; none is a secret), and make the four `holderflow-*` packages public so the server can fetch them without a login. Rolling out is still done by hand. The workflow has not been run yet: the first run on GitHub is its test.

## Migration and rollback

- **Database:** three additive migrations, `20261227000000_dam` (five new tables: `DamConfig`, `DamEvent`, `DamJob`, `DamLock`, `DamFlag`), `20261227010000_dam_prepared` (one: `DamPrepared`) and `20261227020000_xlayer_tokens` (one: `XLayerToken`), under `packages/database/prisma/migrations/`. No existing table is altered, renamed or backfilled, and no data is searched and replaced. Applied by the existing runner (`pnpm db:deploy`). To take them out: the statements in each file's header. Dropping the tables undoes nothing that happened on a chain.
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
4. Update the signing service, then do the three steps under "Still to do before real funds".
5. Keep DAM execution off on mainnet until all of that is done; turn it on per token first.

## Decisions left to the owner

- The domain and the X account (the footer link is empty until one is set in `NEXT_PUBLIC_BRAND_X_URL`).
- Whether tokens registered before DAM should stay on the Igloo buy-and-burn engine (as now) or be offered a move to the DAM engine for their own share. Their fee split cannot change either way.
- How LP is locked: the engine counts an LP burn as permanent. A lock program can be added, but a time lock is shown as timed and adds no section.
- The level-2 percentages and the buyback limits.
