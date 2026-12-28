# Implementation status

> **DAM.FUN rebuild (2026-12-27):** this document describes the Igloo system as it was before the rebuild. What the rebuild added, what is simulated and what is missing before production is in [docs/DAM.md](./docs/DAM.md). New fee locks default to 80/20 (was 70/30); splits already locked are unchanged.

Last updated: 2026-11-28, end of the second build session.

**Read this first.** The system is built, tested and packaged for deployment on two servers. What has still **not** happened is any run against a live Solana cluster, Pump.fun, Jupiter, Helius or Pinata — the build environment cannot reach them. Every integration with those services is written against their official documentation and SDK types and is marked below as *unverified live*. The operator has decided to launch; the launch guide (`LANSERING.md`) therefore makes the first deployment the live test: devnet first, then mainnet with small amounts and every spending switch off until turned on by hand.

Status values: **Completed** · **In progress** · **Blocked** · **Requires external credentials** · **Requires security review**

## Changed in the second session

| Change | Status |
| --- | --- |
| **Closed campaigns refund the creator.** Remaining SOL and tokens go to the creator wallet verified at registration; that address is bound to the vault key inside the signer and cannot be changed. Repeats automatically for SOL that arrives later. Owner can wind a campaign down the same way | Completed, tested (policy, signer, engine incl. three failure points, API) |
| **No daily limit.** Deployment and signer 24-hour ceilings default to `unlimited`; a campaign's own daily limit is optional. Per-round and per-transaction limits remain | Completed, tested |
| **Key custody decided.** Signer on its own server, private address only, encrypted key files, master key and token as file secrets, durable key writes, start-up key check, backup and restore scripts | Completed; run and inspected in containers |
| **Deployment package.** One image for api/worker/indexer/signer/migrations, one per Next app, two compose files, Caddy TLS proxy, eight scripts | Completed; built and run with stand-in base images (below) |
| **Preflight check** against live services, read-only | Completed; run in the stack. Its Solana and Jupiter checks could only fail here (no network) |
| **Migrations** applied by the tested runner under an advisory lock instead of `prisma migrate deploy` | Completed |
| **Launch-page uploads to IPFS** through Pinata | Completed in code, unverified live |
| **Unattended devnet installation** (cloud-init files, automatic private-address detection, one-time signer pairing; not available on mainnet) | Completed; pairing run end to end in containers (single use, closed after restart, token never logged). The cloud-init files themselves have not been run on a real server |
| Fixes found on the way: a closed campaign could be "resumed" (flag only, no effect on funds); worker and indexer reported healthy with Redis unreachable; Redis had no password; the services image was built four times | Completed |

## Verification run (this session)

| Check | Result |
| --- | --- |
| `pnpm typecheck` | 17/17 packages pass (TypeScript strict, `noUncheckedIndexedAccess`) |
| `pnpm lint` | 16/16 pass |
| `pnpm test` | **173 tests pass** in 9 suites (core 28, analytics 5, config 7, security 19, database 9, blockchain 35, engine 36, signer 10, api 24) |
| `pnpm build` | web and admin production builds succeed |
| Playwright e2e | 10/10 pass against a locally running stack (installed Chrome) |
| Docker images | All three build from a clean copy of the source |
| Signer stack via `signer-init.sh` / `signer-up.sh` | Healthy; reachable only on the configured private address; 401 without the token; vault created; root filesystem read-only; runs as uid 1000; secrets absent from the environment; keys survive a restart |
| App stack via `app-init.sh` / `app-up.sh` | Migrations applied; api, worker, indexer healthy; site, API and admin answer through Caddy by host name; security headers present; server-sent events stream through the proxy; no internal port published on the host; preflight runs and reaches the signer across the private address |
| Backup / restore | Key backup made; server "lost"; restore with a wrong master key refused at start-up; restore with the right key brings back the same vault addresses. Database dump produced and inspected |
| GitHub Actions workflow | **Runs, fails (2026-12-16).** On GitHub the dependency audit, `prisma generate` with its real engine download, the schema check, typecheck, lint and five test suites pass — including the database suite against the official `postgres:16-alpine` image. The four suites that use the in-process Solana VM (blockchain, engine, signer, api) abort with `std::bad_alloc` before their first test on hosted runners (Ubuntu 24.04 and 26.04 images alike); the VM itself loads and answers in plain Node there, and all 173 tests pass locally. Cause not found. The build and browser-test jobs have therefore not run on GitHub |
| Live devnet/mainnet run | **Not performed** |

**What the container run did not cover.** Docker Hub is unreachable from the build environment, so the base images were local stand-ins: an Ubuntu 24.04 root filesystem with Node 22 in place of `node:22-bookworm-slim`, and Ubuntu's PostgreSQL 16, Redis 7.0 and Caddy 2.6 packages in place of `postgres:16-alpine`, `redis:7-alpine` and `caddy:2-alpine`. The Dockerfiles, compose files, Caddyfile and scripts are the real ones. Not covered: the official images themselves, TLS certificate issuance for a real domain, and `prisma generate` downloading its engine (bypassed here, as before).

What the tests run on: a real PostgreSQL (embedded), real SPL Token program execution in LiteSVM (an in-process Solana VM), the production signing core, validators and ledger. Two things are labeled fixtures: the liquidity venue (`WrapFixtureAdapter`, which wraps SOL 1:1 because no AMM exists in the local VM) and Pump program state (stubbed, because the Pump program cannot run there).

## First contact with mainnet (2026-12-19 and 2026-12-20)

The installation at igloo.fun runs on mainnet-beta with execution off. What has and has not been seen to work there:

| Thing | Status |
| --- | --- |
| Install scripts by hand on two servers, TLS, health, preflight | **Works.** Preflight right after a start reported one failure that passed seconds later; `app-up.sh` now re-checks before calling it a problem |
| Wallet sign-in with Phantom | **Works after a fix.** The challenge used the Sign-In With Solana header with extra fields, and Phantom refused to display it. It is now a plain message |
| Pump `create_v2` built by `prepareLaunch` | **Simulated successfully against mainnet** (read-only, a funded account as payer, signature checks off): the Pump program ran to completion, about 0.003 SOL. Not yet signed and sent by a real wallet |
| Text lengths adding up to 37 bytes | **Cannot be created on Pump.** Token-2022 pads a 355-byte mint by two bytes and `create_v2` does not fund them, so the transaction fails with `InsufficientFundsForRent`. `prepareLaunch` refuses this combination |
| The website talking to a Solana node from the browser | **Did not work.** `api.mainnet-beta.solana.com` answers browsers with 403. The launch page no longer does it: the API relays the signed creation (`POST /v1/launch/send`, creation transactions for the signed-in wallet only, simulated first) and reports the wallet balance |
| Phantom "Request blocked. This dApp could be malicious" on launch | **Seen once, with an empty wallet.** Phantom documents that a transaction it cannot simulate successfully triggers this. The page now stops before the wallet is asked when the wallet cannot pay. Whether Phantom also flags the new domain itself is not known |
| Launch through the site, registration, a deposit, a bonding-curve purchase and a distribution to one enrolled wallet | **Ran on mainnet** (2026-12-20, one campaign, one round completed). Two earlier rounds failed without spending anything because the signer's RPC address was wrong; the third completed, and both transactions were checked independently against a second RPC provider |
| Closing a campaign and the refund, purchases through Jupiter (graduated tokens), more than one recipient per round | **Not yet run on mainnet** |

## Creator fees into the vault automatically (2026-12-20)

The operator's concept is a coin whose creator fees all go back into the coin, as a platform others can launch on. The live campaign's coin already routes 100% of its creator fees to its vault, locked (read from chain: sharing config version 2, admin revoked, the vault at 10,000 bps). What was missing was bringing the fees in without anyone doing it by hand.

| Thing | Status |
| --- | --- |
| Reading what is waiting and building the collection with the official SDK | Completed. **Simulated read-only against mainnet** for the live coin with its vault as payer: ran to completion, nothing waiting at the time |
| Signer: new `COLLECT_FEES` intent with its own instruction allowlist, a 0.001 SOL cost ceiling and a no-token-movement check | Completed. Policy tests; over HTTP the signer refuses a transfer, a Pump purchase and another coin's collection under this intent |
| Bookkeeping: what arrived and the fee as separate ledger entries; signature stored before broadcast; never resent; the indexer does not book it a second time | Completed. Tested in the local VM with a labelled fixture standing in for Pump (books equal the chain after success, crash after landing, lost broadcast, failed simulation) |
| Worker: every five minutes, each open campaign | Completed. Not run on a server yet |
| A collection that fails on-chain after passing simulation | Booked as a network fee, by the same code path refunds use. **Not tested** for collections |
| A collection with real fees waiting; graduated coins | **Not yet run on mainnet** |
| Setting up the fee split from this site | Completed for coins on the bonding curve: a button on the campaign page, one wallet signature, always 100% to the campaign's own vault. Builder and relay check are unit-tested; the config creation and the split were **simulated read-only against mainnet** on a new coin. **Not yet signed by a real wallet.** Pump itself can still re-point a coin's creator fees (its community-takeover authority); nobody else can change a locked split |

## Paying holders automatically (2026-12-20)

Asked for by the operator: instead of enrolled wallets, every wallet holding the campaign's token is paid in every round, the more it holds the more it gets. It is a second mode beside the first, switched for the whole deployment with `RECIPIENT_MODE` (`scripts/recipient-mode.sh`); the default stays `enrolled`.

| Thing | Status |
| --- | --- |
| Holder list from chain, exclusions (creator, vaults, program addresses, opt-outs, denylist), largest-first cap | Completed. Tested in the local VM with real SPL token accounts |
| Proportional split with integer math, dust and rent rules, remainder carried over | Completed. Unit tests and full rounds in the local VM; books match the chain after every scenario |
| Per-recipient amounts through transaction builder, signing policy and signer; outflow equals the sum | Completed. The signer refuses swapped amounts, an amount off by one unit, and a plan with a missing or zero amount |
| Crash after a payout landed, opt-out between snapshot and payout, more holders than one transaction holds, a signer that is too old | Completed. Tested |
| Opt-out for wallets that never enrolled; signed opt-outs are no longer deleted after a year | Completed |
| Site text, wallet lookup, opt-out page, registration wizard and docs follow the mode | Completed. Both builds were checked for the right text |
| Database: `repeatable` rows may repeat per campaign, never per round; enrolled rows keep the once-per-campaign unique index | Completed. Migration `20261220000000_holder_distribution` |
| Token account layout assumed by the holder list (mint at 0, owner at 32, amount at 64; 170 bytes for this Token-2022 mint) | **Checked read-only against the live campaign's accounts on mainnet** (vault and bonding-curve token accounts decode to the right owners and amounts) |
| `getProgramAccounts` for the holder list on the deployment's own RPC provider | **Not verified.** The public endpoint used for checks refuses this call. `./scripts/preflight.sh` runs it on the server ("Recipients") and says how many holding addresses came back |
| A holder round with real money | **Not yet run on mainnet** |

Things to know about this mode: it never adds a holder (everyone paid already holds); the activity, age and minimum-value settings of a campaign are ignored; `maxRecipientsPerRound` decides how many holders are paid, largest first; reading the holder list is one heavy RPC call per round and grows with the number of holders; and the per-campaign choice that was discussed is not built — the mode is one setting for the whole deployment, because a per-campaign setting needs a database column and the Prisma client could not be regenerated in the build environment to use one.

## The IGLOO model: 70/30 fee lock, buy, lock and burn (2026-12-20)

**What it is.** A third mode, `RECIPIENT_MODE=burn`. Nothing is handed out. After each purchase the vault compares the price it paid (SOL spent / tokens received) with the price of its previous completed purchase, "the line":

- **Seal** (at or above the line, or first purchase): everything the vault holds is burned in one transaction.
- **Fracture** (below the line): half of the new block is burned (rounded down); the rest stays in the vault and is burned by the next seal.

The comparison is done on integers (`spent × line.tokens ≥ line.lamports × bought`). The decision, the line, the price and the planned burn are stored in the round before anything is signed. The burn is one SPL `BurnChecked`; the signer accepts nothing else for a `BURN` intent and checks in simulation that exactly the declared amount leaves the vault's token account.

**Fee lock.** The lock button now sets `[own vault 70%, central vault 30%]` for every coin except the main token, which sets 100% to its own vault (that vault is the central vault). The split comes from `MAIN_TOKEN_MINT` and `CENTRAL_FEE_SHARE_BPS` and the database, never from the caller. The relay recomputes it and compares the signed transaction's bytes with it. While the central share is above 0 and the central vault does not exist, the button locks nothing (`CENTRAL_NOT_READY`), because a lock is permanent.

**Signer.** New intent `BURN`; feature `burn`. `SIGNER_BURN_ONLY=true` makes the signer refuse every `DISTRIBUTION`, so tokens can leave a vault only by being burned; it reports `no-transfers` and the coin page and preflight say whether it does.

**Site.** Rebranded and rethemed (IGLOO, polar-night palette, igloo mark). In burn mode: new home page (the cycle, seal/fracture, the split, the central igloo, the village), new coin page (an igloo drawn from the coin's real purchases, burned and locked amounts, a block table with price, line, decision and burn transaction), new documentation set, and the recipient pages (enroll, leaderboard, analytics, network, wallet lookup) redirect because they have nothing to show.

**Verified.**

- 250 automated tests. New: burn policy (3), signer burn and burn-only over HTTP (2), ledger burn rows and constraint (1), engine seal / fracture / crash after broadcast / expired burn / tampered amount / old signer / unburnable token (7), one payout booked to two vaults (1), 70/30 builder and relay check (2), API central-vault flow (1).
- Read-only mainnet simulation (nothing signed or sent): the site's own 70/30 routing transaction, built for a coin created minutes earlier by someone else and simulated with `sigVerify: false`, ran `SweepCreatorFee`, `CreateFeeSharingConfig`, `UpdateFeeSharesV2` without error (179,138 compute units, 999 bytes). The resulting config account held two shareholders, 7,000 and 3,000 basis points, with the admin revoked.
- The site was built in burn mode and looked at in a headless browser against a local fixture API (home, coin, village, docs, mobile width).

**Not verified.**

- No burn, no 70/30 lock and no fee collection has happened with real money. The first real one is the test.
- The engine's burn tests place the purchase by hand (real tokens moved into the vault and booked the way a purchase is), because the local fixture venue sells wrapped SOL, which cannot be burned. From the decision onward everything is the production path. A purchase followed by a burn in one unbroken run has therefore not been exercised locally with a burnable token.
- Token-2022 coins (Pump.fun's current format): the burn instruction is the same and the policy accepts the Token-2022 program, but the tests burn classic SPL tokens.
- Coins that have left the bonding curve: the lock button does not support them, and purchases go through Jupiter, which is untested live.
- The 30% reaches the central vault when the coin's fee payout is triggered (the coin's own vault does it); it is booked by the indexer like any deposit. Tested with a stand-in transaction, not with Pump.fun's.
- Legal review. A main token whose vault receives a share of every other coin's fees should be looked at by a lawyer before public promotion.

**Site design (second pass, same day).** The site was restyled to the operator's mockups: warm white ground, chunky display headings (Titan One, body in Figtree, both bundled from npm, no font request to a third party), pale ice-blue surfaces, pill buttons, and an igloo drawn in that style. New pages `/blueprint` (Gather → Stockpile → Build → Freeze, then seal/fracture and the split) and `/central` (the main token's vault). The header is the logo, a pill of four links and the wallet button. Every number on these pages comes from the API: creator fees collected (deposits classified as creator fees), blocks built, igloos, share of the main token's supply burned (burned ÷ supply read at registration), what the central vault received in payouts shared with other coins, and each coin's stockpile against its purchase minimum. The mockups' sample figures are not in the code. The home-page igloo with a face is a mascot illustration and stands for no data; the igloos on the central, village and coin pages are drawn from real purchases and stay bare where nothing was bought.

Checked in a headless browser against a local fixture API at 1536 px and 390 px wide. The 10 browser tests (which run the site in `enrolled` mode against a full local stack) were not rerun after the redesign; one expectation (the home heading) was updated by hand.

**To switch a deployment to this model** see LANSERING.md, "IGLOO-modellen".

## First real-money results on mainnet (2026-12-21)

Checked directly on chain (finalized), not only in the application's own records:

- **Buy and burn on a Token-2022 Pump coin.** BALL round 4: 0.0507 SOL bought 1,762,099.511943 BALL, sealed, and one `burnChecked` of exactly that amount followed seven slots later, signed only by the vault. The mint's supply fell by exactly that amount. Vault balance on chain equals the ledger.
- **Main token.** `7MRT2uAA9KmsmXLrnmWTTXfnn6GuG5EfL2zGfxeEUdjV` ("igloo"), vault `6VxNjSLpw2Yq4BMEz2zJDSJjhBMPu5SABw757vi33fdH`. Its first block: 0.1013 SOL bought 3,224,448.755873 tokens, sealed and burned; supply fell by exactly that amount.
- **Fee lock with a real signature (100% variant).** The main token's sharing config on Pump.fun holds one shareholder, the vault, at 10,000 basis points, with the admin revoked.

Still not seen with real money: a fracture, a creator-fee collection (fees waiting were under the 0.005 SOL threshold when last checked), the 70/30 lock, coins off the bonding curve.

**Found in use and fixed.** A vault pays the network fee for collecting its own fees, so a vault that had never held SOL could not collect. The lock transaction now also sends a fixed 0.01 SOL from the creator to the vault when the vault holds less than 0.005 SOL. The relay accepts at most one such transfer, of exactly that amount, from the creator to that vault, and nothing else that moves SOL. Tested locally (builder, relay check, API); the transaction is 1,014 bytes (100%) or 1,048 bytes (70/30). Not yet signed for real.

**Block counts.** "Blocks built" now counts only purchases made in buy-lock-burn mode (`blocksBuilt`), not every round a campaign ever started.

## Definition of done (from the brief)

| Criterion | Status | Evidence / gap |
| --- | --- | --- |
| Application builds | Completed | `pnpm build` |
| Works on desktop and mobile | Completed | Screenshots reviewed at 1440 and 390 px; e2e asserts no horizontal overflow |
| Wallet authentication works | Completed (server) / In progress (browser) | Challenge, verify, replay, expiry and binding tested at API level. The browser wallet flow was not exercised with a real wallet extension |
| Real token metadata can be retrieved | Requires external credentials | `inspectMint` is tested against real SPL programs locally; never run against a live RPC |
| Campaigns persist in PostgreSQL | Completed | engine + api tests |
| Vault deposits observed and reconciled | Completed (local VM) | Webhook path, RPC polling path, duplicates; `Web3ChainReader` itself unverified live |
| Distribution jobs execute in a supported test environment | Completed (local VM) | Full rounds in LiteSVM; not yet on devnet or `solana-test-validator` |
| Confirmed transactions can be verified | Completed (local VM) | Settlement from landed transactions; Solscan links only resolve on public clusters |
| Duplicate distributions prevented | Completed | DB unique constraint under concurrency; five crash-recovery scenarios |
| Financial accounting reconciles | Completed | Tests assert ledger == chain to the lamport after every scenario |
| Analytics from actual data | Completed | No estimated values; unknowns are null |
| Creators can pause and resume | Completed | engine + api tests, UI controls |
| Administrative dashboard works | In progress | Built and builds; API tested; UI not exercised with a signed-in operator |
| Automated tests pass | Completed | see above |
| Deployment instructions complete | Completed (stand-in base images) | LANSERING.md, docs/DEPLOYMENT.md; scripts run end to end in containers. CI never run |
| Unsupported integrations documented | Completed | INTEGRATIONS.md |
| Mainnet execution disabled until authorized | Completed | Three independent gates, tested |

## By phase

### Phase 1 — Foundation: Completed
Monorepo (pnpm + Turborepo), strict TypeScript, ESLint (bans `parseFloat`), Prisma schema with 23 models, migrations, append-only triggers, Redis wiring, design system, site structure, documentation site.

Deviation: shadcn/ui components are hand-written in the same style (`packages/ui`, cva + tailwind-merge) rather than generated by the shadcn CLI. No Radix primitives; the wallet dialog uses the native `<dialog>`.

### Phase 2 — Blockchain read layer: Completed in code, unverified live
`ChainReader` with primary/fallback RPC, mint inspection (authorities, Token-2022 extensions, metadata from Token-2022 or Metaplex), Pump state via official SDK decoders, wallet authentication, transaction lookup.
- **Requires external credentials:** an RPC URL to verify `Web3ChainReader` and `readPumpState` against real accounts.

### Phase 3 — Campaign infrastructure: Completed
Registration with on-chain creator evidence, settings with deployment ceilings, vault abstraction, append-only ledger, deposit detection (webhook hint + RPC reconciliation), source classification.

### Phase 4 — Distribution infrastructure: Completed (local VM)
Opt-in enrollment and opt-out, eligibility with transparent reasons, cost-aware planning, auditable selection, batching to the transaction size limit, idempotent ATA creation + checked transfers, reconciliation, crash recovery.
- Not done: `solana-test-validator` runs (binary unavailable); LiteSVM was used instead.
- Limitation: address lookup tables are not used for distribution batches (about 8–10 recipients per transaction).

### Phase 5 — Swap integration: In progress
Unified adapter interface with the seven capabilities, quote policy, simulation, restricted signing, budget enforcement — all tested with the fixture venue.
- `JupiterAdapter` (Swap API v2 `/build`): **Requires external credentials** (`JUPITER_API_KEY`); request/response handling unit-tested, no live call.
- `PumpCurveAdapter` (official SDK): type-checked only, **never executed**.
- PumpSwap direct adapter: **not implemented** (migrated coins route through Jupiter).

### Phase 6 — Analytics: Completed, with gaps
Dashboards, retention windows (1h/24h/7d/30d) with incomplete-observation accounting, cost metrics, charts, leaderboard, network graph, live activity over SSE.
- **Blocked on a data source:** token price, market cap, liquidity, trading volume, and SOL/USD history. Shown as unavailable. USD values stay null until a price feed writes `PriceSnapshot` rows.
- Not implemented: "organic purchases" metric (cannot be identified reliably from recorded data); WebGL rendering (the graph is Canvas 2D with level-of-detail clustering and server-side sampling).
- Analytics queries load all of a campaign's recipients and snapshots into memory; fine for thousands, needs SQL aggregation beyond that.

### Phase 7 — Launchpad: In progress
Launch form, preview, validation, upload hardening, `create_v2` transaction built with the official SDK for the user's wallet to sign, verification of the finalized transaction.
- **Never executed** against the Pump program.
- Metadata storage: IPFS through Pinata when `PINATA_JWT` is set (**requires external credentials**, unverified live); otherwise the creator pastes a metadata URI.
- Fee routing is manual by design (verified instructions shown); HOLDERFLOW sends no fee-sharing transactions.

### Phase 8 — Production hardening: In progress
Done: threat model, RBAC, audit log, emergency switches, signer halt, rate limits, security headers, health endpoints, CI workflow, images and compose stacks built and run, deployment scripts, key backup and restore drill, preflight check, runbooks.
- **Requires security review:** everything that touches funds — signer, instruction policies, round runner, refunds.
- Not done: KMS/HSM key protection; error reporting and alerts (nothing notifies anyone when something stops); metrics; image scanning; load tests; Redis/database outage tests (only reasoned about, not simulated); re-validation of mint authorities before each round.

### Phase 9 — Mainnet pilot: Requires external credentials
The operator has asked for a launchable system. It is delivered with every spending switch off; turning them on is three manual steps (docs/DEPLOYMENT.md, "Activating spending"). Still outstanding, and stated to the operator: live verification of every integration (the devnet and small-amount mainnet steps in LANSERING.md), an independent security review, and legal review. None of these can be done from the build environment.

## Other items from the brief

| Item | Status |
| --- | --- |
| `programs/campaign-vault` (Anchor) | Design document only. **Requires security review** before any implementation holds funds |
| Notifications | In-page live notifications from the event stream. The `Notification` table is unused; no email/push |
| Theme controls | Not implemented (dark only, as the brand brief specifies) |
| Protocol fee / business model | **Not implemented.** The platform earns nothing. A fee needs a rate, a treasury wallet and its own signing policy; it was not invented on the operator's behalf |
| Premium plans, Stripe, SOL payments | Not implemented. `User.plan` column and env placeholders only |
| Native token module | Not implemented, intentionally. Ticker is configurable branding only |
| Demo mode | No demo data exists. `DEMO_MODE` is validated (refused in production) but nothing reads it. The local pipeline run fills a `localnet` database with real local-VM transactions instead |
| Browser e2e of signed flows | Not automated: needs an injected Wallet Standard test wallet. The same flows are tested end to end at API and engine level |
| Helius webhook address sync | Manual (add vault addresses to the webhook yourself) |
| Creator-fee cranking | Not implemented (see INTEGRATIONS.md) |
| Campaign closure refunds | Built and tested, and **switched off by default** by operator decision on 2026-12-20: what enters a vault stays in the coin. Campaigns cannot be closed, the worker schedules no refunds, and the signer refuses `REFUND` unless its own `SIGNER_REFUNDS_ENABLED=true` is set. Not enforced on-chain |
| Daily spending limits | Switched off by operator decision; still available per campaign and by configuration |

## Known issues

- Pump SDKs must be loaded through CommonJS (`pumpSdk.ts`); production bundling of api/worker has not been attempted — services run their TypeScript through `tsx`.
- Prisma migrations were generated by `schema-to-sql.ts`, not `prisma migrate diff` (schema engine could not be downloaded). A test checks columns and nullability. They are applied by the project's own runner, which records them in `_hf_migrations`, not in Prisma's `_prisma_migrations` table.
- The init migration was edited in place in this session (nullable daily limit, `REFUND` transaction kind). That is only acceptable because no database had been deployed; from the first deployment on, migrations are append-only.
- The images are large (about 2.5 GB each unpacked) because services run from source with development dependencies installed.
- `bigint: Failed to load bindings, pure JS will be used` is printed at start-up by a Solana dependency. It is a performance note, not an error.
- A refund of leftover tokens needs a little SOL in the vault (fee, and rent if the creator has no token account yet). The 0.02 SOL reserve covers it; if a vault was drained below that, the refund reports what is missing.
- In the sandbox `prisma generate` needed `PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING=1 PRISMA_SCHEMA_ENGINE_BINARY=/bin/true`. With normal internet access neither is needed.
- Sybil resistance is weak (SECURITY.md, T9). When holders are paid, buying in just before a round is possible and cannot be prevented (T9b).
- When holders are paid, stored rows grow with holders × rounds (one recipient row and one balance reading per wallet per round, up to 96 rounds a day). Analytics reads all of them for a campaign on every pass. Fine for hundreds of holders; with thousands it needs summarising or pruning, which is not built.
- `DistributionRecipient.repeatable` and the partial unique index exist in the migration and in `schema.prisma`, but holder rows are written with raw SQL: the generated Prisma client in the build environment predates the column and could not be regenerated there.

## Next steps, in order

1. Operator: follow LANSERING.md on devnet and report what step 4 shows. That is the first live run of the Pump SDK paths (state reading, bonding-curve purchase, launch) and of the real base images.
2. Operator: mainnet with small amounts; `./scripts/preflight.sh <mint>` checks a real Jupiter route against the purchase rules before anything is spent.
3. Decide: protocol fee, legal review, security review.
4. Error reporting and alerts.
5. Vault keys behind a KMS/HSM `KeyEncryptor`.

## Version 1 transactions (2026-12-21)

Solana mainnet has carried a third transaction format, version 1, since September 2026. The chain reader asked
nodes for "version 0 at most", so every version 1 transaction was refused with RPC error -32015. The live
preflight caught it ("Solana RPC: transaction history"). The consequence was wider than the check: deposit
detection reads each finalized transaction that touches a vault, in order, and a single version 1 transaction
there would have stopped that vault's deposits from being recorded. The reader now asks for version 1 at most
(`MAX_TRANSACTION_VERSION`); `reader.test.ts` replays the node's refusal and a mainnet-shaped version 1 reply.
Everything the platform itself builds and signs is still version 0.

The preflight's Jupiter sample (0.01 SOL to USDC) now reports a route that goes through another token as a
warning rather than a failure: the purchase rules refuse such a route (no token account for any mint but wSOL
and the campaign's), which is the rule working. Not seen with real money: a coin that has left the bonding
curve. If Jupiter offers such a coin only multi-token routes, its purchases wait until a direct route is offered.

## First coin off the bonding curve (2026-12-21)

$igloo completed its bonding curve at about 20:23 UTC and moved to PumpSwap. Two things stopped for it, and
nothing was lost: the vault kept its SOL and the uncollected fees stayed with Pump.fun under the locked split.

1. **Fee collection was refused by our own rules.** For a graduated coin Pump's SDK builds a pool-side
   `sweep_creator_fee` that names the pool and the creator-vault authority, but neither the mint nor the
   sharing config. The fee-collection policy required one of those two, so it answered `OTHER_COIN` and no
   transaction was built. The policy now also accepts a Pump AMM instruction that names the coin's canonical
   pool (an address derived from the mint). Checked against mainnet: the instructions the SDK builds for
   $igloo are refused by the old policy and accepted by the new one, and the same transaction simulates
   successfully (the vault would receive 1.32 SOL). **The signer applies the same policy, so both servers
   need the update.**
2. **The first purchase through Jupiter was 629,774 lamports over the round budget** (`simulated spend
   410301625 exceeds the round budget 409671851`). The route itself passed the purchase rules. What the extra
   cost is has not been established; a one-time account that PumpSwap creates for a first-time buyer is the
   likely cause. A purchase that simulates up to 0.005 SOL over the budget is now prepared once more, smaller
   by the overshoot plus a small margin. The budget is not raised, nothing is signed before the second
   preparation, and a purchase further over the budget is refused as before.

Not yet seen with real money after these changes: a fee collection and a purchase for a graduated coin.

## Five additions to the site (2026-12-22)

| Addition | Where | Checked how |
| --- | --- | --- |
| Share card per coin (1200x630 image, link-preview title and text) | `apps/web/src/app/coin/[mint]/opengraph-image.tsx`, `page.tsx` | rendered from a snapshot of live figures; tags read from the served HTML |
| Burn feed on the home page | `GET /v1/burns`, `components/igloo-extras.tsx` | API test against the ledger; looked at on desktop and phone widths |
| Leaderboard in the Village | `GET /v1/igloos/leaderboard`, `/explore?view=leaderboard` | API test; three rankings |
| "Check it yourself" on each coin | `components/igloo-extras.tsx` (`VerifyBox`) | real mainnet readings of the main vault replayed to the page: SOL, locked tokens, supply and fee share |
| Creator page | `GET /v1/creators/:wallet`, `/creator/[wallet]` | API test |

"Check it yourself" reads Solana from the visitor's browser with plain account reads
(`getBalance`, `getAccountInfo`), because some RPC providers refuse `getTokenSupply`. It
compares the vault's SOL and tokens with the site's books, the supply that is gone with what
the vault burned, and the vault's share in Pump.fun's fee-sharing account with what the site
shows. Whether the fee-sharing admin is removed is not decoded in the browser; the box links
to the account instead.

The leaderboard ranks only what each coin's own vault did. Price, volume and holder counts
are not part of it.

Not checked: the share card as X, Telegram and Discord actually draw it (that needs the
deployed site), and the 10 Playwright end-to-end tests were not rerun.

Found while checking the live site for this update, and fixed in it: analytics were only
computed for coins that had paid a recipient, so with buy-lock-burn every coin except one showed
"0 SOL" for what its vault had received and spent. The indexer now computes them for every coin
that has received or done anything, the ledger sums no longer depend on the build's Prisma client
knowing the burn entry type, and the page shows a dash instead of a zero when no total exists.

After the first deployment (2026-12-22): "Check it yourself" failed on the live site with
"Access forbidden". The site's browser RPC is Solana's public mainnet endpoint, which answers
servers but refuses browsers (HTTP 403; confirmed from two origins). The box now asks a list of
endpoints in order and uses the first that answers, starting on mainnet with
`https://solana-rpc.publicnode.com` (confirmed to answer a browser on an unrelated origin), and
says which host answered. The list is `NEXT_PUBLIC_VERIFY_RPC_URLS`; the content policy allows
the same hosts. Everything else in the update was confirmed on the live site: burn feed,
leaderboard, creator page, share card image and link-preview tags, and analytics for every coin.

## Last 24 hours and central contributors (2026-12-22)

- `GET /v1/stats` carries `last24h`: blocks built, burns, SOL spent on purchases and creator fees
  collected in the 24 hours before the answer. The home page shows them under the totals.
- `GET /v1/central/contributors`: what each coin has sent to the central vault, counted from fee
  payouts that paid the coin's own vault and the central vault in one transaction. The Central
  Igloo page lists them under "Who built it". Checked against live data read through the browser:
  the per-coin sums add up to the "Ecosystem contributions" figure the site already showed.
- One API test covers both. Not yet seen on the live site.

## Burned supply read from Solana (2026-12-22)

**What was wrong.** Every "supply frozen" and "burned" figure on the site was the amount the coin's
own vault had burned, from its books. Two coins have also been burned by other holders, so the
site showed less than is really gone: on 2026-12-22 at 13:57 (slot 484607725) $igloo's supply on
Solana was 884,632,783.59 (115.37M gone, 11.54%) while the site showed 55.12M (5.51%); Pingu's
was 940,969,155.47 (59.03M gone) against 17.03M shown. For Olaf, BALL, polarbears and PENGUIN the
supply drop equals the vault's burns to the last unit.

**What it does now.** The API reads each coin's mint account (one batched call, cached 30
seconds) and reports `supplyNow`, `supplyBurned` (registered supply minus supply now: every burn,
whoever made it), `burnedByOthers` and `frozenPpm`, next to `tokensBurned`, which is still the
vault's own burns. On `/v1/tokens`, `/v1/tokens/:mint`, `/v1/igloos/leaderboard` and
`/v1/creators/:wallet`. When the chain cannot be read, or the supply has grown since registration,
the three new fields are null and `frozenPpm` falls back to the vault's own burns: never a guess,
never an error. The site shows the total with the vault's part named beside it (coin page,
Central Igloo page, home and village figures, leaderboard with a "By its vault" column, creator
page, share card, page description, and the "Check it yourself" row).

"Locked" is unchanged: the vault's token balance from its books, which the "Check it yourself"
box compares with the chain.

**Limits.** "Registered supply" is the supply read when the coin joined; for a coin registered
after burns had already happened, earlier burns are not counted. Who the other burners are is not
looked up. The leaderboard's "supply frozen" ranking now counts every burn of a coin, so a holder
who burns tokens moves the coin up; blocks and SOL spent still count only the vault.

**Tested.** API test with the local chain reporting different supplies: vault-only burns, burns
by others, a cached reading, a reading behind the books, a grown supply, and an unreadable chain;
the four figures are the same on all four endpoints. The pages were looked at in a local build
fed with the day's real readings, on desktop and phone width. **Not tested**: against the live
API before deployment.

## Claim floor lowered to 0.001 SOL; first 70/30 coin off the curve (2026-12-22)

**Seen on mainnet.** Pingu, the first coin with a 70/30 lock, left the bonding curve between
12:40 and 13:43 local time. Read from Solana afterwards: the payout at 14:08:22 gave Pingu's vault
60,600,370 lamports and the central vault 25,971,587 (exactly 70/30); the vault bought and burned
at 13:49 and 14:08, both after the bond; none of the vault's last 40 transactions failed.

**Why claims looked stopped.** They were not. Fees of a bonded coin collect in the pool's
creator-fee account in small pieces. At the 13:58 and 14:03 checks 0.0013 and 0.0025 SOL were
waiting, the vault's share was under the 0.005 SOL floor, and both checks did nothing; the 14:08
check collected 0.084 SOL after one large trade. Nothing was lost.

**Change.** `MIN_FEE_COLLECTION_LAMPORTS` is 0.001 SOL instead of 0.005, so a vault collects more
often. The total collected is the same; more collections means more network fees in sum. Pump.fun's
own minimum for a payout still applies, and the vault must still hold 0.002 SOL to pay for one.
Tested in the engine suite (collects at 0.001 SOL, not at 999,900 lamports). **Not yet seen on
mainnet** with the new floor.

## Faster updates on the app server (2026-12-22)

**Why an update took 10 to 15 minutes.** Both image build files copied the whole repository
before installing dependencies, so any change, however small, downloaded and installed every
dependency again, for three images, and rebuilt both websites.

**What changed** (`infrastructure/docker/Dockerfile.service`, `Dockerfile.next`; the scripts and
compose files are unchanged):
- The package store is kept on the server between builds (a BuildKit cache mount, not part of
  any image). An update downloads only what the store lacks; anything missing is downloaded as
  before, so a cleared cache costs time, not a failed build.
- The services image contains the four services and the shared packages, not the websites. A
  website change leaves it untouched, and the API, worker and indexer are not restarted.
- A website image contains its own app and the four packages it imports (config, core, types,
  ui). A backend change leaves both website images untouched.

**Tested** with the real build files on a local Docker engine. The base image could not be
downloaded there, so a stand-in built from the same Node 22 was used, and the services build was
run without its last step (`prisma generate`, which needs a host that machine cannot reach; that
step is unchanged). Measured there: nothing changed 0.4 s; backend-only change: website image
0.3 s (not rebuilt), services image 38 s; website change: website image 97 s, services image
0.7 s (not rebuilt). The built website and admin images were started and served their front
pages. **Not measured on the server**: its disk and CPU are slower, and the first update after
this change is a full build, because its cache starts empty.

**Limits.** `--mount=type=cache` needs BuildKit, which current Docker uses by default; with the
old builder the build stops with a syntax error and the running site is left as it is. If a
website starts importing another workspace package, it must be added to `Dockerfile.next`.

## Pairing step 7: checked pair list, pair selector, pair amounts on the site (2026-12-22; in the code, switched off)

`PAIRING_ENABLED` is off by default; with it off nothing below changes any behaviour. How it is
switched on, in which order, is in `docs/PAIRING.md` under "Switching it on".

- **Checked pair list** (`packages/engine/src/pairs.ts`): every pair Pump.fun lists is given a
  verdict: on the list, no issuer power to take, pause or pre-freeze, no transfer fee or attached
  transfer program, and a route to SOL that passes the exchange rules. Built by the worker every
  three hours, stored in Redis, served by `GET /v1/pairs`. Fails closed: no list, no pairs.
- **Launch**: `POST /v1/launch/prepare` accepts `quoteMint` for an approved pair; the launch form
  has a pair selector with issuer warnings.
- **Registration** refuses a paired coin on a pair the list does not approve, and finds a paired
  coin's purchase route among the pair venues.
- **Test phase** (`PAIRING_ACCESS=owner`, the default): with pairing on, only the OWNER wallets
  can launch or register a paired coin until `./scripts/pairing.sh public` is run.
- **Signer**: pair requests have their own list of venues, which includes Pump.fun's pool
  program; without it a bonded paired coin could not have been bought.
- **Lock for paired coins**: the fee lock names the pair token and opens the two pair-token
  accounts Pump.fun's payout needs; simulated on mainnet for the first real paired coin.
- **Launch form**: Pump.fun-style pair picker (search, logos, market cap, liquidity from
  DexScreener, display only), image drop zone; the lock button and the vault's starting amount
  are on the last registration step, which does not let go before the lock is confirmed.
- **Not built**: pairing with any Pump.fun coin by address (Pump.fun's `pumpQuote` path).
- **Route fix**: the exchange asks Jupiter again with fewer accounts allowed when the first
  route goes through a third token (USDC had dropped off the list for that reason).
- **On mainnet so far**: the pair list built against real Jupiter (with the route fix: 109
  approved); two paired coins launched, registered and locked from the site; a 70/30 fee payout
  in a pair token; two exchanges of a pair token for SOL; and, on 2026-12-22, purchases paid
  with a pair token (STONK) followed by their burns, the supply on Solana falling by the amount
  burned. Not yet on mainnet: a paired coin after it has bonded.
- **Starter for a paired vault**: 0.03 SOL (0.01 SOL for SOL coins), so its first fees buy the
  coin instead of refilling its SOL.
- **Hiding a coin from the lists**: the owner can take a coin out of the Village, the feeds, the
  leaderboards and search from the operator console ("Hide from site"), and put it back. It is a
  list of mints in `SystemConfiguration` (`listing.hiddenMints`), written with an audit entry.
  It changes the lists only: the coin's own page still opens (and says it is not listed), its
  vault keeps collecting, buying and burning, and every site-wide total, the creator's page and
  the central igloo's contributor list still count it. The main token cannot be hidden. Tested in
  the API suite; not yet used on mainnet.
- **Seven site features (2026-12-23)**, all read-only and none touching a vault:
  - *Holiday look*: falling snow and a string of lights on every igloo from 23 December to
    1 January (UTC), then off by itself. A visitor can switch it off (footer); it does not run
    for visitors who asked for reduced motion.
  - *The Race* (`/race`, `GET /v1/race/week`): blocks each coin's own vault built since Monday
    00:00 UTC, last week's top three, and a share image. The main token is shown beside the race
    and not ranked. Hidden coins are left out. There is no prize.
  - *My Village* (`/my-village`): a visitor follows up to 30 igloos with a star. The list lives
    in the visitor's browser only.
  - *Notifications*: a browser notification when a followed igloo burns a block. It is raised by
    the open page from the live event stream, so it arrives only while the site is open in a
    tab; most phone browsers do not allow it. Push to a closed browser is **not built**.
  - *Next purchase*: the coin page counts down to the earliest time the vault may buy again.
  - *Block receipts* (`/coin/:mint/block/:n`, `GET /v1/tokens/:mint/blocks/:n`): one purchase
    and its burn, with a share image and both transactions.
  - *Burn calendar* (`GET /v1/tokens/:mint/burn-days`): the last 26 weeks, one square per UTC day.
  The three endpoints are tested in the API suite. The pages were looked at in a local preview on
  a computer and a phone width; they have not been used on the live site yet.
- **Tests**: 364 automated tests, all passing (blockchain 121, engine 93, API 37, security 37,
  core 35, signer 16, database 13, config 7, analytics 5); `pnpm lint` 16/16; web build OK.
- **Not verified**: real exchange routes (needs the server's Jupiter key; first checked when the
  worker builds the list on the server), a paired launch with a wallet, anything sent on mainnet.
- **7c, showing it**: the coin page, the block table and the central contributors table show
  pair-token amounts in their own asset (never mixed into SOL figures), and the SOL that came
  from exchanges. Site-wide totals and explore cards still count SOL only.

Details: `docs/PAIRING.md`, step 7.

## V2 phase 2: Igloo Residents (2026-12-23; on branch `v2`, not deployed)

- **What it is**: a wallet that signs in and holds at least `RESIDENT_MIN_TOKENS` (100,000 by
  default) of the main token becomes a Resident with a number, a penguin, a rank and a pass.
  Cosmetic only: no payout, nothing transferred, nothing locked.
- **Counting**: the API process reads each Resident's balance from Solana about every 15
  minutes. Time is added only between two checks that both found enough, at most 6 hours per
  check. Too little pauses the count; counted time never goes down.
- **Not proven**: what a wallet held between two checks. Only the associated token account is
  read. One person can hold several Residents.
- **Tested**: API suite (39 tests) covers moving in, counting, the cap, pause and return,
  locked pieces and the off switch. Pages checked in a local preview with made-up sample
  Residents. **Not tested**: connect, sign and "Become a Resident" with a real wallet in a
  browser.
- **Database**: migration `20261223000100_residents`, three new tables, nothing existing changed.

Details: `docs/V2.md`.

## V2 phases 3 to 5: map, race, games, Terminal, Wrapped (2026-12-23; on branch `v2`, not deployed)

- **Built**: Village Map with igloo levels, penguins and weather; the race as a snow track,
  King of the Igloo and the Hall of Fame; the Community Pick (one vote per Resident per day);
  Snowball Battles (three free snowballs a day, rolled on the server); the Terminal (1H to All);
  Wrapped with share cards in three sizes; the Great Freeze page; drawings on milestone receipts.
- **What they rest on**: recorded rounds and burns, and Residents. No vault, fee, burn or token
  is changed, nothing is staked and nothing is paid out.
- **Tested**: API suite (39 tests) covers each endpoint, including the refusals. Pages checked
  in a local preview at desktop and phone width. **Not tested**: a real wallet in a browser,
  the Playwright suite, anything on mainnet.
- **Not built**: what the Great Freeze milestones open; a calendar of seasons; price, volume or
  holder data (shown as unavailable).
- **Database**: migration `20261223000200_village_games`, two new tables.

Details: `docs/V2.md`.

