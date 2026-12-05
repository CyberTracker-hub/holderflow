# tests

Tests sit beside the code they cover:

- Unit and integration tests: `packages/*/src/*.test.ts` and `apps/{api,signer}/src/*.test.ts` (`pnpm test`)
- Browser tests: `apps/web/e2e/` (`pnpm --filter @holderflow/web exec playwright test`)

See `docs/TESTING.md` for how to run them and what they do and do not cover.
