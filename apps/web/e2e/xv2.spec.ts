import { expect, test, type Page } from "@playwright/test";

/**
 * Browser tests of DAM V2 on X Layer against the local demo (`pnpm demo`): a token's four
 * views, a simulated buy and sell on Flap's curve and what the tax then shows, Rewards, the
 * Explorer, Verify launch, Connect, the tax calculator and My wallet. Simulation only: no
 * wallet, no chain, no transaction.
 */
const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

interface XToken {
  address: string;
  name: string;
  symbol: string;
}
const tokens = async (page: Page): Promise<XToken[]> => ((await (await page.request.get(`${API}/v1/x/tokens`)).json()) as { items: XToken[] }).items;

/** Launches a simulated token through the site, the way a visitor would, unless it is already there. */
async function launched(page: Page, name: string, ticker: string): Promise<XToken> {
  const have = (await tokens(page)).find((t) => t.name === name);
  if (have) return have;
  await page.goto("/x/launch");
  // Opened directly, the form is streamed in: for a moment the page holds both the incoming copy and the placed one.
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Ticker").fill(ticker);
  await page.getByRole("button", { name: "5%", exact: true }).click();
  await page.getByRole("button", { name: "Simulate launch" }).click();
  await expect(page).toHaveURL(/\/x\/0x[0-9a-fA-F]{36}7777$/, { timeout: 60_000 });
  return (await tokens(page)).find((t) => t.name === name)!;
}

test.describe.configure({ mode: "serial" });
test.beforeAll(async ({ request }) => {
  expect((await request.post(`${API}/v1/dam/demo/reset`)).ok()).toBe(true);
});

test("X Layer terminal: a chart in OKB, a previewed buy, and the tax of that buy divided 40/40/20", async ({ page }) => {
  test.setTimeout(120_000);
  // A token launched a moment ago has no history, and its Terminal says so instead of drawing one.
  const fresh = await launched(page, "Lodge Keeper", "lodge");
  await page.goto(`/x/${fresh.address}?view=terminal`);
  await expect(page.getByRole("region", { name: "Price chart" }).getByText("Not enough history for this interval yet.").last()).toBeVisible();

  const t = (await tokens(page)).find((x) => x.name === "Birch Lodge")!;
  await page.goto(`/x/${t.address}`);
  const views = page.getByRole("navigation", { name: "Views of this token" });
  await expect(views.getByRole("link", { name: "Token" })).toHaveAttribute("aria-current", "page");
  // Before any trade the token page says so.
  await expect(page.getByRole("region", { name: "On X Layer now" }).getByText("Simulated: a token that has never been traded")).toBeVisible();
  await page.getByRole("link", { name: "Open the Terminal" }).click();
  await expect(page).toHaveURL(/view=terminal/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Birch Lodge");
  await expect(page.getByRole("img", { name: /Price of \$BIRCH in OKB, 5m candles/ }).first()).toBeVisible();
  for (const label of ["Price", "5 min", "1 hour", "24 hours", "Volume, 24 h", "OKB on the curve", "Curve sold"]) await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Simulated market tape and a simulated curve", { exact: false }).first()).toBeVisible();

  // The interval is in the address and survives a reload.
  await page.getByRole("group", { name: "Interval" }).getByRole("button", { name: "1h" }).click();
  await expect(page).toHaveURL(/interval=1h/);
  await page.reload();
  await expect(page.getByRole("group", { name: "Interval" }).getByRole("button", { name: "1h" })).toHaveAttribute("aria-pressed", "true");

  const trade = page.getByRole("region", { name: "Trade" });
  await expect(trade.getByText("Simulated wallet")).toBeVisible();
  await expect(trade.getByText("This token takes 5% of every buy and sell as tax.", { exact: false })).toBeVisible();
  await expect(trade.getByRole("button", { name: "Preview the order" })).toBeDisabled();
  await trade.getByLabel("Amount to spend, in OKB").fill("abc");
  await expect(trade.getByText("Enter an amount as a number, for example 0.5.")).toBeVisible();
  await trade.getByLabel("Amount to spend, in OKB").fill("2");
  await trade.getByRole("button", { name: "Preview the order" }).click();
  const rows = trade.locator("dl");
  await expect(rows.getByText("You pay")).toBeVisible();
  await expect(rows.getByText("2 OKB", { exact: true })).toBeVisible();
  await expect(rows.getByText("Minimum received")).toBeVisible();
  await expect(rows.getByText("0.1 OKB, inside the quote")).toBeVisible();
  await expect(rows.getByText("Flap's bonding curve (simulated)")).toBeVisible();
  await expect(trade.getByText(/Expires in \d+ s\./)).toBeVisible();
  await trade.getByRole("button", { name: "Confirm buy" }).click();
  await expect(trade.getByText(/Simulated fill: received .* \$BIRCH\./)).toBeVisible();
  await expect(trade.getByText("0.1 OKB was taken as tax and divided: 40% burned, 40% to liquidity, 20% to The Big DAM.", { exact: false })).toBeVisible();
  // Nothing was sent, so nothing links to an explorer.
  await expect(page.locator('a[href*="okx.com"], a[href*="flap.sh"]')).toHaveCount(0);
  await expect(page.getByRole("tabpanel").getByText("You (simulated)").first()).toBeVisible();

  // Holders: the curve and the burn are left out of the shares.
  await page.getByRole("tab", { name: "Holders" }).click();
  await expect(page).toHaveURL(/panel=holders/);
  const holders = page.getByRole("tabpanel");
  await expect(holders.getByText("Flap's curve", { exact: true }).first()).toBeVisible();
  await expect(holders.getByText("You (simulated)")).toBeVisible();
  await expect(holders.getByText("Simulated holders", { exact: false })).toBeVisible();

  // The token's own page now shows what that tax did: 20% of 0.1 OKB went to The Big DAM, 40% to liquidity.
  await views.getByRole("link", { name: "Token" }).click();
  const now = page.getByRole("region", { name: "On X Layer now" });
  await expect(now.getByText("Simulated: from the trades made in this demo")).toBeVisible();
  await expect(now.getByText("0.02 OKB", { exact: true })).toBeVisible();
  await expect(now.getByText("0.04 OKB", { exact: true })).toBeVisible();

  // A sell, back in the Terminal.
  await views.getByRole("link", { name: "Terminal" }).click();
  await trade.getByRole("button", { name: "Sell" }).click();
  await trade.getByLabel("Amount to sell, in $BIRCH").fill("1000000");
  await trade.getByRole("button", { name: "Preview the order" }).click();
  await expect(trade.locator("dl").getByText("1,000,000 $BIRCH").first()).toBeVisible();
  await trade.getByRole("button", { name: "Confirm sell" }).click();
  await expect(trade.getByText(/Simulated fill: received .* OKB\./)).toBeVisible();
  await trade.getByRole("link", { name: "See it in My wallet" }).click();
  await expect(page).toHaveURL(/\/x\/wallet$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("My wallet");
  await expect(page.getByRole("region", { name: "Holdings" }).getByRole("link", { name: /Birch Lodge/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "Tokens launched in this demo" }).getByRole("link", { name: /Lodge Keeper/ })).toBeVisible();
});

test("X Layer intelligence: a score from depth and impact, the depth ladder, and what the tax has done", async ({ page }) => {
  const t = (await tokens(page)).find((x) => x.name === "Birch Lodge")!;
  await page.goto(`/x/${t.address}?view=intelligence`);
  const score = page.getByRole("region", { name: "Liquidity Health Score" });
  await expect(score.getByRole("img", { name: /Score \d+ of 100/ })).toBeVisible();
  await expect(score.getByText("Depth", { exact: true })).toBeVisible();
  await expect(score.getByText("Price impact", { exact: true })).toBeVisible();
  await expect(score.getByText("Stability over time is not scored on X Layer", { exact: false })).toBeVisible();
  await expect(score.getByText("It is not a statement about safety", { exact: false })).toBeVisible();
  const depth = page.getByRole("region", { name: "Market depth" });
  await expect(depth.getByRole("row")).toHaveCount(6);
  await expect(depth.getByText("5 OKB", { exact: true })).toBeVisible();
  const tax = page.getByRole("region", { name: "What the tax has done" });
  await expect(tax.getByText("Not known in the simulation")).toBeVisible();
  await expect(tax.getByText("no buyback engine of DAM's", { exact: false })).toBeVisible();
  await tax.getByRole("link", { name: "Work out the tax for a volume of your own" }).click();
  await expect(page).toHaveURL(/\/x\/simulator\?tax=5$/);
  await expect(page.getByLabel("The token's tax, in percent")).toHaveValue("5");
});

test("X Layer tax calculator: volume to tax, Flap's fee first, then the three parts", async ({ page }) => {
  await page.goto("/x/simulator");
  await page.getByLabel("Trading volume, in OKB").fill("1000");
  await page.getByLabel("The token's tax, in percent").fill("5");
  await page.getByLabel("Flap's own fee, in percent of the tax").fill("10");
  const result = page.getByRole("region", { name: "Result" });
  await expect(result.getByText("50 OKB", { exact: true })).toBeVisible();
  await expect(result.getByText("5 OKB", { exact: true })).toBeVisible();
  await expect(result.getByText("45 OKB", { exact: true })).toBeVisible();
  await expect(result.getByText("18 OKB", { exact: true })).toHaveCount(2);
  await expect(result.getByText("9 OKB", { exact: true })).toBeVisible();
  await expect(result.getByText("The three parts and Flap's fee add up to the tax exactly.")).toBeVisible();
  await page.getByLabel("The token's tax, in percent").fill("40");
  await expect(page.getByRole("region", { name: "Inputs" }).getByRole("alert")).toHaveText("The tax must be between 0% and 10%.");
});

test("X Layer rewards: off until funded, paid once, and nothing taken from the tax", async ({ page }) => {
  const t = (await tokens(page)).find((x) => x.name === "Birch Lodge")!;
  await page.goto(`/x/${t.address}?view=rewards`);
  const pot = page.getByRole("region", { name: "Reward pot" });
  await expect(pot.getByText("Off", { exact: true })).toBeVisible();
  await expect(pot.getByText("it takes nothing from the token's tax", { exact: false })).toBeVisible();
  await pot.getByRole("button", { name: "Turn on with a simulated pot of 1 OKB" }).click();
  await expect(pot.getByText("On", { exact: true })).toBeVisible();
  await expect(pot.getByText("1 OKB", { exact: true }).first()).toBeVisible();
  const period = page.getByRole("region", { name: "Reward period-1" });
  await expect(period.getByText("flap's curve", { exact: false })).toBeVisible();
  await period.getByRole("button", { name: "Claim", exact: true }).click();
  await expect(pot.getByRole("status")).toContainText("to the simulated wallet");
  await expect(pot.getByRole("status")).toContainText("No transaction exists.");
  await period.getByRole("button", { name: "Claim again (pays nothing)" }).click();
  await expect(pot.getByRole("status")).toContainText("Already paid");
});

test("X Layer explorer and verify: find the launch, check its terms, and see a changed copy fail", async ({ page }) => {
  const t = (await tokens(page)).find((x) => x.name === "Birch Lodge")!;
  await page.goto("/");
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Explorer" }).click();
  await expect(page).toHaveURL(/\/x\/explorer$/);
  await expect(page.getByRole("list", { name: "Launches" }).getByRole("link", { name: /Birch Lodge/ })).toBeVisible();
  await expect(page.getByText("Simulated: no transaction").first()).toBeVisible();
  await page.getByLabel("Search launches").fill(t.address);
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.getByRole("status").filter({ hasText: "A token address: 1 launch." })).toBeVisible();
  await page.getByLabel("Search launches").fill("0x00000000000000000000000000000000000000aa");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.getByRole("heading", { name: "No launch found" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Check this address in Connect" })).toBeVisible();
  await page.getByRole("button", { name: "Clear" }).click();
  await page.getByRole("list", { name: "Launches" }).getByRole("listitem").filter({ hasText: "Birch Lodge" }).getByRole("link", { name: "Verify" }).click();

  await expect(page).toHaveURL(/\/x\/verify\?q=0x/);
  const result = page.getByRole("region", { name: "Result" });
  await expect(result.getByText("Off-chain attestation")).toBeVisible();
  await expect(result.getByText("Test key", { exact: true })).toBeVisible();
  const checks = result.getByRole("listitem");
  await expect(checks.filter({ hasText: "DAM's signature on the launch terms is valid" }).getByText("Yes", { exact: true })).toBeVisible();
  await expect(checks.filter({ hasText: "The signed terms are the DAM split for this token" }).getByText("Yes", { exact: true })).toBeVisible();
  await expect(checks.filter({ hasText: "The signature is enforced on the chain" }).getByText("No", { exact: true })).toBeVisible();
  await expect(checks.filter({ hasText: "The token's contracts report the DAM split" }).getByText("A simulated token has no contracts to ask", { exact: false })).toBeVisible();
  const terms = page.getByRole("region", { name: "Signed terms" });
  await expect(terms.getByText("Burned", { exact: true })).toBeVisible();
  await expect(terms.getByText("Liquidity, for good", { exact: true })).toBeVisible();
  await result.getByRole("button", { name: "With a changed receiver" }).click();
  await expect(page).toHaveURL(/tamper=recipient/);
  await expect(checks.filter({ hasText: "DAM's signature on the launch terms is valid" }).getByText("No", { exact: true })).toBeVisible();
  await expect(result.getByText("one thing changed after signing (the receiver)", { exact: false })).toBeVisible();
  await page.goto("/x/verify?q=0x00000000000000000000000000000000000000aa");
  await expect(page.getByText("No DAM launch was found for this address or transaction.")).toBeVisible();
  await page.goto("/x/verify?q=hello");
  await expect(page.getByText("That is not a token address or a transaction.", { exact: false })).toBeVisible();
});

test("The Big DAM: a vault where half buys and burns the main token and half waits for liquidity, and what that rests on", async ({ page }) => {
  await page.goto("/x/how-it-works#big-dam");
  const bigDam = page.getByRole("region", { name: "The Big DAM" });
  await expect(bigDam.getByText("The Big DAM is a vault on X Layer that DAM.FUN's server runs.", { exact: false })).toBeVisible();
  await expect(bigDam.getByRole("heading", { name: "What it does" })).toBeVisible();
  await expect(bigDam.getByText("Half of the OKB that comes in buys DAM.FUN's main token, and what is bought is burned.", { exact: false })).toBeVisible();
  await expect(bigDam.getByText("The other half is set aside for the main token's liquidity.", { exact: false })).toBeVisible();
  // It does not claim the liquidity is being added: it says where that half is, and that the step is not built.
  await expect(bigDam.getByText("The liquidity half waits in the vault for now.", { exact: false })).toBeVisible();
  await expect(bigDam.getByText("the step that adds it has not been built yet", { exact: false })).toBeVisible();
  await expect(bigDam.getByText("The main token has not been launched yet, so the vault only gathers.", { exact: false })).toBeVisible();
  // It says plainly what this rests on.
  await expect(bigDam.getByText("No contract makes it do this: it rests on DAM.FUN's server", { exact: false })).toBeVisible();
  await expect(bigDam.getByText("Not launched yet", { exact: true })).toBeVisible();
});

test("X Layer connect: listed, eligible, read only and unsupported, each with its reason", async ({ page }) => {
  const t = (await tokens(page)).find((x) => x.name === "Birch Lodge")!;
  await page.goto(`/x/connect?q=${t.address}`);
  const result = page.getByRole("region", { name: "Result" });
  await expect(result.getByText("Listed", { exact: true })).toBeVisible();
  await expect(result.getByRole("link", { name: "Open the token" })).toBeVisible();
  await page.getByRole("button", { name: "A token with the DAM split that is not listed yet" }).click();
  await expect(result.getByText("Eligible", { exact: true })).toBeVisible();
  await expect(result.getByText("The demo cannot read X Layer, so a transaction cannot be listed here.")).toBeVisible();
  await page.getByRole("button", { name: "A Flap token with another split" }).click();
  await expect(result.getByText("Read only", { exact: true })).toBeVisible();
  await expect(result.getByText("it cannot become a DAM token", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "An address that is not a Flap tax token" }).click();
  await expect(result.getByText("Unsupported", { exact: true })).toBeVisible();
  await expect(result.getByText("does not take over anyone's fees", { exact: false })).toBeVisible();
  await page.getByLabel("Token address").fill("not-an-address");
  await page.getByRole("button", { name: "Check" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "That is not an X Layer address." })).toBeVisible();
});

for (const width of [390, 768, 1440]) {
  test(`X Layer V2: no sideways scrolling at ${width}px`, async ({ page }) => {
    test.setTimeout(120_000);
    const t = (await tokens(page)).find((x) => x.name === "Birch Lodge")!;
    await page.setViewportSize({ width, height: 900 });
    for (const path of [`/x/${t.address}`, `/x/${t.address}?view=terminal`, `/x/${t.address}?view=terminal&panel=holders`, `/x/${t.address}?view=intelligence`, `/x/${t.address}?view=rewards`, "/x/explorer", `/x/verify?q=${t.address}`, `/x/connect?q=${t.address}`, "/x/simulator", "/x/wallet"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${path} at ${width}px`).toBeLessThanOrEqual(0);
    }
  });
}
