# scripts

Deployment scripts. Each one says at the top which server it runs on. `LANSERING.md` is the walkthrough.

| Script | Server | What it does |
| --- | --- | --- |
| `signer-init.sh` | signer | Once: creates the master key, the access token and `.env.signer`. Refuses a public bind address and refuses to run twice |
| `signer-up.sh` | signer | Builds and starts (or updates) the signing service; waits until it is healthy |
| `signer-backup.sh` | signer | Archives the encrypted vault key files into `backups/`. The master key is not included |
| `signer-restore.sh` | signer | Puts a backup onto a freshly initialised signer server, given the original master key |
| `app-init.sh` | app | Once: asks for domain, RPC, signer address and owner wallet; writes `.env.production` with generated secrets |
| `app-up.sh` | app | Builds and starts (or updates) everything, waits for health, then runs the preflight check |
| `devnet-autoupdate.sh` | both, devnet only | `install` makes a test server follow the main branch (checked every 5 minutes), `remove` stops it. Refuses on mainnet |
| `recipient-mode.sh [burn\|holders\|enrolled]` | app | Shows or sets what vaults do with what they buy. Refuses `burn` and `holders` while the signer is too old for it. Takes effect after `app-up.sh` |
| `main-token.sh [mint]` | app | Shows or sets the main token, whose vault is the central vault. Until it is set and registered, the lock button locks nothing. Takes effect after `app-up.sh` |
| `signer-burn-only.sh [on\|off]` | signer | `on`: the signer never signs a transfer of a vault's tokens to another wallet. Takes effect after `signer-up.sh` |
| `preflight.sh [mint]` | app | Read-only check of every live dependency. Signs and sends nothing |
| `app-backup.sh` | app | `pg_dump` into `backups/`, keeps two weeks |

`infrastructure/deployment/cloud-init/signer.yaml` and `app.yaml` run the same scripts unattended at a server's first boot, for a devnet installation: paste them as "Cloud config" when creating the servers (signer first). They rely on one-time pairing between the servers; see SECURITY.md.

All of them were run in a container environment during the build (see IMPLEMENTATION_STATUS.md for what that did and did not cover).

Development scripts live next to their package:

| Script | Location | What it does |
| --- | --- | --- |
| Schema to SQL | `packages/database/scripts/schema-to-sql.ts` | Generates the init migration from the Prisma schema (`pnpm db:sql`) |
| Migrations | `packages/database/src/migrate.ts` | Applies pending migrations (`pnpm db:deploy`) |
| Dev database | `packages/testing/src/dev-db.ts` | Starts an embedded PostgreSQL for local development |
| Local pipeline | `packages/testing/src/local-pipeline.ts` | Runs three real rounds in LiteSVM into the dev database. Refuses to run unless the network is `localnet` |
