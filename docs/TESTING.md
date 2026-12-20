# Testing

## Suites

| Suite | Runs on | Covers |
| --- | --- | --- |
| `packages/core` (35) | pure | Lamport arithmetic, spendable balance, limits (with and without a daily cap), round planning, state machine, eligibility, selection, quote policy, deposit classification |
| `packages/analytics` (5) | pure | Retention with incomplete observations, cost metrics, historical pricing |
| `packages/config` (7) | pure | Environment validation, execution gates, optional daily ceiling |
| `packages/security` (23) | pure | Challenge auth, replay, sessions, webhook auth, instruction policies for purchases, distributions and refunds |
| `packages/database` (10) | real PostgreSQL | Schema vs. migrations, unique constraint under concurrency, append-only ledger, CAS transitions, locks |
| `packages/blockchain` (48) | LiteSVM (real SPL programs) | Mint validation incl. Token-2022, creator evidence, deposits, distribution through the signer, purchase pipeline, refunds through the signer (including a forged destination), Jupiter response handling |
| `packages/engine` (46) | PostgreSQL + LiteSVM | Registration, deposits, full rounds, limits, concurrency, opt-out, five crash-recovery scenarios, reconciliation failure, creator controls, analytics, closing and refunds (books at zero, late deposits, pause, three failure points, owner wind-down), running without a daily limit |
| `apps/signer` (12) | LiteSVM | Encrypted key store, bound refund address, start-up key check, file secrets, HTTP API, tamper rejection, halt |
| `apps/api` (25) | PostgreSQL + LiteSVM, HTTP via `inject` | Auth, registration, creator endpoints, closing and refunds, enrollment, webhooks, admin RBAC, public data, SSE, uploads, IPFS storage request shape |
| `apps/web/e2e` (10) | browser against a running stack | Public pages, validation, pagination, filters, and no sideways scrolling at phone width on every main page |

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
pnpm --filter @holderflow/testing run dev-db                  # terminal 1
export DATABASE_URL=… NEXT_PUBLIC_SOLANA_NETWORK=localnet
pnpm --filter @holderflow/testing run local-pipeline
pnpm --filter @holderflow/api start &                         # needs REDIS_URL, SOLANA_RPC_URL, SESSION_SECRET
pnpm --filter @holderflow/web build && pnpm --filter @holderflow/web start &
PLAYWRIGHT_CHANNEL=chrome pnpm --filter @holderflow/web run e2e
```

The browser tests do not sign anything. Automating connect → register → fund → distribute → pause → resume in a browser needs a test wallet injected through the Wallet Standard; that is not built. The same sequence is covered by `apps/api/src/api.test.ts` and `packages/engine/src/engine.test.ts`.

## Containers

Not part of `pnpm test`. During the build the images were built and both compose stacks were run from the deployment scripts; see the first paragraph of `docs/DEPLOYMENT.md` for exactly what that covered and which base images were stand-ins. To repeat it on a machine with Docker Hub access, follow LANSERING.md with `devnet`.
