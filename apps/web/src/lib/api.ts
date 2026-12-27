/**
 * True for a deployment that is X Layer only: no Solana section, and the X Layer API served by
 * the site itself on the same domain (see src/app/v1/x). Set at build time.
 */
export const XLAYER_ONLY = process.env.NEXT_PUBLIC_XLAYER_ONLY === "1";
/** Where the API is. Empty means this site's own domain. */
export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? (XLAYER_ONLY ? "" : "http://localhost:4000");
export const NETWORK = process.env.NEXT_PUBLIC_SOLANA_NETWORK ?? "devnet";
/**
 * How this deployment chooses recipients (RECIPIENT_MODE on the server): true when every holder
 * of a campaign's token is paid automatically, false when only enrolled wallets are.
 */
export const PAYS_HOLDERS = process.env.NEXT_PUBLIC_RECIPIENT_MODE === "holders";
/** True when nothing is handed out: each vault buys its token, keeps it locked and burns it (RECIPIENT_MODE=burn). */
export const BURNS = process.env.NEXT_PUBLIC_RECIPIENT_MODE === "burn";
/** The platform's main token; its vault is the central vault. Empty until it is set on the server. */
export const MAIN_TOKEN_MINT = process.env.NEXT_PUBLIC_MAIN_TOKEN_MINT ?? "";
/** Basis points of every other coin's creator fees that the lock button sends to the central vault. */
export const CENTRAL_SHARE_BPS = Number(process.env.NEXT_PUBLIC_CENTRAL_FEE_SHARE_BPS ?? "2000") || 0;
/** Whether a creator can close a campaign and be paid what is left in its vault (CREATOR_REFUNDS_ENABLED on the server). */
export const CREATOR_REFUNDS = process.env.NEXT_PUBLIC_CREATOR_REFUNDS === "true";
export const RPC_URL = process.env.NEXT_PUBLIC_SOLANA_RPC_URL ?? "https://api.devnet.solana.com";
/**
 * The RPC endpoints a visitor's browser asks in "Check it yourself", in order; the first that
 * answers is used for the whole reading. Solana's own public mainnet endpoint refuses browsers
 * (403), so on mainnet a public endpoint that answers them comes first. Set
 * NEXT_PUBLIC_VERIFY_RPC_URLS (comma-separated) to choose others; next.config.ts allows the same list.
 */
export const VERIFY_RPC_URLS: string[] = [
  ...new Set([
    ...(process.env.NEXT_PUBLIC_VERIFY_RPC_URLS || (NETWORK === "mainnet-beta" ? "https://solana-rpc.publicnode.com" : ""))
      .split(",")
      .map((url) => url.trim())
      .filter((url) => /^https:\/\//.test(url)),
    RPC_URL,
  ]),
];

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** JSON fetch against the HOLDERFLOW API. Sends the session cookie and the CSRF header on writes. */
export async function api<T>(path: string, init: { method?: "GET" | "POST" | "PATCH"; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const method = init.method ?? "GET";
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method,
      credentials: "include",
      signal: init.signal,
      headers: { ...(init.body !== undefined ? { "content-type": "application/json" } : {}), ...(method !== "GET" ? { "x-hf-csrf": "1" } : {}) },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    throw new ApiError(0, "NETWORK", "The API is unreachable. Check your connection and try again.");
  }
  const text = await response.text();
  const payload = text ? (JSON.parse(text) as { error?: { code: string; message: string; details?: unknown } }) : {};
  if (!response.ok) {
    throw new ApiError(response.status, payload.error?.code ?? "UNKNOWN", payload.error?.message ?? `Request failed (${response.status}).`, payload.error?.details);
  }
  return payload as T;
}

export const solscanTx = (signature: string) => `https://solscan.io/tx/${signature}${NETWORK === "mainnet-beta" ? "" : `?cluster=${NETWORK === "localnet" ? "custom" : NETWORK}`}`;
export const solscanAccount = (address: string) => `https://solscan.io/account/${address}${NETWORK === "mainnet-beta" ? "" : `?cluster=${NETWORK === "localnet" ? "custom" : NETWORK}`}`;
