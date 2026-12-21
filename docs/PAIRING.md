# Pairing: coins paired with something other than SOL

Status: **work in progress on the `pairing` branch. Nothing here is deployed.** Everything is behind
`PAIRING_ENABLED` (default `false`); with the switch off the system behaves exactly as on `main`.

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

## Not confirmed yet

- A purchase by a vault with the pair token (`buy_v3`, exact quote in), simulated on mainnet.
- What a paired coin's pool looks like after it leaves the curve, and collecting its fees there.
- Converting the 30% that reaches the central vault (it arrives in the pair token) into $igloo.
- Anything with real money.
