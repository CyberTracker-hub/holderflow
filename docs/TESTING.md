# Testing

## Suites

| Suite | Runs on | Covers |
| --- | --- | --- |
| `packages/core` (35) | pure | Lamport arithmetic, spendable balance, limits (with and without a daily cap), round planning, state machine, eligibility, selection, quote policy, deposit classification |
| `packages/analytics` (5) | pure | Retention with incomplete observations, cost metrics, historical pricing |
| `packages/config` (7) | pure | Environment validation, execution gates, optional daily ceiling |
| `packages/security` (26) | pure | Challenge auth, replay, sessions, webhook auth, instruction policies for purchases, distributions and refunds |
| `packages/database` (10) | real PostgreSQL | Schema vs. migrations, unique constraint under concurrency, append-only ledger, CAS transitions, locks |
| `packages/blockchain` (53) | LiteSVM (real SPL programs) | Mint validation incl. Token-2022, creator evidence, deposits, distribution through the signer, purchase pipeline, refunds through the signer (including a forged destination), Jupiter response handling |
| `packages/engine` (54) | PostgreSQL + LiteSVM | Registration, deposits, full rounds, limits, concurrency, opt-out, five crash-recovery scenarios, reconciliation failure, creator controls, analytics, closing and refunds (books at zero, late deposits, pause, three failure points, owner wind-down), running without a daily limit |
| `apps/signer` (14) | LiteSVM | Encrypted key store, bound refund address, start-up key check, file secrets, HTTP API, tamper rejection, halt |
| `apps/api` (27) | PostgreSQL + LiteSVM, HTTP via `inject` | Auth, registration, creator endpoints, closing and refunds, enrollment, webhooks, admin RBAC, public data, SSE, uploads, IPFS storage request shape |
| `packages/dam` (116) | pure + deterministic simulation | DAM: 80/20 and level-2 arithmetic incl. zero, one unit, odd and large amounts; liquidity level with hysteresis; buyback planner (single, split, wait); LP deposit sizing; lock classification; ledger and reconciliation; the cycle runner under crashes, duplicates, unknown results and two workers; the weekly race |
| `packages/engine/src/dam.test.ts` (10) | real PostgreSQL | DAM store contract, a whole low-liquidity cycle with two workers, tokens from before DAM projected read-only (legacy 70/30, unverified, incomplete) |
| `apps/api/src/dam.test.ts` (17) | HTTP via `inject`, simulation | `/v1/dam/*`: every activity line opens a receipt, the 20% followed to The Big DAM, same-ticker tokens kept apart, resumable launch without a second token, and no changing route outside the demo |
| `packages/security/src/lpDeposit.test.ts` (7) | pure | What a liquidity deposit may contain: one deposit into the coin's own pool, bounded wrapping for SOL, nothing else |
| `packages/blockchain/src/lpSigner.test.ts` (10) | scripted chain | The signer's decisions on a deposit and on an LP burn, from the measured effect |
| `packages/blockchain/src/liquidity.test.ts` (5) | recorded mainnet pool | Reading a coin's pool; deposits built by Pump's SDK stay inside both ceilings and pass the signer's rules, for a pair pool and for a SOL pool |
| `packages/engine/src/damChain.test.ts` (18) | scripted chain + PostgreSQL | The chain adapter (quotes, preparing, sending, reading back, lock evidence) and one worker pass over a registered coin, including the switches and the rule that keeps the two engines apart |
| `packages/xlayer` (13) | pure | X Layer: what a creator signs (Flap tax token with the 20/40/40 split), the vanity salt, reading a landed launch back and refusing anything that is not a DAM launch, and reading a token's own figures from the token and its tax processor without guessing what could not be read |
| `apps/api/src/xlayer.test.ts` (13) | HTTP via `inject`, scripted chain | The X Layer register: a token is listed only after its transaction is read from the chain as a DAM launch; the JSON-RPC reader; the upload to Flap's storage |
| `apps/web/e2e/dam.spec.ts` (24) | browser against `pnpm demo` | The DAM.FUN visitor journey: home, search, map and list, launch and resume, a dam's tabs, receipts and their trail, replay, flow figures, race, calendar, old addresses, keyboard, missing things, API not answering, no wallet, and no sideways scrolling at 390, 768 and 1440 px |
| `apps/web/e2e/v2.spec.ts` (14) | browser against `pnpm demo` | DAM V2: from The River to a chart, a previewed and filled trade and the reason for the last buy; the simulator in four conditions and a replay that repeats exactly; no pool, a failed lock, then the confirmed lock; Explorer search; a valid and a changed launch receipt; a reward claimed twice; Connect; launch modes; River filters; the pages without an API; 390, 768 and 1440 px |
| `apps/web/e2e/xv2.spec.ts` (10) | browser against `pnpm demo` | DAM V2 on X Layer: a token with no history says so; a chart in OKB, a previewed and filled buy whose tax then shows as burned, added to liquidity and paid to The Big DAM; a sell; the score and depth; the tax calculator; a reward claimed twice; Explorer search; signed terms and a changed copy; what The Big DAM's share is for; Connect; 390, 768 and 1440 px |
| `apps/api/src/xlayerV2.test.ts` (15) | unit, no network | The X Layer V2 routes in the demo, and against a scripted chain answering as Flap's Portal and a token's contracts: the market from the curve and the Portal's events, a buy as one wallet transaction, a sell with an approval of exactly the amount, no order without a wallet or off the curve |
| `packages/xlayer/src/vault.test.ts` (9) | unit, no network | The Big DAM's vault: the two transactions its key may sign, and the pass that settles, burns and buys (order, reserve, share, waiting, a failed buy, a token off the curve) |
| `apps/signer/src/xlayer.test.ts` (10) | unit, no network | The vault inside the signing service: the key on disk, every signature decoded and checked for chain, contract, call and amount, the limits, the API, the halt |
| `packages/xlayer-api/src/handler.test.ts` (6) | unit, no network | The X Layer API as the website serves it on Vercel: settings, the register read from and written to Supabase with the secret key, 503 with the reason when the database is missing or refuses, what is said when X Layer does not answer |
| `apps/web/e2e/xonly.spec.ts` (6, skipped unless `E2E_XLAYER_ONLY=1`) | browser against the X Layer-only build | The site's own API on its own domain, no Solana section, old addresses redirected, a real token's pages, 390 and 1440 px |
| `packages/dam/src/v2.test.ts` (32) | pure + deterministic simulation | The four market conditions and their lines in and out, replay of every scenario, health score, TWAP and execution analytics, market simulator, rewards (once, never beyond the pot), connect, explorer search and paging, the simulated tape, the fair-launch model |
| `packages/shield` (13) | pure, ML-DSA-65 via `@noble/post-quantum` | Signed launch terms: valid, changed receiver, changed 80/20, wrong network, wrong key, replay, a record checkable after expiry, an expired approval never usable, configuration changes kept apart |
| `apps/api/src/damV2.test.ts` (22) | HTTP via `inject`, simulation and a server with nothing connected | Every V2 route, and what each answers where market data, a wallet, a reward pot or a Shield key is missing |

```bash
pnpm test                                    # everything except e2e
pnpm --filter @holderflow/engine test        # one suite
TEST_DATABASE_URL=postgresql://… pnpm test -- --concurrency=1   # use an existing server (CI does this)
```

Database suites start an embedded PostgreSQL unless `TEST_DATABASE_URL` is set.

## Fixtures — what is not real

- **The chain** is LiteSVM: an in-process VM running the real SPL Token, Token-2022 and Associated Token programs. Balances and failures come from program execution. It does not model leaders, forks or propagation; `LiteSvmChainReader` has fault-injection switches for lost broadcasts and RPC timeouts.
- **The venue** is `WrapFixtureAdapter`: it "buys" wrapped SOL by wrapping lamports. This passes the production swap policy and signer unchanged, which is the point, but it is not an AMM.
- **Pump state** is a stub wherever a test needs a coin with a creator: the Pump program cannot be loaded locally.
- **Jupiter** responses in tests are built from the published response schema, not recorded from the live API.
- **Pinata** is a stand-in `fetch` that checks the request and answers in the documented response shape.
- Hand-built `TxFacts` are used to test creator-fee classification.

Fixtures live in `packages/blockchain/src/testing` and are never imported by production code.

## Failure scenarios

| Scenario from the brief | Where |
| --- | --- |
| Worker crash after broadcasting (purchase and distribution) | engine: "worker dies after … landed but before it was recorded" |
| Crash after signing, before broadcast | engine: "worker dies after … was signed" |
| RPC timeout | blockchain + engine: "RPC times out after broadcasting" |
| Duplicate webhook | engine: "records a finalized deposit once"; api: webhook tests |
| Expired blockhash | blockchain + engine: "a lost broadcast expires" |
| Invalid / stale quote, price impact | blockchain: purchase pipeline; engine: price impact |
| Failed recipient transfer | code path exists (`failOrIsolate`); **no test triggers a real on-chain transfer failure** |
| Refund: crash after signing, lost confirmation, lost broadcast | engine: "closing a campaign returns its funds to the creator" |
| Refund pointed at another wallet | blockchain: "cannot be pointed at any other wallet"; signer: "signs a refund only to the creator bound at vault creation" |
| Unauthorized API request | api: creator endpoints, admin, proofs |
| Database outage, Redis outage | **Not simulated.** Design: all state changes are transactional; jobs retry with backoff |

## End-to-end in a browser

```bash
pnpm demo -- --fresh --build                 # terminal 1: simulation API on :4000, the site on :3000
PLAYWRIGHT_CHANNEL=chrome pnpm demo:e2e      # terminal 2
```

The browser tests run against the simulation, so they need no database, RPC endpoint or wallet, and sign nothing. They reset the simulation to its fixed test data when they start. They replaced the browser tests of the pages that the DAM.FUN site no longer has (the enrolled-recipient home page, leaderboard, network graph and wallet lookup); the API and engine tests of those features are unchanged.

Signing in a browser (connect, launch on Pump, lock fees) is not automated: it needs a test wallet injected through the Wallet Standard, which is not built. The same sequences are covered by `apps/api/src/api.test.ts` and `packages/engine/src/engine.test.ts`.

## Containers

Not part of `pnpm test`. During the build the images were built and both compose stacks were run from the deployment scripts; see the first paragraph of `docs/DEPLOYMENT.md` for exactly what that covered and which base images were stand-ins. To repeat it on a machine with Docker Hub access, follow LANSERING.md with `devnet`.
