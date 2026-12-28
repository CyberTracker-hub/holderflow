import { CampaignSettingsInput, ChallengeRequest, CreateCampaignRequest, LaunchValidateRequest, REALTIME_EVENTS, VerifyRequest } from "@holderflow/types";
import { fileURLToPath } from "node:url";
import { z } from "zod";

type Method = "get" | "post" | "patch";
interface Route {
  method: Method;
  path: string;
  tag: string;
  summary: string;
  auth?: "session" | "proof" | "admin" | "webhook";
  body?: z.ZodType;
  query?: string[];
}

const ROUTES: Route[] = [
  { method: "get", path: "/v1/health", tag: "Public", summary: "Service, database, Redis and RPC health; execution switches." },
  { method: "get", path: "/v1/stats", tag: "Public", summary: "Network-wide statistics computed from recorded data." },
  { method: "get", path: "/v1/tokens", tag: "Public", summary: "Registered campaigns (cursor pagination, search, status filter).", query: ["cursor", "limit", "status", "search", "sort"] },
  { method: "get", path: "/v1/tokens/{mint}", tag: "Public", summary: "Campaign detail: token, vault, fee routing, settings, latest analytics. For a coin paired with something other than SOL: the pair, and what the vault received, spent and holds in pair tokens (never added to SOL figures)." },
  { method: "get", path: "/v1/tokens/{mint}/analytics", tag: "Public", summary: "Latest analytics and time series." },
  { method: "get", path: "/v1/tokens/{mint}/rounds", tag: "Public", summary: "Distribution rounds with transaction links. A round of a paired coin carries the pair token, the amount spent and its price in that token.", query: ["cursor", "limit"] },
  { method: "get", path: "/v1/tokens/{mint}/recipients", tag: "Public", summary: "Confirmed recipients with last observed balance.", query: ["cursor", "limit"] },
  { method: "get", path: "/v1/leaderboard", tag: "Public", summary: "Campaign ranking by observed retained recipients.", query: ["window", "limit"] },
  { method: "get", path: "/v1/central/contributors", tag: "Public", summary: "What each coin has sent to the central vault through shared fee payouts, in SOL and, for paired coins, per pair token." },
  { method: "get", path: "/v1/tokens/{mint}/blocks/{number}", tag: "Public", summary: "One block of one coin: the purchase, the decision, what was burned and the transactions." },
  { method: "get", path: "/v1/tokens/{mint}/burn-days", tag: "Public", summary: "The UTC days on which this coin's vault burned, with the count and amount per day.", query: ["days"] },
  { method: "get", path: "/v1/race/week", tag: "Public", summary: "This week's race: blocks each coin's own vault has built since Monday 00:00 UTC, and last week's top three. No prize." },
  { method: "get", path: "/v1/village/since", tag: "Public", summary: "What has happened since a given time: blocks, burns, new igloos and changes of place in the week's race. For a visitor's 'while you were away'.", query: ["since", "mints"] },
  { method: "get", path: "/v1/great-freeze", tag: "Public", summary: "Share of the main token's supply that is burned, against the site's cosmetic milestones." },
  { method: "get", path: "/v1/residents/config", tag: "Residents", summary: "Whether Residents are open, the balance a wallet must hold, the ranks, the cosmetics and how holding time is counted. Cosmetic only." },
  { method: "get", path: "/v1/residents", tag: "Residents", summary: "Residents, longest-holding or newest first. A wallet address appears only where its owner chose to show it.", query: ["sort", "limit", "offset"] },
  { method: "get", path: "/v1/residents/{number}", tag: "Residents", summary: "One Resident by number: rank, counted days, look and achievements." },
  { method: "get", path: "/v1/residents/me", tag: "Residents", summary: "The signed-in wallet's Resident, or its balance against the line. Session required." },
  { method: "post", path: "/v1/residents", tag: "Residents", summary: "Become a Resident. The server reads the wallet's balance from Solana; nothing is transferred. Session required." },
  { method: "post", path: "/v1/residents/me/refresh", tag: "Residents", summary: "Read the Resident's balance again now. Session required." },
  { method: "patch", path: "/v1/residents/me", tag: "Residents", summary: "Change the penguin's look (only pieces the Resident's rank has unlocked) or whether the wallet address is shown. Session required." },
  { method: "get", path: "/v1/features", tag: "Village", summary: "Which V2 parts of the Village are switched on in this deployment." },
  { method: "get", path: "/v1/village/weather", tag: "Village", summary: "The weather over the Village map, decided by the last 24 hours of seals and fractures." },
  { method: "get", path: "/v1/race/hall-of-fame", tag: "Village", summary: "The winner of every finished week's race, and the current King of the Igloo. No prize." },
  { method: "get", path: "/v1/community-pick", tag: "Village", summary: "Today's Community Pick: the tally, yesterday's pick and, with a session, whether this Resident may vote. Cosmetic." },
  { method: "post", path: "/v1/community-pick", tag: "Village", summary: "Vote for an igloo. One vote per Resident per UTC day, all votes equal; the balance is read from Solana again. Session required." },
  { method: "get", path: "/v1/battles", tag: "Village", summary: "Snowball Battles today: snowballs left, the most snowed igloos and the top throwers. Free; no stake, no prize." },
  { method: "post", path: "/v1/battles/throw", tag: "Village", summary: "Throw one of the day's free snowballs at an igloo. The server rolls the result. Session required." },
  { method: "get", path: "/v1/terminal", tag: "Village", summary: "What every listed vault did in a window (1h, 6h, 24h, 7d, 30d, all): blocks, seals, fractures, SOL spent, tokens burned. Names what is unavailable.", query: ["window"] },
  { method: "get", path: "/v1/wrapped/igloo/{mint}", tag: "Village", summary: "An igloo's story so far, from its own rounds and burns." },
  { method: "get", path: "/v1/wrapped/resident/{number}", tag: "Village", summary: "A Resident's story so far. Never the wallet address or what the wallet holds." },
  { method: "get", path: "/v1/burns", tag: "Public", summary: "Latest confirmed burns across every coin, with each burn's share of the registered supply.", query: ["limit"] },
  { method: "get", path: "/v1/igloos/leaderboard", tag: "Public", summary: "Coins ranked by share of supply burned (read from Solana: every burn of the coin, with the vault's own part beside it), by blocks their vault built, or by SOL their vault spent on purchases.", query: ["by", "limit"] },
  { method: "get", path: "/v1/creators/{wallet}", tag: "Public", summary: "Coins a wallet registered here, each with the fee split and lock read from Pump.fun." },
  { method: "get", path: "/v1/network", tag: "Public", summary: "Sampled distribution graph (tokens, wallets, edges) with coverage label.", query: ["mint", "limit", "since"] },
  { method: "get", path: "/v1/activity", tag: "Public", summary: "Confirmed on-chain events, newest first.", query: ["limit", "before"] },
  { method: "get", path: "/v1/wallets/{address}", tag: "Public", summary: "Wallet lookup: enrollment, eligibility with reasons, received distributions." },
  { method: "get", path: "/v1/events", tag: "Realtime", summary: `Server-Sent Events stream. Event types: ${REALTIME_EVENTS.join(", ")}. Resumable via Last-Event-ID.` },
  { method: "post", path: "/v1/auth/challenge", tag: "Authentication", summary: "Issue a single-use, domain-bound message to sign.", body: ChallengeRequest },
  { method: "post", path: "/v1/auth/verify", tag: "Authentication", summary: "Verify a signed SIGN_IN challenge and set the session cookie.", body: VerifyRequest },
  { method: "post", path: "/v1/auth/logout", tag: "Authentication", summary: "Clear session cookies." },
  { method: "get", path: "/v1/auth/session", tag: "Authentication", summary: "Current session." },
  { method: "get", path: "/v1/campaigns/preview/{mint}", tag: "Campaign", summary: "Validate and preview a mint before registration." },
  { method: "post", path: "/v1/campaigns", tag: "Campaign", summary: "Register a campaign. Requires a REGISTER_CAMPAIGN proof bound to the mint and on-chain creator evidence.", auth: "proof", body: CreateCampaignRequest },
  { method: "get", path: "/v1/campaigns", tag: "Campaign", summary: "Campaigns owned by the signed-in wallet.", auth: "session" },
  { method: "get", path: "/v1/campaigns/{id}", tag: "Campaign", summary: "Private campaign view with state history and audit log.", auth: "session" },
  { method: "patch", path: "/v1/campaigns/{id}/settings", tag: "Campaign", summary: "Update settings (audited).", auth: "session", body: CampaignSettingsInput },
  { method: "post", path: "/v1/campaigns/{id}/pause", tag: "Campaign", summary: "Pause future distributions.", auth: "session" },
  { method: "post", path: "/v1/campaigns/{id}/resume", tag: "Campaign", summary: "Resume a paused campaign.", auth: "session" },
  { method: "post", path: "/v1/campaigns/{id}/close", tag: "Campaign", summary: "Close an idle campaign.", auth: "session" },
  { method: "get", path: "/v1/campaigns/{id}/ledger", tag: "Campaign", summary: "Vault ledger (JSON or CSV export).", auth: "session", query: ["cursor", "limit", "format"] },
  { method: "post", path: "/v1/launch/validate", tag: "Launch", summary: "Validate token launch fields.", body: LaunchValidateRequest },
  { method: "post", path: "/v1/launch/metadata", tag: "Launch", summary: "Upload image + metadata (multipart). Requires configured metadata storage.", auth: "session" },
  { method: "get", path: "/v1/pairs", tag: "Launch", summary: "Pair tokens a new coin can be launched with besides SOL: the checked and approved pairs, and the pairs not offered with the reason. Empty while pairing is off." },
  { method: "post", path: "/v1/launch/prepare", tag: "Launch", summary: "Build the unsigned Pump create_v2 transaction for the user's wallet to sign. Optional quoteMint: an approved pair from /v1/pairs.", auth: "session" },
  { method: "post", path: "/v1/launch/confirm", tag: "Launch", summary: "Verify the finalized creation transaction.", auth: "session" },
  { method: "post", path: "/v1/recipients/enroll", tag: "Recipient", summary: "Opt in to distributions with an ENROLL_RECIPIENT proof.", auth: "proof" },
  { method: "post", path: "/v1/recipients/opt-out", tag: "Recipient", summary: "Opt out with an OPT_OUT_RECIPIENT proof.", auth: "proof" },
  { method: "get", path: "/v1/recipients/eligibility", tag: "Recipient", summary: "Eligibility per campaign with exclusion reasons.", query: ["address"] },
  { method: "post", path: "/v1/webhooks/helius", tag: "Internal", summary: "Helius webhook ingestion (Authorization header). Signatures are re-verified against RPC.", auth: "webhook" },
  { method: "get", path: "/v1/admin/overview", tag: "Admin", summary: "Operator overview.", auth: "admin" },
  { method: "get", path: "/v1/admin/campaigns", tag: "Admin", summary: "Inspect campaigns.", auth: "admin" },
  { method: "get", path: "/v1/admin/campaigns/{id}/accounting", tag: "Admin", summary: "Books vs. chain for one campaign.", auth: "admin" },
  { method: "get", path: "/v1/admin/jobs", tag: "Admin", summary: "Queues, recent jobs, dead-letter queue.", auth: "admin" },
  { method: "get", path: "/v1/admin/security", tag: "Admin", summary: "Failed authentications, signer rejections, audit log.", auth: "admin" },
  { method: "get", path: "/v1/admin/switches", tag: "Admin", summary: "Emergency switches.", auth: "admin" },
  { method: "post", path: "/v1/admin/switches", tag: "Admin", summary: "Set an emergency switch (audited).", auth: "admin" },
  { method: "post", path: "/v1/admin/campaigns/{id}/pause", tag: "Admin", summary: "Pause a campaign.", auth: "admin" },
  { method: "post", path: "/v1/admin/campaigns/{id}/listing", tag: "Admin", summary: "Owner only: take a coin out of the site's lists, or put it back. Its page, its vault and the totals are unchanged.", auth: "admin" },
  { method: "post", path: "/v1/admin/wallets/{address}/review", tag: "Admin", summary: "Flag or clear a wallet after manual review.", auth: "admin" },
];

const SECURITY: Record<NonNullable<Route["auth"]>, Array<Record<string, string[]>>> = {
  session: [{ sessionCookie: [] }],
  admin: [{ adminCookie: [] }],
  webhook: [{ webhookAuthorization: [] }],
  proof: [],
};

export function openApiDocument(serverUrl: string): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const route of ROUTES) {
    const parameters = [
      ...[...route.path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: "path", required: true, schema: { type: "string" } })),
      ...(route.query ?? []).map((name) => ({ name, in: "query", required: false, schema: { type: "string" } })),
    ];
    paths[route.path] = {
      ...(paths[route.path] ?? {}),
      [route.method]: {
        tags: [route.tag],
        summary: route.summary,
        ...(parameters.length ? { parameters } : {}),
        ...(route.body ? { requestBody: { required: true, content: { "application/json": { schema: z.toJSONSchema(route.body, { unrepresentable: "any", io: "input" }) } } } } : {}),
        ...(route.auth && SECURITY[route.auth].length ? { security: SECURITY[route.auth] } : {}),
        responses: {
          "200": { description: "Success. Amounts are integer strings in base units (lamports or token base units)." },
          "400": { description: "Validation error." },
          ...(route.auth ? { "401": { description: "Not authenticated or invalid proof." }, "403": { description: "Not permitted." } } : {}),
          "429": { description: "Rate limited." },
        },
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "HOLDERFLOW API",
      version: "0.1.0",
      description:
        "All on-chain amounts are decimal strings of integers in base units. Proof-authenticated requests carry `proof: { address, message, signature }`, where `message` is a challenge from POST /v1/auth/challenge signed by the wallet (base58 ed25519 signature). Session requests use an httpOnly cookie plus the `x-hf-csrf: 1` header on non-GET requests.",
    },
    servers: [{ url: serverUrl }],
    paths,
    components: {
      securitySchemes: {
        sessionCookie: { type: "apiKey", in: "cookie", name: "hf_session" },
        adminCookie: { type: "apiKey", in: "cookie", name: "hf_admin" },
        webhookAuthorization: { type: "apiKey", in: "header", name: "authorization" },
      },
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.stdout.write(`${JSON.stringify(openApiDocument(process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000"), null, 2)}\n`);
}
