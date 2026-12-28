"use client";

import { Address, Button, shortAddress } from "@holderflow/ui-igloo";
import { useWallet } from "@solana/wallet-adapter-react";
import { VersionedTransaction } from "@solana/web3.js";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CREATOR_REFUNDS, api, solscanAccount } from "@/lib/api";
import { fmtBps, fmtSol } from "@/lib/format";
import { useSession } from "@/lib/hooks";
import type { CampaignDetail } from "@/lib/types";

interface PreparedRouting {
  transaction: string;
  estimatedCostLamports: string | null;
  simulationError: string | null;
  balanceLamports: string | null;
}

/**
 * Lets the coin's creator lock its Pump.fun creator fees with one wallet signature: all of
 * them to the vault, or — where there is a central vault — split between the two. Permanent.
 */
export function LockFees({ c, prominent = false }: { c: CampaignDetail; prominent?: boolean }) {
  const wallet = useWallet();
  const session = useSession();
  const client = useQueryClient();
  const lock = useMutation({
    mutationFn: async () => {
      if (!wallet.signTransaction) throw new Error("This wallet cannot sign transactions.");
      const prepared = await api<PreparedRouting>(`/v1/campaigns/${c.campaignId}/fee-routing/prepare`, { method: "POST" });
      if (prepared.simulationError) throw new Error(`The transaction would fail on-chain (${prepared.simulationError}). Nothing was sent. Check that the wallet holds a little SOL for fees.`);
      const signed = await wallet.signTransaction(VersionedTransaction.deserialize(Buffer.from(prepared.transaction, "base64")));
      // The API relays the signed transaction; this page never talks to a Solana node itself.
      return api<{ signature: string }>(`/v1/campaigns/${c.campaignId}/fee-routing/send`, { method: "POST", body: { transaction: Buffer.from(signed.serialize()).toString("base64") } });
    },
    // The page reads the result from chain; it shows as active once the transaction has landed.
    onSuccess: () => void [5_000, 15_000, 40_000].forEach((ms) => setTimeout(() => void client.invalidateQueries({ queryKey: ["token", c.mint] }), ms)),
  });
  if (wallet.publicKey?.toBase58() !== c.creatorWallet) {
    // On the coin's page a visitor simply does not see the button. In the registration step it is the next thing to do, so say what is missing.
    return prominent ? <p className="rounded-md border border-line p-4 text-sm">Connect the creator wallet ({shortAddress(c.creatorWallet)}) with the button in the top bar to lock the fees.</p> : null;
  }
  const plan = c.feePlan;
  const split = plan !== undefined && plan.centralShareBps > 0;
  if (plan?.notReady) {
    return (
      <div className="rounded-md border border-line p-4">
        <p className="font-medium">Creator fees cannot be locked yet</p>
        <p className="mt-1 text-sm text-muted">{plan.notReady}</p>
      </div>
    );
  }
  // What the lock sends to an empty vault: more for a paired coin, whose vault earns no SOL of its own.
  const starterLamports = BigInt(c.vaultStarter?.lamports ?? "10000000");
  const starter = fmtSol(starterLamports.toString());
  // The starter, plus rent for the accounts the lock opens and the network fee.
  const walletNeeds = fmtSol((starterLamports + 5_000_000n).toString());
  const own = fmtBps(plan?.ownShareBps ?? 10_000);
  const central = fmtBps(plan?.centralShareBps ?? 0);
  const confirmText =
    (split
      ? `Lock this coin's Pump.fun creator fees: ${own} to this coin's vault and ${central} to the central vault?`
      : "Send 100% of this coin's Pump.fun creator fees to the campaign vault?") +
    "\n\nThis is permanent. Pump.fun locks the split after it is set: you will never be able to change it or receive these fees yourself again." +
    `\n\nIf the vault is empty, ${starter} from your wallet is also sent to the vault so it can pay its network fees.` +
    (CREATOR_REFUNDS ? "" : " Nothing that enters the vault can be paid back to you.");
  return (
    <div className="rounded-md border border-line p-4">
      <p className="font-medium">{split ? `Lock creator fees: ${own} to this vault, ${central} to the central igloo` : "Send all creator fees to this vault"}</p>
      <p className="mt-1 text-sm text-muted">
        {split
          ? `One signature in your wallet sets two receivers for the coin's creator fees on Pump.fun: this vault gets ${own} and the central igloo gets ${central}.`
          : plan?.isMain
            ? "This is the main token: its vault is the central igloo. One signature in your wallet sets it as the only receiver of the coin's creator fees on Pump.fun."
            : "One signature in your wallet sets this vault as the only receiver of the coin's creator fees on Pump.fun."}{" "}
        It costs a small network fee. It cannot be undone: Pump.fun locks the split, and you can never take these fees yourself again.
      </p>
      <p className="mt-2 text-sm text-muted">Your wallet needs about {walletNeeds} for this. If the vault is empty, the same signature also sends {starter} from your wallet to the vault.{c.pair ? ` That is more than for a SOL coin: this vault earns ${c.pair.symbol}, not SOL, and with this much it can spend its first fees on buying the coin instead of on network fees.` : ""} The vault pays the network fees for collecting its own creator fees, so it needs a little SOL to start. That SOL stays in the vault and cannot be taken out again.</p>
      {split && plan?.centralVault && (
        <p className="mt-2 flex flex-wrap items-center gap-x-2 text-xs text-muted">
          Central igloo: <Address value={plan.centralVault} href={solscanAccount(plan.centralVault)} chars={6} />
        </p>
      )}
      {session.address !== c.creatorWallet ? (
        <Button size={prominent ? "lg" : "sm"} className={prominent ? "mt-4 w-full sm:w-auto" : "mt-3"} onClick={() => void session.signIn()}>
          Sign in with wallet
        </Button>
      ) : (
        <Button size={prominent ? "lg" : "sm"} className={prominent ? "mt-4 w-full sm:w-auto" : "mt-3"} loading={lock.isPending} disabled={lock.isSuccess} onClick={() => window.confirm(confirmText) && lock.mutate()}>
          {split ? `Lock fees ${own} / ${central}` : "Lock 100% of creator fees to the vault"}
        </Button>
      )}
      {lock.isSuccess && (
        <p className="mt-3 text-sm text-flow" role="status">
          Sent. This box changes to “The vault receives {own}” once the network has confirmed it, usually within a minute.
        </p>
      )}
      {lock.error && <p className="mt-2 text-sm text-bad">{(lock.error as Error).message || "The wallet declined the request."}</p>}
    </div>
  );
}
