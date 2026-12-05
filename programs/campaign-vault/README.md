# campaign-vault (design only — no program code)

**Status: not implemented. Requires security review before any implementation holds funds.**

The MVP uses custodial vaults behind an isolated signer (see SECURITY.md). This document records the evaluation of the alternative — an on-chain program — and why it is not shipped.

## What it would be

An Anchor program in which each campaign's SOL and tokens sit in program-derived accounts:

| Account | Seeds | Holds |
| --- | --- | --- |
| `Campaign` | `["campaign", mint]` | creator, mint, executor key, limits, pause flag, counters |
| `Vault` (system PDA) | `["vault", campaign]` | SOL |
| vault token account | ATA of `Vault` for `mint` | purchased tokens |
| `Receipt` | `["receipt", campaign, recipient]` | exists ⇒ already paid (on-chain "at most once") |

| Instruction | Signer | Effect |
| --- | --- | --- |
| `initialize_campaign` | creator | creates accounts, records limits |
| `update_limits` / `pause` / `resume` | creator | settings; pause is immediate |
| `swap` | executor | CPI into an allowlisted venue; enforces spend ≤ per-round and per-day limits and tokens-in ≥ min |
| `distribute` | executor | transfers a fixed amount to a recipient; `init`s the `Receipt` so a second payment fails on-chain |
| `withdraw` | creator | returns remaining SOL (and tokens) to the creator after closing |

## What it would buy

- A compromised off-chain signer could no longer drain a vault: the executor key could only call `swap` and `distribute` within on-chain limits.
- "One distribution per wallet" and spending limits would be enforced by the chain, not by our database.
- Creators could withdraw without trusting an operator.

## Why it is not built

1. **Swaps by CPI are the hard part.** A PDA can only swap by cross-program invocation into each venue, with that venue's exact account list. Jupiter routes need dozens of accounts and their own CPI depth; Pump's bonding curve and PumpSwap each need their own integration and break when those programs change (Pump's account lists changed several times in the last year). It is not true that "a PDA vault can execute arbitrary swaps"; each venue must be implemented and validated one by one.
2. **Recipient eligibility cannot be proven on-chain.** Consent, non-holding and anti-abuse checks live off-chain. The program could enforce *at most once* and *fixed amount*, but the executor would still choose recipients. A compromised executor could direct drops to its own wallets (bounded by limits) — better than losing the vault, not nothing.
3. **Upgrade authority is a new custody question.** An upgradeable program controlled by one key is custodial in a different place. It needs a multisig, a timelock or immutability, and a decided emergency-pause authority.
4. **An unaudited program holding user funds is worse than a documented custodial design.** The brief is explicit that a custom program must not hold public mainnet funds before independent review.

## If and when it is built

- Start with `distribute` + `Receipt` + `withdraw` only, keeping swaps custodial-but-tiny (funds leave the PDA per round, bounded on-chain). That captures most of the benefit without venue CPIs.
- Fixed-size accounts, checked arithmetic, explicit account validation, no `remaining_accounts` without owner checks.
- Property tests for limits and receipts; fuzzing; an independent audit; multisig upgrade authority with a published policy.
- The off-chain system already isolates signing behind `VaultSigner` and vault custody behind `VaultCustody = PROGRAM_CONTROLLED`, so the change is contained.
