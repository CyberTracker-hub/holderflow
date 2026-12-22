import { PublicKey, type AccountInfo, type Connection } from "@solana/web3.js";

export interface TrimmedAccount {
  owner: string;
  lamports: number;
  /** Full length of the account's data. */
  len: number;
  /** The data up to its last non-zero byte, base64. */
  head: string;
}

/**
 * TEST ONLY. A connection that answers account lookups from a recorded set and nothing else,
 * so code that builds instructions with Pump's SDK can be run against real mainnet state
 * without a network. Any account outside the set is a test error, not an empty account.
 */
export function offlineConnection(accounts: Record<string, TrimmedAccount | null>, options: { onMissing?: (address: string) => void } = {}): Connection {
  const info = (key: PublicKey): AccountInfo<Buffer> | null => {
    const address = key.toBase58();
    if (!(address in accounts)) {
      // Used once, by hand, to find out which accounts a code path reads before recording them.
      if (options.onMissing) {
        options.onMissing(address);
        return null;
      }
      throw new Error(`offline connection: account ${address} was not recorded`);
    }
    const a = accounts[address];
    if (!a) return null;
    const data = Buffer.alloc(a.len);
    Buffer.from(a.head, "base64").copy(data);
    return { owner: new PublicKey(a.owner), lamports: a.lamports, data, executable: false, rentEpoch: 0 };
  };
  const connection = {
    commitment: "confirmed",
    rpcEndpoint: "offline",
    getAccountInfo: async (key: PublicKey) => info(key),
    getMultipleAccountsInfo: async (keys: PublicKey[]) => keys.map(info),
    getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 }),
  };
  return connection as unknown as Connection;
}
