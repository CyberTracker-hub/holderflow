import { expect, test } from "@playwright/test";

/**
 * The X Layer-only site, as it runs on Vercel: no Solana section, and the X Layer API served by
 * the site itself with the register in Supabase. Run it against a build made with
 * NEXT_PUBLIC_XLAYER_ONLY=1 and XLAYER_API_IN_SITE=1 (see docs/VERCEL.md); it is skipped
 * otherwise, because the ordinary demo is a different build.
 *
 *   E2E_XLAYER_ONLY=1 PLAYWRIGHT_CHANNEL=chrome pnpm --filter @holderflow/web exec playwright test e2e/xonly.spec.ts
 */
test.skip(process.env.E2E_XLAYER_ONLY !== "1", "needs the X Layer-only build");

const BIRCH = "0x51A7ed00000000000000000000000000B17C7777";

test("the site's own API answers on the site's own domain", async ({ request }) => {
  const config = await request.get("/v1/x/config");
  expect(config.ok()).toBe(true);
  expect(await config.json()).toMatchObject({ enabled: true, simulated: false, chain: { id: 196 } });
  const tokens = (await (await request.get("/v1/x/tokens")).json()) as { items: Array<{ name: string }> };
  expect(tokens.items.map((t) => t.name)).toEqual(["Mud and Sticks", "Birch Lodge"]);
  // The demo's routes are not part of a real deployment, and neither is the Solana API.
  expect((await request.get("/v1/x/demo/wallet")).status()).toBe(404);
  expect((await request.get("/v1/dam/status")).status()).toBe(404);
});

test("home lists the register and has no Solana section", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 }).first()).toHaveText(/Every trade\s*builds the dam\./);
  await expect(page.getByRole("region", { name: "Tokens" }).getByRole("link", { name: /Birch Lodge/ }).first()).toBeVisible();
  await expect(page.getByText("2 tokens launched here").first()).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Main" });
  for (const name of ["Tokens", "Explorer", "Verify", "How it works"]) await expect(nav.getByRole("link", { name, exact: true })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Solana", exact: true })).toHaveCount(0);
  await expect(page.getByRole("contentinfo").getByText("Solana", { exact: false })).toHaveCount(0);
  // Nothing claims the API is down, and nothing is marked as a simulation.
  await expect(page.getByText("The API is not answering.", { exact: false })).toHaveCount(0);
  await expect(page.getByText("Simulation.", { exact: true })).toHaveCount(0);
});

test("the Solana section's addresses lead to the X Layer page for the same job, or home", async ({ page }) => {
  for (const [from, to] of [
    ["/explorer", /\/x\/explorer$/],
    ["/verify", /\/x\/verify$/],
    ["/launch", /\/x\/launch$/],
    ["/how-it-works", /\/x\/how-it-works$/],
    ["/river", /:\d+\/$/],
    ["/solana", /:\d+\/$/],
    ["/dam/SomeMint1111111111111111111111111111111111", /:\d+\/$/],
    ["/docs/fees", /:\d+\/$/],
  ] as const) {
    await page.goto(from);
    await expect(page, from).toHaveURL(to);
  }
});

test("a token's pages read the register, and say so when X Layer does not answer", async ({ page }) => {
  await page.goto(`/x/${BIRCH.toLowerCase()}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Birch Lodge");
  await expect(page.getByRole("region", { name: "Who receives the tax" }).getByText("40% burned, 40% to liquidity for good, 20% to The Big DAM")).toBeVisible();
  // A real token links to the explorer for its launch transaction.
  await expect(page.getByRole("link", { name: "The launch transaction" })).toHaveAttribute("href", /okx\.com|oklink\.com/);
  await page.goto("/x/explorer");
  await expect(page.getByRole("list", { name: "Launches" }).getByRole("listitem")).toHaveCount(2);
  await expect(page.getByText("creator's first buy 0.25 OKB", { exact: false })).toBeVisible();
  await page.goto(`/x/connect?q=${BIRCH}`);
  await expect(page.getByRole("region", { name: "Result" }).getByText("Listed", { exact: true })).toBeVisible();
  await page.goto("/x/wallet");
  await expect(page.getByText("This page does not read a connected wallet's holdings", { exact: false })).toBeVisible();
});

for (const width of [390, 1440]) {
  test(`X Layer-only site: no sideways scrolling at ${width}px`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height: 900 });
    for (const path of ["/", "/x/launch", "/x/how-it-works", `/x/${BIRCH}`, `/x/${BIRCH}?view=terminal`, `/x/${BIRCH}?view=intelligence`, "/x/explorer", `/x/verify?q=${BIRCH}`, "/x/simulator", "/brand"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${path} at ${width}px`).toBeLessThanOrEqual(0);
    }
  });
}
