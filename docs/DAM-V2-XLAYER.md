# DAM.FUN V2 on X Layer: status

The owner's decision after V2 was built on Solana: the product is on **X Layer, with OKB**. This is V2 rebuilt there, on the same branch `dam-v2`. The Solana V2 is untouched and still under **Solana** in the menu.

**Nothing here is deployed. Nothing was run against X Layer: this sandbox cannot reach its RPC endpoint. No transaction was sent and no key was used.** Everything below is tested on the local simulation and against a scripted chain that answers in the encoding Flap's published interfaces describe.

## Try it

```bash
pnpm install
pnpm demo -- --fresh        # http://localhost:3000, no secrets
```

The front page lists three fixed test launches (Birch Lodge, Mud and Sticks, Headwater). Open one and use the views at the top: **Token, Terminal, Intelligence, Rewards**. The menu has **Explorer** and **Verify**; **Connect existing token**, **Tax calculator** and **My wallet** are in the footer under "X Layer tools".

## What is different from the Solana V2

On Solana, DAM has an engine of its own that buys back and adds liquidity. On X Layer there is no such engine: **Flap's contracts** collect the tax and divide it (40% burned, 40% to liquidity for good, 20% to The Big DAM, after Flap's own fee). So on X Layer the modules explain and verify what those contracts do; they do not decide anything.

| Module | On X Layer | In the demo | On a real deployment | Not there |
| --- | --- | --- | --- | --- |
| A. Explorer | `/x/explorer`: every launch with the DAM split, search by token address, launch transaction, creator or name. | Simulated launches, no transaction links. | The register, each launch with its transaction on the explorer. | A timeline of each burn and liquidity addition: that needs an index of the tax processor's events. The token page shows the running totals instead. |
| B. Terminal | A token's **Terminal** view: price, changes, volume, OKB on the curve, share of the curve sold, candles, trades, holders, and buy and sell. | A simulated curve (30 OKB against 800 million of a 1 billion supply), a generated tape around its price, and a simulated wallet with 50 OKB. A trade moves the curve, and its tax moves the token's burn, liquidity and Big DAM figures. | **Real trading from the visitor's own wallet**: the Portal's quote as that wallet, a full preview, a dry run against the chain, an approval of exactly the amount sold when one is needed, then the wallet signs. Trades come from the Portal's events over the last 20,000 blocks. | Holders (needs a transfer index; the page says so and links to the explorer). Trading after a token leaves the curve for the exchange: the page says so and links to Flap. History older than the 20,000 blocks read. |
| C. Intelligence | A token's **Intelligence** view: Liquidity Health Score from depth and price impact, impact at five order sizes, what the tax has done. `/x/simulator`: volume to tax to the three parts. | From the simulated curve. | From Portal quotes and the token's own contracts. | Stability over time in the score (needs stored measurements; the score's parts are 50 for depth and 50 for impact, and the page says so). "Why the engine bought": there is no engine. |
| D. Shield | `/x/verify`: (1) do the token's contracts still report the DAM split with The Big DAM as receiver, (2) is DAM's ML-DSA-65 signature on the launch terms valid, (3) is it enforced on the chain (always no). | Signed with a "Test key". Answer (1) is "Unknown": a simulated token has no contracts. | Answer (1) is asked from X Layer every time, so a receiver changed by Flap's administrators shows. | A real key: nothing is signed on a real deployment. Enforcement: nothing on X Layer checks the signature, and the page says so. |
| E. Rewards | A token's **Rewards** view: an optional pot in OKB, separate from the tax. | A simulated pot of 1 OKB per period, shares from the simulated holders, one payment per claim. | Off, with the reason. | A real pot, a holder snapshot and a payout route. |
| F. Connect | `/x/connect`: Listed, Eligible, Read only or Unsupported for any address, with reasons. An eligible token is listed by pasting its launch transaction. | Three fixed examples. | Read from the address's own contracts. | Nothing changes a token: a token's split is written in when it is created. |

Launch modes (Standard, Rewards, Fair Launch) were not rebuilt: the X Layer launch form is the one from before, unchanged.

## Where the code is

- `packages/xlayer/src/index.ts`: reading the curve, quotes, the wallet transactions for a trade, decoding the Portal's trade events, `simulateTax`. 20 tests.
- `apps/api/src/routes/xlayerV2.ts`: the routes and the demo's simulated curve (`DemoXState`). `apps/api/src/xlayerV2.test.ts`: 15 tests, nine in the demo and six against a scripted chain.
- `apps/web/src/components/dam/x/`: the views and pages. `apps/web/src/lib/xv2.ts`: what they read.
- `apps/web/e2e/xv2.spec.ts`: 10 browser tests, including 390, 768 and 1440 px.
- `docs/API-V2.md`, section "X Layer": the routes with example answers.

## Decisions taken alone

1. **Trading is real on a real deployment.** The Solana Terminal had no route to a wallet. Here one exists, because Flap's Portal publishes a quote and a swap call. The site builds the transactions and the visitor's wallet signs them; the API holds no key. A sell approves exactly the amount sold, never an unlimited allowance.
2. **The demo is seeded with three launches**, so a chart has history. A token launched in the demo has none, and its Terminal says "Not enough history" instead of drawing one.
3. **An order shows exact amounts** (1,000,000, not 1.00M).
4. **In the demo the price is the simulated curve's own**, and the generated tape moves around it. A visitor's trade steps the tape from that moment on; history before it does not change.
5. **Only the demo's figures move with trades.** `GET /v1/x/tokens/:address/chain` in the demo now answers from the simulated trades (it used to answer "never traded" always).
6. **The Health Score reuses the Solana formula** with the stability part given no weight, instead of inventing a new formula.

## Risks to check before real money goes through the Terminal

These are the things a test against a scripted chain cannot show. Each needs one look on X Layer with a small amount:

1. That `getTokenV8Safe`, `quoteExactInput` and `swapExactInput` are deployed at the Portal's X Layer address with the layout the published interface describes. If not, the Terminal shows "no market data" and the quote fails; it does not send anything wrong, because every order is dry-run against the chain before the wallet is asked.
2. That the quote already has the token's tax and the Portal's fee taken out, as Flap's documentation says. The preview says "inside the quote" on that basis.
3. That the public RPC endpoint accepts an event query over 20,000 blocks for the Portal. If it refuses, trades and volume are empty and the page says the events could not be read.
4. That the share of the curve sold (`circulatingSupply / dexSupplyThresh`) reads as Flap's own page shows it.

## Last passed check (2026-12-27, late)

- `pnpm typecheck`: 22 of 22 tasks. `pnpm lint`: 21 of 21 tasks.
- `pnpm test`: 633 tests in 12 packages (610 before): api 105 (was 89), xlayer 20 (was 13), the rest unchanged.
- `pnpm build`: passes.
- Browser tests against `pnpm demo -- --fresh --build`: 48 of 48 (38 from before, unchanged, and 10 new) in the last full run; 47 of 47 in the four full runs before the test of The Big DAM's text was added.
- One earlier run of the new tests failed once on the launch form, which for a moment held two copies of the "Name" field while the page was being streamed in. The test now waits for the page to settle. It did not happen again in the five runs since; the cause is the page's streaming, not confirmed beyond that.
- Screenshots in `docs/screenshots/x-v2-*`. Simulated data only.
- Not repeated: the clean-clone start and the rehearsal of the server images.

## Decisions for the owner

1. **The four checks above**, on X Layer, with a small amount, before the Terminal is offered to anyone.
2. **The Big DAM: decided, and built.** The owner's final word (2026-12-28): the same mechanism as Igloo's central vault. A vault the signing service holds, and no personal wallet. Half buys the main token and burns it by itself; half is set aside for liquidity and waits in the vault. See `BIG-DAM-VAULT.md`. Still open: the main token itself, buying after it has left Flap's curve, and the step that adds the liquidity.
3. **Holders and a burn-by-burn timeline** need an indexer on X Layer. Worth building only if the Terminal is going to be the place people trade.
4. **A Shield key and Rewards**: same open questions as on Solana.
5. **Push: done.** The owner said yes; the branch is on GitHub as `dam-v2`. `main` is untouched and nothing is deployed.
