import { brand } from "@holderflow/config/branding";
import type { ReactNode } from "react";
import { API_URL, BURNS, CREATOR_REFUNDS, PAYS_HOLDERS } from "./api";
import { IGLOO_DOCS } from "./docs-igloo";

export interface DocPage {
  slug: string;
  title: string;
  summary: string;
  body: ReactNode;
}

const B = brand.name;

const FUND_FLOW = `  Traders ──trade──▶ Pump.fun program ──creator fee──▶ creator vault (Pump PDA)
                                                           │  distribute_creator_fees (permissionless)
                                                           ▼
  Creator wallet ──direct SOL (optional)──▶  CAMPAIGN VAULT  (one per campaign)
                                                │
              ┌─────────────────────────────────┤  only two kinds of transaction are ever signed:
              ▼                                 ▼
   1. Purchase                        2. Distribution
      vault SOL ──▶ venue ──▶ token      vault token ──▶ recipient token accounts
      (bonding curve or Jupiter)         (opted-in, non-holding, never paid before)
              │                                 │
              └────────── every step is a Solana transaction, recorded in the ledger ──────────┘`;

const TRUST = `  UNTRUSTED                    │ ${B} APPLICATION               │ ISOLATED SIGNER
  ─────────                    │ ─────────────────────         │ ───────────────
  Browser, wallets             │ API  (no keys)                │ Holds vault keys (encrypted)
  Webhook payloads             │ Worker (no keys)              │ Decodes every transaction itself
  RPC responses*               │ Indexer (no keys)             │ Instruction allowlist
  Swap API responses           │ PostgreSQL ledger             │ Simulation: SOL out ≤ budget,
  Token metadata               │ Admin console (cannot move    │   tokens in ≥ minimum
                               │   funds, by construction)     │ Own per-transaction limit
                               │                               │ Halt switch, audit log
  * RPC is trusted for chain state; see the security model for what that implies.`;

const LEGACY_DOCS: DocPage[] = [
  {
    slug: "introduction",
    title: "Introduction",
    summary: `What ${B} is and what it is not.`,
    body: (
      <>
        <p>{B} is infrastructure for token creators on Solana. A creator routes part of their creator fees into a campaign vault; the vault buys the creator's token on the open market and distributes it {PAYS_HOLDERS ? "to the wallets that hold the token, in proportion to how much each one holds" : "to wallets that asked to receive distributions and do not hold the token yet"}.</p>
        <p>Every deposit, purchase and transfer is an ordinary Solana transaction. The dashboards on this site are built from those transactions and say so when something is not known.</p>
        <h2>What it is not</h2>
        <ul>
          <li>It is not a way to create trading volume. {B} never sells, never trades with itself and never runs transactions whose purpose is volume.</li>
          <li>{PAYS_HOLDERS ? "It is not a holder-count inflator. Tokens only go to wallets that already hold the token, so a distribution never adds a holder; a transfer worth less than it costs to send is not made; and rankings are based on recipients who kept their tokens." : "It is not a holder-count inflator. Tokens only go to wallets that opted in, every drop must be worth at least what the campaign's rules require, and rankings are based on recipients who kept their tokens."}</li>
          <li>It is not an investment product. Nothing here promises price, holders or returns.</li>
        </ul>
      </>
    ),
  },
  {
    slug: "how-it-works",
    title: `How ${B} works`,
    summary: "The full fund flow, step by step.",
    body: (
      <>
        <pre aria-label="Fund flow diagram">{FUND_FLOW}</pre>
        <ol>
          <li>A creator registers a token. {B} validates the mint on-chain and checks Pump's own records to confirm the creator.</li>
          <li>The campaign gets a dedicated vault address.</li>
          <li>The creator sends the coin's Pump.fun creator fees to the vault — with one signature on the campaign page, or by adding the vault as a shareholder on Pump.fun — or sends SOL directly. The fees are collected into the vault automatically.</li>
          <li>An indexer records each finalized deposit exactly once.</li>
          <li>When the spendable balance reaches the campaign's minimum, a round is planned: how many recipients can be served so that each drop is worth the minimum and delivery costs stay within the cost rule.</li>
          <li>The vault buys the token. The quote is checked against slippage and price-impact limits, the transaction is simulated, and only then signed.</li>
          <li>Recipients are selected from the eligibility snapshot with a reproducible algorithm and paid in batches.</li>
          <li>The round is reconciled against the chain. If the vault holds less than the ledger says it should, the campaign stops.</li>
        </ol>
        <h2>Spendable balance</h2>
        <pre>{`spendable = finalized vault balance
          − reserved transaction fees
          − account creation costs
          − pending reservations
          − operating reserve (0.02 SOL by default)`}</pre>
      </>
    ),
  },
  {
    slug: "registering",
    title: "Registering an existing token",
    summary: "The six steps of the registration wizard.",
    body: (
      <>
        <ol>
          <li><strong>Contract address.</strong> Paste the mint. It must be a valid address of an existing SPL Token or Token-2022 mint.</li>
          <li><strong>Token preview.</strong> Name, symbol, supply, authorities, extensions and venue are read from chain. Tokens with a freeze authority, transfer fees, transfer hooks, a permanent delegate, non-transferable or pausable configuration are refused, with the reason shown.</li>
          <li><strong>Creator verification.</strong> You sign a message to prove you control your wallet. Separately, the chain must show that wallet as the coin's creator (or as admin of its fee-sharing configuration). A signature alone is never accepted as proof of ownership.</li>
          <li><strong>Settings.</strong> Minimum round size, a per-round limit, an optional daily limit, {PAYS_HOLDERS ? "how many holders are paid per round" : "minimum value per recipient"}, price-impact and slippage limits, interval, {PAYS_HOLDERS ? "" : "eligibility rules, "}start and stop conditions.</li>
          <li><strong>Review and confirm.</strong> You see fees, costs, risks and exactly what you permit, then sign a registration message bound to this mint.</li>
          <li><strong>Vault and fee routing.</strong> The vault address, QR code and instructions for Pump.fun fee sharing.</li>
        </ol>
        <p>Only SOL-paired Pump.fun coins are supported at present: coins on the bonding curve and coins that have migrated to PumpSwap.</p>
      </>
    ),
  },
  {
    slug: "launching",
    title: "Launching a token",
    summary: "Creating a Pump.fun coin from your own wallet.",
    body: (
      <>
        <p>The launch page builds a Pump.fun <code>create_v2</code> transaction with Pump's official SDK. The mint keypair is generated in your browser. Your wallet signs; {B} never holds either key and never asks for a seed phrase.</p>
        <ol>
          <li>Fill in name, symbol, description, image and links.</li>
          <li>Review the network, the mint address and the cost measured by simulating the transaction.</li>
          <li>Approve the transaction in your wallet.</li>
          <li>{B} verifies the finalized transaction, then takes you to registration.</li>
        </ol>
        <p>Launching does not start a campaign and does not route any fees. If this deployment has no metadata storage configured, you upload the image and metadata yourself and paste the metadata link.</p>
      </>
    ),
  },
  {
    slug: "creator-fees",
    title: "Creator-fee configuration",
    summary: "Routing Pump.fun creator fees to the vault.",
    body: (
      <>
        <p>Pump.fun lets a coin's creator split creator fees between up to ten shareholders, in basis points that total 10,000. To fund a campaign from fees, add the campaign vault as one of the shareholders. Only the creator can do this; {B} cannot do it for you and cannot redirect fees.</p>
        <p><strong>It may be permanent.</strong> Pump's program documentation states that the final shareholder list can be set once, after which the configuration's admin is revoked. Treat the split as irreversible and choose the vault's share with that in mind.</p>
        <p>Fees reach the vault when Pump's permissionless distribution instruction runs for your coin. {B} labels such deposits as verified creator fees only when the transaction contains that instruction for your mint and pays the vault. Any other SOL arriving in the vault is labeled a direct deposit. Both are used the same way.</p>
      </>
    ),
  },
  {
    slug: "vault",
    title: "Vault architecture",
    summary: "Who holds the keys and what that means.",
    body: (
      <>
        <p><strong>Campaign vaults are custodial.</strong> Each vault is a normal Solana account. Its key is generated and held, encrypted, inside an isolated signing service. No other part of the system has the key, and no API returns it.</p>
        <p>The signing service signs only these kinds of transaction: a purchase of the campaign's token, transfers of that token to the recipients of a round, collection of the coin's Pump.fun creator fees into the vault{CREATOR_REFUNDS ? ", and — once a campaign is closed — the return of what is left to the campaign's creator" : ""}. It decodes each transaction itself, applies an instruction allowlist, simulates the effect and enforces its own spending limits before signing.</p>
        <p>These restrictions are enforced by {B}'s software, not by an on-chain program. If the signing service were compromised, vault funds could be stolen. That is the honest trust assumption of the current design.</p>
        {CREATOR_REFUNDS ? (
          <>
            <h2>Closing a campaign</h2>
            <p>Closing is final and stops all future rounds. The SOL and tokens left in the vault are then sent to the creator wallet — the wallet that was verified on-chain when the campaign was registered. That address is stored with the vault key when the vault is created and cannot be changed afterwards, by the creator, by an administrator or by anyone with access to the database. The signing service refuses a refund to any other address.</p>
            <p>If SOL keeps arriving after closing (for example because Pump.fun fee sharing still points at the vault), it is returned the same way, automatically, once it exceeds 0.002 SOL. Smaller amounts wait until the creator asks for them on the campaign page. Each refund pays an ordinary network fee from the vault and appears in the campaign ledger and the activity list.</p>
            <p>There is no other withdrawal. A campaign has to be closed before anything is returned.</p>
          </>
        ) : (
          <>
            <h2>What enters a vault stays in the coin</h2>
            <p>A campaign on this deployment cannot be closed, and nothing in its vault is ever paid back: not to the creator, not to the operator. SOL that reaches the vault — creator fees routed to it on Pump.fun, or SOL sent to it directly — is only used to buy the campaign's token and to deliver that token to recipients. The signing service refuses to sign a payout to a creator even if the rest of the system asked for one; each campaign page says whether the signer on this deployment does.</p>
            <p>A creator can pause and resume a campaign. Pausing stops rounds; it does not release funds. Send a vault only what you want spent on the coin.</p>
            <p>Two limits on that promise, stated plainly. It is enforced by {B}'s software and by whoever operates it, not by an on-chain program: the operator of a deployment could change its configuration. And where creator fees go is decided on Pump.fun: a creator cannot change a locked fee split, but Pump.fun itself can re-point a coin's creator fees.</p>
          </>
        )}
        <h2>Planned: program-controlled vaults</h2>
        <p>A Solana program holding vault funds in program-derived accounts could enforce these rules on-chain. It is designed but not deployed, and it will not hold mainnet funds before an independent security audit.</p>
      </>
    ),
  },
  {
    slug: "distribution",
    title: "Distribution mechanics",
    summary: "Planning, selection, batching and reconciliation.",
    body: (
      <>
        {PAYS_HOLDERS && (
          <>
            <h2>This deployment pays holders</h2>
            <p>When a round is planned, the list of wallets holding the campaign's token is read from chain. Left out: the coin's creator, campaign vaults, addresses that are not ordinary wallets (the bonding curve, pools, other program addresses), wallets that opted out and addresses on the exclusion list. If more wallets remain than the campaign pays per round, the largest holders are kept.</p>
            <pre>{`share(w)  = floor(tokens bought × balance(w) / sum of balances of the wallets paid)
dropped   : any wallet whose share is worth less than it costs to deliver
remainder : rounding leftovers stay in the vault for the next round`}</pre>
            <p>Balances are the ones recorded before the purchase, so the purchase itself cannot shift anyone's share. There is no random draw, no sign-up, and the same wallet is paid again in every round for as long as it holds. The planning and selection rules below describe the other mode, where only enrolled wallets are paid, and do not apply here; batching and reconciliation apply to both.</p>
          </>
        )}
        <h2>Planning</h2>
        <p>With usable budget U, delivery cost c per recipient (token-account rent plus fees) and minimum value v:</p>
        <pre>{`value rule:  recipients ≤ U / (c + v)
cost rule:   recipients × c ≤ r × (U − recipients × c)     r = max cost-to-value ratio`}</pre>
        <p>If not even one recipient fits, the round is deferred and funds carry over. Thousands of dust transfers are never made to pad a number.</p>
        <h2>Selection</h2>
        <pre>{`seed     = sha256("hf-select-v1|campaignId|roundId|purchaseSignature")
score(w) = sha256(seed + "|" + w)
selected = the N eligible wallets with the lowest score`}</pre>
        <p>The purchase signature is unknown while the eligible set is being assembled, so nobody can steer the outcome. The eligible set, its hash and the seed are stored with each round.</p>
        <h2>Transfers</h2>
        <p>Each recipient gets an idempotent token-account creation followed by a checked transfer. Batches are sized to Solana's transaction limit, simulated, and given a compute budget from the simulation with a capped priority fee.</p>
        <h2>At most once</h2>
        <p>The database enforces one distribution per campaign and wallet with a unique constraint. A transaction whose outcome is unknown is never resent: its signature is looked up and the recipients' balances are checked first. Only a transaction that provably can no longer land is rebuilt.</p>
      </>
    ),
  },
  {
    slug: "enrollment",
    title: PAYS_HOLDERS ? "Opting out" : "Wallet enrollment",
    summary: PAYS_HOLDERS ? "How to stop receiving, and how to come back." : "Opting in and out.",
    body: (
      <>
        {PAYS_HOLDERS ? (
          <>
            <p>There is nothing to enroll in on this deployment: a campaign pays every wallet that holds its token. If you would rather receive nothing, connect the wallet on the opt-out page and sign the opt-out message. It is a message signature, not a transaction: it costs nothing and cannot move funds.</p>
            <p>Opting out takes effect immediately, including for rounds that were planned but not yet sent, and stays in force until you choose “Receive again” with the same wallet.</p>
          </>
        ) : (
          <>
            <p>To receive distributions, connect a wallet on the enrollment page and sign the consent message. It is a message signature, not a transaction: it costs nothing and cannot move funds. The signed text is stored as the record of your consent.</p>
            <p>Enrollment lasts 180 days and can be renewed. Opting out uses the same kind of signature and takes effect immediately, including for rounds that were planned but not yet sent.</p>
          </>
        )}
        <p>{B} will never ask you to pay, to share a seed phrase or to approve a transaction in order to receive a distribution.</p>
      </>
    ),
  },
  {
    slug: "eligibility",
    title: "Eligibility requirements",
    summary: "Who can receive a distribution, and why a wallet may be excluded.",
    body: (
      <>
        {PAYS_HOLDERS ? (
          <>
            <p>For a given campaign, a wallet is paid in a round when all of the following hold:</p>
            <ul>
              <li>it holds the campaign's token when the round is planned, read from chain;</li>
              <li>it is not the coin's creator and not a campaign vault;</li>
              <li>it is an ordinary wallet, not the bonding curve, a pool or another program address;</li>
              <li>it has not opted out, and is not on the exclusion list or under manual review;</li>
              <li>it is among the largest holders the campaign pays per round;</li>
              <li>its share is worth at least what it costs to deliver.</li>
            </ul>
            <p>The wallet lookup shows the exact reasons for any exclusion. How much a wallet receives depends only on how much it holds compared with the other wallets paid in that round.</p>
          </>
        ) : (
          <>
        <p>For a given campaign, a wallet is eligible when all of the following hold:</p>
            <ul>
              <li>it is enrolled, and the enrollment has not expired or been revoked;</li>
              <li>it holds none of the campaign's token, verified on-chain when the round is planned;</li>
              <li>it has never received a distribution from that campaign;</li>
              <li>it is a plain wallet, not a program, program-derived address, pool or campaign vault;</li>
              <li>it meets the campaign's activity rules (transaction count, wallet age, recent activity);</li>
              <li>it is not on the exclusion list and not under manual review.</li>
            </ul>
            <p>The wallet lookup shows the exact reasons for any exclusion. Eligibility is not a promise: selection among eligible wallets is random.</p>
          </>
        )}
        <p>A wallet is an address. {B} does not claim that a wallet is a unique person, and does not try to find out who controls it.</p>
      </>
    ),
  },
  {
    slug: "costs",
    title: "Transaction costs",
    summary: "What comes out of the vault besides the purchase.",
    body: (
      <>
        <ul>
          <li><strong>Network fees.</strong> A base fee per signature plus a capped priority fee.</li>
          <li><strong>Token-account rent.</strong> About 0.002 SOL for each recipient that has no account for the token yet. This is usually the largest cost of a small drop, which is why the cost rule exists.</li>
          <li><strong>Venue fees.</strong> Trading fees charged by Pump.fun or the venues Jupiter routes through are part of the purchase price.</li>
          <li><strong>Operating reserve.</strong> 0.02 SOL stays in the vault so it can always pay for its next transaction.</li>
        </ul>
        <p>{B} charges no protocol fee on campaign funds. If one is ever introduced it must be disclosed before a campaign is activated and will appear as its own line in the campaign ledger.</p>
      </>
    ),
  },
  {
    slug: "analytics",
    title: "Analytics definitions",
    summary: "Exactly what each metric means.",
    body: (
      <>
        <ul>
          <li><strong>Wallets reached.</strong> Unique wallets with a confirmed distribution transfer. Not the same as holders.</li>
          <li><strong>Retained recipients.</strong> Reached wallets that held a positive balance when last observed.</li>
          <li><strong>Retention rate.</strong> Retained ÷ observed recipients. Reported after 1 hour, 24 hours, 7 days and 30 days; a window only counts recipients observed at or after it.</li>
          <li><strong>Cost per recipient.</strong> Total expenditure ÷ confirmed unique recipients.</li>
          <li><strong>Cost per retained recipient.</strong> Total expenditure ÷ observed retained recipients.</li>
          <li><strong>Distribution value.</strong> Uses the SOL price recorded at the time of each round. Blank when no such observation exists.</li>
        </ul>
        <p>Retention does not establish purchasing intent, engagement or causation. Recipients are counted separately from buyers; organic purchases are not reported because they cannot be identified reliably.</p>
      </>
    ),
  },
  {
    slug: "security",
    title: "Security model",
    summary: "Trust boundaries and what protects campaign funds.",
    body: (
      <>
        <pre aria-label="Trust boundary diagram">{TRUST}</pre>
        <ul>
          <li><strong>Authentication.</strong> Wallet-signed, domain-bound challenges with single-use nonces and a five-minute lifetime. Sessions are httpOnly, SameSite=Strict cookies; writes need a CSRF header.</li>
          <li><strong>Signing.</strong> Keys exist only in the isolated signer. Every transaction passes an instruction allowlist and a simulation check twice: in the worker and, independently, in the signer.</li>
          <li><strong>Third-party transactions.</strong> Swap routes are received as instructions, rebuilt into {B}'s own transaction and validated. A transaction serialized by someone else is never signed.</li>
          <li><strong>Limits.</strong> A per-round limit per campaign and a separate per-transaction limit inside the signer. A rolling 24-hour limit is optional: a creator can set one for a campaign, and this deployment sets none of its own.</li>
          <li><strong>Emergency controls.</strong> Operators can pause everything, disable purchases or registrations, and halt the signer. None of these controls can move funds.</li>
          <li><strong>Accounting.</strong> The ledger is append-only in the database. Each round ends with a comparison against the chain.</li>
        </ul>
        <p>Assumptions: the signing service and its host are not compromised; the RPC provider returns correct chain state; Pump.fun and Jupiter behave as documented.</p>
      </>
    ),
  },
  {
    slug: "privacy",
    title: "Privacy policy",
    summary: "What is stored and for how long.",
    body: (
      <>
        <p>{B} stores: wallet addresses that enrolled, opted out or registered a campaign; the signed consent, opt-out or registration message; a summary of an enrolled wallet's public activity (transaction count, first and last seen); and the public transactions of campaign vaults, which name the wallets they paid. Server logs contain IP addresses for security purposes.</p>
        <p>{B} does not link wallets to people and does not buy or build identity data. {PAYS_HOLDERS ? "To pay holders it reads the public list of who holds a campaign's token at the moment a round is planned, and keeps with each round the wallets it paid and the balances their shares were based on. It does not follow what those wallets do elsewhere." : "It does not track wallets that have not enrolled."}</p>
        <p>Retention: wallet activity samples 180 days; consents replaced by a renewal one year; a signed opt-out for as long as it is to be honoured; job records 30 days; analytics history 90 days. Blockchain data is public and permanent and outside anyone's ability to delete.</p>
        <p>This text describes how the software behaves. The operator of a deployment is responsible for a privacy policy that meets the law where they operate.</p>
      </>
    ),
  },
  {
    slug: "risks",
    title: "Risk disclosures",
    summary: "Read before registering a campaign or enrolling a wallet.",
    body: (
      <>
        <ul>
          <li>Distribution does not guarantee trading activity.</li>
          <li>Receiving tokens does not establish investor interest.</li>
          <li>Recipients may sell immediately.</li>
          <li>Blockchain fees and account rent reduce the funds available for distribution.</li>
          <li>Token values are volatile and can go to zero.</li>
          <li>Blockchain transactions are generally irreversible.</li>
          <li>Campaign vaults are custodial; a compromise of the signing service could lose vault funds.</li>
          <li>Pump.fun fee sharing may be impossible to change after it is set.</li>
          <li>Third-party programs and APIs (Pump.fun, Jupiter, RPC providers) can change or fail.</li>
          <li>Distributing tokens may be regulated where you or your recipients are. Neither this software nor its documentation is legal or financial advice.</li>
        </ul>
      </>
    ),
  },
  {
    slug: "api",
    title: "API documentation",
    summary: "REST endpoints and the live event stream.",
    body: (
      <>
        <p>The machine-readable OpenAPI document is served at <a href={`${API_URL}/v1/openapi.json`}>{API_URL}/v1/openapi.json</a>.</p>
        <p>All on-chain amounts are decimal strings of integers in base units (lamports, token base units). Lists use cursor pagination: pass <code>nextCursor</code> back as <code>cursor</code>.</p>
        <pre>{`GET  /v1/stats                      GET  /v1/leaderboard?window=24h|7d|30d|all
GET  /v1/tokens                     GET  /v1/network
GET  /v1/tokens/:mint               GET  /v1/activity
GET  /v1/tokens/:mint/analytics     GET  /v1/wallets/:address
GET  /v1/tokens/:mint/rounds        GET  /v1/health
GET  /v1/tokens/:mint/recipients    GET  /v1/events        (Server-Sent Events)

POST /v1/auth/challenge             POST /v1/campaigns
POST /v1/auth/verify                PATCH /v1/campaigns/:id/settings
POST /v1/recipients/enroll          POST /v1/campaigns/:id/pause | resume | close | refund
POST /v1/recipients/opt-out         GET  /v1/campaigns/:id/ledger?format=csv`}</pre>
        <h2>Signing a request</h2>
        <ol>
          <li><code>POST /v1/auth/challenge</code> with <code>{`{ address, action, resource? }`}</code> returns a message.</li>
          <li>Sign the UTF-8 bytes of that message with the wallet (ed25519) and base58-encode the signature.</li>
          <li>Send <code>{`proof: { address, message, signature }`}</code> with the action. Each challenge works once and expires after five minutes.</li>
        </ol>
        <h2>Live events</h2>
        <p><code>GET /v1/events</code> streams <code>campaign.registered</code>, <code>deposit.confirmed</code>, <code>swap.confirmed</code>, <code>round.started</code>, <code>round.completed</code>, <code>distribution.confirmed</code>, <code>analytics.updated</code> and <code>system.status</code>. Each event has a sequence id; reconnecting with <code>Last-Event-ID</code> replays what was missed.</p>
      </>
    ),
  },
  {
    slug: "faq",
    title: "Frequently asked questions",
    summary: "Short answers.",
    body: (
      <>
        <h2>Will this raise my token's price or holder count?</h2>
        <p>Nobody can promise that. It puts tokens in {PAYS_HOLDERS ? "the wallets that hold the token" : "wallets that asked for distributions"} and measures how many keep them.</p>
        <h2>Can {B} take my creator fees?</h2>
        <p>No. Only you can add the vault to your fee sharing on Pump.fun. What reaches the vault can only be used for purchases of your token and their delivery.</p>
        <h2>Why did no round run?</h2>
        <p>The campaign page shows the reason: funds below the minimum, {PAYS_HOLDERS ? "no holder to pay" : "no eligible enrolled wallet"}, a daily limit if the creator set one, a price-impact limit, or a pause. Funds carry over.</p>
        <h2>I received a token I did not expect.</h2>
        <p>{PAYS_HOLDERS ? "Campaign distributions only go to wallets that already hold that campaign's token, and you can opt out." : "Campaign distributions only go to enrolled wallets."} Anyone on Solana can send tokens to any address, so a token from another source has nothing to do with {B}. Be careful with unknown tokens.</p>
        <h2>Is the vault safe?</h2>
        <p>It is custodial, with the protections described in the security model. Send only what you intend to have distributed.</p>
      </>
    ),
  },
  {
    slug: "troubleshooting",
    title: "Troubleshooting",
    summary: "Common problems and what to do.",
    body: (
      <>
        <h2>Registration says the wallet is not the creator</h2>
        <p>Connect the wallet that created the coin on Pump.fun. If fee sharing is enabled, connect the wallet that administers it.</p>
        <h2>“This challenge was already used or expired”</h2>
        <p>Challenges are single-use and last five minutes. Start the action again to get a new one.</p>
        <h2>My deposit is not showing</h2>
        <p>Deposits are recorded when the transaction is finalized, usually well within a minute. The indexer also re-scans every vault's history, so a missed notification is picked up shortly after.</p>
        <h2>Fee routing shows as not configured</h2>
        <p>The page reads Pump's fee-sharing account directly. Check that the vault address was added exactly and that the change transaction succeeded.</p>
        <h2>The campaign is in the failed state</h2>
        <p>A reconciliation check or the signer stopped it. Nothing further is sent until an operator has reviewed it. The round's note and the audit log say what was found.</p>
        <h2>No wallet appears in the connect dialog</h2>
        <p>Install a Solana wallet that supports the Wallet Standard and reload the page.</p>
      </>
    ),
  },
];

/** With buy-lock-burn the mechanism is different enough to have its own documentation. */
export const DOCS: DocPage[] = BURNS ? IGLOO_DOCS : LEGACY_DOCS;
