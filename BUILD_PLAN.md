# Build plan

The order of work, what each phase must prove before the next starts, and where things stand. Detailed status lives in [IMPLEMENTATION_STATUS.md](./IMPLEMENTATION_STATUS.md).

## Reference product

`holdersnowball.fun` was studied from its public pages. Its mechanics: paste a Pump.fun mint, get a fee wallet, add it to creator-fee sharing, 100% of deposits buy the coin, tokens go to "active traders" picked from an index of Pump.fun trading wallets, one drop per wallet, opt-out page. HOLDERFLOW reproduces the fund flow with its own code and brand and changes three things deliberately:

1. **Opt-in instead of opt-out.** Recipients are wallets that signed a consent message, not wallets scraped from trading activity.
2. **Drops must be worth delivering.** The reference sends drops worth about a tenth of a cent next to roughly 0.002 SOL of account rent each. HOLDERFLOW's cost rule defers a round rather than do that.
3. **Ranking by retention, not reach.**

## Principles

- Money is integers everywhere.
- Persist a signature before broadcasting; reconcile instead of retrying.
- The signer trusts nothing it is sent.
- Unknown is shown as unknown: no estimated metrics, no fabricated activity.
- Mainnet is off until three separate switches are on.

## Phases

| # | Phase | Exit criteria | State |
| --- | --- | --- | --- |
| 1 | Foundation | Monorepo builds; schema migrates; design system and site skeleton render | Done |
| 2 | Blockchain read layer | Mint inspection, Pump state, wallet auth, transaction lookup; tests against real SPL programs | Done in code; live verification open |
| 3 | Campaign infrastructure | Registration with on-chain creator evidence; vault; ledger; deposits detected twice over (webhook + RPC) | Done |
| 4 | Distribution infrastructure | Enrollment, eligibility, planning, transfers, reconciliation; crash-recovery tests pass in a local VM | Done |
| 5 | Swap integration | Adapter interface; quote policy; simulation; restricted signing; budgets. Jupiter and Pump adapters verified live | Partly: adapters written, not verified live |
| 6 | Analytics | Dashboards, retention, leaderboard, network, live feed from recorded data | Done except market-data-dependent parts |
| 7 | Launchpad | Create flow signed in the user's wallet and verified on-chain | Written; not run against Pump |
| 8 | Production hardening | Security review, monitoring, KMS, containers and CI proven, restore drill | Open |
| 9 | Mainnet pilot | One restricted campaign, small caps, every transaction watched | Blocked on 5, 8 and explicit authorization |

## Live verification gate (between 5 and 9)

Nothing proceeds to a mainnet pilot until, on devnet or a fork with real credentials:

- [ ] `readPumpState` matches real coins (curve, migrated, fee-sharing)
- [ ] bonding-curve purchase lands through the signer
- [ ] Jupiter `/build` purchase of a migrated coin lands through the instruction allowlist
- [ ] a real `distribute_creator_fees_v2` deposit is classified as a verified creator fee
- [ ] a distribution round completes and reconciles on a public test cluster
- [ ] launch flow creates a coin and `verifyLaunch` confirms it
- [ ] Helius webhook delivery is received and re-verified
- [ ] worker killed mid-round on a real cluster recovers without resending

## Decisions that need the operator

Decided by the operator on 2026-11-28:

1. **Key custody**: delegated to the builder. Chosen: the signing service on its own server on a private network, keys AES-256-GCM encrypted on its disk, master key as a file secret kept off-server as well, scripted encrypted backups. KMS/HSM remains a possible later step. See SECURITY.md, "Where the keys are".
2. **Daily limits**: none. `MAX_DAILY_SOL` and `SIGNER_MAX_DAILY_SOL` default to `unlimited`; a campaign's own daily limit is optional. The per-round limit stays (5 SOL in the production template).
3. **Closed campaigns**: remaining SOL and tokens go to the creator, automatically, including SOL that arrives later.

Still open, and still the operator's to decide:

4. **Protocol fee**: none is implemented. A fee needs a rate, a treasury wallet, and its own signing policy.
5. **Legal review** of custody, token distribution, and the consent and privacy texts for the operating jurisdiction.
6. **Independent security review** before holding other people's funds.
7. **Sybil policy**: what activity requirements, if any, are mandatory platform-wide.
