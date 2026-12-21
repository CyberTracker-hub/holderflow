/**
 * LOCAL PIPELINE RUN — exercises the real engine end to end against an in-process
 * Solana VM (LiteSVM) and writes the results into the database at DATABASE_URL.
 *
 * What is real: PostgreSQL, the ledger, the state machine, the signing core and its
 * policies, SPL Token program execution, every balance and signature shown afterwards.
 * What is a fixture: the chain is a local VM (signatures do not exist on any public
 * cluster), the venue is WrapFixtureAdapter (wraps SOL 1:1), the token is wrapped SOL,
 * and Pump state is stubbed. Run it only with NEXT_PUBLIC_SOLANA_NETWORK=localnet.
 *
 *   DATABASE_URL=… pnpm --filter @holderflow/testing run local-pipeline
 */
import { SigningCore, type PumpState } from "@holderflow/blockchain";
import { LiteSvmChainReader, MEMO_PROGRAM_ID, MemoryKeyStore, MemorySpendLog, PUMP_STATE_NOT_PUMP, WrapFixtureAdapter, sendTestTransaction } from "@holderflow/blockchain/testing";
import { createDb } from "@holderflow/database";
import { DEFAULT_LIMITS, MemoryEventPublisher, computeCampaignAnalytics, enrollRecipient, ingestSignature, registerCampaign, runCampaignRound, snapshotRecipientBalances, type EngineContext } from "@holderflow/engine";
import { DEFAULT_CAMPAIGN_SETTINGS, RISK_DISCLOSURE_VERSION } from "@holderflow/types";
import { NATIVE_MINT } from "@solana/spl-token";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");
if ((process.env.NEXT_PUBLIC_SOLANA_NETWORK ?? "localnet") !== "localnet") throw new Error("Refusing to write local-VM data into a database configured for a public network.");

const SOL = 1_000_000_000n;
const db = createDb(url);
const clock = { ms: Date.now() - 3 * 86_400_000 };
const reader = new LiteSvmChainReader(() => clock.ms);
const creator = Keypair.generate();
const signer = new SigningCore({
  reader,
  keys: new MemoryKeyStore(),
  spendLog: new MemorySpendLog(),
  limits: { maxLamportsPerTransaction: 2n * SOL, maxLamportsPerDay: 50n * SOL, maxPriorityFeeMicroLamports: 200_000n, maxComputeUnits: 1_400_000, allowedVenuePrograms: new Set([MEMO_PROGRAM_ID.toBase58()]) },
  killSwitch: () => false,
  audit: () => {},
  now: () => clock.ms,
});
const sleep = async () => reader.advanceBlocks(200);
const pump: PumpState = { ...PUMP_STATE_NOT_PUMP, venue: "PUMP_BONDING_CURVE", bondingCurve: "LocalFixtureCurve", quoteIsSol: true, quoteMint: null, creator: creator.publicKey.toBase58() };
const ctx: EngineContext = {
  db,
  reader,
  signer,
  adapters: [new WrapFixtureAdapter({ reader, signer, sleep }, () => clock.ms)],
  events: new MemoryEventPublisher(),
  limits: { ...DEFAULT_LIMITS, operationalReserveLamports: SOL / 50n, globalMaxRoundLamports: SOL, globalMaxDailyLamports: 10n * SOL, maxSlippageBps: 300n, maxPriceImpactBps: 500n, maxPriorityFeeMicroLamports: 200_000n },
  network: "localnet",
  executionBlocks: async () => [],
  readPumpState: async () => pump,
  now: () => new Date(clock.ms),
  sleep,
  logger: { info: () => {}, warn: (o, m) => console.warn(m, o), error: (o, m) => console.error(m, o) },
};

const existing = await db.campaign.findUnique({ where: { mint: NATIVE_MINT.toBase58() } });
if (existing) throw new Error("A campaign for the local test token already exists in this database. Use a fresh database.");

const { campaignId, vaultAddress } = await registerCampaign(ctx, {
  mint: NATIVE_MINT.toBase58(),
  creatorWallet: creator.publicKey.toBase58(),
  settings: { ...DEFAULT_CAMPAIGN_SETTINGS, intervalSeconds: 60, maxRecipientsPerRound: 40, eligibility: { minTransactionCount: 0, minWalletAgeDays: 0, activeWithinDays: 0 } },
  riskDisclosureVersion: RISK_DISCLOSURE_VERSION,
});
// The wrapped-SOL mint has no on-chain metadata; give the local run a recognisable label.
await db.token.update({ where: { mint: NATIVE_MINT.toBase58() }, data: { name: "Local test token (wrapped SOL)", symbol: "LOCALTEST" } });
console.log(`campaign ${campaignId}, vault ${vaultAddress}`);

const funder = Keypair.generate();
reader.svm.airdrop(funder.publicKey, 100n * SOL);
const rounds = [18, 11, 14];
for (const [index, count] of rounds.entries()) {
  for (let i = 0; i < count; i++) await enrollRecipient(ctx, { address: Keypair.generate().publicKey.toBase58(), signedMessage: "LOCAL PIPELINE RUN: fixture consent", signature: "fixture" });
  const deposit = await sendTestTransaction(reader, funder, [SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: new PublicKey(vaultAddress), lamports: SOL / 2n + BigInt(index) * (SOL / 10n) })]);
  await ingestSignature(ctx, deposit);
  const result = await runCampaignRound(ctx, campaignId, { trigger: "DEPOSIT", jobId: `local-${index}` });
  console.log(`round ${index + 1}:`, result);
  clock.ms += 26 * 3_600_000;
  await snapshotRecipientBalances(ctx, campaignId);
  await computeCampaignAnalytics(ctx, campaignId);
}

const analytics = await computeCampaignAnalytics(ctx, campaignId);
console.log(`done: ${analytics.walletsReached} wallets reached, ${analytics.rounds.completed} rounds, retention ${analytics.retentionBps} bps`);
await db.$disconnect();
