import type { XLayerApi, XLayerToken } from "./routes";

/**
 * The register of launches, kept in a Supabase table and reached over its REST interface. No
 * database driver and no connection pool: one HTTPS request per read or write, which is what a
 * serverless function wants.
 *
 * The key is the project's secret (service role) key. It stays on the server: the table has row
 * level security on and no policy, so the public key can do nothing with it.
 */
interface Row {
  address: string;
  creator: string;
  name: string;
  symbol: string;
  meta: string;
  tax_buy_bps: number;
  tax_sell_bps: number;
  tx_hash: string;
  first_buy_wei: string;
  created_at: string;
}

export class StoreUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StoreUnavailable";
  }
}

const TABLE = "xlayer_tokens";
const toToken = (row: Row): XLayerToken => ({ address: row.address, creator: row.creator, name: row.name, symbol: row.symbol, meta: row.meta, taxBuyBps: row.tax_buy_bps, taxSellBps: row.tax_sell_bps, txHash: row.tx_hash, firstBuyWei: row.first_buy_wei, createdAtMs: Date.parse(row.created_at), simulated: false });

export function supabaseStore(url: string, secretKey: string, fetchImpl: typeof fetch = fetch): XLayerApi["store"] {
  const base = `${url.replace(/\/+$/, "")}/rest/v1/${TABLE}`;
  const headers = { apikey: secretKey, authorization: `Bearer ${secretKey}`, "content-type": "application/json" };
  const read = async (query: string): Promise<Row[]> => {
    let response: Response;
    try {
      response = await fetchImpl(`${base}?select=*&${query}`, { headers });
    } catch {
      throw new StoreUnavailable("The register's database could not be reached.");
    }
    if (!response.ok) throw new StoreUnavailable(`The register's database answered ${response.status}.`);
    return (await response.json()) as Row[];
  };
  // Only ever called with an address or a hash the routes have already checked; encoded all the same.
  const value = (text: string) => encodeURIComponent(text);
  return {
    list: async () => (await read("order=created_at.desc&limit=500")).map(toToken),
    get: async (address) => {
      const rows = await read(`address=ilike.${value(address)}&limit=1`);
      return rows[0] ? toToken(rows[0]) : null;
    },
    byHash: async (hash) => {
      const rows = await read(`tx_hash=eq.${value(hash)}&limit=1`);
      return rows[0] ? toToken(rows[0]) : null;
    },
    put: async (token) => {
      const row = { address: token.address, creator: token.creator, name: token.name, symbol: token.symbol, meta: token.meta, tax_buy_bps: token.taxBuyBps, tax_sell_bps: token.taxSellBps, tx_hash: token.txHash, first_buy_wei: token.firstBuyWei };
      let response: Response;
      try {
        // A launch that is already listed stays as it was first written.
        response = await fetchImpl(`${base}?on_conflict=address`, { method: "POST", headers: { ...headers, prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify(row) });
      } catch {
        throw new StoreUnavailable("The register's database could not be reached.");
      }
      if (!response.ok) throw new StoreUnavailable(`The register's database answered ${response.status}.`);
    },
  };
}

/** The store of a deployment whose database is not connected: every read and write says so. */
export function missingStore(): XLayerApi["store"] {
  const fail = async (): Promise<never> => {
    throw new StoreUnavailable("The register's database is not connected on this deployment.");
  };
  return { list: fail, get: fail, byHash: fail, put: fail };
}
