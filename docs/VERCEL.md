# DAM.FUN on Vercel and Supabase

The X Layer site can run without a server of its own: the website on Vercel, the register of launches in Supabase. This file says how that is put together and what it leaves on Hetzner.

**Nothing here has been run on Vercel or against a real Supabase project yet.** It was built and tested locally the way Vercel runs it (`next build`, `next start`), against a stand-in for Supabase. Nothing was run against X Layer.

## What runs where

| Part | Where | Why |
| --- | --- | --- |
| DAM.FUN website, X Layer pages | Vercel | A Next.js site. Vercel builds it from GitHub. |
| X Layer API (`/v1/x/...`) | Vercel, inside the website | It only reads X Layer and keeps a register; it needs no process that runs all the time. Same domain as the site. |
| Register of launches | Supabase, table `xlayer_tokens` | One table. |
| Igloo site, Solana API, worker, indexer, signer | Hetzner, unchanged | They run all the time and hold keys. Vercel cannot run them. |
| The Big DAM's vault: its key (signer) and its buy-and-burn pass (worker) | Hetzner, rolled out by the owner by hand | It holds the key to The Big DAM's funds. See `BIG-DAM-VAULT.md`. |

The API on Vercel holds no key that can sign and sends no transaction. A launch and a trade are signed in the visitor's own wallet.

## How the site is built for Vercel

Two settings turn the ordinary site into the X Layer-only one:

- `NEXT_PUBLIC_XLAYER_ONLY=1` (build time): the Solana section is gone from the menu and the footer; its addresses redirect to the X Layer page that does the same job (`/explorer` to `/x/explorer`, `/launch` to `/x/launch`, …) or to the front page; the site calls its API on its own domain.
- `XLAYER_API_IN_SITE=1` (run time): the route `apps/web/src/app/v1/x/[...path]/route.ts` serves the X Layer API. Without it the route answers 404, so a deployment with its own API server does not grow a second one.

The routes are the same code the Hetzner API uses: `packages/xlayer-api`. The register is reached over Supabase's REST interface (`packages/xlayer-api/src/supabase.ts`), one HTTPS request per read or write, no database driver.

## Settings on Vercel

Project: root directory `apps/web`, framework Next.js, Node 22.

| Name | Value | Secret |
| --- | --- | --- |
| `NEXT_PUBLIC_XLAYER_ONLY` | `1` | no |
| `XLAYER_API_IN_SITE` | `1` | no |
| `NEXT_PUBLIC_APP_URL` | `https://YOUR-DOMAIN` | no |
| `XLAYER_BIG_DAM_ADDRESS` | The Big DAM's address on X Layer. Empty: launching is off and the site says so. **Written into every token at launch and cannot be changed for that token afterwards.** | no |
| `XLAYER_MAIN_TOKEN_ADDRESS` | The main token's address, once launched. Empty until then. | no |
| `XLAYER_RPC_URL` | Optional. Default `https://rpc.xlayer.tech`. | no |
| `SUPABASE_URL` | The Supabase project's URL | no |
| `SUPABASE_SERVICE_ROLE_KEY` (or `SUPABASE_SECRET_KEY`) | The project's secret key | **yes** |

The secret key is set by the owner (Supabase's Vercel integration sets both Supabase values by itself). It must never be put in a `NEXT_PUBLIC_` variable, in the repository or in a chat.

If the Supabase values are missing, the site still loads: the register's routes answer 503 with "The register's database is not connected on this deployment", and the pages show that the API did not answer.

## The database

`supabase/migrations/20261228000000_xlayer_tokens.sql`: the table, two indexes, and row level security turned on with no policy. So the public key can neither read nor write the table; only the secret key on the server can. Visitors read the register through the site's API.

A row is written only after the server has read the launch transaction from X Layer itself and found a DAM launch. What a visitor claims is never stored.

## Deploying

- Every push to a branch gives a preview address on Vercel. Previews are behind Vercel's login by default.
- `main` holds the Igloo site's code and must not be built by this Vercel project. The project's "ignored build step" skips it.
- Production (the domain) is changed only by the owner: promote a preview, or point the production branch at the branch to ship.
- The domain's DNS is pointed at Vercel by the owner.

## Limits to know

- **Vercel's Hobby plan is for personal, non-commercial use** (Vercel's terms, section 4). A launchpad that takes a share of trading tax is commercial, so the project needs the Pro plan before it goes live.
- A request body on Vercel is at most 4.5 MB. A token's image may be 4 MB, which fits, with little room.
- No rate limit is set in the site's own API (the Hetzner API has one). Vercel's firewall can set one; it has not been configured.
- The demo (`pnpm demo`) is not what runs on Vercel. A Vercel preview shows the real register, which is empty until the first launch.
- The Health Score, depth and trades need X Layer's RPC to answer the Vercel function. If it does not, the pages say so.

## Trying it locally, the way Vercel runs it

```bash
node apps/web/e2e/support/fake-supabase.mjs &          # a stand-in for Supabase on :54321
cd apps/web
NEXT_PUBLIC_XLAYER_ONLY=1 XLAYER_API_IN_SITE=1 npx next build
NEXT_PUBLIC_XLAYER_ONLY=1 XLAYER_API_IN_SITE=1 \
  XLAYER_BIG_DAM_ADDRESS=0x1111111111111111111111111111111111111111 \
  SUPABASE_URL=http://localhost:54321 SUPABASE_SERVICE_ROLE_KEY=local-test-key \
  npx next start --port 3000
E2E_XLAYER_ONLY=1 PLAYWRIGHT_CHANNEL=chrome npx playwright test e2e/xonly.spec.ts
```

## Last passed check (2026-12-28, night)

- `pnpm typecheck` 23 of 23, `pnpm lint` 22 of 22, `pnpm build` passes.
- `pnpm test`: 639 tests in 13 packages (633 before; the new package `xlayer-api` has 6). With the machine's clock in Europe/Oslo, one older Igloo test (`api.test.ts`, the burn calendar) fails in the hour before midnight UTC: it compares a UTC date with a day grouped in local time. It fails the same way without these changes and passes with `TZ=UTC`. It was left as it is.
- Browser tests: the demo suite 48 of 48, unchanged. The X Layer-only build 6 of 6 (`e2e/xonly.spec.ts`), at 390 and 1440 px.
- Found and fixed on the way: on a phone, the token page of a real (not simulated) token was 28 px too wide because of one long button.
