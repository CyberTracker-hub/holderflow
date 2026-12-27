"use client";

import { Button, Notice, Panel, StatusBadge } from "@holderflow/ui-igloo";
import { useWallet } from "@solana/wallet-adapter-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import type { ApiError} from "@/lib/api";
import { PAYS_HOLDERS, api } from "@/lib/api";
import { fmtDate } from "@/lib/format";
import { useProof } from "@/lib/hooks";
import type { WalletLookupResult } from "@/lib/types";

export function Enroll() {
  const wallet = useWallet();
  const prove = useProof();
  const client = useQueryClient();
  const address = wallet.publicKey?.toBase58() ?? null;
  const status = useQuery({ queryKey: ["wallet", address], queryFn: () => api<WalletLookupResult>(`/v1/wallets/${address}`), enabled: Boolean(address) });
  const refresh = () => client.invalidateQueries({ queryKey: ["wallet", address] });

  const enroll = useMutation({ mutationFn: async () => api<{ expiresAt: string }>("/v1/recipients/enroll", { method: "POST", body: { proof: await prove("ENROLL_RECIPIENT") } }), onSuccess: refresh });
  const optOut = useMutation({ mutationFn: async () => api("/v1/recipients/opt-out", { method: "POST", body: { proof: await prove("OPT_OUT_RECIPIENT") } }), onSuccess: refresh });
  const failure = (enroll.error ?? optOut.error) as ApiError | Error | null;

  return (
    <div className="grid gap-6 lg:grid-cols-[1.2fr_1fr]">
      <Panel className="p-6">
        {!address ? (
          <>
            <h2 className="text-xl">{PAYS_HOLDERS ? "Connect the wallet you want to manage" : "Connect the wallet you want to enroll"}</h2>
            <p className="mt-2 text-sm text-muted">{PAYS_HOLDERS ? "Use the connect button in the top bar. Connecting shares nothing but your public address." : "Use the connect button in the top bar. Enrolling shares nothing but your public address."}</p>
          </>
        ) : status.isLoading ? (
          <p className="text-sm text-muted">Checking this wallet…</p>
        ) : PAYS_HOLDERS ? (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-xl">{status.data?.optedOut ? "This wallet has opted out" : "This wallet receives distributions"}</h2>
              <StatusBadge status={status.data?.optedOut ? "CLOSED" : "ACTIVE"} />
            </div>
            {status.data?.optedOut ? (
              <p className="mt-2 text-sm text-muted">No campaign sends tokens to this wallet. Choose “Receive again” to undo that; you sign one message, it costs nothing and moves no funds.</p>
            ) : (
              <p className="mt-2 text-sm text-muted">Campaigns pay this wallet automatically for every token of theirs it holds. If you would rather receive nothing, opt out; you sign one message, it costs nothing and moves no funds.</p>
            )}
            <div className="mt-5 flex flex-wrap gap-3">
              {status.data?.optedOut ? (
                <Button onClick={() => enroll.mutate()} loading={enroll.isPending}>
                  Receive again
                </Button>
              ) : (
                <Button variant="danger" onClick={() => optOut.mutate()} loading={optOut.isPending}>
                  Opt out
                </Button>
              )}
              <Link href={`/wallet/${address}`} className="self-center text-sm text-sky hover:underline">
                See status per campaign
              </Link>
            </div>
            {enroll.isSuccess && <p className="mt-3 text-sm text-flow" role="status">Done. This wallet receives distributions again.</p>}
            {optOut.isSuccess && <p className="mt-3 text-sm text-flow" role="status">Opted out. No further distributions will be sent to this wallet.</p>}
            {failure && (
              <div className="mt-4">
                <Notice tone="bad" title="That did not go through">
                  {failure.message || "The wallet declined the request."}
                </Notice>
              </div>
            )}
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-xl">This wallet is {status.data?.enrolled ? "enrolled" : "not enrolled"}</h2>
              <StatusBadge status={status.data?.enrolled ? "ACTIVE" : "CLOSED"} />
            </div>
            {status.data?.enrolled ? (
              <p className="mt-2 text-sm text-muted">Enrollment lasts until {fmtDate(status.data.enrollmentExpiresAt)}. Renew any time by enrolling again.</p>
            ) : (
              <p className="mt-2 text-sm text-muted">Enroll to become eligible for token distributions from campaigns on this network. You sign one message; it costs nothing and moves no funds.</p>
            )}
            <div className="mt-5 flex flex-wrap gap-3">
              <Button onClick={() => enroll.mutate()} loading={enroll.isPending}>
                {status.data?.enrolled ? "Renew enrollment" : "Enroll this wallet"}
              </Button>
              {status.data?.enrolled && (
                <Button variant="danger" onClick={() => optOut.mutate()} loading={optOut.isPending}>
                  Opt out
                </Button>
              )}
              <Link href={`/wallet/${address}`} className="self-center text-sm text-sky hover:underline">
                See eligibility per campaign
              </Link>
            </div>
            {enroll.isSuccess && <p className="mt-3 text-sm text-flow" role="status">Enrolled.</p>}
            {optOut.isSuccess && <p className="mt-3 text-sm text-flow" role="status">Opted out. No further distributions will be sent to this wallet.</p>}
            {failure && (
              <div className="mt-4">
                <Notice tone="bad" title="That did not go through">
                  {failure.message || "The wallet declined the request."}
                </Notice>
              </div>
            )}
          </>
        )}
        <div id="opt-out" className="mt-8 border-t border-line pt-5 text-sm text-muted">
          <p className="font-medium text-text">Opting out</p>
          <p className="mt-1">Connect the wallet and choose “Opt out”. It takes effect immediately, including for rounds that have already been planned but not yet sent.</p>
        </div>
      </Panel>

      <div className="grid content-start gap-4">
        <Notice tone="info" title={PAYS_HOLDERS ? "How it works" : "What you agree to"}>
          <ul className="list-disc pl-4">
            {PAYS_HOLDERS ? (
              <>
                <li>A campaign pays the wallets that hold its token, in every round, in proportion to what each holds.</li>
                <li>You only ever receive more of a token you already hold.</li>
                <li>Received tokens may be worthless, and you owe nobody anything for them.</li>
              </>
            ) : (
              <>
                <li>Campaigns may send tokens to this wallet, at most once per campaign.</li>
                <li>You only ever receive tokens you do not already hold.</li>
                <li>Received tokens may be worthless, and you owe nobody anything for them.</li>
              </>
            )}
          </ul>
        </Notice>
        <Notice tone="warn" title="Stay safe">
          <ul className="list-disc pl-4">
            <li>This site never asks for a seed phrase or private key, and never asks you to send funds to receive a distribution.</li>
            <li>{PAYS_HOLDERS ? "Opting out or coming back" : "Enrolling"} is a message signature, not a transaction. If your wallet shows a transaction, reject it.</li>
            <li>Receiving a token is not an endorsement of it. Research before trading any token.</li>
          </ul>
        </Notice>
        <Notice tone="info" title="Privacy">
          {PAYS_HOLDERS
            ? "Who holds a token is public on Solana, and that public list is all a campaign reads. If you opt out, your address and your signed opt-out are stored so it keeps being honoured. No attempt is made to work out who you are."
            : "Your address, your signed consent and a count of your wallet's public transactions are stored. Nothing else, and no attempt is made to work out who you are."}
        </Notice>
      </div>
    </div>
  );
}
