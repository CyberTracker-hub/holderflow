import { expect, test, type Page } from "@playwright/test";

/**
 * Browser tests of DAM.FUN against the local demo (`pnpm demo`): the simulation API and the
 * site, with no wallet. They cover the whole visitor journey: launch, the dam, its books, every
 * receipt, The Big DAM, The Race, the old addresses, and the states when something is missing.
 *
 * X Layer is the front of the site; the Solana dams are a section of it under /solana. The tests
 * of the Solana pages are the ones from before that move, opened at their new place in the menu.
 *
 * They replace the browser tests of the pages that existed before the rebuild (the enrolled-
 * recipient home page, leaderboard, network graph and wallet lookup), which no longer exist on
 * the site. The API and engine tests of those features are untouched.
 */
const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

interface Dam {
  mint: string;
  symbol: string;
  name: string;
  sections: number;
}
async function dams(page: Page): Promise<Dam[]> {
  const response = await page.request.get(`${API}/v1/dam/river`);
  return ((await response.json()) as { items: Dam[] }).items;
}
const find = async (page: Page, name: string) => (await dams(page)).find((d) => d.name === name)!;

test.beforeAll(async ({ request }) => {
  // Every run starts from the fixed test data.
  expect((await request.post(`${API}/v1/dam/demo/reset`)).ok()).toBe(true);
});

test("home: X Layer is the front, with one action, the split and the list", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 }).first()).toHaveText(/Every trade\s*builds the dam\./);
  await expect(page.getByRole("link", { name: "Launch a token" }).first()).toHaveAttribute("href", "/x/launch");
  await expect(page.getByRole("note").filter({ hasText: "Simulation." })).toBeVisible();
  const split = page.getByRole("region", { name: "Where the tax goes" });
  await expect(split.getByText("Flap, whose contracts create the token and carry this out, takes its own fee from the tax first.", { exact: false })).toBeVisible();
  await expect(split.getByText("40 OKB").first()).toBeVisible();
  await expect(split.getByText("20 OKB")).toBeVisible();
  // What can change is said where the split is shown, not only in the small print.
  await expect(split.getByText("Flap's administrators can change the address that receives The Big DAM's share", { exact: false })).toBeVisible();
  for (const question of ["Who receives the tax?", "What can change later?", "Where can I verify it?"]) await expect(page.getByRole("heading", { name: question })).toBeVisible();
  await expect(page.getByRole("region", { name: "Tokens" }).getByRole("heading", { name: "Launched here", exact: true })).toBeVisible();
  // The menu is about X Layer. A Solana wallet button has no business here.
  const nav = page.getByRole("navigation", { name: "Main" });
  for (const name of ["Tokens", "How it works", "Solana"]) await expect(nav.getByRole("link", { name, exact: true })).toBeVisible();
  await expect(nav.getByRole("button", { name: /Connect/ })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Solana dams" })).toHaveCount(0);
});

test("the Solana overview: the headline, one action, the working drawing and the list", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Solana", exact: true }).click();
  await expect(page).toHaveURL(/\/solana$/);
  await expect(page.getByRole("heading", { level: 1 }).first()).toHaveText(/Pump launches it\.\s*DAM builds it\./);
  await expect(page.getByText("Every token gets a dam. A share of its creator fees funds buybacks, adds liquidity and fills a reserve. Each verified permanent LP lock adds a new section to the dam.").first()).toBeVisible();
  await expect(page.locator("main").getByRole("link", { name: "Launch a token" }).first()).toHaveAttribute("href", "/launch");
  await expect(page.getByRole("link", { name: "Explore dams" }).first()).toHaveAttribute("href", "/river");
  await expect(page.getByRole("note").filter({ hasText: "Simulation." })).toBeVisible();
  for (const question of ["Who receives the fees?", "What has the dam built?", "Where can I verify it?"]) await expect(page.getByRole("heading", { name: question })).toBeVisible();
  // The drawing is a real dam from the list: its logs are links to receipts.
  const log = page.getByRole("link", { name: /Section 1 of \$TMBR\. Open the receipt\./ }).first();
  await expect(log).toHaveAttribute("href", /\/dam\/Sim.+\/receipt\/lplock-lp-1/);
  const row = page.getByRole("navigation", { name: "Solana dams" });
  for (const name of ["River", "My Dams", "The Race", "How a dam is built"]) await expect(row.getByRole("link", { name })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: /Connect/ })).toBeVisible();
});

test("search finds dams by name, ticker and mint, and keeps same-ticker tokens apart", async ({ page }) => {
  await page.goto("/river?view=list");
  const search = page.getByLabel("Search dams by name, ticker or mint address");
  await search.fill("LOG");
  await expect(page.getByRole("link", { name: /Logjam/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Log \$LOG/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "Dams" }).getByRole("listitem")).toHaveCount(2);
  const tide = await find(page, "Low Tide");
  await search.fill(tide.mint);
  await expect(page.getByRole("link", { name: /Low Tide/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "Dams" }).getByRole("listitem")).toHaveCount(1);
  await search.fill("nothing-like-this");
  await expect(page.getByText('No dam matches "nothing-like-this"')).toBeVisible();
});

test("river: map and list show the same dams, and the choice is in the address", async ({ page }) => {
  await page.goto("/river");
  await expect(page.getByRole("group", { name: /Map of the River with 9 dams/ }).first()).toBeVisible();
  await page.getByRole("button", { name: "List" }).click();
  await expect(page).toHaveURL(/view=list/);
  await expect(page.getByRole("group", { name: /Map of the River/ })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Old Frost/ })).toBeVisible();
});

test("the kinds of split are shown as they are", async ({ page }) => {
  await page.goto("/river?view=list");
  const row = (name: string) => page.getByRole("listitem").filter({ has: page.getByRole("link", { name: new RegExp(name) }) });
  await expect(row("Old Frost").getByText("Legacy split 70/30").first()).toBeVisible();
  await expect(row("Timber").getByText("80/20 locked").first()).toBeVisible();
  await expect(row("Hollow Reed").getByText("Unverified").first()).toBeVisible();
  await expect(row("Driftwood").getByText("Setup incomplete").first()).toBeVisible();
  const frost = await find(page, "Old Frost");
  await page.goto(`/dam/${frost.mint}`);
  await expect(page.getByText("70% to this dam, 30% to The Big DAM")).toBeVisible();
  await expect(page.getByText("It is kept as it is; no funds were moved or re-divided.", { exact: false })).toBeVisible();
  await expect(page.getByText(/Igloo blocks from before DAM \(3\)/)).toBeVisible();
});

test("from the River to a dam to a receipt, and the 20% on to The Big DAM", async ({ page }) => {
  await page.goto("/river?view=list");
  await page.getByRole("link", { name: /Low Tide/ }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Low Tide");
  await expect(page.getByText("Low liquidity").first()).toBeVisible();
  await expect(page.getByText("The books balance: every unit received is on one of the lines above.")).toBeVisible();

  // Buybacks: five fills and two waits, each a receipt.
  await page.getByRole("tab", { name: "Buybacks" }).click();
  await expect(page).toHaveURL(/tab=buybacks/);
  const panel = page.getByRole("tabpanel");
  await expect(panel.getByRole("link", { name: /^Buyback 2/ })).toHaveCount(5);
  await expect(panel.getByRole("link", { name: /^Buyback waited/ })).toHaveCount(2);

  // Liquidity: the section opens the receipt that proves it.
  await page.getByRole("tab", { name: "Liquidity" }).click();
  await panel.getByRole("link", { name: /locked for good/ }).first().click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Section built: LP locked for good");
  await expect(page.getByText("None. This event comes from the fixed test data, so there is nothing to look up on a chain.")).toBeVisible();
  await expect(page.locator('a[href*="solscan"]')).toHaveCount(0);
  const trail = page.getByRole("region", { name: "How this was funded and what followed" });
  await expect(trail.getByRole("listitem")).toHaveCount(5);

  // Back along the trail to the fees, and on to The Big DAM.
  await trail.getByRole("link", { name: "Creator fees received" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Creator fees received");
  await expect(page.getByText("100 SOL").first()).toBeVisible();
  await expect(page.getByText("20 SOL").first()).toBeVisible();
  await page.getByRole("link", { name: "Follow it to The Big DAM" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Share received by The Big DAM");
  await page.goto("/big-dam");
  await expect(page.getByRole("region", { name: "Received from each token" }).getByRole("link", { name: /Low Tide/ })).toContainText("20 SOL");

  // The back button returns through what was opened.
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Share received by The Big DAM");
});

test("tabs can be linked to directly and the back button returns to the previous tab", async ({ page }) => {
  const timber = await find(page, "Timber");
  await page.goto(`/dam/${timber.mint}?tab=receipts`);
  await expect(page.getByRole("tab", { name: "Receipts" })).toHaveAttribute("aria-selected", "true");
  await page.getByLabel("Search this dam's receipts").fill("locked for good");
  await expect(page.getByRole("tabpanel").getByRole("link")).toHaveCount(7);
  await page.getByRole("tab", { name: "Overview" }).click();
  await expect(page.getByRole("heading", { name: "Where the money is" })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("tab", { name: "Receipts" })).toHaveAttribute("aria-selected", "true");
});

test("launch in the simulation, interrupt it, resume the same token, then build", async ({ page }) => {
  const before = (await dams(page)).length;
  await page.goto("/launch");
  const simulate = page.getByRole("button", { name: "Simulate launch" });
  await expect(simulate).toBeDisabled();
  await expect(page.getByText("Enter a name and a ticker to simulate the launch.")).toBeVisible();
  await page.getByLabel("Name").fill("Beaver Lodge");
  await page.getByLabel("Ticker").fill("lodge");
  await expect(page.getByText("80% of creator fees to the token's own dam, 20% to The Big DAM")).toBeVisible();
  await simulate.click();
  await expect(page.getByRole("button", { name: "Write the 80/20 split" })).toBeVisible();
  expect((await dams(page)).length).toBe(before + 1);

  // Interrupted: leave and come back. The same token, the same step, and no second token.
  await page.reload();
  await expect(page.getByRole("button", { name: "Write the 80/20 split" })).toBeVisible();
  await expect(page.getByText("Beaver Lodge")).toBeVisible();
  expect((await dams(page)).length).toBe(before + 1);
  const lodge = await find(page, "Beaver Lodge");

  // Its dam says what is missing and offers to resume.
  await page.goto(`/dam/${lodge.mint}`);
  await expect(page.getByText("Token created").first()).toBeVisible();
  await page.getByRole("link", { name: "Resume setup" }).click();
  await page.getByRole("button", { name: "Write the 80/20 split" }).click();
  const final = page.getByRole("button", { name: "Make it final" });
  await expect(final).toBeDisabled();
  await page.getByLabel("I understand that the split is permanent once it is final.").check();
  await final.click();
  await expect(page.getByText("80/20 locked. The dam is active.")).toBeVisible();
  expect((await dams(page)).length).toBe(before + 1);

  // Open the dam, follow it, build, reload: everything is still there.
  await page.getByRole("button", { name: "Open the dam" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Beaver Lodge");
  await expect(page.getByText("80/20 locked").first()).toBeVisible();
  await page.getByRole("button", { name: "Follow" }).click();
  await expect(page.getByRole("button", { name: "Following" })).toBeVisible();
  await page.getByRole("button", { name: "Simulate 100 SOL of creator fees" }).click();
  await expect(page).toHaveURL(/built=lplock-lp-1/, { timeout: 15_000 });
  await expect(page.getByRole("link", { name: /Section 1, locked .* Open the receipt\./ }).first()).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Following" })).toBeVisible();
  await expect(page.getByText("The books balance: every unit received is on one of the lines above.")).toBeVisible();
  await page.goto("/my-dams");
  await expect(page.getByRole("link", { name: /Beaver Lodge/ })).toBeVisible();
  await page.getByRole("button", { name: "Remove $LODGE from My Dams" }).click();
  await expect(page.getByText("You are not following any dam yet")).toBeVisible();
});

test("waiting for pool is shown with the amount that waits", async ({ page }) => {
  const sapling = await find(page, "Sapling");
  await page.goto(`/dam/${sapling.mint}?tab=liquidity`);
  await expect(page.getByRole("heading", { name: "Waiting for pool" })).toBeVisible();
  await expect(page.getByText(/SOL is waiting/)).toBeVisible();
  await expect(page.getByText("No LP has been verified as locked for good yet, so the dam has no sections.")).toBeVisible();
});

test("replay build: the same events every time, five buys and two waits at low liquidity", async ({ page }) => {
  await page.goto("/how-it-works");
  const replay = page.getByRole("region", { name: "Replay build" });
  await expect(replay.getByText("17 events ready")).toBeVisible();
  const fingerprint = await replay.getByText(/Fingerprint of this replay's events/).textContent();
  await replay.getByRole("button", { name: "Replay build" }).click();
  await replay.getByRole("button", { name: "Skip to the end" }).click();
  await expect(replay.getByText("Event 17 of 17")).toBeVisible();
  await expect(replay.getByRole("button", { name: /^\d+\s*Buyback\s*2/ })).toHaveCount(5);
  await expect(replay.getByRole("button", { name: /Buyback waited/ })).toHaveCount(2);
  await expect(replay.getByText("52 SOL")).toBeVisible();
  await replay.getByRole("button", { name: "Replay build" }).click();
  await replay.getByRole("button", { name: "Skip to the end" }).click();
  expect(await replay.getByText(/Fingerprint of this replay's events/).textContent()).toBe(fingerprint);
  // A finished event opens its receipt.
  await replay.getByRole("button", { name: /Section built: LP locked for good/ }).click();
  await expect(replay.getByRole("article", { name: /Build receipt: Section built/ })).toBeVisible();

  await replay.getByRole("button", { name: "Normal liquidity" }).click();
  await expect(replay.getByText("40 SOL").first()).toBeVisible();
  await expect(replay.getByText("32 SOL").first()).toBeVisible();
  await replay.getByRole("button", { name: "Waiting for pool" }).click();
  await expect(replay.getByText("There is no pool to deposit into, so the liquidity budget waits.", { exact: false })).toBeVisible();
});

test("the flow diagram answers with exact figures for both liquidity levels", async ({ page }) => {
  await page.goto("/how-it-works");
  await expect(page.getByText("40 SOL + 32 SOL + 8 SOL = 80 SOL, and 80 SOL + 20 SOL = 100 SOL.")).toBeVisible();
  await page.getByRole("group", { name: "Liquidity level" }).getByRole("button", { name: "Low liquidity" }).click();
  await expect(page.getByText("20 SOL + 52 SOL + 8 SOL = 80 SOL, and 80 SOL + 20 SOL = 100 SOL.")).toBeVisible();
  await page.getByRole("button", { name: /Liquidity, 65%: 52 SOL/ }).press("Enter");
  await expect(page.getByText("26 SOL is kept and 26 SOL is exchanged", { exact: false })).toBeVisible();
  for (const title of ["Small budget, deep pool", "Shallow pool that is restored between measurements", "Thin pool", "Between the two limits"]) await expect(page.getByRole("heading", { name: title })).toBeVisible();
});

test("the race ranks this week's permanent locks and says how", async ({ page }) => {
  await page.goto("/race");
  await expect(page.getByText(/Week \d{4}-\d\d-\d\d 00:00 UTC to \d{4}-\d\d-\d\d 00:00 UTC/)).toBeVisible();
  await expect(page.getByRole("region", { name: "Ranking in SOL" }).getByRole("listitem").first()).toBeVisible();
  await expect(page.getByText("One deposit split over many transactions scores the same as one.", { exact: false })).toBeVisible();
});

test("the build calendar marks the days something was built", async ({ page }) => {
  const timber = await find(page, "Timber");
  await page.goto(`/dam/${timber.mint}`);
  const calendar = page.getByRole("region", { name: "Build calendar" });
  await calendar.getByRole("button", { name: /: \d+ build events?$/ }).first().click();
  await expect(calendar.getByRole("status")).toContainText(/buyback|LP lock|liquidity deposit/);
});

test("addresses from before the rebuild lead to the same thing", async ({ page }) => {
  const frost = await find(page, "Old Frost");
  await page.goto(`/coin/${frost.mint}`);
  await expect(page).toHaveURL(new RegExp(`/dam/${frost.mint}$`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Old Frost");
  await page.goto(`/coin/${frost.mint}/block/2`);
  await expect(page).toHaveURL(new RegExp(`/dam/${frost.mint}/receipt/legacy-2$`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Igloo block 2 (before DAM)");
  for (const [from, to] of [["/explore?search=LOG", "/river\\?search=LOG"], ["/my-village", "/my-dams"], ["/central", "/big-dam"], ["/blueprint", "/how-it-works"]] as const) {
    await page.goto(from);
    await expect(page).toHaveURL(new RegExp(`${to}$`));
  }
});

test("a followed list from before the rebuild is kept", async ({ page }) => {
  const timber = await find(page, "Timber");
  await page.addInitScript((mint) => window.localStorage.setItem("igloo.my-village.v1", JSON.stringify({ mints: [mint], notify: false, muted: [] })), timber.mint);
  await page.goto("/my-dams");
  await expect(page.getByRole("link", { name: /Timber/ })).toBeVisible();
  await expect(page.getByText("The dams you follow: 1 of 30.", { exact: false })).toBeVisible();
});

test("keyboard: skip link, a log opens its receipt with Enter, tabs move with arrows", async ({ page }) => {
  const timber = await find(page, "Timber");
  await page.goto(`/dam/${timber.mint}`);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  const log = page.getByRole("link", { name: /Section 3, locked/ }).locator("visible=true").first();
  await log.focus();
  await expect(log).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/receipt\/lplock-lp-3$/);
  await page.goto(`/dam/${timber.mint}`);
  await page.getByRole("tab", { name: "Overview" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "Buybacks" })).toBeFocused();
});

test("missing things say what is missing", async ({ page }) => {
  await page.goto("/dam/11111111111111111111111111111111");
  await expect(page.getByRole("heading", { name: "No dam at this address" })).toBeVisible();
  const timber = await find(page, "Timber");
  await page.goto(`/dam/${timber.mint}/receipt/no-such-receipt`);
  await expect(page.getByRole("heading", { name: "No such receipt" })).toBeVisible();
  await page.goto("/nowhere-at-all");
  await expect(page.getByRole("heading", { name: "This page is not on the map" })).toBeVisible();
});

test("when the API does not answer, pages say so instead of showing nothing", async ({ page }) => {
  await page.route(`${API}/**`, (route) => route.abort());
  await page.goto("/river?view=list");
  await expect(page.getByText("The river could not be read")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("The API is not answering.", { exact: false })).toBeVisible({ timeout: 20_000 });
  await page.goto("/race");
  await expect(page.getByText("The ranking could not be read", { exact: false })).toBeVisible({ timeout: 20_000 });
});

test("without a wallet: connecting explains what is needed and nothing else is blocked", async ({ page }) => {
  await page.goto("/solana");
  await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: /Connect/ }).click();
  await expect(page.getByText("No Solana wallet found")).toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();
  await expect(page.locator("main").getByRole("link", { name: "Launch a token" }).first()).toBeVisible();
});

test("X Layer: a launch is simulated, and the token is listed with its address and its figures", async ({ page }) => {
  const before = ((await (await page.request.get(`${API}/v1/x/tokens`)).json()) as { items: unknown[] }).items.length;
  await page.goto("/");
  // Before any launch the dam has no logs, and says what the first one will be.
  if (before === 0) await expect(page.getByRole("heading", { name: "No token has been launched here yet" })).toBeVisible();
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Launch a token" }).click();
  await expect(page).toHaveURL(/\/x\/launch$/);

  const simulate = page.getByRole("button", { name: "Simulate launch" });
  await expect(simulate).toBeDisabled();
  await expect(page.getByText("Enter a name.")).toBeVisible();
  await page.getByLabel("Name").fill("River Otter");
  await page.getByLabel("Ticker").fill("otter");
  await page.getByLabel("Your first buy, in OKB (optional)").fill("abc");
  await expect(page.getByText("The first buy must be an amount in OKB, or empty.")).toBeVisible();
  await page.getByLabel("Your first buy, in OKB (optional)").fill("");
  await page.getByRole("button", { name: "10%" }).click();
  await expect(page.getByText("Of every 10%, Flap takes its own fee first. Of the rest: 40% is burned, 40% becomes permanent liquidity, 20% goes to The Big DAM.", { exact: false })).toBeVisible();
  await simulate.click();

  // The token's address is the one Flap would give it: it ends in 7777.
  await expect(page).toHaveURL(/\/x\/0x[0-9a-fA-F]{36}7777$/, { timeout: 60_000 });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("River Otter");
  const facts = page.getByRole("region", { name: "Who receives the tax" });
  await expect(facts.getByText("10%").first()).toBeVisible();
  await expect(facts.getByText("40% burned, 40% to liquidity for good, 20% to The Big DAM")).toBeVisible();
  // Its figures: a simulated token has never been traded, and what the simulation cannot know is not made up.
  const now = page.getByRole("region", { name: "On X Layer now" });
  await expect(now.getByText("Simulated: a token that has never been traded")).toBeVisible();
  await expect(now.getByText("On Flap's bonding curve")).toBeVisible();
  await expect(now.getByText("10% on buys and sells")).toBeVisible();
  await expect(now.getByText("Not known in the simulation")).toBeVisible();
  await expect(now.getByText("The Big DAM", { exact: true })).toBeVisible();
  await expect(now.getByText("0 OKB").first()).toBeVisible();
  await expect(now.getByText("1.00B")).toBeVisible();
  // Simulated: nothing to look up, and no link pretends otherwise.
  await expect(page.getByText("Nowhere: this token comes from the local test data", { exact: false })).toBeVisible();
  await expect(page.locator('a[href*="okx.com"], a[href*="flap.sh"]')).toHaveCount(0);

  // The address X Layer had before it became the front still leads there.
  await page.goto("/x");
  await expect(page).toHaveURL(/\/$/);
  // The dam on the front page is the register: one log for each token, and the log opens it.
  await expect(page.getByRole("link", { name: /River Otter \$OTTER\. Open the token\./ }).first()).toHaveAttribute("href", /\/x\/0x[0-9a-fA-F]{36}7777$/);
  await expect(page.getByText(`${before + 1} ${before === 0 ? "token" : "tokens"} launched here`).first()).toBeVisible();
  await page.getByLabel("Search tokens by name, ticker or address").fill("OTTER");
  await expect(page.getByRole("region", { name: "Tokens" }).getByRole("link", { name: /River Otter/ }).first()).toBeVisible();
  await page.getByLabel("Search tokens by name, ticker or address").fill("nothing-here");
  await expect(page.getByText('No token matches "nothing-here"')).toBeVisible();
  await page.goto("/x/0x0000000000000000000000000000000000000001");
  await expect(page.getByRole("heading", { name: "No DAM launch at this address" })).toBeVisible();
});

test("X Layer: how it works says what can change, and shows The Big DAM", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "How it works", exact: true }).click();
  await expect(page).toHaveURL(/\/x\/how-it-works$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("How it works");
  for (const step of ["You fill in the token", "The launch is tried first", "You sign one transaction", "The token is listed here"]) await expect(page.getByRole("heading", { name: step })).toBeVisible();
  await expect(page.getByRole("heading", { name: "What cannot change" })).toBeVisible();
  await expect(page.getByText("Flap's administrators can change the address that receives The Big DAM's share of a token's tax", { exact: false })).toBeVisible();
  const bigDam = page.getByRole("region", { name: "The Big DAM" });
  await expect(bigDam.getByText("The Big DAM is a vault on X Layer that DAM.FUN's server runs.", { exact: false })).toBeVisible();
  await expect(bigDam.getByText("0x00000000000000000000000000000000000da111")).toBeVisible();
  await expect(bigDam.getByText("0 OKB")).toBeVisible();
  await expect(page.getByText("does not guarantee any price for a token", { exact: false })).toBeVisible();
  // Simulated: the address is shown, not linked to an explorer where it would mean nothing.
  await expect(bigDam.locator("a")).toHaveCount(0);
});

for (const width of [390, 768, 1440]) {
  test(`no sideways scrolling and a working menu at ${width}px`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 900 });
    const timber = await find(page, "Timber");
    for (const path of ["/", "/river", "/river?view=list", `/dam/${timber.mint}`, `/dam/${timber.mint}?tab=receipts`, `/dam/${timber.mint}/receipt/lplock-lp-1`, "/big-dam", "/race", "/how-it-works", "/launch", "/my-dams", "/brand", "/docs/fees", "/solana", "/x", "/x/launch", "/x/how-it-works"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${path} at ${width}px`).toBeLessThanOrEqual(0);
    }
    if (width < 1024) {
      // On a phone the whole site is in one menu, from the front page too.
      await page.goto("/");
      await page.getByRole("button", { name: "Open menu" }).click();
      await page.locator("#mobile-menu").getByRole("link", { name: "The Race" }).click();
    } else {
      await page.goto("/solana");
      await page.getByRole("navigation", { name: "Solana dams" }).getByRole("link", { name: "The Race" }).click();
    }
    await expect(page).toHaveURL(/\/race$/);
  });
}
