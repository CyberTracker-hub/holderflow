import { brand } from "@holderflow/config/branding";
import type { ReactNode } from "react";
import { API_URL, CENTRAL_SHARE_BPS } from "./api";
import { fmtBps } from "./format";

/** Documentation for a deployment where vaults buy, lock and burn (RECIPIENT_MODE=burn). */
export interface IglooDocPage {
  slug: string;
  title: string;
  summary: string;
  body: ReactNode;
}

const B = brand.name;
const CENTRAL = fmtBps(CENTRAL_SHARE_BPS);
const OWN = fmtBps(10_000 - CENTRAL_SHARE_BPS);

const FLOW = `  Traders ──trade──▶ Pump.fun ──creator fee──▶ the coin's fee-sharing account (Pump.fun)
                                                   │  paid out to the locked receivers
                    ┌──────────────────────────────┴───────────────┐
                    ▼ ${OWN.padEnd(6)}                                      ▼ ${CENTRAL}
            THE COIN'S OWN VAULT                           THE CENTRAL VAULT
                    │                                       (the main token's vault)
                    │  the vault signs only three kinds of transaction:
                    ├─ 1. collect   creator fees ──▶ vault
                    ├─ 2. build     vault SOL ──▶ market ──▶ this coin's tokens
                    └─ 3. freeze    tokens ──▶ burned (seal: all · fracture: half of the new block)`;

export const IGLOO_DOCS: IglooDocPage[] = [
  {
    slug: "igloo",
    title: "How an igloo is built",
    summary: "The whole mechanism, step by step.",
    body: (
      <>
        <p>{B} is a launch platform for Pump.fun coins. Every coin registered here gets its own vault, called its igloo. The coin's creator fees are locked to that vault, and the vault does one thing with them: it buys the coin back on the open market and burns what it bought.</p>
        <pre>{FLOW}</pre>
        <h2>The cycle</h2>
        <ol>
          <li><strong>Gather.</strong> Each trade of the coin on Pump.fun pays a creator fee in SOL. Once the creator has locked the fees, they belong to the receivers set in the lock. About every five minutes the vault collects what has built up, as soon as its share is at least 0.001 SOL.</li>
          <li><strong>Stockpile.</strong> The SOL waits in the vault until there is at least the campaign's minimum for a purchase. Smaller amounts carry over.</li>
          <li><strong>Build.</strong> The vault buys the coin, within the campaign's limits for size, slippage and price impact. The tokens it receives are one block.</li>
          <li><strong>Fracture or seal.</strong> The price of that purchase is compared with the line.</li>
          <li><strong>Freeze.</strong> The vault burns tokens according to the result.</li>
          <li><strong>Repeat.</strong> The next fees start the next block.</li>
        </ol>
        <h2>The line</h2>
        <p>The line is the price the vault paid at its previous completed purchase: SOL spent divided by tokens received. It is a fact about the vault's own two purchases, not a market price feed, and it moves with every purchase.</p>
        <h2>Seal</h2>
        <p>If the new purchase cost the same or more per token than the previous one, or it is the vault's first purchase, the block is sealed: everything the vault holds is burned in one transaction. That includes any half left locked by earlier fractures.</p>
        <h2>Fracture</h2>
        <p>If the new purchase cost less per token than the previous one, the block fractures: half of the new block is burned now, rounded down to a whole base unit. The other half stays in the vault, locked, and is burned at the next seal.</p>
        <h2>What never happens</h2>
        <ul>
          <li>The vault never sells. It has no instruction for it: the signing service only signs a purchase of the coin with SOL, never the reverse.</li>
          <li>Nothing the vault buys is handed out to anyone.</li>
          <li>Nothing in the vault is paid back to the creator, and a campaign cannot be closed.</li>
          <li>The rule is not adjustable per coin. Seal and fracture work the same for every igloo.</li>
        </ul>
        <h2>If a step fails</h2>
        <p>A purchase that would break a limit is not made, and the SOL stays in the vault. If a burn does not complete, the tokens stay locked in the vault and are burned by a later seal. A transaction whose outcome is unknown is never sent again blindly: the original is looked up first.</p>
      </>
    ),
  },
  {
    slug: "fees",
    title: "Where the fees go",
    summary: "The split between a coin's own igloo and the central one.",
    body: (
      <>
        <p>Creator fees are routed with Pump.fun's own fee-sharing feature. The coin's creator signs one transaction that names the receivers and their shares. Pump.fun then revokes the right to edit them, so the split is permanent. Neither the creator nor {B} can change it afterwards.</p>
        {CENTRAL_SHARE_BPS > 0 ? (
          <>
            <h2>A coin launched here</h2>
            <ul>
              <li><strong>{OWN}</strong> of its creator fees go to its own vault.</li>
              <li><strong>{CENTRAL}</strong> go to the central vault.</li>
            </ul>
            <h2>The main token</h2>
            <p>The central vault is simply the main token's own vault. The main token locks 100% of its creator fees to it. The central vault treats that SOL, and the {CENTRAL} it gets from every other coin, exactly as any other vault does: it buys the main token, locks it, and burns it by the seal and fracture rule.</p>
            <h2>Why the button can refuse</h2>
            <p>Because a lock is permanent, the lock button does nothing until the central vault exists. It also refuses a coin whose fees were already locked some other way: such a lock cannot be changed to this split.</p>
          </>
        ) : (
          <p>On this deployment there is no central vault: each coin locks 100% of its creator fees to its own vault.</p>
        )}
        <h2>What the button sends</h2>
        <p>The site builds exactly one kind of transaction: set the fee split to the receivers above. Before relaying it, the API checks the signed bytes again, against its own settings, and refuses anything else. The page shows the receivers and shares before you sign, and your wallet shows the transaction.</p>
        <h2>What you can check</h2>
        <p>Each coin's page lists the receivers and shares that are actually set on Pump.fun, read from chain, and says whether the configuration is locked. If what is on chain differs from what this page describes, believe the chain.</p>
        <h2>Limits of this arrangement</h2>
        <ul>
          <li>Fee sharing is Pump.fun's program. Pump.fun can change how creator fees work, and it keeps its own administrative powers over coins on its platform.</li>
          <li>The lock button supports coins that are still on Pump.fun's bonding curve. A coin that was locked elsewhere, or has no creator fees, cannot be routed from here.</li>
          <li>Fees only exist while the coin is traded.</li>
        </ul>
      </>
    ),
  },
  {
    slug: "launching",
    title: "Launching and registering a coin",
    summary: "From a new coin to a working igloo.",
    body: (
      <>
        <ol>
          <li><strong>Launch.</strong> The launch page builds a Pump.fun <code>create_v2</code> transaction with Pump's official SDK. The mint keypair is generated in your browser and your wallet signs. {B} never holds either key and never asks for a seed phrase. You can also bring a coin you already created on Pump.fun.</li>
          <li><strong>Register.</strong> Paste the mint address. The site checks the token on chain and verifies, from Pump.fun's own records, that the connected wallet is the coin's creator. A signed message is not accepted as proof.</li>
          <li><strong>Set limits.</strong> Minimum SOL before a purchase, maximum per purchase, an optional 24-hour maximum, slippage, price impact and the minimum time between purchases. The deployment's own ceilings apply on top.</li>
          <li><strong>Get the vault.</strong> Registration creates the coin's vault and shows its address.</li>
          <li><strong>Lock the fees.</strong> On the coin's page, the creator presses the lock button and signs once. This is permanent. If the vault is empty, the same signature also sends 0.01 SOL from the creator's wallet to the vault (0.03 SOL for a coin paired with something other than SOL, whose vault earns no SOL): the vault pays the network fees for collecting its own creator fees, so it needs a little SOL to start.</li>
        </ol>
        <p>Launching and registering do not route any fees by themselves. Until the lock is set, the vault only receives SOL that someone sends to it directly, and it treats that SOL the same way.</p>
        <p>The creator can pause future purchases at any time. Pausing does not stop fees from arriving and does not release anything from the vault.</p>
      </>
    ),
  },
  {
    slug: "security",
    title: "Security model",
    summary: "Who holds the keys, and what \"locked\" means here.",
    body: (
      <>
        <h2>Custody</h2>
        <p>Each vault is an ordinary Solana account. Its key is generated and kept, encrypted, by a signing service that runs on a separate server from the website and API. The website, the API, the worker and the operator console never hold a vault key.</p>
        <h2>What the signing service will sign</h2>
        <p>The signing service decodes every transaction itself and checks it against an instruction allowlist before signing. It then simulates the transaction and checks the effect: how much SOL leaves, how many tokens arrive or are destroyed.</p>
        <ul>
          <li><strong>Collect.</strong> Only Pump.fun's own fee-collection instructions for this coin. They take no destination from the caller.</li>
          <li><strong>Build.</strong> A purchase of this coin through an approved venue, within its spending limit.</li>
          <li><strong>Freeze.</strong> Exactly one burn, of exactly the declared amount, from the vault's own token account.</li>
        </ul>
        <p>When the signing service is set to burn-only, it refuses any transfer of a vault's tokens to another wallet, and it refuses any payout to a creator. Each coin's page states what the signing service on this deployment actually reports.</p>
        <h2>What "locked" means</h2>
        <p>Tokens described as locked are held by the coin's vault under the rules above. That is enforced by this software and by whoever operates it. It is not a lock enforced by a program on chain, and it is not a guarantee against the operator. Burned tokens are different: a burn is final and visible on chain.</p>
        <h2>Limits you should know</h2>
        <ul>
          <li>This software has not had an independent security review.</li>
          <li>The operator of the servers could, in principle, replace the software. An emergency stop exists and only stops signing; it cannot move funds.</li>
          <li>RPC providers are trusted for chain state.</li>
        </ul>
      </>
    ),
  },
  {
    slug: "costs",
    title: "Costs",
    summary: "What comes out of a vault besides the purchase.",
    body: (
      <>
        <ul>
          <li><strong>Protocol fee from the vault:</strong> none. Vault SOL goes to purchases and to the network fees below.</li>
          <li><strong>The central share:</strong> {CENTRAL_SHARE_BPS > 0 ? `${CENTRAL} of a coin's creator fees go to the central vault. That is set in the fee lock, before the fees reach the coin's vault.` : "none on this deployment."}</li>
          <li><strong>Network fees:</strong> each collection, purchase and burn is a Solana transaction paid by the vault.</li>
          <li><strong>Operating reserve:</strong> a small amount of SOL is kept in the vault so it can always pay for its next transaction.</li>
          <li><strong>Trading costs:</strong> the venue's own fees, slippage and price impact apply to every purchase, within the campaign's limits.</li>
        </ul>
        <p>Every one of these is a ledger entry tied to a transaction signature. The creator can export the vault's full ledger as CSV from the coin's page.</p>
      </>
    ),
  },
  {
    slug: "risks",
    title: "Risk disclosures",
    summary: "Read before launching, registering or buying a coin.",
    body: (
      <>
        <ul>
          <li>Buying and burning does not guarantee a price, a floor, liquidity or any return. Nothing on this site is a promise of profit or financial advice.</li>
          <li>A burn reduces supply. It does not add value to the tokens that remain, and it does not stop anyone from selling.</li>
          <li>Coins on Pump.fun are highly speculative. Most lose most of their value.</li>
          <li>Locking creator fees is permanent. The creator gives up those fees for good.</li>
          <li>Vaults are custodial. Their keys are held by this platform's signing service and restricted by software, not by an on-chain program.</li>
          <li>This software has not had an independent security review. A defect could lose vault funds.</li>
          <li>Pump.fun controls its own programs and can change how creator fees and fee sharing work.</li>
          <li>Blockchain transactions cannot be reversed.</li>
          <li>The rules that apply to tokens and to platforms like this one differ by country. Check what applies to you.</li>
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
        <p>{B} does not link wallets to people. It stores public blockchain data about registered coins and their vaults: transactions, amounts and addresses that are already public on Solana.</p>
        <ul>
          <li>A creator who signs in is identified by wallet address only. A session cookie keeps them signed in.</li>
          <li>Because nothing is handed out, no list of recipients or holders is collected.</li>
          <li>Operator actions and creator actions such as pausing are written to an audit log with the wallet that performed them.</li>
          <li>My Village, the igloos a visitor follows, is kept in that visitor's own browser. The list is not sent to {B} and is not tied to a wallet. The same goes for the choice to be notified about new blocks and for switching the holiday look off.</li>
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
        <p>The machine-readable OpenAPI document is served at <a href={`${API_URL}/v1/openapi.json`}>{API_URL}/v1/openapi.json</a>. All on-chain amounts are decimal strings of integers in base units (lamports, token base units).</p>
        <pre>{`GET /v1/stats                  village totals, including confirmed burns
GET /v1/tokens                 every registered coin
GET /v1/tokens/:mint           one coin: vault, fee split on chain, burned and locked amounts
GET /v1/tokens/:mint/rounds    every purchase: price, line, seal or fracture, burn transaction
GET /v1/tokens/:mint/blocks/:n one purchase on its own: the block's receipt
GET /v1/tokens/:mint/burn-days the UTC days on which the vault burned, with count and amount
GET /v1/race/week              blocks each coin's vault built since Monday 00:00 UTC
GET /v1/residents              Residents: number, rank, days counted and look (cosmetic)
GET /v1/residents/config       the balance a Resident must hold and how days are counted
GET /v1/village/weather        the map's weather, from the last 24 hours of seals and fractures
GET /v1/race/hall-of-fame      every finished week's winner (no prize)
GET /v1/community-pick         today's Resident vote (cosmetic)
GET /v1/battles                Snowball Battles today (free, cosmetic)
GET /v1/terminal?window=24h    what every vault did in 1h, 6h, 24h, 7d, 30d or all
GET /v1/wrapped/igloo/:mint    an igloo's story so far
GET /v1/activity               confirmed deposits, purchases and burns
GET /v1/health                 service status and this deployment's settings
GET /v1/events                 live stream (Server-Sent Events), including burn.confirmed`}</pre>
        <p>Everything the site shows about a vault can be checked against the chain: each row carries the signature of the transaction it came from.</p>
      </>
    ),
  },
  {
    slug: "faq",
    title: "Questions",
    summary: "Short answers.",
    body: (
      <>
        <h2>Does this make the price go up?</h2>
        <p>Nobody can promise that. The vault buys with real SOL from real fees and burns what it buys. What the market does is up to the market.</p>
        <h2>Why did no purchase happen?</h2>
        <p>The coin's page shows the reason: the vault holds less than the campaign's minimum, a limit would be exceeded, the campaign is paused, or spending is switched off on this deployment. The SOL stays in the vault.</p>
        <h2>Why is part of a block still locked?</h2>
        <p>The block fractured: the vault paid less per token than the time before. Half was burned, and the other half waits in the vault for the next seal.</p>
        <h2>Can the creator take the SOL or the tokens out?</h2>
        <p>No. A campaign cannot be closed, and the site never asks the signing service for a payout. Whether the signing service itself also refuses is stated on each coin's page.</p>
        <h2>Is there a holder reward or an airdrop?</h2>
        <p>No. Nothing is handed out. Anyone on Solana can send tokens to any address, so a token that shows up in your wallet has nothing to do with {B}. Be careful with tokens and links you did not ask for.</p>
        <h2>How do I check any of this?</h2>
        <p>Open a coin's page. Every purchase and every burn links to its transaction on a block explorer, and the fee split is read from Pump.fun's own account for the coin.</p>
      </>
    ),
  },
];
