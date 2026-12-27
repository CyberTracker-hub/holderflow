# DAM.FUN V2: status

Working log for the V2 assignment (`DAM-FUN-V2.md`). Branch `dam-v2`, cut from `dam-fun-rebuild` at `7a9a50f`; local while it was built, and put on GitHub later the same night when the owner asked for it. **Nothing here is deployed or run against a real chain. No real transaction was sent and no key was used.**

**Later the same night the owner chose X Layer, and V2 was rebuilt there. That part is in [`DAM-V2-XLAYER.md`](./DAM-V2-XLAYER.md), with the newest check results. This file is the Solana V2, which is unchanged.**

Statuses: **verified** (run against real data), **simulated only** (runs, and is tested, on the local simulation), **partial**, **blocked**.

## Try it

```bash
pnpm install
pnpm demo -- --fresh        # http://localhost:3000, no secrets
```

Click path: **Solana** in the menu, **River**, a token, then the four views at the top of the token page (**Dam, Terminal, Intelligence, Rewards**). The other pages are in the Solana row and the footer: **Explorer**, **Verify launch**, **Connect existing token**, **Market Simulator**, **My wallet**.

Browser tests, with the demo running: `PLAYWRIGHT_CHANNEL=chrome pnpm demo:e2e`.

## Where V2 lives, and the one conflict

V2 is built on the Solana side of the site, as the assignment says ("do not switch from Solana to X Layer"). Earlier the same evening the owner decided to move the launch to X Layer and to launch a main token there; that work (the X Layer front page and launch through Flap) is on this branch too and was left exactly as it was. So the branch now holds both: X Layer is the front page, and V2 is under **Solana**. Which of the two the product is going to be is the owner's decision; see the end of this file.

## Environment check before starting

- The build environment has no `.env`, database, Redis, RPC endpoint or signer. `pnpm demo` is two processes with no signer in them, so nothing could reach production or sign.
- Baseline before V2: 543 unit tests, 24 browser tests, typecheck, lint and build all passing.

## Modules

| Module | Status | What exists | Main files | Tests | What is missing |
| --- | --- | --- | --- | --- | --- |
| Four market conditions | **simulated only** | Low 25/65/10, Normal 50/40/10, High 70/20/10, Extreme volatility 15/15/70, as a versioned table (`test-2`). Separate lines in and out of each condition, three valid measurements, extreme volatility overrides the liquidity level, a failed measurement means waiting, a cycle freezes its condition and records the table's version. The Big DAM's 20% is booked on its own books only. | `packages/dam/src/split.ts`, `regime.ts`, `runner.ts`, `sim/world.ts` | `packages/dam/src/v2.test.ts` (32), `math.test.ts`, `runner.test.ts` | A real deployment's probe measures price impact only, not volatility, so Extreme volatility is never entered live. All thresholds are test values. The Big DAM's own use of its funds is unchanged: no new spending was turned on. |
| A. Explorer | **simulated only**; the route also works on a real deployment's own books, unverified there | Global search and a per-token view: mint, vault, transaction or event reference, cycle id. Kind filters, paging with no repeats, a shareable receipt per event, UTC times, planned and executed kept apart, the three kinds of LP shown apart, a log on the dam opens its proof. | `packages/dam/src/explorer.ts`, `apps/api/src/routes/damV2.ts`, `apps/web/src/components/dam/v2/explorer.tsx` | `v2.test.ts`, `apps/api/src/damV2.test.ts`, `apps/web/e2e/v2.spec.ts` | Search by vault or transaction reads every dam's events: fine for hundreds of dams, needs an index beyond that. Not run against real receipts. |
| B. Terminal | **simulated only** | Token page with a switch between Dam, Terminal, Intelligence and Rewards (kept in the address with the interval and tab). Price, four changes, volume, liquidity, market cap and fully diluted value, migration. Line and candles at 1m to 1d, one history across the migration with the crossing marked. 50 trades, 20 holders, top-10 share, creator's holding, exclusions explained. Buy and sell with a fresh quote, minimum received, impact, slippage, fees and expiry, filled once in a simulated wallet. River filters and sorts, My wallet. | `packages/dam/src/sim/marketdata.ts`, `amm.ts` (`projectSell`), `routes/damV2.ts`, `components/dam/v2/terminal.tsx`, `my-wallet.tsx`, `river-list.tsx` | `v2.test.ts`, `damV2.test.ts`, `v2.spec.ts` | **Market data is a generated tape, not market data.** A real deployment answers "not connected": it needs a trade indexer. **Trading is not connected to any wallet**: no route builds a swap for a visitor's wallet, so on a real deployment the panel is replaced by the reason and a link to Pump. |
| C. Intelligence | **simulated only**; score, decisions and execution analytics also compute on a real deployment's events, unverified there | Liquidity Health Score 0 to 100 with an open formula and three parts, "Insufficient data" when there is too little; price impact at five order sizes; why the engine bought or waited, with the receipt; execution analytics against a reference price and the TWAP, including when the result was worse; Market Simulator from volume to both levels, with the four conditions, no pool, and replay. | `packages/dam/src/intelligence.ts`, `routes/damV2.ts`, `components/dam/v2/intelligence.tsx`, `simulator.tsx` | `v2.test.ts`, `damV2.test.ts`, `v2.spec.ts` | Trading volume and the 1-hour TWAP on the page come from the simulated tape. The buyback engine, liquidity injection and its resume-after-failure are the ones from before V2 (tested there). The pool is not read by the API on a real deployment, so depth is empty there. |
| D. Shield | **simulated only**, off-chain attestation with a test key | Versioned launch terms and a separate message for configuration changes, signed with ML-DSA-65 (NIST FIPS 204) through `@noble/post-quantum` 0.8.1. Public Verify launch page with three separate answers: signature valid, matches the registered setup, enforced on chain (always no). Historical keys, replay and expiry handled. | `packages/shield`, `routes/damV2.ts`, `components/dam/v2/verify.tsx` | `packages/shield/src/index.test.ts` (13), `damV2.test.ts`, `v2.spec.ts` | **Nothing on a chain checks the signature**: it is labelled "Off-chain attestation" everywhere. The demo's key is a "Test key" derived from a public string. A real deployment has no key and issues nothing; where a real key lives and who may use it is undecided. No Solana program verifies ML-DSA, so on-chain enforcement would need a program of its own. |
| E. Rewards | **simulated only** | Off by default. A separate pot, settled per period from a recorded snapshot with stated exclusions; earned, available and paid; claim with a receipt; one payment however often or quickly it is asked; wrong, unverified or unfunded claims refused; rounding left in the pot. The 10 SOL, 30%/70% example gives 3 and 7 SOL and leaves both vaults unchanged. | `packages/dam/src/rewards.ts`, `routes/damV2.ts`, `components/dam/v2/rewards-view.tsx` | `v2.test.ts`, `damV2.test.ts`, `v2.spec.ts` | The pot, the holder snapshot and the payment are simulated and kept in memory. A real pot needs a funding source, a holder snapshot from the chain and a signer route, none of which exist. No fee was added and no creator fee is redirected. |
| F. Connect | **simulated only**; on a real deployment it knows only tokens that already have a dam | Paste a mint, get Read only, Eligible or Unsupported with the reasons, what can be turned on, what it would change and what proof of control a change needs. Reads only, asks for no wallet. Versioned read API documented in `docs/API-V2.md` with real example answers, paging, limits and errors. | `packages/dam/src/connect.ts`, `routes/damV2.ts`, `components/dam/v2/connect.tsx`, `docs/API-V2.md` | `v2.test.ts`, `damV2.test.ts`, `v2.spec.ts` | Reading an unknown mint from the chain (token program, extensions, authorities, fee configuration) is not wired into this route; the demo uses three fixed examples. Proving control of an authority is described, not built. |
| Launch modes | **simulated only**; Fair Launch is a model | Standard, Rewards and Fair Launch in one form, with a preview that follows the fields: first buy, expected holding, migration, what is permanent. | `components/dam/v2/launch-modes.tsx`, `packages/dam/src/fairLaunch.ts` | `v2.test.ts`, `v2.spec.ts` | Pump's programs have no fixed-price sale and no limit per address. Fair Launch is marked "Simulator, not enforced" and the launch button still makes a Standard launch. The simulated launch does not place the first buy. The real Solana launch form was not changed. |

## Decisions taken alone

1. V2 on Solana, X Layer untouched (above).
2. The level-2 type grew from two conditions to four. Existing tests of the two keep passing unchanged; one test that passed its own two-row table now spreads the defaults (same assertion).
3. Volatility rides on the existing measurement event as an optional field instead of a new event kind, so stored events and every reader stay compatible. No database migration was needed for V2: nothing new is stored on a real deployment.
4. High liquidity is entered at 0.01% impact and left at 0.02%; extreme volatility at 5% and 3%. Test values, in `REGIME_DEFAULTS`.
5. The health score is read at the newest measurement and shown with its age, and says when that is older than the engine accepts, instead of quietly staying current.
6. Market data, trading, rewards and Shield answer "not available" with the concrete reason on a real deployment, never with made-up figures.
7. The simulated tape moves around the price a quote is given at, so chart, trades and trade panel agree.
8. The demo's "next lock" control also resets the lock's attempts, as an operator would to retry: only the lock is retried, never the deposit.
9. Nothing was pushed during the assignment: it says a local branch and no public publishing, and the repository is public. The owner later asked for the branch on GitHub, and it was pushed then.

## Known oddities in the test data

- The fixed examples' pools are sized for price-impact examples (13,000 SOL for a token whose whole supply is worth about 1,000 SOL at the example price). So the Terminal shows more liquidity than market cap, and the simulated holder list caps the pool at a fifth of the supply. It is test data; a real token cannot look like that.

## Last passed check (2026-12-27, night)

- `pnpm typecheck`: 22 of 22 tasks. `pnpm lint`: 21 of 21 tasks.
- `pnpm test`: 610 tests in 12 packages (543 before V2): dam 116, shield 13, api 89, engine 123, blockchain 136, security 44, core 35, signer 16, xlayer 13, database 13, config 7, analytics 5.
- `pnpm build`: passes (web, admin, igloo).
- Browser tests against `pnpm demo -- --fresh --build`: 38 of 38 (24 from before, unchanged, and 14 new) in each of the last three full runs. One new line of site text was reworded because it repeated a sentence an older test looks for once. The suite is for the built site: one run against the unbuilt development server timed out on its first page.
- Screenshots of the modules at 1440 px, and the Terminal and Intelligence at 390 px, in `docs/screenshots/v2-*`. An 82-second walkthrough in `docs/screenshots/v2-walkthrough.mp4`. Simulated data only; the simulation banner is on every frame.
- Not repeated after V2: the clean-clone start and the rehearsal of the server images. `packages/shield` is new and the API depends on it; the services image copies all of `packages/`, so it should be included, but that was not rehearsed.

## Not tested, from the assignment's list

- An interrupted wallet and an unavailable RPC endpoint in the trade flow: there is no wallet and no RPC in the simulated flow. The page states when the API does not answer (tested).
- Two parallel workers and a restart for the new modules: the cycle runner's own tests of those are from before V2 and still pass; the V2 modules add no worker job.
- Real cost models where waiting or one order is best: covered by the engine's existing planner tests and the simulator's tests, on scripted pools only.

## Decisions for the owner

1. **Solana or X Layer.** V2 follows the assignment and is on Solana. The launch you described tonight is on X Layer. Neither was removed. If X Layer is the product, the Explorer and Intelligence ideas would have to be rebuilt on Flap's contracts; most of V2 does not carry over as it is.
2. **Market data.** The Terminal needs a real source of trades and holders (an indexer of Pump and PumpSwap, or a paid data provider). Until then it is a demo.
3. **Trading from the site.** Building and testing a swap for a visitor's wallet is its own piece of work, with its own review.
4. **A Shield key.** Where it is kept, who may sign with it, and whether an off-chain attestation is worth shipping without enforcement.
5. **Rewards.** Whether to offer them at all, and what funds a pot.
6. **Push: done**, at the owner's word. `main` is untouched.
