import type { NextConfig } from "next";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

// One .env at the repository root serves every app in development.
const rootEnv = resolve(process.cwd(), "../../.env");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const api = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
const rpc = process.env.NEXT_PUBLIC_SOLANA_RPC_URL ?? "https://api.devnet.solana.com";
// Where a visitor's browser reads Solana for "Check it yourself" (see VERIFY_RPC_URLS in src/lib/api.ts). Origins only.
const verifyRpc = (process.env.NEXT_PUBLIC_VERIFY_RPC_URLS || (process.env.NEXT_PUBLIC_SOLANA_NETWORK === "mainnet-beta" ? "https://solana-rpc.publicnode.com" : ""))
  .split(",")
  .map((url) => url.trim())
  .filter((url) => /^https:\/\//.test(url))
  .map((url) => new URL(url).origin)
  .join(" ");
const dev = process.env.NODE_ENV !== "production";
const wss = (url: string) => url.replace(/^http/, "ws");

// Wallets inject from extensions, so no third-party script origins are needed.
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  // blob: is needed for the picture preview on the launch form, which shows the file the creator just chose.
  "img-src 'self' data: blob: https:",
  "font-src 'self'",
  `connect-src 'self' ${api} ${rpc} ${wss(rpc)}${verifyRpc ? ` ${verifyRpc}` : ""}${dev ? " ws://localhost:*" : ""}`,
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ["@holderflow/ui", "@holderflow/config", "@holderflow/core", "@holderflow/types", "@holderflow/dam", "@holderflow/xlayer"],
  /**
   * Addresses from before the rebuild keep working. A token's page used to be /coin/<mint>, and
   * that address is written into on-chain metadata as the token's website, so it must lead to
   * the same token for good. Temporary (307) for now, so nothing is cached by browsers while the
   * rebuild is under review; switch to `permanent: true` once it is live.
   */
  async redirects() {
    const to = (source: string, destination: string) => ({ source, destination, permanent: false });
    return [
      to("/explore", "/river"),
      to("/my-village", "/my-dams"),
      to("/central", "/big-dam"),
      to("/blueprint", "/how-it-works"),
      to("/coin/:mint/block/:number(\\d+)", "/dam/:mint/receipt/legacy-:number"),
      to("/coin/:mint", "/dam/:mint"),
      // Pages about recipients of distributions: nothing is handed out, so they lead to the dams.
      to("/enroll", "/river"),
      to("/leaderboard", "/race"),
      to("/analytics", "/river"),
      to("/network", "/river"),
      to("/wallet/:address", "/river"),
      to("/docs/igloo", "/docs/dam"),
      ...["introduction", "how-it-works", "registering", "creator-fees", "vault", "distribution", "enrollment", "eligibility", "analytics", "troubleshooting"].map((slug) => to(`/docs/${slug}`, "/docs")),
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
        ],
      },
    ];
  },
};

export default config;
