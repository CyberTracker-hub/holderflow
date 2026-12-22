# Pairing: coins paired with something other than SOL

Status: **built and tested locally and against recorded and simulated mainnet state; in the code but
switched off. No pair transaction has been sent on mainnet.** Everything is behind `PAIRING_ENABLED`
(default `false`); with the switch off the system behaves as it did before. How it is switched on is
under "Switching it on" below.

## What was confirmed on mainnet (read-only lookups and simulations, 2026-12-21)

**The pair list is on chain.** Pump.fun's supported pairs are SOL, the mints in `Global.whitelistedQuoteMints`
and the mints in the `QuoteControl` account (`6z6GDdfb2AjR9ZhJmAUQ5cipJCVxQvLJhB2H8mCwTFBP`). The SDK reads
them with `fetchSupportedQuoteMints()`. `QuoteControl` held **208** mints:

- 86 classic SPL Token mints and 122 Token-2022 mints; decimals 4, 5, 6 (136 of them), 8, 9, 11 and 12.
- 96 are tokenised stocks (xStock style) with these Token-2022 extensions: permanent delegate, pausable,
  transfer hook, default account state (initialised), scaled UI amount, confidential transfer.
- 103 have a freeze authority; 139 can still be minted; 10 carry a transfer-fee extension.

Consequence: for roughly half the list **the issuer can freeze, pause or take back tokens**, also while they
sit in a vault. A vault holds the pair token only between collecting fees and the next purchase, but the risk
is real and has to be stated on the site for those pairs.

**Fees are paid in the pair token.** A purchase of a coin paired with the PUMP token
(`28dXPiex…pump`, tx `24Ptgm49…`) moved PUMP into the bonding curve and a fee of PUMP into a fee account.

**Fee sharing works for paired coins.** `AAFaD9nLZqpDQjyWQSSZzDpBmDDQFbK7JF7V2Vtgpump` is paired with PUMP and
has a fee-sharing config with its admin revoked (the same state our lock produces). A real payout
(tx `2m7TL48g…`) was `sweep_creator_fee` + `distribute_creator_fees_v2`, paying the shareholder's own PUMP
token account.

**Our collection path builds the same thing.** Replaying the SDK offline for that coin with the pair mint
passed in gives one `distribute_creator_fees_v2` (14 accounts, payer signs). Today's fee-collection policy
accepts it unchanged, and it simulates successfully on mainnet. Without the pair mint the SDK silently builds
the SOL variant, so **the pair mint must always be read from the bonding curve and passed on**.

**Cost of the first collection.** `distribute_creator_fees_v2` creates missing token accounts for the
shareholders and the payer pays their rent (about 0.0015–0.0021 SOL each for a Token-2022 account). The signer's
cap on what a collection may cost the vault (0.001 SOL) is too low for that first run.

**A vault can buy with the pair token.** Built with the SDK's `buy_exact_quote_in_v3` and simulated on
mainnet with a real holder of PUMP as the buyer: 10 PUMP bought 16,242.453410 of the PUMP-paired coin, the
buyer's PUMP balance fell by exactly 10, and the amount equalled the quote computed beforehand. SOL cost: the
network fee and the rent of the buyer's new token account (772,350 lamports in total). The purchase also
creates, if missing, a pair-token account for Pump.fun's buyback recipient, paid by the buyer.

**A coin can be created with a pair.** The same SDK call the launch uses today, given a pair token, was
simulated on mainnet for USDC (classic token) and for SPYx (a tokenised stock, Token-2022): both created the
coin and its bonding curve. Cost about 0.0037 SOL before signature fees, a little more than a SOL-paired coin.

## What is built on this branch

All of it is inert while `PAIRING_ENABLED=false`.

| Piece | Where | Checked by |
|---|---|---|
| A coin's pair token and its own (pair-specific) pool address | `blockchain/pump.ts` | test on recorded mainnet state |
| Pump.fun's pair lists, read from chain | `blockchain/quote.ts` | unit test |
| What a pair token's issuer can do (freeze, pause, take back, hook, transfer fee) | `blockchain/quote.ts` | test on the real PUMP mint and built mints |
| Purchase of a paired coin with its pair token | `blockchain/swap/quoteCurve.ts` | test reproduces the mainnet-simulated quote to the unit |
| Fee collection passes the pair token to the SDK | `blockchain/feeCollection.ts` | test on recorded mainnet state; today's policy accepts it |
| Waiting fees of a paired coin, read in the pair token (curve counter, curve-side and pool-side vault accounts) | `blockchain/feeCollection.ts` (`pendingPair`) | derived account equals the one the real mainnet payout named |
| Books per pair token, refusing overdraws, append-only | `database` (`QuoteLedgerEntry`) | 2 tests against a real database, incl. the migration |
| The SOL purchase routes refuse paired coins | `swap/pumpCurve.ts`, `swap/jupiter.ts` | unit test |
| Launch builder accepts a pair token from Pump.fun's own lists (not reachable from the API yet) | `blockchain/launch.ts` | test against Pump.fun's recorded global account |
| Registration: refused with the switch off; with it on, refused until a purchase route exists | `engine/registration.ts` | engine test |

`blockchain/src/testing/pairedCoin.mainnet.json` holds the real accounts the tests replay.

## What is not built

The mechanism does not run for a paired coin yet. **USDC is the first pair to be finished** (decided 2026-12-22):
it is the most liquid and the easiest to convert to $igloo. In the order it should be built:

1. ~~Waiting fees of a paired coin.~~ Done: `pendingPair`.
2. ~~Books in two assets.~~ Done as books per pair token: table `QuoteLedgerEntry` (migration
   `20261222000100_quote_ledger`) with helpers `appendQuoteLedger`, `quoteBalance`, `quoteBalances`
   and `quoteTotals` in `packages/database`. One balance per vault and mint, so the central vault can
   hold several pair tokens and amounts of different tokens are never added together. An entry that
   would take a balance below zero is refused; rows are append-only. The SOL and token books and
   every sum over them are untouched. **Nothing writes to these books yet**: recording a fee payout
   in a pair token comes with the rounds (step 4).
3. ~~Signer.~~ Done: two new requests and one changed.
   - `QUOTE_SWAP`: buy the campaign's own coin with its pair token. Signed only if the pair token
     leaving the vault is within the stated budget, at least the stated number of coins arrive,
     and the SOL cost is at most 0.006 SOL (network fee plus the rent of token accounts).
   - `QUOTE_CONVERT`: exchange a pair token for SOL that stays in the vault. Signed only if the
     vault gains at least the stated SOL and its balance of its own coin is unchanged. The pair
     token can never be the coin itself, so this cannot be used to sell the coin.
   - `COLLECT_FEES` may name the pair token. The payout may then cost up to 0.006 SOL (it opens
     the token accounts it pays into) and must not reduce the vault's pair-token balance.
   - Instruction rules (`validatePairSwapInstructions`): compute budget, token accounts for the
     vault (plus one pair-token account for the venue's fee recipient when buying), the venue's
     own instructions, and unwrapping the vault's wSOL when converting. No SOL transfer and no
     top-level token transfer, approval or close.
   - The signer reports the feature `pair-tokens`. Nothing asks it to sign these yet.
   - Tested with 7 rule tests and 7 decision tests (chain answers under the test's control).
     **Not tested against Pump.fun's or Jupiter's real transactions**: that needs the transactions
     the rounds will build (steps 4 and 5).
4. **Rounds**, in three parts.
   - ~~4a. Fees in.~~ Done. Fee collection knows a paired coin: it reads the waiting fees in the pair
     token (`pendingPair`), tells the signer which pair token the payout is in, and books what
     arrived from the landed transaction's own token balances (`recordQuoteDeposits`, also run when
     any transaction is read, so the central vault's share is booked too). Booked once per vault,
     mint and signature. Off unless `PAIRING_ENABLED` is on and the signer reports `pair-tokens`.
     Tested: booking from a real token transfer in the local VM; the decisions for a paired coin.
     **Not tested end to end**: a real Pump.fun payout in a pair token through our signer (Pump's
     program cannot run in the local VM). The site publishes no event for these deposits yet.
   - ~~4b. Purchase.~~ Done. A round of a paired coin (`startPairRound`, `purchasePair` in
     `packages/engine/src/rounds.ts`; the pipeline is `runPairSwap` in
     `packages/blockchain/src/swap/pairSwap.ts`) spends the pair token the vault both holds and
     has on its books, all of it, on the vault's own coin, through the signer's `QUOTE_SWAP`.
     Same order as the SOL purchase: quote, instruction rules, simulation, limits (pair token out
     at most what was asked, coins in at least the minimum, SOL cost within what is set aside),
     signature stored before broadcast, confirmation, settlement read from the landed
     transaction. An unconfirmed purchase is resolved from its stored signature and never sent
     again. On the books: the coins enter the token books, the pair token leaves the pair-token
     books (`SWAP_OUT`, tied to the round), and SOL is booked only for the network fee and rent.
     The round's SOL columns stay true: `purchaseLamports` and `solSpentLamports` are 0.
   - ~~4c. Seal or fracture.~~ Done. The price is this round's pair tokens spent per coin bought,
     against the previous completed round's, both from the pair-token books. The decision, the
     burn and the reconciliation are the existing code; reconciliation now also requires the
     vault to hold at least the pair tokens its books say. The round's snapshot records
     `pair`, `pairLine` and `pairPrice`; the lamport fields `line` and `price` are left unset.

   What a pair round does **not** have:
   - The per-round and per-day SOL limits (`maxRoundLamports`, the 0.5 SOL cap on $igloo, daily
     limits) do not apply: they are in SOL. Price impact and slippage limits apply.
   - A purchase refused for price impact is not made smaller and retried (same as the SOL path).
   - No `swap.confirmed` event and no pair figures on the site or in the API: step 7. Until then
     the API reports `line: null, price: null` for a pair round's decision.
   - The vault needs SOL for fees and rent and earns none: it must be funded at launch, and
     refilled by converting a little of the pair token (step 5). Without SOL the round waits
     (`PAIR_VAULT_NEEDS_SOL`).
   - After bond: no route yet (`NO_SUPPORTED_ROUTE`), step 6.

   Tested (local VM, `TEST FIXTURE` venue: a stock of the coin stands in for the curve; the
   fixture signer signs the purchase without the production rules, which are tested in
   `packages/security` and `packages/blockchain/src/pairSigner.test.ts`):
   first block sealed and burned with no SOL on the purchase; fracture then seal by the
   pair-token price; only booked pair tokens are spent; refusals for pairing off, no SOL, price
   impact (over and unknown), an overpromising quote and a stale quote leave everything in
   place; a landed purchase is recorded once after a crash; a signed-but-unsent purchase is
   proven dead first; a books/chain discrepancy in the pair token fails the round; a SOL-paired
   coin stays on the SOL path. All three books (SOL, coin, pair token) equal the chain after
   every completed round.

   Tested against real Pump.fun state: the purchase built from the recorded mainnet accounts
   passes the pair purchase rules (`pairing.test.ts`). **Simulated on mainnet 2026-12-22**
   (slot 484607044, read-only, nothing sent): the transaction exactly as the pipeline builds it
   (compute-unit limit + Pump's three instructions, version 0), with a PUMP holder as the buyer:
   no error, 93,710 compute units, the buyer's PUMP fell by exactly 10.000000, 16,242.453410
   coins arrived (equal to the quote), and it cost 772,350 lamports of SOL in fee and rent.

   **Not tested**: a real purchase signed by our signer and sent (nothing has been sent on
   mainnet); a pair token with a transfer fee or transfer hook other than PUMP; a full round
   on mainnet.
5. ~~**Pair token to SOL.**~~ Done (`packages/blockchain/src/swap/pairConvert.ts`,
   `packages/engine/src/pairConversion.ts`, called from the worker's five-minute loop when
   pairing is on).
   - **Which tokens.** Only pair tokens Pump.fun lists (read from chain, kept ten minutes), and
     only what is both in the vault and on its pair-token books. Anything else sent to a vault is
     left where it is. A vault's own coin is never exchanged.
   - **A token the vault's coin is not paired with** (the central vault's 30% of a paired coin's
     fees): all of it is exchanged. The SOL then runs the vault's ordinary mechanism.
   - **A coin's own pair token**: exchanged only when the vault's SOL is under 0.01, and only
     enough to bring it to 0.03 (a tenth more than the quoted price says). The rest buys the coin.
   - **How.** Jupiter `GET /build`, pair token in, SOL out. Same order as a purchase: quote,
     checks (right token and amount, slippage, price impact, age), the exchange rules from step 3,
     simulation, limits (no more of the pair token out than asked, the vault's own coin untouched,
     the vault at least the floor richer), the signer's `QUOTE_CONVERT`, signature stored before
     broadcast, settlement read from the landed transaction. An exchange that would leave the
     vault less than 0.001 SOL richer is not sent. One exchange per vault per pass.
   - **Books.** Pair-token books: `CONVERT_OUT`. SOL books: `DEPOSIT` (memo `PAIR_CONVERSION:<mint>`)
     and `NETWORK_FEE`. New transaction kind `PAIR_CONVERSION` (migration
     `20261222000200_pair_conversion`). No `FeeDeposit` row and no event are written, so the
     site's "SOL received" and "creator fees" do not include exchanged SOL: that is step 7.
   - **Tested.** Local VM with a `TEST FIXTURE` exchange that really moves the token out and SOL
     in: whole balance exchanged and booked; unlisted token untouched; refill only under the floor
     and only the part needed; refusals (pairing off, price impact, stale quote, overpromising
     quote, not worth sending, too little SOL) send nothing; a landed exchange is booked once
     after a crash; a signed-but-unsent one is proven dead first. The Jupiter request and
     response handling, the quote checks, and reading a landed exchange back have unit tests. One
     test runs the real pipeline against the **real signing core and the real exchange rules**,
     with the chain's answers under the test's control.
   - **Not tested.** Nothing here has touched Jupiter or mainnet. Jupiter's `/build` needs the
     API key that only the app server holds, so no real response for a pair-token-to-SOL route
     has been seen: whether Jupiter's routes for each pair token fit the exchange rules (a route
     through a third token is refused, by design) is unknown until it is tried with the key.
     Before pairing is switched on this must be checked on the server, read-only: fetch a real
     route for each pair token in use, run it through the rules, simulate it.
6. ~~**After the curve.**~~ Done. A paired coin's PumpSwap pool trades it against the same pair
   token, so both the purchase and the fee payout stay in that token.
   - **Purchase** (`packages/blockchain/src/swap/quotePool.ts`, `PumpPairPoolVenue`): directly in
     the coin's own pool with Pump's SDK, `buy_exact_quote_in_v2`: at most the amount asked for,
     at least the minimum. No router and no third token. The engine picks the curve venue or the
     pool venue by the coin's state (`ctx.pairVenues`); the round, the books and Seal/Fracture are
     the same, and the price line carries across the move from curve to pool.
   - **Fees.** After the curve the creator's fees wait in two places: counted inside the pool
     (`Pool.creatorFees`) and, once swept, in the pool-side creator vault. `pendingPair` now reads
     both (`poolUnswept`, `poolSide`); without the first, a coin whose fees had not been swept yet
     would have looked empty. The payout is three of Pump's instructions (pool sweep, move to
     Pump, distribute), all already on the signer's list for a collection.
   - **Tested on recorded mainnet state** (`testing/pairedPool.mainnet.json`: a coin launched on
     USDC that has left the curve, its pool and fee-sharing config, read 2026-12-22;
     `pairedPool.test.ts`): read as a PumpSwap coin on its pair; waiting fees found; the payout's
     three instructions pass the signer's collection rules and are refused under another coin's
     name; the payout is classified as this coin's creator fee; the purchase carries the right
     amounts and passes the purchase rules. Engine test in the local VM: a coin bought on the
     curve, then in its pool, with the line carried across; a state no venue takes is deferred.
   - **Simulated on mainnet 2026-12-22** (slot 484670760, read-only, nothing sent), both
     transactions built exactly as the pipeline builds them, with a USDC holder as the payer:
     - purchase: no error, 84,643 compute units, the buyer's USDC fell by exactly 5.000000,
       3,866.264906 coins arrived (the quote from state recorded a few minutes earlier was
       3,878.807414; the price had moved 0.3%, inside the minimum), SOL cost 772,350 lamports
       (5,000 fee, the rest rent for the buyer's new coin account);
     - fee payout: no error, 68,739 compute units, the pool-side account went from 319.708700
       USDC to 0, the shareholder's USDC account gained 329.172172 (the swept 319.71 plus 9.46
       the pool had still been holding), and the payer paid the 5,000 lamport fee and nothing else.
   - **Not tested / limits.** Nothing has been sent on mainnet, and no vault of ours has bought
     or collected for a paired coin. `buy_exact_quote_in_v2` does not create the pair-token
     account of Pump's buyback recipient: if it does not exist for some pair, the purchase fails
     in simulation and the round waits (it exists for USDC). A "cashback" coin's pool does not
     accept the exact-amount purchase and is refused. Only a USDC pair has been looked at after
     the curve.
7. **Launch form and site.** In three parts.

   **7a. The checked pair list.** ~~Done~~ (`packages/engine/src/pairs.ts`,
   `packages/blockchain/src/tokenNames.ts`, the worker's `refreshPairs`, `GET /v1/pairs`).
   - Every pair Pump.fun lists gets a verdict with a reason. A pair is offered only when all
     three hold: (1) it is on Pump.fun's lists, read from chain; (2) its own mint account gives
     the issuer no power to take tokens back (permanent delegate), pause every transfer, or start
     accounts frozen, and it has no transfer fee and no program attached to its transfers; (3) a
     route from it to SOL exists for a fee-sized amount (a thousandth of the reserves Pump.fun
     starts a curve with), passes the exchange rules from step 3, pays at least 0.001 SOL and is
     inside the price-impact limit. The route is asked for the central vault, which is the vault
     that exchanges every pair.
   - Check (2) is read from the mint account. It is not a per-pair simulation of holding and
     spending, which the decision below mentions; the purchase itself is still simulated before
     every real round.
   - A freeze authority (USDC has one), an empty transfer-hook extension (PUMP has one) and a
     live mint authority do not block a pair. They are shown to the creator as warnings.
   - Built by the worker at start and every three hours, one route question at a time with 1.5 s
     between them, and stored in Redis for the API. Read-only: nothing is signed or sent. A list
     older than a day is not used. If the exchange cannot be asked at all, a pair whose route
     passed within the last day stays offered; a route that is answered and fails is dropped at
     once.
   - No list, a stale list, pairing off, no exchange configured, or no central vault: nothing is
     offered and only SOL launches work.
   - Names and symbols come from the token's own metadata on chain (Token-2022 metadata or the
     Metaplex account), with control and invisible characters removed. They are shown next to
     the shortened address.

   **The real list, 2026-12-22 (slot 484678289).** 209 pairs: USDC from `Global` and 208 from
   `QuoteControl`. By rule (2): 96 refused for issuer control (the tokenised stocks), 1 refused
   for a transfer fee (ZCAT), 112 left to be route-checked (87 classic tokens and 25 Token-2022;
   8 with a freeze authority, 44 still mintable, 1 with an empty transfer hook, PUMP). None has
   a program attached to its transfers. These counts were made with a separate read-only script
   applying the same rules, not by the application code; the application code is tested on four
   of the real mints (USDC, PUMP, GLDx, ZCAT; `testing/pairMints.mainnet.json`).

   **7b. Launching and registering with a pair.** ~~Done~~.
   - `POST /v1/launch/prepare` takes an optional `quoteMint`. It is accepted only when the
     checked list approves it; the refusal says why in words. A SOL launch never touches the list.
   - The launch form shows a "Pair" selector (SOL first) only when pairing is on and at least one
     pair is approved. Choosing a pair shows what it means (fees arrive in that token, the vault
     starts on the SOL sent at registration and then tops itself up), the issuer warnings and the
     full token address; the review step states the pair and that it is permanent.
   - Registration (`previewToken`) refuses a paired coin whose pair the list does not approve,
     also when the coin was created somewhere else. A paired coin's purchase route is now looked
     for among the pair venues (curve and pool); before this step it was looked for among the SOL
     adapters, which would have refused every paired coin in production.
   - The relay (`/v1/launch/send`) still accepts any `create_v2` the signed-in wallet signed, as
     before. A coin created through it with a pair the list refuses exists on Pump.fun but cannot
     be registered here.

   **Locking a paired coin's fees (added 2026-12-22, after the first real paired coin was
   registered and the lock button refused it).** The lock (`packages/blockchain/src/feeRouting.ts`)
   was built for SOL coins only. For a paired coin it now names the pair token in the sweep and in
   the split and, before the split, opens two pair-token accounts if they are missing: the
   sharing config's own fee account and the creator's. Setting a split first pays out what the
   current receivers are owed, and for a pair token Pump.fun refuses the whole instruction when
   either account is missing (`InvalidAccountData`); a sweep with nothing to sweep does not open
   them. The relay accepts these openings only for a paired coin, only in the idempotent form,
   only for the coin's own pair token at the owner's standard address, paid by the creator.
   Whether the coin is paired, and with what, is read from chain by the server on both `prepare`
   and `send`. **Simulated on mainnet** (slot 484715373, read-only, nothing sent) for the real
   coin `43WY3noY…Tpyf` paired with PONS: the transaction exactly as the code builds it ran
   without error (231,052 compute units), left the sharing config with the vault at 7,000 bps
   and the central vault at 3,000 bps and the admin revoked, the curve's creator set to the
   config, the vault holding the 0.01 SOL starter, and cost the creator 0.01448 SOL in all. Two
   earlier attempts failed in the same simulation, which is how the two accounts were found.

   **Tested (7a, 7b).** Verdicts on the four real mints and a listed address that is not a token;
   a token with a program attached to its transfers (built from the real PUMP mint); every way a
   route can fail and the exact limits; no exchange and no central vault; the outage carry-over
   and its one-day limit; a stored list at exactly one day and one millisecond over; unreadable
   stored lists; registration with a missing, refusing and approving list and with and without a
   pair venue; the API list (off, unchecked, checked; operator notes never leave the server);
   a paired launch refused and let through. The form was looked at in a local preview with
   preview data, desktop and phone width, with and without pairing.

   **Not tested.** Real route answers: Jupiter's `/build` needs the server's API key, so the
   first real list is the one the worker builds on the server (the log line `pair list checked`
   names what passed). Whether `/build` answers for an account that does not hold the token is
   not known; if it does not, every pair comes out `NO_ROUTE_TO_SOL` and nothing is offered. The
   review step of a paired launch with a wallet connected. A real paired launch.

   **7c. Showing it.** ~~Done~~ (`apps/api/src/routes/public.ts`, the coin page, the block
   table, the central contributors table).
   - **One rule throughout:** an amount is shown in the asset it is in. Pair-token amounts are
     never written under a SOL field, never added to a SOL total, and amounts in two different
     tokens are never added together.
   - **Coin page** (`GET /v1/tokens/:mint`): `pair` (the token the coin trades against, read from
     its own curve; null for SOL), `pairTokens` (per token: received, spent on the coin,
     exchanged for SOL, held; from the pair-token books) and `exchangedSol` (SOL that came from
     exchanges, from the SOL books; not a fee figure). A paired coin's three money figures
     (stockpile, snow gathered, spent on blocks) are shown in its pair token. A vault that holds
     other coins' pair tokens (the central vault) lists them under its figures.
   - **Blocks** (`GET /v1/tokens/:mint/rounds`): a round of a paired coin carries `pair` with the
     amount spent (from the books, null until the purchase lands), and `burn.pairLine` /
     `burn.pairPrice`; `burn.line` and `burn.price` are null for such a round. The table's
     headings name the asset.
   - **Central contributors**: a paired coin's share arrives in its pair token, in a payout that
     paid the coin's own vault in the same transaction. It is listed per token. A coin that has
     only sent pair tokens has no rank and no share: there is no price here to rank it by.
   - **Names and decimals** come from the checked pair list; without it, the decimals are read
     from the token's mint and its shortened address stands in for the name. With neither, the
     exact base units are shown.

   **Tested (7c).** Two API tests that run the real engine in the local VM (TEST FIXTURE venue
   and exchange): a paired coin registered through the API, one payout paying its vault and the
   central vault in the pair token, a real pair round, a real exchange; then every figure above
   is read back from the API and compared with the books. The pages were looked at in a local
   preview with made-up preview amounts (no paired coin exists), desktop and phone width.

   **Not shown / not done.** The site-wide totals (home page, last 24 hours, `/v1/stats`) and
   the coin cards on the explore page count SOL only: a paired coin's fees and purchases are not
   in them. A pair round publishes no live event, so the page shows a new block at its next
   refresh rather than instantly. The registration page does not yet explain pairing.

## Switching it on (2026-12-22)

Pairing has three settings, changed on the app server with `./scripts/pairing.sh` and applied by
`./scripts/app-up.sh`:

- **off** (the default): only SOL-paired coins, exactly as before.
- **test**: pairing is on, but only the OWNER wallets in `ADMIN_WALLETS` can launch or register
  a paired coin (`PAIRING_ACCESS=owner`). Everyone else sees no pair selector, and the server
  refuses a paired launch or registration from any other wallet. The checked pair list is built
  and is public at `GET /v1/pairs` either way. This exists because a lock of creator fees is
  permanent: the first real paired coins should be the owner's own.
- **public**: open to everyone. The script only allows it from **test** and asks for a typed
  confirmation.

The script refuses to switch pairing on without a Jupiter key, a main token, an owner wallet (for
**test**) and a signer that reports `pair-tokens`.

**Order.** (1) Update the app server with pairing off: two additive database migrations run, and
nothing else changes. (2) Update the signer server: it learns the two pair requests and starts
accepting Pump.fun's pool program for pair purchases. (3) `./scripts/pairing.sh test` and
`./scripts/app-up.sh`: the worker builds the pair list against the real Jupiter API (read-only).
(4) Read `GET /v1/pairs`: which pairs passed. (5) One real paired coin by the owner wallet, with
small amounts, through a whole round and an exchange. (6) Only then **public**.

**The signer's venue list for pair requests.** A paired coin that has left the curve is bought
in Pump.fun's pool program. The signer's list of venues for SOL purchases (Pump.fun's curve and
Jupiter) does not hold that program, so until this was added the production signer would have
refused every pool purchase of a paired coin. Pair requests now have their own list
(`SIGNER_ALLOWED_PAIR_VENUE_PROGRAMS`, by default the curve, the pool program and Jupiter); the
list for SOL purchases is unchanged. Tested in `pairSigner.test.ts` with the production defaults.

## First real run on mainnet (2026-12-22, evening)

- **Pair list against real Jupiter.** Built on the server at 19:10 UTC: 209 pairs, 93 approved,
  19 without an approved route, 96 refused for issuer control, 1 for a transfer fee. `/build`
  answers for the central vault as taker although it holds none of the token. Rebuilt at 19:56
  UTC: 97 approved, 15 without a route, and USDC, DOGE and TRUMP had moved from approved to
  refused. The stored reason was `ATA_MINT`: the router had answered with a route through
  other tokens, which needs token accounts the rules do not let a vault open.
- **Fix: ask again for a simpler route.** `/build` has no direct-route switch; it has
  `maxAccounts` (1 to 64, default 64). `JupiterPairConverter.quote` now repeats the question
  with 40, 28 and 20 accounts while the answer needs an account for a third token, and returns
  the last answer for the rules to judge. Tested with scripted answers
  (`pairConvert.test.ts`); **not yet seen against real Jupiter**. The SOL purchase path
  (`JupiterAdapter`) is unchanged and still waits a cycle when it is offered such a route.
- **Two paired coins launched, registered and locked from the site** by the owner wallet in the
  test phase: `43WY3noY…Tpyf` (PONS) and `36oTbEZT…yacS` (STONK). Both sharing configs read
  back as 7,000 bps to the coin's vault and 3,000 bps to the central vault, locked, and both
  vaults hold the 0.01 SOL starter. These are the first pair transactions sent on mainnet.
- **Fee payout and exchange, seen on mainnet (20:10 to 20:20 UTC).** After the first trades in
  the STONK-paired coin, one payout paid its vault 9.274068778 STONK and the central vault
  3.974600905 STONK: 70/30 to the base unit. The coin's vault then exchanged all 9.274 STONK for
  0.008574711 SOL (its SOL had fallen under the 0.01 floor after paying for the payout and the
  two token accounts), and the central vault exchanged its 3.975 STONK for 0.003656707 SOL on
  the next pass. Both through the production signer. The site showed each in its own asset.
- **The route fix, seen against real Jupiter.** The list rebuilt at 20:14 UTC with the fix:
  109 approved (97 before), USDC, DOGE and TRUMP approved again, 3 without a route.
- **A paired vault's starter is now 0.03 SOL** (`PAIR_VAULT_STARTER_LAMPORTS`; 0.01 SOL for a
  SOL coin is unchanged). With 0.01 SOL the vault's first fees went to its own SOL reserve
  instead of buying the coin, as above. The relay accepts exactly that amount for a paired coin
  and exactly 0.01 SOL for a SOL coin. The owner's decision, 2026-12-22.
- **Not yet seen on mainnet:** a purchase paid with a pair token and the burn after it. The
  vault had exchanged everything it held before its first purchase was due.

## Launch form and registration step (2026-12-22, second pass)

- **Pair picker.** The plain menu became a dialog like Pump.fun's: search by name, symbol or
  address, a tab for coins launched on Pump.fun and one for other tokens, and per pair a logo,
  market cap and the liquidity of its largest pool. SOL is the first row. A pair that did not
  pass the checks turns up only when searched for, with the reason, and cannot be chosen. A
  pasted address that is not on Pump.fun's list gets a sentence saying so.
- **Where the logos and figures come from.** DexScreener's public API (`GET
  /tokens/v1/solana/{up to 30 addresses}`, no key), asked by the worker when it builds the pair
  list, for approved pairs only (`PAIR_MARKET_DATA`, `dexscreener` or `off`). Display only: no
  check and no amount depends on it. A logo is taken only from DexScreener's own image hosts.
  When the service cannot be asked, verdicts are untouched and the earlier figures are kept.
  **Read for real on 2026-12-22**: all four requests for the 93 approved pairs answered, every
  pair had figures and 69 had a logo. DexScreener's documentation page states no terms for
  showing its data or logos in a product; that has not been checked further.
- **Image upload.** A drop zone (click or drag) with a preview, in place of the plain file
  field. The limits are the server's, unchanged: one image of at most 2 MB, PNG, JPEG, GIF or
  WebP, type checked from the file's bytes. No video.
- **Registration, last step.** The lock button is on the step itself, with what the vault needs
  to start (0.01 SOL), what it holds, and that the lock sends the difference in the same
  signature. "Open your coin's page" stays disabled until the lock is confirmed on chain, unless
  the lock cannot be made from this site (the coin has left its curve, or the central vault does
  not exist yet).

**Not built: pairing with any Pump.fun coin by address.** Pump.fun's program can quote a new
coin in a Pump.fun coin that is on none of its lists (the SDK's `pumpQuote`: extra accounts at
creation, a depth limit, admission checks on the quote coin's own chain). Nothing here builds
or has confirmed that path: creation, the purchase, the fee payout and the exchange to SOL would
each have to be confirmed on mainnet the way the listed pairs were. Until then the picker offers
listed pairs only.

## Not confirmed yet

- What a paired coin's pool looks like after it leaves the curve, and collecting its fees there.
- Converting the 30% that reaches the central vault (it arrives in the pair token) into $igloo.
- A coin paired with a Pump.fun coin that is on none of Pump.fun's lists (the SDK's `pumpQuote`
  case, with its own extra accounts). Not built and never offered: the checked list holds listed
  pairs only. A Pump.fun coin that is on the list is an ordinary pair.
- Anything with real money.

## Decisions (2026-12-22)

- Every pair on Pump.fun's lists is in scope, not only USDC. The mechanism is written once for any
  pair token; a pair is offered in the launch form only while it passes three checks: it is on
  Pump.fun's lists, a vault can hold and spend it (simulated), and Jupiter has a route from it to
  SOL with enough liquidity. USDC is expected to be the first to pass.
- The central vault's 30% arrives in the pair token and is exchanged for SOL, which then enters the
  ordinary mechanism (buy $igloo, seal or fracture, burn). Nothing in the SOL mechanism changes.
- A vault that only ever receives a pair token exchanges a small part for SOL when its reserve for
  network fees runs low.
- Tokenized-stock pairs: the issuer can pause or claw back tokens, and they may be regulated as
  securities. Not switched on before the owner has had that checked.
