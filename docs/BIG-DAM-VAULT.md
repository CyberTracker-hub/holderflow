# The Big DAM's vault on X Layer

The Big DAM works the way the central vault works on Igloo. It is not a wallet a person holds. It is a vault the server runs: the tax share of every token launched here comes in as OKB. Half of it buys DAM.FUN's main token, and what is bought is burned. The other half is set aside for the main token's liquidity.

**The liquidity half is not added anywhere yet.** It stays in the vault. Liquidity can only be added once the main token has a pool on the exchange (after it leaves Flap's curve), and the step that adds it is not built: the signer has no such transaction. The site says this.

**Nothing here has been run against X Layer.** The signing service was started locally and asked to make a vault and refuse a signature; the buy and the burn were tested against a scripted chain. The first real buy is the test, and it should be a small one.

## The parts

| Part | Where | What it does |
| --- | --- | --- |
| The vault's key | Signing server, `xlayer/big-dam.json`, encrypted with the signer's master key | Made by the signer. Never leaves it: no endpoint exports it or signs a message with it. |
| Signing | Signing server, `POST /v1/x/sign` | Signs a **buy** (OKB to Flap's Portal for the main token, with a least amount out) or a **burn** (the main token to the dead address). The request carries numbers; the signer builds the transaction itself. Chain 196 only. |
| The pass | Worker on the app server, every 2 minutes | Settles what was sent before, burns any main token the vault holds, then buys. At most one transaction per look. Nothing new is sent while something is unconfirmed. |
| The record | Table `XLayerVaultAction` | Each buy and burn with its transaction. Shown on The Big DAM's card on the site. |

## What a break-in could and could not do

- Someone who controls the **app server** can ask for buys and burns of the main token, sooner or at a worse price than the worker would, inside the signer's limits (largest buy, optional 24-hour ceiling, ceilings on gas and gas price). They cannot send the vault's OKB anywhere else: the signer has no such transaction.
- Someone who controls the **signing server** and its master key has the key. That is the same trust as for the Solana vaults.
- Flap's administrators can still change which address a token pays its share to. That is outside this system.

## Switches

All off by default. The vault can be made and paid into with everything off; it then only gathers.

On the **app server**, `.env.production`:

| Setting | Meaning |
| --- | --- |
| `XLAYER_BIG_DAM_ADDRESS` | The vault's address. Written by `./scripts/big-dam-vault.sh`, not by hand. |
| `XLAYER_MAIN_TOKEN_ADDRESS` | The main token. Empty: the vault only gathers. |
| `XLAYER_BUYBACK_ENABLED` | `true`: the worker buys and burns. |
| `XLAYER_BUYBACK_SHARE_BPS` | Share of what comes in that is spent on buying and burning. Default `5000` (half). The other half stays in the vault, set aside for liquidity. |
| `XLAYER_BUYBACK_MIN_OKB`, `XLAYER_BUYBACK_MAX_OKB` | Smallest and largest single buy. Default 0.05 and 1. |
| `XLAYER_GAS_RESERVE_OKB` | Kept for network fees. Default 0.02. |
| `XLAYER_BUYBACK_SLIPPAGE_BPS` | How far the price may move between quote and buy. Default 300 (3%). |

On the **signing server**, `.env.signer`:

| Setting | Meaning |
| --- | --- |
| `SIGNER_XLAYER_MAIN_TOKEN` | The only token the vault may buy and burn. Must be the same address as on the app server. |
| `SIGNER_XLAYER_SIGNING` | `true`: the signer signs buys and burns. |
| `SIGNER_XLAYER_MAX_BUY_OKB` | Largest single buy the signer accepts. Default 1. |
| `SIGNER_XLAYER_MAX_DAILY_OKB` | 24-hour ceiling. Default `unlimited`. |
| `SIGNER_XLAYER_MAX_GAS_PRICE_GWEI` | Ceiling on the gas price. Default 100. |

The worker refuses to act when the signer's vault is not `XLAYER_BIG_DAM_ADDRESS`. The signer's halt file stops X Layer signing too.

## Order of work

1. Signing server: update it (`git pull`, `./scripts/signer-up.sh`).
2. App server: `./scripts/big-dam-vault.sh`. It makes the vault and writes its address to `.env.production`.
3. Signing server: `./scripts/signer-backup.sh`, and copy the file off the server. The archive now holds the X Layer vault too. **Do this before anyone launches**: the address is written into every token and cannot be changed for it later.
4. App server: `./scripts/app-up.sh`. Launching is open; the vault gathers.
5. When the main token exists: set it in both files, set the two switches to `true`, run `signer-up.sh` and `app-up.sh`. Watch the first buy and burn on the site and on the explorer.

## Limits to know

- **Only while the main token is on Flap's curve.** Once it has moved to the exchange, the Portal no longer sells it, and buying on the exchange is not built. The vault then gathers and the worker's log says why.
- **Half is for liquidity, and that half only waits.** The owner's rule is half to buy and burn, half to liquidity. The worker spends half of what has come in and leaves the rest. Adding it to a pool needs the token to be on the exchange, which exchange Flap moves it to on X Layer, and a third kind of transaction in the signer. None of that is known or built yet.
- The main token's own tax applies to the vault's buys like to anyone's.
- A buy is at most `XLAYER_BUYBACK_MAX_OKB` every two looks (a buy, then its burn), so a large balance is spent over time, not at once.
- The vault holds real money on a hot key. Keep the signer's backup current and the master key off the server's backups.
- Transactions are sent as legacy transactions with a gas price. That X Layer accepts these from the vault has not been tried.

## Tests

- `packages/xlayer/src/vault.test.ts` (9): the two transactions, and the pass: order, reserve, share, waiting, failed buys, a token that left the curve.
- `apps/signer/src/xlayer.test.ts` (10): the key on disk, every signature decoded and checked, the limits, the API, the halt.
- `apps/api/src/xlayer.test.ts`: what the site is told the vault has done.
