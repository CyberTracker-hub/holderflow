import { encodeFunctionData, getAddress, zeroAddress, type Address, type Hex } from "viem";
import { DEAD_ADDRESS, ERC20_ABI, FLAP_XLAYER, PORTAL_TRADE_ABI, XLAYER, decodeQuote, minOutput, quoteRequest, readCurve, type CurveStatus, type EthCall } from "./index";

/**
 * The Big DAM as a vault the server runs, the way the central vault runs on Igloo: OKB comes in
 * from the tax of every token launched here, and the vault buys DAM.FUN's main token with it and
 * burns what it bought.
 *
 * The vault's key can sign exactly two things, and this file is where both are built:
 *
 *   BUY   OKB to Flap's Portal, for the main token, with a minimum amount out.
 *   BURN  the main token to the dead address.
 *
 * The signing service builds the transaction itself from these few numbers. It is never handed
 * a transaction to sign, so there is nothing to smuggle into one: no other recipient, no other
 * token, no other contract.
 */
export type VaultIntent = { kind: "BUY"; amountWei: bigint; minTokensOut: bigint } | { kind: "BURN"; amount: bigint };

/** What the chain needs besides the intent. Chosen by the worker, bounded by the signer. */
export interface TxEnvelope {
  nonce: number;
  gas: bigint;
  gasPrice: bigint;
}

export interface VaultTx {
  chainId: number;
  to: Address;
  data: Hex;
  value: bigint;
}

/** The one transaction an intent stands for. */
export function buildVaultTx(intent: VaultIntent, mainToken: string): VaultTx {
  const token = getAddress(mainToken);
  if (intent.kind === "BUY") {
    if (intent.amountWei <= 0n) throw new Error("A buy must spend more than nothing.");
    if (intent.minTokensOut <= 0n) throw new Error("A buy must name the least it accepts.");
    return {
      chainId: XLAYER.id,
      to: FLAP_XLAYER.portal,
      value: intent.amountWei,
      data: encodeFunctionData({ abi: PORTAL_TRADE_ABI, functionName: "swapExactInput", args: [{ inputToken: zeroAddress, outputToken: token, inputAmount: intent.amountWei, minOutputAmount: intent.minTokensOut, permitData: "0x" }] }),
    };
  }
  if (intent.amount <= 0n) throw new Error("A burn must burn more than nothing.");
  return { chainId: XLAYER.id, to: token, value: 0n, data: encodeFunctionData({ abi: ERC20_ABI, functionName: "transfer", args: [DEAD_ADDRESS, intent.amount] }) };
}

/* ─────────────── The pass: what the worker does each time it looks ─────────────── */

export interface BuybackConfig {
  /** DAM.FUN's main token. Null: there is nothing to buy yet, and the vault only gathers. */
  mainToken: string | null;
  /** Kept in the vault for network fees, never spent on a buy. */
  gasReserveWei: bigint;
  /** No buy below this: a buy smaller than its own fee helps nobody. */
  minBuyWei: bigint;
  /** No single buy above this, so one buy cannot move the price much. */
  maxBuyWei: bigint;
  /** How much the price may move between the quote and the buy. */
  slippageBps: number;
  /** The share of what comes in that is spent on buying and burning. The rest stays in the vault. */
  shareBps: number;
}

export type VaultActionKind = "BUY" | "BURN";
export interface VaultAction {
  id: string;
  kind: VaultActionKind;
  token: string;
  /** OKB spent, for a buy. */
  okbWei: bigint;
  /** Tokens bought (the quote's minimum until it lands), or tokens burned. */
  tokens: bigint;
  txHash: string;
  status: "SENT" | "LANDED" | "FAILED";
  atMs: number;
}

/** What the pass needs from X Layer. All of it is a plain RPC call. */
export interface VaultChain {
  call: EthCall;
  callAs(to: Address, data: Hex, from: Address): Promise<Hex>;
  balance(address: Address): Promise<bigint>;
  /** The next nonce counting transactions still waiting, and the next one counting only landed ones. */
  nonces(address: Address): Promise<{ pending: number; landed: number }>;
  gasPrice(): Promise<bigint>;
  estimateGas(tx: { from: Address; to: Address; data: Hex; value: bigint }): Promise<bigint>;
  send(raw: Hex): Promise<Hex>;
  /** True: landed and succeeded. False: landed and reverted. Null: not landed yet. */
  receipt(hash: Hex): Promise<boolean | null>;
}

export interface VaultSigner {
  /** The vault's address. Null: no vault has been made yet. */
  address(): Promise<string | null>;
  sign(intent: VaultIntent, envelope: TxEnvelope): Promise<Hex>;
}

export interface VaultStore {
  /** Actions that were sent and whose outcome is not known yet. */
  open(): Promise<VaultAction[]>;
  record(action: Omit<VaultAction, "id">): Promise<VaultAction>;
  settle(id: string, status: "LANDED" | "FAILED"): Promise<void>;
  /** OKB spent on buys that were sent and have not failed. */
  spentWei(): Promise<bigint>;
}

export type PassResult =
  | { did: "NOTHING"; reason: string }
  | { did: "WAITING"; reason: string; txHash: string }
  | { did: "BOUGHT"; okbWei: bigint; minTokens: bigint; txHash: string }
  | { did: "BURNED"; tokens: bigint; txHash: string };

const ERC20_BALANCE = (owner: Address) => encodeFunctionData({ abi: ERC20_ABI, functionName: "balanceOf", args: [owner] });
const NOT_TRADABLE: Record<Exclude<CurveStatus, "TRADABLE">, string> = {
  DEX: "The main token has left Flap's curve for the exchange. Buying there is not built, so the vault gathers and waits.",
  INVALID: "Flap's Portal does not know the main token.",
  IN_DUEL: "The main token is in a duel on Flap and cannot be bought right now.",
  KILLED: "The main token is closed on Flap.",
  STAGED: "The main token has not opened for trading yet.",
};

/**
 * One look at the vault, and at most one transaction. Called on a timer.
 *
 * Order matters and is the same every time: first settle what was sent before, then burn any
 * main token the vault holds, and only then buy more. So tokens never pile up unburned, and
 * nothing new is sent while something old is still unconfirmed.
 */
export async function runBuybackPass(deps: { chain: VaultChain; signer: VaultSigner; store: VaultStore; config: BuybackConfig; now: () => number }): Promise<PassResult> {
  const { chain, signer, store, config } = deps;
  const address = await signer.address();
  if (!address) return { did: "NOTHING", reason: "No vault has been made yet." };
  const vault = getAddress(address);

  // 1. What was sent before.
  for (const action of await store.open()) {
    const outcome = await chain.receipt(action.txHash as Hex);
    if (outcome === null) return { did: "WAITING", reason: "An earlier transaction has not landed yet.", txHash: action.txHash };
    await store.settle(action.id, outcome ? "LANDED" : "FAILED");
  }
  // A transaction this process does not know about is still waiting: never send on top of it.
  const nonces = await chain.nonces(vault);
  if (nonces.pending !== nonces.landed) return { did: "NOTHING", reason: "The vault has a transaction waiting on X Layer. Nothing new is sent until it lands." };

  if (!config.mainToken) return { did: "NOTHING", reason: "No main token is set, so the vault only gathers." };
  const token = getAddress(config.mainToken);
  const gasPrice = await chain.gasPrice();
  const envelope = async (tx: VaultTx): Promise<TxEnvelope> => {
    const estimate = await chain.estimateGas({ from: vault, to: tx.to, data: tx.data, value: tx.value });
    // A third on top of the estimate: enough for the state to shift a little, far below the signer's ceiling.
    return { nonce: nonces.landed, gas: (estimate * 13n) / 10n, gasPrice: (gasPrice * 12n) / 10n };
  };

  // 2. Burn what the vault holds.
  const heldRaw = await chain.call(token, ERC20_BALANCE(vault));
  const held = heldRaw === "0x" ? 0n : BigInt(heldRaw);
  if (held > 0n) {
    const intent: VaultIntent = { kind: "BURN", amount: held };
    const raw = await signer.sign(intent, await envelope(buildVaultTx(intent, token)));
    const txHash = await chain.send(raw);
    await store.record({ kind: "BURN", token, okbWei: 0n, tokens: held, txHash, status: "SENT", atMs: deps.now() });
    return { did: "BURNED", tokens: held, txHash };
  }

  // 3. Buy.
  const balance = await chain.balance(vault);
  const spendable = balance > config.gasReserveWei ? balance - config.gasReserveWei : 0n;
  // Of everything that has come in (what is here now plus what was already spent on buys), the share for buying,
  // less what was already spent. With a share of 100% this is simply what is here.
  const spent = await store.spentWei();
  const allowance = ((spendable + spent) * BigInt(config.shareBps)) / 10_000n - spent;
  let amount = allowance < spendable ? allowance : spendable;
  if (amount > config.maxBuyWei) amount = config.maxBuyWei;
  if (amount < config.minBuyWei) return { did: "NOTHING", reason: "Not enough has gathered for a buy yet." };

  const curve = await readCurve(chain.call, token);
  if (!curve) return { did: "NOTHING", reason: "Flap's Portal did not answer for the main token." };
  if (curve.status !== "TRADABLE") return { did: "NOTHING", reason: NOT_TRADABLE[curve.status] };
  if (!curve.quoteIsNative) return { did: "NOTHING", reason: "The main token is not priced in OKB." };
  const request = quoteRequest("BUY", token, amount);
  const expected = decodeQuote(await chain.callAs(request.to, request.data, vault));
  const minTokensOut = minOutput(expected, config.slippageBps);
  if (minTokensOut <= 0n) return { did: "NOTHING", reason: "The Portal quoted nothing for this buy." };
  const intent: VaultIntent = { kind: "BUY", amountWei: amount, minTokensOut };
  const raw = await signer.sign(intent, await envelope(buildVaultTx(intent, token)));
  const txHash = await chain.send(raw);
  await store.record({ kind: "BUY", token, okbWei: amount, tokens: minTokensOut, txHash, status: "SENT", atMs: deps.now() });
  return { did: "BOUGHT", okbWei: amount, minTokens: minTokensOut, txHash };
}

/* ─────────────── X Layer and the signer, over HTTP ─────────────── */

/** The chain the pass needs, over JSON-RPC. A call that fails throws: the pass then does nothing this time. */
export function rpcVaultChain(rpcUrl: string, fetchImpl: typeof fetch = fetch): VaultChain {
  let id = 0;
  const rpc = async <T>(method: string, params: unknown[]): Promise<T> => {
    const response = await fetchImpl(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }), signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`X Layer answered ${response.status} to ${method}`);
    const body = (await response.json()) as { result?: T; error?: { message?: string } };
    if (body.error) throw new Error(`X Layer refused ${method}: ${body.error.message ?? "no reason given"}`);
    return body.result as T;
  };
  const count = async (address: Address, tag: "pending" | "latest") => Number(BigInt(await rpc<string>("eth_getTransactionCount", [address, tag])));
  return {
    call: async (to, data) => (await rpc<Hex | null>("eth_call", [{ to, data }, "latest"])) ?? "0x",
    callAs: async (to, data, from) => (await rpc<Hex | null>("eth_call", [{ to, data, from }, "latest"])) ?? "0x",
    balance: async (address) => BigInt(await rpc<string>("eth_getBalance", [address, "latest"])),
    nonces: async (address) => ({ pending: await count(address, "pending"), landed: await count(address, "latest") }),
    gasPrice: async () => BigInt(await rpc<string>("eth_gasPrice", [])),
    estimateGas: async (tx) => BigInt(await rpc<string>("eth_estimateGas", [{ from: tx.from, to: tx.to, data: tx.data, value: `0x${tx.value.toString(16)}` }])),
    send: (raw) => rpc<Hex>("eth_sendRawTransaction", [raw]),
    receipt: async (hash) => {
      const receipt = await rpc<{ status?: string } | null>("eth_getTransactionReceipt", [hash]);
      return receipt?.status ? BigInt(receipt.status) === 1n : null;
    },
  };
}

/** The signing service's X Layer vault. The access token is the one the application already holds for the signer. */
export function remoteVaultSigner(serviceUrl: string, token: string, fetchImpl: typeof fetch = fetch): VaultSigner {
  const base = serviceUrl.replace(/\/+$/, "");
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  return {
    address: async () => {
      const response = await fetchImpl(`${base}/v1/x/vault`, { headers, signal: AbortSignal.timeout(10_000) });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`The signer answered ${response.status} when asked for the vault.`);
      return ((await response.json()) as { address: string }).address;
    },
    sign: async (intent, envelope) => {
      const body = { intent: intent.kind === "BUY" ? { kind: "BUY", amountWei: intent.amountWei.toString(), minTokensOut: intent.minTokensOut.toString() } : { kind: "BURN", amount: intent.amount.toString() }, nonce: envelope.nonce, gas: envelope.gas.toString(), gasPrice: envelope.gasPrice.toString() };
      const response = await fetchImpl(`${base}/v1/x/sign`, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
      if (!response.ok) {
        const reason = ((await response.json().catch(() => ({}))) as { error?: string }).error;
        throw new Error(`The signer refused: ${reason ?? response.status}`);
      }
      return ((await response.json()) as { transaction: Hex }).transaction;
    },
  };
}
