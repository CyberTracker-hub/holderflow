# Production readiness checklist

Unchecked means not done or not verified as of 2026-11-28. The operator has decided to launch; this list is what that decision is being made against.

## Correctness
- [x] Type checking, lint and 173 automated tests pass; 10 browser tests pass
- [x] Ledger equals chain after every tested scenario, including five crash points in rounds and three in refunds
- [x] One distribution per campaign and wallet enforced by the database under concurrency
- [x] Closing a campaign returns SOL and tokens to the creator and leaves vault and books at zero
- [ ] **Live verification on devnet** (LANSERING.md step 4): registration, a bonding-curve purchase, distribution, refund, launch
- [ ] **Live verification on mainnet with small amounts** (step 6): a Jupiter purchase of a migrated token
- [ ] A real on-chain transfer failure exercised (frozen or closed recipient account)
- [ ] Database-outage and Redis-outage drills
- [ ] Soak test: one week on devnet with scheduled deposits

## Security
- [x] Threat model written (SECURITY.md)
- [x] Mainnet disabled by default behind three independent gates
- [x] No route or signing path sends vault funds to a chosen address; refunds go only to the creator bound to the vault key
- [x] Signer on its own server, private address only, file secrets, read-only unprivileged container (run and inspected in containers)
- [ ] **Independent security review of signer, instruction policies, round runner and refunds**
- [ ] Vault keys behind KMS/HSM (today: local master key on the signer server)
- [ ] Daily spending limits (switched off by operator decision; see SECURITY.md, "No daily limit")
- [ ] Penetration test of API and signer
- [ ] Dependency and secret scanning in CI; lockfile review
- [ ] Mint authorities and extensions re-checked before each round
- [ ] Sybil policy decided
- [ ] Incident response contacts and on-call defined

## Operations
- [x] Images build; both compose stacks start from the scripts; migrations, health checks and proxy work (stand-in base images — see docs/DEPLOYMENT.md)
- [x] Signer key backup and restore rehearsed, including a wrong master key
- [x] Database dump produced and checked
- [ ] Same on the real servers with the official images and real TLS certificates
- [ ] Backups copied off-server on a schedule; master key stored off-server
- [ ] CI workflow green on the real repository
- [ ] Rollback rehearsed
- [ ] Database restore drill
- [ ] Alerts and error reporting wired (none exist; see infrastructure/monitoring/README.md)
- [ ] Log retention and access policy

## Product and legal
- [x] Risk disclosures, custody statement and metric definitions in the product
- [x] No fabricated data anywhere; unknown values shown as unknown
- [ ] **Legal review**: custody of third-party funds, token distribution, consent text and privacy policy for the operating jurisdiction
- [ ] Terms of service
- [ ] Business model: no protocol fee is implemented
- [ ] Market-data and SOL/USD price sources chosen (or permanently accept "unavailable")
- [ ] Browser wallet flows tested with real wallets (Phantom, Solflare, Backpack) on desktop and mobile
- [ ] Accessibility audit (keyboard and screen reader pass on the wizard and dashboards)

## Before opening to anyone else
- [ ] Both live verification items above are checked
- [ ] The first rounds were watched transaction by transaction, ledger against explorer
- [ ] A refund was seen to arrive
- [ ] Backups run and one restore was tried
