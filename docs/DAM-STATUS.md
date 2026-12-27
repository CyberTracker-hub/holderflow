# DAM.FUN — working log

Short log for the rebuild of Igloo into DAM.FUN. Newest entry last. On resume: read this file and `git diff main...dam-fun-rebuild`, continue from the last verified state.

## Starting point (2026-12-27)

- Repository `CyberTracker-hub/holderflow`, `main` at `4900a24` ("Merge branch 'hotfix-burn-retry'"). Work happens on the local branch `dam-fun-rebuild`. Nothing is pushed.
- Stack: pnpm 10 + turbo monorepo, Node 22, TypeScript strict. `apps/web` (Next 16, Tailwind 4), `apps/api` (Fastify), `apps/worker`, `apps/indexer`, `apps/signer`, `apps/admin`; packages `core`, `engine`, `blockchain`, `database` (Prisma 7 + SQL migrations applied by the project's own runner), `security`, `config`, `types`, `ui`, `testing`.
- Baseline before any change: `pnpm test` 366 tests pass in 10 suites, `pnpm typecheck` 17/17, `pnpm lint` 16/16. In this sandbox `prisma generate` needs `PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING=1 PRISMA_SCHEMA_ENGINE_BINARY=/bin/true` (binaries.prisma.sh is unreachable).
- No worker, indexer or signer was started against any environment. No `.env` exists in the checkout; nothing here can reach production.

## Today's system, from the source

- Fee flow: Pump.fun creator fees -> the coin's fee-sharing config (set once from the site, admin then revoked) -> paid pro rata to the shareholders by Pump's permissionless `distribute_creator_fees_v2`. Igloo locks `[own vault 70%, central vault 30%]` (`CENTRAL_FEE_SHARE_BPS=3000`); the main token locks 100% to its own vault, which is the central vault. The split is done by Pump on-chain, not by any job here.
- Each vault: deposits are indexed from finalized signatures -> round runner (`packages/engine/src/rounds.ts`) buys the coin with the spendable balance in one order -> seal (burn everything held) or fracture (burn half of the new block, keep the rest locked).
- Site in burn mode: Home, The Village (`/explore`), The Race, My Village, Build an Igloo (`/launch`), Central Igloo, The Blueprint, coin page `/coin/<mint>` with block receipts and a burn calendar.

## Decisions

1. **A separate, pure engine.** `@holderflow/dam` has no I/O and does not touch the Igloo round runner. The Igloo engine, its tables, seeds, program ids and API routes are unchanged, so nothing that runs today behaves differently.
2. **Event log, not counters.** The ledger is a projection of append-only events with unique keys; jobs are versioned and guarded by a per-mint lease. Duplicates, restarts and two workers cannot count twice.
3. **80/20 for new launches only.** `CENTRAL_FEE_SHARE_BPS` defaults to 2,000 (was 3,000) in the code, the deployment compose file and the site's Dockerfile, so the site and the services cannot disagree. No live environment was touched. Splits already locked are read from the chain and shown as they are (`Legacy split 70/30`). No job re-divides what Pump has paid.
4. **A section is a verified permanent LP lock.** Counted only when the engine can prove it (LP burned). A time lock is shown with its date, an unreadable one as "Lock unverified", a failed one as "Lock pending"; none of them adds a log. Buybacks, burns, unlocked liquidity and the Reservoir are separate lines and are never drawn as logs.
5. **Buyback before liquidity in a cycle**, because a deposit changes the pool the buyback was planned against. Liquidity runs when no buy order can move.
6. **Level-2 values, liquidity-level thresholds and buyback limits are defaults in code**, named as test starting values (`split.ts`, `regime.ts`, `buyback.ts`, `runner.ts`).
7. **Execution is off.** `executionEnabled: false`, `mainnetExecution: false`. The real API serves `/v1/dam/*` read-only; routes that change anything exist only in the demo server.
8. **Tokens from before DAM** are projected read-only from the existing tables (`LegacyDamSource`, engine `IGLOO_LEGACY`). Igloo blocks are kept apart from DAM sections.
9. **No new token, mint, wallet, team fee or extra split.** DAM.FUN is a brand; the main token keeps its mint and its real name. No partnership with Pump is claimed anywhere.
10. **Design.** Paper `#F5F1E5`, pine ink `#192E27`, river `#397E91`, timber `#90532F`, signal `#F36B2B`. Bricolage Grotesque for the wordmark and headings, Figtree for text, tabular figures for numbers. One ink line, flat fills, small corners, hard-edged buttons. All artwork is drawn in `art.tsx` and exported as SVG.
11. **Old addresses redirect** (`/explore`, `/my-village`, `/central`, `/blueprint`, `/coin/...`). Temporary redirects until the domain is decided.
12. **Pages for the enrolled and holders recipient modes were removed from the site** (leaderboard, network graph, wallet lookup, analytics, enroll). The live mode is burn. Their API routes and engine code are untouched; their addresses lead to the River.
13. **Followers are kept.** My Dams reads the same browser storage key as My Village.
14. **The old browser tests were replaced, not edited to pass.** `apps/web/e2e/public.spec.ts` tested the removed pages; `apps/web/e2e/dam.spec.ts` (21 tests) covers the new site. No unit or integration test was weakened or removed.
15. **Prettier was not applied.** The repository has no Prettier configuration and its existing files do not pass `prettier --check`; applying it would rewrite files this work did not touch. Lint is the style gate and passes.

## Files

- New: `packages/dam/**`, `packages/engine/src/dam.ts` (+ test), `packages/database/prisma/migrations/20261227000000_dam/`, `apps/api/src/routes/dam.ts`, `apps/api/src/demo.ts`, `apps/api/src/dam.test.ts`, `scripts/demo.mjs`, `apps/web/src/components/dam/**`, `apps/web/src/lib/dam*.ts`, `apps/web/src/lib/server-dam.ts`, the pages under `apps/web/src/app/{river,my-dams,dam,big-dam,race,how-it-works,brand}`, `apps/web/public/brand/*.svg`, `apps/web/e2e/dam.spec.ts`, `docs/DAM.md`, `docs/screenshots/`.
- Changed: `packages/database/prisma/schema.prisma` (five models appended), `packages/config/src/{index,branding}.ts`, `packages/ui/src/{styles.css,variants.ts}`, `apps/api/src/app.ts`, `apps/web/next.config.ts`, the launch and register pages, the docs pages, `apps/admin` wording, `.env.example`, `README.md`.
- Removed from the site: the Igloo pages and components listed under decision 12 and their snow and ice artwork.

## The DAM engine on a real chain (added 2026-12-27, evening)

16. **Purchases reuse the venues the Igloo round runner already buys through** (bonding curve, then Jupiter for a migrated coin), under the existing `SWAP` request. Only the liquidity deposit and the LP burn are new on the signing side.
17. **The signer derives the pool and the LP mint itself** and bounds a deposit by simulation: coin out, SOL out, LP tokens in. An LP burn must destroy exactly the declared amount and move nothing else.
18. **A deposit is sized on the pool's own figures when it is built**, with Pump's SDK, inside the two ceilings the engine gives. The books are written from what the landed transaction did.
19. **A purchase enforces the planned minimum on chain**: the venue's slippage allowance is set to the room between its price now and that minimum. If the price is already past it, nothing is signed.
20. **A transaction is called gone only when the chain has passed its last valid block** and still does not know the signature. Until then it is pending and never sent again.
21. **Per coin, opt-in** (`DAM_ENGINE_MINTS`), and the Igloo round runner refuses a listed coin. Signing needs `DAM_EXECUTION_ENABLED`, and on mainnet `DAM_MAINNET_EXECUTION`, on top of the deployment's own execution switches.
22. **Pauses reuse what exists**: a coin's own pause and the operator console's global pause and emergency stop.
23. **Only SOL-paired coins with no Igloo history** in this version.
24. The signer test that lists the signer's features was updated for the new feature name (`liquidity`). No other existing test changed.

## Two sites and faster rollouts (added 2026-12-27, late evening)

25. **The Igloo site is kept as its own app** (`apps/igloo`, with its old look in `packages/ui-igloo`), view-only, on `IGLOO_DOMAIN`. It cannot launch, register or lock: one deployment has one split, and a lock is permanent.
26. **Images can be built by GitHub and fetched by the server** (`app-up.sh --pull`), bound to the commit and to the server's settings. Rolling out stays manual.
27. **Found while preparing this:** the site image did not include `packages/dam` and would not have built on the server, and it still defaulted the brand name to IGLOO. Both fixed, and the image build rehearsed from exactly the files the image contains.

## Last passed check (2026-12-27)

- `pnpm typecheck`: 18 of 18 packages.
- `pnpm lint`: 17 of 17 packages.
- `pnpm test`: 517 tests in 10 packages (366 before this work).
- `pnpm build`: passes.
- Browser tests against `pnpm demo -- --build`: 21 of 21.
- Screenshots at 390, 768 and 1440 px in `docs/screenshots/`.
- A one-minute walkthrough of the demo in `docs/screenshots/walkthrough.mp4` (simulated data only).
- Clean start: a fresh clone of this branch with no `.env`, then `pnpm install` and `pnpm demo`, serves the site and the simulation API.
- Secrets: the staged changes were searched for keys, tokens and key-shaped strings; none found. No `.env`, key file or demo state file is committed.

## Next step

Run the whole cycle on devnet with a throwaway coin, have the signer requests and the chain adapter reviewed, then one coin on mainnet with small amounts. See [DAM.md](./DAM.md).

## X Layer (started 2026-12-27, night)

The owner decided to move the platform to X Layer (OKX's EVM layer 2, chain 196) and asked for a launchpad there quickly. Pump.fun does not exist on X Layer, so launches go through Flap (flap.sh), which is deployed there, with its Tax Token V3:

- A launch is one transaction from the creator's own wallet: `Portal.newTokenV6`. No custom contract and no custodial key.
- The split is fixed at launch and carried out by Flap's contracts: 20% of the tax to The Big DAM (`mktBps` 2000, the beneficiary), 40% burned (`deflationBps` 4000), 40% added as liquidity with the LP tokens sent to the dead address (`lpBps` 4000). There is no Reservoir on X Layer: Flap's token has no slot for one.
- Source of the interface: Flap's own public repositories (`flap-sh/FlapVaultExample`, `flap-sh/flap-skills`) and docs.flap.sh. Addresses on X Layer are from Flap's "Deployed Contract Addresses" page.
- Not possible from the build environment: reaching X Layer. Nothing here has been run against the chain; the site simulates the transaction against the chain before it asks for a signature.
