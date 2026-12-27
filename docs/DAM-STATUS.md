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

