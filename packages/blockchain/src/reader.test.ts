import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_TRANSACTION_VERSION, Web3ChainReader } from "./reader";

/**
 * A stand-in RPC node that behaves like mainnet does for a version 1 transaction: it refuses
 * the request with -32015 unless the client says it can read version 1, and otherwise answers
 * with the JSON shape a real node returns (taken from a finalized mainnet transaction on
 * 2026-12-21: header, accountKeys, instructions, recentBlockhash, transactionConfig).
 */
const payer = Keypair.generate().publicKey.toBase58();
const receiver = Keypair.generate().publicKey.toBase58();
const SYSTEM = "11111111111111111111111111111111";
const signature = bs58.encode(new Uint8Array(64).fill(7));
const asked: number[] = [];
let server: Server;
let url = "";

const versionOne = {
  blockTime: 1_797_870_000,
  slot: 480_900_000,
  transactionIndex: 12,
  version: 1,
  meta: {
    computeUnitsConsumed: 150,
    costUnits: 1_500,
    err: null,
    fee: 5_000,
    innerInstructions: [],
    loadedAddresses: { readonly: [], writable: [] },
    logMessages: [],
    postBalances: [994_995_000, 5_000_000, 1],
    postTokenBalances: [],
    preBalances: [1_000_000_000, 0, 1],
    preTokenBalances: [],
    rewards: [],
    status: { Ok: null },
  },
  transaction: {
    signatures: [signature],
    message: {
      accountKeys: [payer, receiver, SYSTEM],
      header: { numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1, numRequiredSignatures: 1 },
      instructions: [{ accounts: [0, 1], data: bs58.encode(Uint8Array.from([2, 0, 0, 0, 64, 75, 76, 0, 0, 0, 0, 0])), programIdIndex: 2, stackHeight: 1 }],
      recentBlockhash: SYSTEM,
      transactionConfig: { computeUnitLimit: 212_000, heapSize: null, loadedAccountsDataSizeLimit: null, priorityFee: null },
    },
  },
};

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const call = JSON.parse(Buffer.concat(chunks).toString()) as { id: unknown; method: string; params: [string, { maxSupportedTransactionVersion?: number }] };
      const ceiling = call.params[1]?.maxSupportedTransactionVersion ?? -1;
      asked.push(ceiling);
      const body =
        call.method !== "getTransaction"
          ? { jsonrpc: "2.0", id: call.id, error: { code: -32601, message: "Method not found" } }
          : ceiling < 1
            ? { jsonrpc: "2.0", id: call.id, error: { code: -32015, message: 'Transaction version (1) is not supported by the requesting client. Please try the request again with the following configuration parameter: "maxSupportedTransactionVersion": 1' } }
            : { jsonrpc: "2.0", id: call.id, result: versionOne };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe("Web3ChainReader.getTransaction", () => {
  it("reads a version 1 transaction instead of being refused by the node", async () => {
    const facts = await new Web3ChainReader(url).getTransaction(signature);
    expect(asked).toEqual([MAX_TRANSACTION_VERSION]);
    expect(MAX_TRANSACTION_VERSION).toBeGreaterThanOrEqual(1);
    expect(facts).not.toBeNull();
    expect(facts!.err).toBeNull();
    expect(facts!.feeLamports).toBe(5_000n);
    expect(facts!.accountKeys).toEqual([payer, receiver, SYSTEM]);
    expect(facts!.signers).toEqual([payer]);
    // The receiver's balance change is what deposit detection reads.
    expect(facts!.postBalances[1]! - facts!.preBalances[1]!).toBe(5_000_000n);
    expect(facts!.instructions).toHaveLength(1);
    expect(facts!.instructions[0]!.programId).toBe(SYSTEM);
    expect(facts!.instructions[0]!.accounts).toEqual([payer, receiver]);
  });
});
