# DAM.FUN V2: status

Working log for the V2 assignment (`DAM-FUN-V2.md`). Branch `dam-v2`, cut from `dam-fun-rebuild` at `7a9a50f`. Nothing here is deployed, and nothing has been run against a real chain.

Statuses: **verified** (run against real data), **simulated only**, **partial**, **blocked**.

## Where V2 lives

V2 is built on the Solana side of the site, as the assignment says ("do not switch from Solana to X Layer"). The X Layer front page and launch from earlier the same evening are left as they are; that was the owner's own decision and the assignment does not mention it. See "Decisions for the owner".

## Environment check before starting

- No `.env`, no database, no Redis, no RPC endpoint and no signer exist in the build environment. The demo (`pnpm demo`) is two processes with no signer in them.
- Baseline before V2: 543 unit tests, 24 browser tests, typecheck, lint and build all passing.

## Modules

| Module | Status | Code | Tests | Limit |
| --- | --- | --- | --- | --- |
| Four market conditions | simulated only | `packages/dam/src/split.ts`, `regime.ts`, `runner.ts` | `packages/dam/src/v2.test.ts` | Live deployments measure price impact only, so EXTREME_VOLATILITY is never entered live. Thresholds are test values. |
| A. Explorer | in progress | `packages/dam/src/explorer.ts` | `v2.test.ts` | |
| B. Terminal | in progress | `packages/dam/src/sim/marketdata.ts`, `amm.ts` | `v2.test.ts` | Market data is a simulated tape. |
| C. Intelligence | in progress | `packages/dam/src/intelligence.ts` | `v2.test.ts` | |
| D. Shield | in progress | `packages/shield` | `packages/shield/src/index.test.ts` | Off-chain attestation with a test key. |
| E. Rewards | in progress | `packages/dam/src/rewards.ts` | `v2.test.ts` | Simulated pot. |
| F. Connect | in progress | `packages/dam/src/connect.ts` | `v2.test.ts` | |
