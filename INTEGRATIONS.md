# Integrations

What HOLDERFLOW talks to, how each integration was verified, and what is not verified.
Checked on 2026-11-28. Re-verify program IDs and API contracts before any mainnet use.

## Status legend

- **Verified in tests**: exercised by the automated suite against real program execution or a real service.
- **Verified against documentation**: implemented from the official docs/IDL/SDK types and type-checked, but not run against the live service from the build environment (which had no access to Solana RPC, Jupiter or Helius).
- **Not implemented**: an adapter boundary exists; no implementation is bundled.

## Summary

| Integration | Used for | Status |
| --- | --- | --- |
| SPL Token / Token-2022 / Associated Token programs | Mint validation, token accounts, transfers | **Verified in tests** (LiteSVM executes the real programs) |
| Solana JSON-RPC (`@solana/web3.js` 1.x) | All chain reads, simulation, broadcast | Verified against documentation. Production reader (`Web3ChainReader`) is not exercised by tests; tests use `LiteSvmChainReader` behind the same interface |
| Pump.fun program state (bonding curve, fee sharing, pool) | Creator verification, venue detection, fee-routing status | Verified against documentation (official SDK decoders). Decision logic on top is unit-tested |
| Pump.fun bonding-curve buy | Purchases before migration | Verified against documentation (`@pump-fun/pump-sdk` `buyInstructions`). **Never executed live** |
| Pump.fun coin creation (`create_v2`) | Token launchpad | Verified against documentation (`createV2Instruction`). **Never executed live** |
| Pump.fun creator-fee sharing | Routing fees to the vault | Set up by the creator on Pump.fun (read here, never written). Collection into the vault is automatic: the vault runs Pump's permissionless distribution. Simulated read-only against mainnet; not yet run with real fees |
| PumpSwap (direct) | Purchases after migration | **Not implemented.** Migrated coins are bought through Jupiter, which routes over PumpSwap liquidity |
| Jupiter Swap API v2 `/build` | Purchases after migration | Verified against documentation; request/response handling and malicious-route rejection are unit-tested with a response shaped from the API reference. **No live call made** |
| Helius webhooks | Faster deposit detection | Verified against documentation; endpoint behaviour is integration-tested. Webhook registration is manual |
| Helius RPC | RPC provider | Any Solana RPC URL works; nothing Helius-specific is required |
| SOL/USD price source | Historical USD values | **Not implemented.** `PriceSnapshot` table and valuation logic exist; no feed writes to it, so USD values show as unknown |
| Token market data (price, market cap, liquidity, volume) | Dashboards, filters | **Not implemented.** Shown as unavailable everywhere |
| Metadata storage (IPFS via Pinata) | Launchpad image + metadata | Verified against documentation (`PinataMetadataStorage`, active when `PINATA_JWT` is set); request and response handling unit-tested against a stand-in, **no live upload made**. Without the key the creator pastes a metadata URI |
| KMS / HSM | Vault key protection | **Not implemented.** `KeyEncryptor` boundary exists; bundled implementation is a local AES-256-GCM master key |
| Stripe / SOL subscription payments | Premium plans | **Not implemented.** `User.plan` column and env variables only |
| Sentry | Error reporting | **Not implemented.** `SENTRY_DSN` is read but no SDK is wired |

## Program IDs

Taken from the `address` field of the IDLs in `github.com/pump-fun/pump-public-docs` (`idl/pump.json`, `idl/pump_amm.json`, `idl/pump_fees.json`).

| Program | ID |
| --- | --- |
| Pump (bonding curve) | `6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P` |
| Pump AMM (PumpSwap) | `pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA` |
| Pump Fees | `pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ` |
| Jupiter Aggregator v6 | `JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4` |

Defined in `packages/blockchain/src/constants.ts`. The signer has its own allowlist (`SIGNER_ALLOWED_VENUE_PROGRAMS`), which must contain a program before any transaction invoking it is signed.

## Pump.fun

**Sources:** `pump-public-docs` (program READMEs, `docs/instructions/*.md`, IDLs) and the type definitions of `@pump-fun/pump-sdk@4.3.1` and `@pump-fun/pump-swap-sdk@2.2.0`.

**Reading state** (`packages/blockchain/src/pump.ts`): `bondingCurvePda`, `feeSharingConfigPda`, `canonicalPumpPoolPda`, and the SDK's `decodeBondingCurve`, `decodeSharingConfig`, `decodePool`. The creator of record is `bonding_curve.creator`, or `pool.coin_creator` after migration; when fee sharing is enabled that field is the sharing-config PDA and the wallet of record is the config's `admin`.

**Creator-fee sharing.** From `docs/instructions/CREATOR_FEE_SHARING.md`:

- `create_fee_sharing_config` opts a coin into sharing; `update_fee_shares_v2` sets the shareholder list (at most 10, basis points summing to 10,000).
- The doc states `update_fee_shares_v2` "can only be called once per `sharing_config` (the admin is revoked after)". HOLDERFLOW therefore tells creators the split may be permanent, and never sends this instruction itself.
- `distribute_creator_fees` / `distribute_creator_fees_v2` are permissionless and pay SOL-paired shareholders in lamports directly.

**Deposit classification** (`packages/blockchain/src/deposits.ts`): an inbound transfer is a *verified creator fee* only if the transaction contains a Pump-program instruction whose first 8 bytes equal the IDL discriminator of `distribute_creator_fees` (`[165,114,103,0,121,206,247,81]`, mint at account index 0) or `distribute_creator_fees_v2` (`[255,203,19,79,244,68,8,159]`, mint at index 1), for the campaign's mint, with the vault among the instruction's accounts.

**Collection** (`packages/blockchain/src/feeCollection.ts`, `packages/engine/src/feeCollection.ts`): fees sit in Pump's creator vault until someone runs the permissionless distribution. The worker does it every five minutes for each open campaign whose vault is a shareholder: `OnlinePumpSdk.getMinimumDistributableFee` says what is waiting, and when the vault's share is at least 0.005 SOL, `buildDistributeCreatorFeesInstructions` (sweeps, consolidation for graduated coins, `distribute_creator_fees`) is sent with the vault as fee payer, signed by the signing service under its own policy for this kind of transaction. The books record what arrived and the fee separately, read from the landed transaction.

Checked read-only against mainnet on 2026-12-20, for the live campaign's coin with its vault as payer: the view instruction and `sweep_creator_fee` + `distribute_creator_fees` built by the SDK both ran to completion in simulation (no fees were waiting, so nothing moved). **Not yet seen:** a collection with fees actually waiting, and anything on a graduated coin (pool sweep and consolidation).

**Setting it up from this site** (`packages/blockchain/src/feeRouting.ts`, `POST /v1/campaigns/:id/fee-routing/prepare|send`): for a coin still on its bonding curve, the API builds `sweep_creator_fee`, `create_fee_sharing_config` and `update_fee_shares_v2` with the vault as the only shareholder at 10,000 bps, the creator's wallet signs, and the API relays it after checking that it does exactly that and nothing else. The split is the only possible one: the endpoints take no destination and no percentage. Pump locks it after the first configuration.

**Two receivers (70/30).** Where a central share is configured, the same transaction names two shareholders: the coin's own vault and the central vault (`update_fee_shares_v2` data = discriminator, `u32` 2, then address and `u16` basis points for each, the coin's vault first). Checked read-only against mainnet on 2026-12-20: the transaction this site builds, for a bonding-curve coin created minutes earlier, simulated without error (`SweepCreatorFee`, `CreateFeeSharingConfig`, `UpdateFeeSharesV2`; 179,138 compute units; 999 bytes), and the config account it produced held 7,000 and 3,000 basis points with the admin revoked. Nothing was signed or sent. Not yet done with a real signature.

Checked read-only against mainnet on 2026-12-20: creating a coin, `create_fee_sharing_config` and `update_fee_shares_v2` in one simulated transaction ran to completion and left a config with the admin revoked and one shareholder at 10,000 bps. A second simulation ran coin creation, `sweep_creator_fee` (for a wallet creator, nothing to sweep) and `create_fee_sharing_config` together, also to completion. **Not yet seen:** all three routing instructions in one transaction on a coin that already exists (together with a coin creation they exceed the transaction size limit, so they were simulated in the two overlapping pairs above), a real wallet signing it, a coin with un-swept fees, and graduated coins (refused here; done on Pump.fun).

**SDK loading:** the SDKs' ESM builds fail under Node's ESM loader (named imports from a CommonJS dependency). They are loaded through their CommonJS builds in `packages/blockchain/src/pumpSdk.ts`.

**Only SOL-paired coins are supported.** Coins quoted in other assets are refused at registration.

## Jupiter

**Source:** `developers.jup.ag` — Swap API v2, `GET https://api.jup.ag/swap/v2/build`, `x-api-key` header required (key from the Jupiter developer portal). `lite-api.jup.ag` and the v1 Metis endpoints are deprecated.

`/build` returns the quote together with raw instructions, which is why it is used instead of `/order` (which returns a serialized transaction): HOLDERFLOW assembles its own transaction, so nothing built by a third party is ever signed as-is. Handling in `packages/blockchain/src/swap/jupiter.ts`:

- only `inputMint`, `outputMint`, `amount`, `taker`, `slippageBps`, `wrapAndUnwrapSol` are sent;
- routes with a `tipInstruction`, any `otherInstructions`, a different mint pair or a non-`ExactIn` mode are rejected;
- lookup-table **addresses** come from the response, table **contents** are read from chain;
- `priceImpactPct` (a decimal ratio) is converted to basis points, rounding up;
- the resulting instruction list must pass `validateSwapInstructions` and simulation.

**Not verified:** behaviour of the live endpoint, rate limits for your plan, whether every route for a given token fits in one transaction with the instruction allowlist (routes needing instructions outside the allowlist are rejected, not forced through).

## Helius

**Source:** Helius webhook API reference. Webhooks are authenticated only by the `authHeader` you configure, delivered verbatim as `Authorization`; payloads are not signed.

Setup (manual):

1. Create a **raw** or **enhanced** webhook for the network you run on, URL `https://<api-host>/v1/webhooks/helius`.
2. Set its `authHeader` to a long random value and put the same value in `HELIUS_WEBHOOK_SECRET`.
3. Add each campaign vault address to `accountAddresses` (a helper to sync these automatically is not implemented).

The endpoint extracts transaction signatures only. A worker re-reads every signature from RPC and waits for finality. Without webhooks nothing is lost: the indexer walks every vault's signature history every 20 seconds.

## What a live verification pass must cover

Before the mainnet pilot (Phase 9), on devnet or a mainnet fork with real credentials:

1. `readPumpState` against real bonding-curve, migrated and fee-sharing coins.
2. A bonding-curve buy through `PumpCurveAdapter`, including the signer's simulation check.
3. A Jupiter `/build` purchase of a migrated coin through the instruction allowlist.
4. A launch through `prepareLaunch` / `verifyLaunch`.
5. Deposit classification of a real `distribute_creator_fees_v2` transaction.
6. Helius webhook delivery end to end.
7. `Web3ChainReader.simulate` account read-back and `getTransaction` parsing for v0 transactions with lookup tables.

Running `./scripts/preflight.sh <mint>` (or `pnpm preflight <mint>`) on a configured deployment performs the read-only part of this list for you: it checks the cluster by genesis hash, reads a finalized transaction, finds the Pump programs, inspects the token and its Pump state, and — on mainnet — asks Jupiter for a real route and runs it through the purchase allowlist without signing anything. Items 2, 4, 5 and 6 need real transactions and are the devnet steps in LANSERING.md.

## Pinata (launch page uploads)

**Source:** Pinata API reference, "Upload a File". `POST https://uploads.pinata.cloud/v3/files`, multipart with `file` and `network=public`, `Authorization: Bearer <JWT>`; the response carries the content identifier at `data.cid`.

The image is pinned first, then a metadata document that points at it; both links are stored as `<IPFS_GATEWAY_URL>/<cid>`. The returned identifier is checked to be plain base32/base58 text before it is placed in a URL. Uploads keep the checks that were already there: type from magic bytes, 2 MB cap, raster images only.
