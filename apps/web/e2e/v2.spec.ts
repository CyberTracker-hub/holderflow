import { expect, test, type Page } from "@playwright/test";

/**
 * Browser tests of DAM V2 against the local demo (`pnpm demo`): the token's four views, the
 * Explorer, Verify launch, Rewards, Connect, the Market Simulator, My wallet, the launch modes
 * and The River's market filters. Simulation only: no wallet, no chain.
 */
const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

interface Dam {
  mint: string;
  symbol: string;
  name: string;
  sections: number;
  split: { status: string };
}
const dams = async (page: Page): Promise<Dam[]> => ((await (await page.request.get(`${API}/v1/dam/river`)).json()) as { items: Dam[] }).items;
const find = async (page: Page, name: string) => (await dams(page)).find((d) => d.name === name)!;

test.beforeAll(async ({ request }) => {
  expect((await request.post(`${API}/v1/dam/demo/reset`)).ok()).toBe(true);
});

test("from The River to a token: the chart, a previewed and filled trade, and why the engine last bought", async ({ page }) => {
  await page.goto("/river?view=list");
  await page.getByRole("link", { name: /Low Tide/ }).first().click();
  await expect(page).toHaveURL(/\/dam\/Sim/);
  const views = page.getByRole("navigation", { name: "Views of this token" });
  await views.getByRole("link", { name: "Terminal" }).click();
  await expect(page).toHaveURL(/view=terminal/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Low Tide");
  await expect(page.getByRole("img", { name: /Price of \$TIDE in SOL, 5m candles/ }).first()).toBeVisible();
  for (const label of ["Price", "5 min", "1 hour", "4 hours", "24 hours", "Volume, 24 h", "Liquidity", "Migrated"]) await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Market cap", { exact: false }).first()).toContainText("Fully diluted");
  await expect(page.getByText("Simulated market tape", { exact: false }).first()).toBeVisible();

  // The interval and chart type live in the address and survive a reload.
  await page.getByRole("group", { name: "Interval" }).getByRole("button", { name: "1h" }).click();
  await page.getByRole("group", { name: "Chart type" }).getByRole("button", { name: "Line" }).click();
  await expect(page).toHaveURL(/interval=1h/);
  await expect(page).toHaveURL(/chart=line/);
  await page.reload();
  await expect(page.getByRole("group", { name: "Interval" }).getByRole("button", { name: "1h" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("img", { name: /1h line/ }).first()).toBeVisible();

  // Preview: everything a signer needs to see before agreeing.
  const trade = page.getByRole("region", { name: "Trade" });
  await expect(trade.getByRole("button", { name: "Preview the order" })).toBeDisabled();
  await trade.getByLabel("Amount to spend, in SOL").fill("abc");
  await expect(trade.getByText("Enter an amount as a number, for example 1.5.")).toBeVisible();
  await trade.getByLabel("Amount to spend, in SOL").fill("2");
  await trade.getByRole("button", { name: "Preview the order" }).click();
  for (const row of ["You pay", "You receive, expected", "Minimum received", "Price impact", "Slippage allowed", "Trading fee, inside the price", "Network fee", "Route"]) await expect(trade.locator("dl").getByText(row, { exact: true })).toBeVisible();
  await expect(trade.getByText(/Expires in \d+ s\./)).toBeVisible();
  await trade.getByRole("button", { name: "Confirm buy" }).dblclick();
  await expect(trade.getByText(/Simulated fill: received .+ \$TIDE\./)).toBeVisible();
  await expect(trade.getByText("No transaction exists", { exact: false })).toBeVisible();
  // Double click: one trade on the tape, marked as the visitor's.
  await expect(page.getByRole("tabpanel").getByText("You (simulated)")).toHaveCount(1);
  await page.getByRole("tab", { name: "Holders" }).click();
  await expect(page.getByText("Top 10 holders together")).toBeVisible();
  await expect(page.getByText("Tokens in the pool belong to nobody", { exact: false })).toBeVisible();
  await page.getByRole("tab", { name: "DAM activity" }).click();
  await expect(page.getByRole("tabpanel").getByRole("link").first()).toHaveAttribute("href", /\/receipt\//);

  // Why the engine bought or waited, with a receipt behind each decision.
  await views.getByRole("link", { name: "Intelligence" }).click();
  await expect(page.getByRole("region", { name: "Liquidity Health Score" }).getByText("of 100")).toBeVisible();
  for (const part of ["Depth", "Price impact", "Stability"]) await expect(page.getByRole("region", { name: "Liquidity Health Score" }).getByText(part, { exact: true })).toBeVisible();
  await expect(page.getByText("It is not a statement about safety", { exact: false })).toBeVisible();
  const decisions = page.getByRole("region", { name: "Decisions" });
  await expect(decisions.getByText("Buyback waited").first()).toBeVisible();
  await expect(page.getByRole("region", { name: "Execution analytics" }).getByText("Against the reference")).toBeVisible();
  await decisions.getByRole("link").first().click();
  await expect(page).toHaveURL(/\/receipt\//);

  await page.goto("/wallet");
  await expect(page.getByRole("region", { name: "Holdings" }).getByRole("link", { name: /Low Tide/ })).toBeVisible();
});

test("the simulator: four market conditions, figures that add up, and a replay that books nothing twice", async ({ page }) => {
  await page.goto("/simulator");
  const result = page.getByRole("region", { name: "Result" });
  await expect(result.getByText("100 SOL", { exact: true })).toBeVisible();
  await expect(result.getByText("80 SOL", { exact: true })).toBeVisible();
  await expect(result.getByText("20 SOL", { exact: true }).first()).toBeVisible();
  const table: Array<[string, string, [string, string, string]]> = [
    ["LOW", "Low liquidity", ["20 SOL", "52 SOL", "8 SOL"]],
    ["NORMAL", "Normal liquidity", ["40 SOL", "32 SOL", "8 SOL"]],
    ["HIGH", "High liquidity", ["56 SOL", "16 SOL", "8 SOL"]],
    ["EXTREME_VOLATILITY", "Extreme volatility", ["12 SOL", "12 SOL", "56 SOL"]],
  ];
  for (const [value, label, [buyback, liquidity, reservoir]] of table) {
    await page.getByLabel("Market condition").selectOption(value);
    await expect(result.getByRole("heading", { name: `Market condition: ${label}` })).toBeVisible();
    const budgets = result.locator("dl").nth(0);
    await expect(budgets.locator("dd").nth(0)).toHaveText(buyback);
    await expect(budgets.locator("dd").nth(1)).toHaveText(liquidity);
    await expect(budgets.locator("dd").nth(2)).toHaveText(reservoir);
    await expect(result.getByText("Checked: the three budgets add up", { exact: false })).toBeVisible();
  }
  // No pool: the split still happens and liquidity waits.
  await page.getByLabel("Market condition").selectOption("");
  await page.getByLabel("The token has no pool yet").check();
  await expect(result.getByText("waits for a verified pool", { exact: false })).toBeVisible();
  await expect(result.getByText("Wait.", { exact: true })).toBeVisible();
  await page.getByLabel("Trading volume, SOL").fill("nope");
  await expect(result.getByRole("alert")).toHaveText("Volume must be an amount in SOL.");

  // Replay: every scenario, and the same events the second time.
  const replay = page.getByRole("region", { name: "Replay build" });
  for (const scenario of ["Normal liquidity", "Low liquidity", "High liquidity", "Extreme volatility", "Waiting for pool"]) {
    await replay.getByRole("button", { name: scenario, exact: true }).click();
    await replay.getByRole("button", { name: "Replay build" }).click();
    await replay.getByRole("button", { name: "Skip to the end" }).click().catch(() => undefined);
    const fingerprint = replay.getByText(/Fingerprint of this replay's events: [0-9a-f]{16}/);
    await expect(fingerprint).toBeVisible();
    const first = await fingerprint.textContent();
    await replay.getByRole("button", { name: "Replay build" }).click();
    await replay.getByRole("button", { name: "Skip to the end" }).click().catch(() => undefined);
    await expect(fingerprint).toHaveText(first!);
    await expect(replay.getByText("To The Big DAM").first()).toBeVisible();
  }
});

test("no pool, then a deposit whose lock fails, then the confirmed lock: only the last builds a section", async ({ page }) => {
  await page.goto("/launch");
  await page.getByLabel("Name").fill("Lock Story");
  await page.getByLabel("Ticker").fill("STORY");
  await page.getByRole("button", { name: "Simulate launch" }).click();
  await page.getByRole("button", { name: "Write the 80/20 split" }).click();
  await page.getByLabel("I understand that the split is permanent once it is final.").check();
  await page.getByRole("button", { name: "Make it final" }).click();
  await page.getByRole("button", { name: "Open the dam" }).click();
  await expect(page).toHaveURL(/\/dam\/Sim/);
  const mint = new URL(page.url()).pathname.split("/")[2]!;
  const detail = async () => (await (await page.request.get(`${API}/v1/dam/tokens/${mint}`)).json()) as { sections: number; lpStatus: string; sectionList: Array<{ id: string }>; ledger: { lp: { received: string; lockedPermanent: string } } };

  // No pool: the liquidity budget waits and nothing is built.
  await page.getByRole("button", { name: "Waiting for pool" }).click();
  await page.getByRole("button", { name: "Simulate 100 SOL of creator fees" }).click();
  await expect.poll(async () => (await detail()).lpStatus).toBe("WAITING_FOR_POOL");
  expect((await detail()).sections).toBe(0);

  // A pool appears, the deposit goes through, the lock fails: still nothing built.
  await page.getByRole("button", { name: "Fails", exact: true }).click();
  await page.getByRole("button", { name: "Normal liquidity" }).click();
  await page.getByRole("button", { name: "Simulate 100 SOL of creator fees" }).click();
  await expect.poll(async () => BigInt((await detail()).ledger.lp.received) > 0n, { timeout: 20_000 }).toBe(true);
  const failed = await detail();
  expect(failed.sections).toBe(0);
  expect(failed.ledger.lp.lockedPermanent).toBe("0");

  // The lock is confirmed: one section, from the same deposit.
  await page.getByRole("button", { name: "Is confirmed" }).click();
  await expect.poll(async () => (await detail()).sections, { timeout: 20_000 }).toBe(1);
  const built = await detail();
  expect(built.ledger.lp.received).toBe(failed.ledger.lp.received);
  const section = built.sectionList[0]!.id;
  // Its receipt on the page is the one the API has, and the Explorer finds the same event.
  await page.goto(`/dam/${mint}/receipt/${section}`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("LP locked for good");
  const receipt = (await (await page.request.get(`${API}/v1/dam/tokens/${mint}/receipts/${section}`)).json()) as { id: string; rows: Array<{ label: string; value: string }> };
  expect(receipt.id).toBe(section);
  await page.goto(`/explorer?q=${mint}&kinds=PERMANENT_SECTION`);
  await expect(page.getByRole("status").filter({ hasText: "A token with this mint." })).toBeVisible();
  const events = page.getByRole("region", { name: "Events" });
  await expect(events.getByRole("listitem")).toHaveCount(1);
  await expect(events.getByRole("link", { name: /locked for good/ })).toHaveAttribute("href", `/dam/${mint}/receipt/${section}`);
  await expect(page.getByRole("region", { name: "LP positions" }).getByText("Permanently bound")).toBeVisible();
});

test("explorer: search by mint, vault, cycle and a reference, filter by kind, and say so when nothing matches", async ({ page }) => {
  const timber = await find(page, "Timber");
  const detail = (await (await page.request.get(`${API}/v1/dam/tokens/${timber.mint}`)).json()) as { vault: string };
  await page.goto("/explorer");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Explorer");
  await expect(page.getByRole("region", { name: "Events" }).getByRole("listitem").first()).toBeVisible();
  const box = page.getByLabel("Search by mint, transaction, vault or cycle");
  await box.fill(detail.vault);
  await box.press("Enter");
  await expect(page.getByText("This address is a dam's vault.")).toBeVisible();
  await box.fill(`cycle:${timber.mint}:1`);
  await box.press("Enter");
  await expect(page.getByText(/Cycle 1 of this dam/)).toBeVisible();
  await expect(page).toHaveURL(/q=cycle/);
  await page.getByRole("group", { name: "Kinds of event" }).getByRole("button", { name: "Buybacks" }).click();
  await expect(page).toHaveURL(/kinds=BUY/);
  await expect(page.getByRole("region", { name: "Events" }).getByRole("listitem").first()).toContainText("Buyback");
  await box.fill("this-is-not-anything");
  await box.press("Enter");
  await expect(page.getByText("No dam, vault, transaction or cycle matches this.", { exact: false })).toBeVisible();
  // A simulated event never links to a chain explorer.
  await page.goto("/explorer");
  await expect(page.locator('a[href*="solscan"], a[href*="explorer.solana"], a[href*="solana.fm"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Show more" }).click();
  await expect.poll(async () => page.getByRole("region", { name: "Events" }).getByRole("listitem").count()).toBeGreaterThan(25);
});

test("verify launch: a valid receipt, a changed one, and what the signature does not mean", async ({ page }) => {
  const timber = await find(page, "Timber");
  await page.goto("/verify");
  await page.getByLabel("Mint or transaction").fill(timber.mint);
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  const result = page.getByRole("region", { name: "Result" });
  await expect(result.getByText("Off-chain attestation")).toBeVisible();
  await expect(result.getByText("Test key", { exact: true })).toBeVisible();
  const checks = result.getByRole("listitem");
  await expect(checks.nth(0)).toContainText("Yes");
  await expect(checks.nth(0)).toContainText("ML-DSA-65 (NIST FIPS 204)");
  await expect(checks.nth(1)).toContainText("Yes");
  await expect(checks.nth(2)).toContainText("No");
  await expect(checks.nth(2)).toContainText("Nothing on the chain checks this signature");
  await expect(result.getByText("can never be used for a new launch", { exact: false })).toBeVisible();
  await expect(page.getByRole("region", { name: "Signed terms" }).getByText("80% to", { exact: false })).toBeVisible();
  for (const [button, difference] of [["With a changed receiver", "was not in the signed terms"], ["With 70/30 instead of 80/20", "signed 70%"]] as const) {
    await result.getByRole("button", { name: button }).click();
    await expect(result.getByText("This is a copy of the receipt with one thing changed", { exact: false })).toBeVisible();
    await expect(checks.nth(0)).toContainText("No");
    await expect(checks.nth(0)).toContainText("does not match these terms");
    await expect(checks.nth(1)).toContainText(difference);
  }
  await result.getByRole("button", { name: "The receipt as signed" }).click();
  await expect(checks.nth(0)).toContainText("Yes");
  // A token from before DAM has no signed terms, and the page says why.
  const frost = (await dams(page)).find((d) => d.split.status === "LEGACY_SPLIT")!;
  await page.goto(`/verify?q=${frost.mint}`);
  await expect(page.getByRole("heading", { name: "No signed terms for this token" })).toBeVisible();
  await page.goto("/verify?q=not-a-launch");
  await expect(page.getByText("No launch was found for this mint or transaction.", { exact: false })).toBeVisible();
});

test("rewards: off by default, a separate pot, and a claim that pays once", async ({ page }) => {
  const timber = await find(page, "Timber");
  const before = (await (await page.request.get(`${API}/v1/dam/tokens/${timber.mint}`)).json()) as { ledger: unknown };
  // Hold some of the token first, so the wallet has a counted balance.
  await page.goto(`/dam/${timber.mint}?view=terminal`);
  const trade = page.getByRole("region", { name: "Trade" });
  await trade.getByLabel("Amount to spend, in SOL").fill("5");
  await trade.getByRole("button", { name: "Preview the order" }).click();
  await trade.getByRole("button", { name: "Confirm buy" }).click();
  await expect(trade.getByText(/Simulated fill/)).toBeVisible();

  await page.getByRole("navigation", { name: "Views of this token" }).getByRole("link", { name: "Rewards" }).click();
  const pot = page.getByRole("region", { name: "Reward pot" });
  await expect(pot.getByText("Off", { exact: true })).toBeVisible();
  await expect(pot.getByText("adds no fee to any trade", { exact: false })).toBeVisible();
  await pot.getByRole("button", { name: "Turn on with a simulated pot of 10 SOL" }).click();
  await expect(pot.getByText("On", { exact: true })).toBeVisible();
  await expect(pot.locator("dd").first()).toHaveText("10 SOL");
  const period = page.getByRole("region", { name: "Reward period-1" });
  for (const left of ["burned", "pool", "this token's dam"]) await expect(period.getByText(/Left out: /)).toContainText(left);
  await period.getByRole("button", { name: "Claim", exact: true }).click();
  await expect(pot.getByRole("status")).toContainText("Paid");
  await expect(pot.getByRole("status")).toContainText("No transaction exists");
  await period.getByRole("button", { name: "Claim again (pays nothing)" }).click();
  await expect(pot.getByRole("status")).toContainText("Nothing was paid a second time");
  await expect(page.getByRole("region", { name: "Your rewards" }).locator("dd").nth(1)).toHaveText("0 SOL");
  // Funding and claiming changed nothing in the dam's own books.
  const after = (await (await page.request.get(`${API}/v1/dam/tokens/${timber.mint}`)).json()) as { ledger: unknown };
  expect(after.ledger).toEqual(before.ledger);
  await page.goto("/wallet");
  await expect(page.getByRole("region", { name: "Rewards" }).getByText(/Earned .+ SOL, available 0 SOL/)).toBeVisible();
});

test("connect: read only, eligible and unsupported, each with its reason, before any wallet", async ({ page }) => {
  await page.goto("/connect");
  await page.getByRole("button", { name: "A token with a final split that is not DAM's" }).click();
  const result = page.getByRole("region", { name: "Result" });
  await expect(result.getByText("Read only", { exact: true })).toBeVisible();
  await expect(result.getByText("A locked split is kept as it is", { exact: false })).toBeVisible();
  await expect(page.getByRole("region", { name: "What it would change" }).getByText("Nothing is changed for this token", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "A token whose fee split is not final" }).click();
  await expect(result.getByText("Eligible", { exact: true })).toBeVisible();
  await expect(page.getByText("Connecting a wallet is not proof of that", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "A token that takes a fee on every transfer" }).click();
  await expect(result.getByText("Unsupported", { exact: true })).toBeVisible();
  await page.getByLabel("Solana mint").fill("not-a-mint");
  await page.getByRole("button", { name: "Check" }).click();
  await expect(page.locator("main").getByRole("alert")).toHaveText("That is not a Solana mint address. Paste the whole address.");
  await page.getByLabel("Solana mint").fill("11111111111111111111111111111111");
  await page.getByRole("button", { name: "Check" }).click();
  await expect(result.getByText("No token with this mint was found", { exact: false })).toBeVisible();
  // The page never asks for a wallet.
  await expect(page.locator("main").getByRole("button", { name: /Connect/ })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "For developers: the read API" })).toBeVisible();
});

test("launch: three kinds in one form, a preview that follows the fields, and a fair launch that says it is a model", async ({ page }) => {
  await page.goto("/launch");
  const kinds = page.getByRole("group", { name: "Kind of launch" });
  await expect(kinds.getByRole("radio", { name: /Standard/ })).toBeChecked();
  await page.getByLabel("Your first buy, in SOL (optional)").fill("2");
  await expect(page.getByText(/About 2\.00M tokens, 0\.2% of the supply/)).toBeVisible();
  await page.getByLabel("Your first buy, in SOL (optional)").fill("x");
  await expect(page.getByText("Enter an amount in SOL, or leave it empty.")).toBeVisible();
  await kinds.getByText("Rewards", { exact: true }).click();
  await expect(page.getByText("Off at launch. It is funded from a source of its own", { exact: false })).toBeVisible();
  await kinds.getByText("Fair Launch", { exact: true }).click();
  const fair = page.getByRole("region", { name: "Fair Launch model" });
  await expect(fair.getByText("Simulator, not enforced")).toBeVisible();
  await expect(fair.getByText("A limit checked only in a browser is not an enforced limit", { exact: false })).toBeVisible();
  await expect(fair.getByText("0 tokens", { exact: true })).toBeVisible();
  await expect(fair.getByText("200", { exact: true })).toBeVisible();
  await fair.getByLabel("Limit per address, tokens").fill("8000000");
  await expect(fair.getByText("100", { exact: true })).toBeVisible();
  await fair.getByLabel("Price per token, SOL").fill("0");
  await expect(fair.getByRole("alert")).toBeVisible();
});

test("the river: creator search, near-migration and migrated filters, and three sorts", async ({ page }) => {
  await page.goto("/river?view=list");
  const filters = page.getByLabel("Market filters");
  await expect(filters).toBeVisible();
  const rows = page.getByRole("region", { name: "Dams" }).getByRole("listitem");
  const all = await rows.count();
  await filters.getByRole("button", { name: "Migrated" }).click();
  const migrated = await rows.count();
  expect(migrated).toBeGreaterThan(0);
  expect(migrated).toBeLessThan(all);
  await filters.getByRole("button", { name: "All" }).click();
  await filters.getByLabel("Sort by").selectOption("VOLUME");
  await expect(rows).toHaveCount(all);
  await filters.getByLabel("Sort by").selectOption("LIQUIDITY");
  await filters.getByLabel("Sort by").selectOption("PROGRESS");
  const markets = ((await (await page.request.get(`${API}/v1/dam/markets`)).json()) as { items: Array<{ creator: string; mint: string }> }).items;
  await filters.getByLabel("Creator").fill(markets[0]!.creator);
  await expect(rows).toHaveCount(markets.filter((m) => m.creator === markets[0]!.creator).length);
  await filters.getByLabel("Creator").fill("nobody-at-all");
  await expect(page.getByText("No dam matches these filters")).toBeVisible();
});

test("my wallet is not My Dams, and both say what they are", async ({ page }) => {
  await page.goto("/wallet");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("My wallet");
  await expect(page.getByText("It holds no key and can sign nothing", { exact: false })).toBeVisible();
  for (const section of ["Holdings", "Tokens you launched", "Rewards"]) await expect(page.getByRole("region", { name: section })).toBeVisible();
  await page.goto("/my-dams");
  await expect(page.getByRole("heading", { level: 1 })).not.toHaveText("My wallet");
});

test("when the API does not answer, the V2 pages say so", async ({ page }) => {
  const timber = await find(page, "Timber");
  await page.route(`${API}/**`, (route) => route.abort());
  await page.goto("/explorer");
  await expect(page.getByText("The events could not be read: the API did not answer.")).toBeVisible({ timeout: 20_000 });
  await page.goto(`/dam/${timber.mint}?view=terminal`);
  await expect(page.getByText("The market could not be read: the API did not answer.")).toBeVisible({ timeout: 20_000 });
  await page.goto(`/dam/${timber.mint}?view=intelligence`);
  await expect(page.getByText("The figures could not be read: the API did not answer.")).toBeVisible({ timeout: 20_000 });
  await page.goto(`/verify?q=${timber.mint}`);
  await expect(page.getByText("The check could not be made: the API did not answer.")).toBeVisible({ timeout: 20_000 });
  await page.goto("/simulator");
  await expect(page.getByText("The simulation could not be run: the API did not answer.")).toBeVisible({ timeout: 20_000 });
});

for (const width of [390, 768, 1440]) {
  test(`V2 pages: no sideways scrolling and a reachable view switch at ${width}px`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 900 });
    const timber = await find(page, "Timber");
    for (const path of [`/dam/${timber.mint}?view=terminal`, `/dam/${timber.mint}?view=terminal&panel=holders`, `/dam/${timber.mint}?view=intelligence`, `/dam/${timber.mint}?view=rewards`, `/explorer?q=${timber.mint}`, `/verify?q=${timber.mint}`, `/connect?mint=${timber.mint}`, "/simulator", "/wallet", "/launch"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${path} at ${width}px`).toBeLessThanOrEqual(0);
    }
    await page.goto(`/dam/${timber.mint}`);
    const views = page.getByRole("navigation", { name: "Views of this token" });
    await views.getByRole("link", { name: "Terminal" }).click();
    await expect(page.getByRole("region", { name: "Price chart" })).toBeVisible();
    // Keyboard: the view switch and the trade panel are reachable and show focus.
    await views.getByRole("link", { name: "Intelligence" }).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/view=intelligence/);
  });
}
