import type { ReactNode } from "react";
import Link from "next/link";
import { API_URL } from "./api";

/** DAM.FUN's documentation. Plain statements of what the software does; where something is not active or not verified, it says so. */
export interface DocPage {
  slug: string;
  title: string;
  summary: string;
  body: ReactNode;
}

const FLOW = `  Traders ──trade──▶ Pump ──creator fee──▶ the token's fee-sharing account (Pump's)
                                              │  paid out by Pump to the locked receivers
                 ┌────────────────────────────┴──────────────┐
                 ▼ 80%                                        ▼ 20%
         THE TOKEN'S OWN DAM                            THE BIG DAM
                 │                                   (the main token's dam)
                 │  divided by the liquidity level measured in the token's own market
                 ├─ buybacks    50% normal · 25% low    buy the token; burn or lock by seal/fracture
                 ├─ liquidity   40% normal · 65% low    deposit in the token's pool, then lock the LP
                 └─ Reservoir   10%                      the reserve`;

export const DOCS: DocPage[] = [
  {
    slug: "dam",
    title: "How a dam is built",
    summary: "The short version of everything else.",
    body: (
      <>
        <p>Every token launched through DAM.FUN has its own dam. A share of the token's creator fees funds buybacks, adds liquidity and fills a reserve. Each verified permanent LP lock adds a new section to the dam.</p>
        <pre>{FLOW}</pre>
        <h2>What the drawing shows</h2>
        <ul>
          <li><strong>A log</strong> is one permanent section: LP tokens the dam received from its own deposit and then locked for good, with proof. Press it for the receipt.</li>
          <li><strong>The water level</strong> is the Reservoir. It rises when a cycle adds to the reserve.</li>
          <li><strong>Ice blocks</strong> under the timber are purchases an Igloo vault made before DAM. They are history and are never counted as sections.</li>
        </ul>
        <p>A price moving never adds a log. Neither does liquidity from the token's migration, or LP that belongs to anyone else.</p>
        <h2>What is active where</h2>
        <p>Buybacks and burns run on tokens registered before DAM exactly as they did. The second level (liquidity, LP locks and the Reservoir) is built and tested against a deterministic local adapter; it does not sign anything on a live network in this release. Each dam's page says which applies to it.</p>
        <p>
          <Link href="/how-it-works">Follow 100 SOL through a dam</Link> for the interactive version.
        </p>
      </>
    ),
  },
  {
    slug: "fees",
    title: "Where the fees go",
    summary: "Two levels, in basis points, with nothing left over.",
    body: (
      <>
        <h2>Level 1: fixed for new DAM launches</h2>
        <p>Of the creator fees a new DAM launch covers, 8,000 basis points (80%) go to the token's own dam and 2,000 (20%) to The Big DAM. This is a share of creator fees. It is not a share of trading volume and not of the whole trading fee.</p>
        <p>The split is written into Pump's own fee-sharing account for the token and made final there. Pump then pays each receiver directly. Because the money arrives already divided, no job on this platform divides it again.</p>
        <h2>Tokens from before DAM</h2>
        <p>A token whose split was made final earlier keeps it. A 70/30 token stays 70/30, is labelled <strong>Legacy split</strong> and is shown with its real figures. No funds are moved or re-divided. When a token's configuration cannot be read, it says <strong>Unverified</strong>, never a guess.</p>
        <h2>Level 2: the dam's own share</h2>
        <p>Only the token's own share is divided further. The test-environment starting values are:</p>
        <pre>{`                    normal liquidity   low liquidity
buybacks                   50%              25%
liquidity                  40%              65%
Reservoir                  10%              10%`}</pre>
        <p>For 100 SOL of covered creator fees that is 20 + 40 + 32 + 8 at normal liquidity and 20 + 20 + 52 + 8 at low liquidity. These are budgets before execution costs. Network fees, rent and anything unused stay in the books of the budget they belong to.</p>
        <h2>Rounding</h2>
        <p>Amounts are whole numbers of the smallest unit. Each part is rounded down; the units left over go to one named part (the token's own dam at level 1, the Reservoir at level 2). The parts always add up to what came in.</p>
      </>
    ),
  },
  {
    slug: "buybacks",
    title: "Buybacks",
    summary: "Buy at once, split, or wait.",
    body: (
      <>
        <p>Before a buyback, the dam gets fresh quotes for the whole budget and for smaller sizes. It compares what each would receive per unit spent after the trading fee and price impact (both already inside a quote) and the costs a quote does not contain: network fee, priority fee and account rent, once per order.</p>
        <ul>
          <li><strong>One order</strong> when the whole budget is inside every limit. Splitting would only add network fees.</li>
          <li><strong>Several equal orders</strong> when one order would move the price beyond the limit and smaller ones would not. Each is quoted again right before it is sent, and waits until the pool is back near the cycle's reference price.</li>
          <li><strong>Wait</strong> when the quote is stale, the simulation fails, the price impact of the smallest allowed order is too high, a spending cap is reached, or fixed costs would take too large a share of a small order.</li>
        </ul>
        <p>The dam's page shows the next evaluation and, when a buyback is waiting, why.</p>
        <h2>What happens to the tokens</h2>
        <p>The existing seal-or-fracture rule is unchanged. A purchase at or above the price of the previous one seals: everything the dam holds is burned. A purchase below it fractures: half of the new tokens are burned and the rest stay locked in the dam until the next seal. <strong>Bought</strong>, <strong>Locked</strong> and <strong>Burned</strong> are shown separately, each with its own receipts. Tokens bought for liquidity are never counted as a buyback or a burn.</p>
        <p>None of this promises a saving, a price floor or a return.</p>
      </>
    ),
  },
  {
    slug: "liquidity",
    title: "Liquidity and locks",
    summary: "When liquidity becomes a section, and when it does not.",
    body: (
      <>
        <ol>
          <li>Until the token has its own pool, the liquidity budget is <strong>Waiting for pool</strong>. The page shows how much is waiting.</li>
          <li>A pool is accepted by its accounts: owning program, both mints, both token accounts' owner, decimals and token program. Never by ticker.</li>
          <li>Part of the budget is exchanged for the token and both sides are deposited in the pool's current ratio, with limits on both amounts and on the LP tokens expected. The receipt shows both real amounts and what was left over.</li>
          <li>A confirmed deposit is <strong>Liquidity added</strong>. It is not yet a section.</li>
          <li>A section needs separate proof that the LP tokens are locked for good: they were burned, or they sit in a lock with no withdraw authority, no recovery authority and no end date. A lock with an end date is shown with the date and builds nothing. A lock that cannot be verified is <strong>Lock unverified</strong>.</li>
        </ol>
        <p>If the exchange lands and the deposit fails, the tokens already received are used for the next attempt. If the deposit lands and the lock fails, the status is <strong>Lock pending</strong> and only the lock is tried again.</p>
        <h2>What a lock does not do</h2>
        <p>A lock applies to the LP tokens named on its receipt. It does not guarantee any value in the pool, any price for the token or any return.</p>
      </>
    ),
  },
  {
    slug: "launching",
    title: "Launching and registering",
    summary: "Three states, and how to resume.",
    body: (
      <>
        <p>Launching creates the token on Pump from your own wallet. You sign the creation yourself; the mint key is made in your browser and never leaves it. Before you sign, the page shows the receivers, the split, the costs and what cannot be undone.</p>
        <ul>
          <li><strong>Token created.</strong> The mint exists. Its creator fees still go to the creator.</li>
          <li><strong>Fee setup incomplete.</strong> The token is registered and has a dam account, but the split is not final.</li>
          <li><strong>Active dam.</strong> The split is final and fees flow.</li>
        </ul>
        <p>If you stop in between, open <Link href="/register">Register an existing token</Link> with the same mint. It picks up at the right step. No second token is created.</p>
        <p>Making the split final is permanent. What reaches a dam stays with the token; it is not paid back to the creator.</p>
      </>
    ),
  },
  {
    slug: "security",
    title: "Security model",
    summary: "Who holds the keys, and what is enforced by whom.",
    body: (
      <>
        <h2>Custody</h2>
        <p>Each dam account is an ordinary Solana account. Its key is generated and kept, encrypted, by a signing service that runs on a separate server from the website and API. The website, the API, the worker and the operator console never hold a key. Your own wallet signs only what it shows you.</p>
        <h2>What the signing service signs today</h2>
        <p>It decodes every transaction, checks it against an instruction allowlist, simulates it and checks the effect before signing: collecting the token's creator fees, buying the token within its limits, and burning exactly the declared amount. Liquidity deposits and LP locks are not on that allowlist in this release, so the level-2 engine cannot run on a live network until they are added and reviewed.</p>
        <h2>What "locked" means</h2>
        <p>Tokens described as locked in a dam are held by its account under the rules above. That is enforced by this software and whoever operates it, not by an on-chain program. A burn is different: it is final and visible on chain. LP counted as a permanent section is only LP whose lock can be verified on chain.</p>
        <h2>Limits you should know</h2>
        <ul>
          <li>This software has not had an independent security review.</li>
          <li>The operator of the servers could, in principle, replace the software. An emergency stop exists and only stops signing; it cannot move funds.</li>
          <li>RPC providers are trusted for chain state.</li>
          <li>Pump controls its own programs and can change how creator fees and fee sharing work.</li>
        </ul>
      </>
    ),
  },
  {
    slug: "costs",
    title: "Costs",
    summary: "What comes out of a dam besides what it buys.",
    body: (
      <>
        <ul>
          <li><strong>Protocol fee from the dam:</strong> none.</li>
          <li><strong>The Big DAM's share:</strong> set in the fee split, before fees reach the token's dam.</li>
          <li><strong>Network fees and rent:</strong> every collection, purchase, burn, deposit and lock is a transaction paid by the dam. Each is booked to the budget that caused it, including the fee of a transaction that failed.</li>
          <li><strong>Trading costs:</strong> the venue's own fees and the price impact of each order, within the limits.</li>
        </ul>
        <p>Every one of these is a line in the dam's books and a receipt.</p>
      </>
    ),
  },
  {
    slug: "risks",
    title: "Risk disclosures",
    summary: "Read before launching, registering or buying a token.",
    body: (
      <>
        <ul>
          <li>Buybacks, burns, added liquidity and locked LP do not guarantee a price, a floor, a pool value or any return. Nothing on this site is a promise of profit or financial advice.</li>
          <li>Tokens on Pump are highly speculative. Most lose most of their value.</li>
          <li>Making a fee split final is permanent. The creator gives up those fees for good.</li>
          <li>Dam accounts are custodial: their keys are held by this platform's signing service and restricted by software, not by an on-chain program.</li>
          <li>This software has not had an independent security review. A defect could lose funds.</li>
          <li>Pump controls its own programs and can change how creator fees work.</li>
          <li>Blockchain transactions cannot be reversed. Undoing a database change does not undo a transaction.</li>
          <li>The rules for tokens and for platforms like this differ by country. Check what applies to you.</li>
          <li>DAM.FUN is an independent brand and is not affiliated with or endorsed by Pump.</li>
        </ul>
      </>
    ),
  },
  {
    slug: "privacy",
    title: "Privacy",
    summary: "What is stored.",
    body: (
      <>
        <p>DAM.FUN does not link wallets to people. It stores public blockchain data about registered tokens and their dams: transactions, amounts and addresses that are already public on Solana.</p>
        <ul>
          <li>A creator who signs in is identified by wallet address only. A session cookie keeps them signed in.</li>
          <li>Operator and creator actions such as pausing are written to an audit log with the wallet that performed them.</li>
          <li>My Dams, the dams a visitor follows, is kept in that visitor's own browser. It is not sent to DAM.FUN and is not tied to a wallet.</li>
        </ul>
      </>
    ),
  },
  {
    slug: "api",
    title: "API",
    summary: "Read the same data the site shows.",
    body: (
      <>
        <p>All amounts are decimal strings of integers in base units. Every dam, event and receipt says whether it is simulated; a simulated receipt never carries a transaction signature.</p>
        <pre>{`GET /v1/dam/status                       environment and parameters in force
GET /v1/dam/river?search=                every dam; search by name, ticker or mint
GET /v1/dam/tokens/:mint                 one dam: split, books, sections, what is waiting
GET /v1/dam/tokens/:mint/activity        its events, newest first
GET /v1/dam/tokens/:mint/receipts/:id    one build receipt, with what funded it
GET /v1/dam/tokens/:mint/calendar        UTC days with buybacks, burns, deposits, locks
GET /v1/dam/race                         this week's ranking by permanent LP locked
GET /v1/dam/big                          The Big DAM: received per token, and its books
GET /v1/dam/compare                      the two buyback strategies on fixed test data
GET /v1/dam/replay?scenario=             one cycle on fixed test data`}</pre>
        <p>
          The endpoints from before DAM (<code>/v1/tokens</code>, <code>/v1/campaigns</code> and the rest) are unchanged. The OpenAPI document for them is at <a href={`${API_URL}/v1/openapi.json`}>{API_URL}/v1/openapi.json</a>.
        </p>
      </>
    ),
  },
  {
    slug: "faq",
    title: "Questions",
    summary: "Short answers.",
    body: (
      <>
        <h2>Does a dam make the price go up?</h2>
        <p>Nobody can promise that. A dam spends real fees on buying the token and on liquidity, and shows every step. What the market does is up to the market.</p>
        <h2>Why did no buyback happen?</h2>
        <p>The dam's Buybacks tab says why: nothing to spend, a stale quote, a price impact above the limit, a pause, or execution switched off in this environment. The money stays in the budget.</p>
        <h2>Why does my dam have liquidity but no new log?</h2>
        <p>Liquidity added is not a section until the LP tokens are verifiably locked for good. Look for Lock pending or Lock unverified on the Liquidity tab.</p>
        <h2>My token is from Igloo. What changed?</h2>
        <p>Nothing about its money. Its split is the one it locked, its vault runs as before, and its old links still work. Its page now shows its Igloo blocks as ice under where timber would go.</p>
        <h2>Can the creator take funds out of a dam?</h2>
        <p>No. A dam cannot be closed and nothing in it is paid back to the creator.</p>
        <h2>How do I check any of this?</h2>
        <p>Open a dam, press any log or any line on the Receipts tab. A real event links to its transaction; a simulated one says plainly that there is none.</p>
      </>
    ),
  },
];
