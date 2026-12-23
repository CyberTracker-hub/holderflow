# A program-enforced lock: technical assessment

Status: **assessment only. Nothing in this document is built or deployed.** The brief's rule
stands: a custom on-chain program must not handle public mainnet funds before an independent
security review, and nothing here is to be changed or deployed without the owner's approval.

## What "locked" means today

Each coin's vault is an ordinary Solana account. Its key is held by the platform's isolated
signing service. The signing service refuses anything but four kinds of transaction for a vault:
collecting the coin's Pump.fun creator fees, buying the coin, burning the coin, and (for a paired
coin) exchanging its pair token for SOL to pay network fees. It refuses transfers of the vault's
tokens and any payout to the creator.

So tokens in a vault can only leave by being burned, but that is enforced by **software the
operator runs and by the operator**, not by a program on Solana. Whoever controls the signing
server and its key files could sign something else. The site says this on every coin page and
on the Central Igloo page, and must keep saying it for as long as it is true.

What is already enforced on-chain, by Pump.fun's own program and not by us:

- the creator-fee split (70/30, or 100% for the main token) once the sharing configuration is
  locked and its admin revoked. Nobody, including the operator, can change where those fees go;
- every burn. A burn reduces the mint's supply and cannot be undone.

## What a program-enforced lock would change

The vault's authority would be a program-derived address (PDA) instead of a key on a server.
The program would expose only the instructions the mechanism needs, and nobody would hold a key
that can do anything else.

| Step today | With a program |
| --- | --- |
| Signer signs "collect creator fees" | Anyone may call `collect`; fees can only land in the vault PDA |
| Signer signs a swap SOL → coin | `buy` does the swap by CPI, with the vault PDA as buyer |
| Engine decides seal or fracture from recorded prices | `settle` compares the price paid with the line stored in the vault's own account and burns accordingly |
| Signer signs the burn | The program burns from the vault's token account |

A worker would still be needed to *call* these instructions on a schedule (a "crank"), but the
crank's key would have no authority over funds: the worst a stolen crank key could do is pay
fees to call instructions at the wrong moment, within the limits the program enforces.

## The hard parts

1. **Swaps by CPI.** Buying on Pump.fun's bonding curve by CPI is workable (the accounts are
   known and fixed). After a coin bonds, the purchase goes through Pump's pool program or an
   aggregator. A Jupiter route is built off-chain and can touch many programs; a program cannot
   safely accept "any route". Options: restrict post-bond purchases to Pump's own pool program
   by CPI (simplest, fewer routes, sometimes a worse price), or accept a route and verify the
   vault's balances before and after inside the same instruction (minimum tokens received for
   SOL spent). The second needs careful account validation and is where most review time goes.
2. **Paired coins.** Fees arrive in a pair token, and the central 30% is exchanged to SOL. Each
   exchange is another swap by CPI with the same problem as above, for more than a hundred tokens.
3. **The price line.** Seal or fracture depends on the price paid now against the price paid
   last time. On-chain that is simply tokens received per lamport, computed from balance changes,
   stored in the vault account. This part is easy to get right and easy to verify.
4. **Upgrade authority.** A program whose upgrade authority is a hot key is no stronger than
   today's signing server. The authority has to be burned, or held by a multisig with a time
   lock. Burning it means a bug can never be fixed; a time-locked multisig means the lock is
   "enforced unless the signers and the waiting period both fail". This choice has to be made
   in the open, and the site has to describe exactly which one was made.
5. **Migration.** Existing vaults hold SOL and sometimes locked tokens, and existing fee-sharing
   configurations name today's vault addresses and are locked for good. They cannot be pointed
   at a new PDA. Either existing coins stay on the software vault forever (two classes of coin,
   shown as such), or today's vault key signs one last transfer of its balance into the new PDA
   and then keeps forwarding fees as they arrive. The second keeps the server key in the path
   for existing coins, so for them the guarantee would stay "software-enforced forwarding into a
   program-enforced vault". New coins could be fully program-enforced from their first fee.
6. **Rent and compute.** One vault account per coin, a few hundred bytes. Purchases by CPI into
   a pool fit in one transaction; exchanges of pair tokens may need their own.
7. **Failure handling.** Today a refused or ambiguous purchase is reconciled off-chain and
   retried. On-chain every instruction either completes or changes nothing, which is simpler,
   but the program needs rules for dust, for a pool that has moved, and for a coin whose route
   disappears. A vault whose purchases can never succeed would hold its SOL forever; whether that
   is acceptable ("nothing leaves except by purchase and burn") has to be decided up front.

## What would have to be true before mainnet

- Written specification of every instruction, account and invariant.
- Unit tests and LiteSVM tests for each instruction, including the refused cases.
- Tests against real mainnet account data for every venue it buys on.
- An independent security review by a firm that audits Solana programs, with its report
  published, and every finding fixed or explicitly accepted.
- A decision on the upgrade authority, published before launch.
- Devnet deployment, then mainnet with a small cap per vault, raised in steps.
- The site's custody text rewritten to say exactly what the program enforces and what it does
  not (the crank, the migration path for old coins, the upgrade authority).

## Rough size

A new Anchor program, its tests and review: weeks of engineering plus the review's own
calendar time and cost. It is a separate project from the site work in IGLOO V2 and does not
block any of it.

## Recommendation

Do not present today's locking as program-enforced anywhere. If the program is wanted, start
with new SOL-paired coins on the bonding curve and Pump's own pool (the narrowest case), get
that reviewed, and widen from there. Leave existing vaults as they are and label them clearly.
