# Deployment files

| File | Runs on | Contents |
| --- | --- | --- |
| `compose.app.yml` | app server | Caddy (TLS), web, admin, api, worker, indexer, one-shot migration, PostgreSQL, Redis. Only Caddy publishes ports |
| `compose.signer.yml` | signer server | The signing service alone: one port on one private address, secrets as files, read-only filesystem |
| `Caddyfile` | app server | Three sites: the app, `api.` and `admin.` subdomains. Certificates are obtained automatically |

Do not run these by hand; `scripts/app-up.sh` and `scripts/signer-up.sh` pass the right environment files. Step-by-step instructions are in `LANSERING.md` (Norwegian) and `docs/DEPLOYMENT.md` (reference).
