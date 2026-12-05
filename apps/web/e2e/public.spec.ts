import { expect, test } from "@playwright/test";

/**
 * Browser tests of everything that does not need a wallet signature. The signed flows
 * (register, configure, fund, distribute, pause, resume) are covered end to end at the
 * API and engine level (apps/api/src/api.test.ts, packages/engine/src/engine.test.ts);
 * automating them in a browser needs an injected Wallet Standard test wallet, which is
 * not implemented yet.
 */
const MINT = "So11111111111111111111111111111111111111112";
const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

test("home shows real statistics, the labeled illustration and confirmed activity", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Turn trading fees into distribution.");
  await expect(page.getByText("Illustration of the mechanism. Not live data.")).toBeVisible();
  const stats = page.getByLabel("Network statistics");
  await expect(stats.getByText("Unique wallets reached")).toBeVisible();
  await expect(stats.locator("dd").first()).not.toHaveText("—");
  await expect(page.getByText("no price observations yet")).toBeVisible();
  await expect(page.getByRole("link", { name: "Launch a token" }).first()).toHaveAttribute("href", "/launch");
  await expect(page.getByText("Token purchase confirmed").first()).toBeVisible();
});

test("campaign dashboard shows rounds with explorer links and recipients", async ({ page }) => {
  await page.goto(`/coin/${MINT}`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Local test token");
  await expect(page.getByText("Custodial: this vault is an ordinary Solana account")).toBeVisible();
  const rounds = page.getByRole("table").first();
  await expect(rounds.getByRole("row")).toHaveCount(4);
  await expect(rounds.getByRole("link", { name: /purchase/ }).first()).toHaveAttribute("href", /solscan\.io\/tx\//);
  await expect(page.getByText("Retained").first()).toBeVisible();
  await page.getByRole("button", { name: "Load more recipients" }).click();
  await expect(page.getByRole("table").nth(1).getByRole("row")).toHaveCount(41);
});

test("an unregistered token gets an invitation to register, not an error", async ({ page }) => {
  await page.goto("/coin/11111111111111111111111111111111");
  await expect(page.getByText("No campaign is registered for this token")).toBeVisible();
});

test("leaderboard ranks by retained recipients and explains itself", async ({ page }) => {
  await page.goto("/leaderboard");
  await expect(page.getByRole("row").nth(1)).toContainText("$LOCALTEST");
  await expect(page.getByText("Wallets reached is shown but is not the ranking key.")).toBeVisible();
  await page.getByRole("tab", { name: "24 hours" }).click();
  await expect(page.getByRole("tab", { name: "24 hours" })).toHaveAttribute("aria-selected", "true");
});

test("network view draws the graph and labels its coverage", async ({ page }) => {
  await page.goto("/network");
  await expect(page.getByRole("img", { name: /Distribution graph: 1 tokens/ })).toBeVisible();
  await expect(page.getByText(/Showing all 43 distributions/)).toBeVisible();
  await expect(page.getByText("It is not a map of the Solana ecosystem")).toBeVisible();
});

test("wallet lookup validates input and explains eligibility", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Solana wallet address").fill("not-an-address");
  await page.getByRole("button", { name: "Look up wallet" }).click();
  await expect(page.getByText("That is not a Solana wallet address.")).toBeVisible();
  await page.getByLabel("Solana wallet address").fill("11111111111111111111111111111111");
  await page.getByRole("button", { name: "Look up wallet" }).click();
  await expect(page).toHaveURL(/\/wallet\/1{32}$/);
  await expect(page.getByText("Not enrolled: this wallet receives no distributions.")).toBeVisible();
  await expect(page.getByText("Wallet has not opted in to receive distributions.")).toBeVisible();
});

test("registration wizard refuses a token that cannot be registered and says why", async ({ page }) => {
  await page.goto("/register");
  await page.getByLabel("Mint address", { exact: true }).fill("abc");
  await expect(page.getByText("Not a Solana address")).toBeVisible();
  await expect(page.getByRole("button", { name: "Check token" })).toBeDisabled();
  await page.getByLabel("Mint address", { exact: true }).fill(MINT);
  await page.getByRole("button", { name: "Check token" }).click();
  // With a reachable RPC the token is refused with reasons (a campaign already exists for it);
  // without one the wizard shows a retryable error. Either way it must not let the user continue.
  await expect(page.getByText("This token cannot be registered").or(page.getByText("This could not be loaded"))).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Continue" })).toBeDisabled();
});

test("explore lists campaigns, filters them and switches layout", async ({ page }) => {
  await page.goto("/explore");
  await expect(page.getByText("$LOCALTEST").first()).toBeVisible();
  await page.getByRole("button", { name: "table layout" }).click();
  await expect(page.getByRole("table")).toBeVisible();
  await page.getByLabel("Wallets reached, at least").fill("999999");
  await expect(page.getByText("No campaign matches these filters")).toBeVisible();
});

test("documentation covers custody and risk in plain words", async ({ page }) => {
  await page.goto("/docs/vault");
  await expect(page.getByText("Campaign vaults are custodial.")).toBeVisible();
  await page.goto("/docs/risks");
  await expect(page.getByText("Recipients may sell immediately.")).toBeVisible();
});

test("pages work at phone width without horizontal scrolling", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { name: "Open menu" }).click();
  await expect(page.getByRole("link", { name: "Leaderboard" }).last()).toBeVisible();

  // A wallet that received a distribution: its page has the widest table on the site.
  const recipients = (await (await request.get(`${API}/v1/tokens/${MINT}/recipients?limit=1`)).json()) as { items: Array<{ wallet: string }> };
  const routes = ["/", "/explore", `/coin/${MINT}`, "/network", "/leaderboard", "/analytics", "/register", "/launch", "/enroll", "/docs", "/docs/vault", "/docs/api", ...(recipients.items[0] ? [`/wallet/${recipients.items[0].wallet}`] : [])];
  for (const route of routes) {
    await page.goto(route);
    await page.waitForLoadState("networkidle");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `horizontal overflow on ${route}`).toBeLessThanOrEqual(0);
  }
});
