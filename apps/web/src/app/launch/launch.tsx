"use client";

import { Button, Field, Input, Notice, Panel } from "@holderflow/ui";
import { useWallet } from "@solana/wallet-adapter-react";
import { Keypair, VersionedTransaction } from "@solana/web3.js";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { TokenMark } from "@/components/campaigns";
import { API_URL, ApiError, BURNS, NETWORK, api, solscanTx } from "@/lib/api";
import { fmtSol } from "@/lib/format";
import { useSession } from "@/lib/hooks";
import { notOfferedSummary, pairWarnings, type PairOption, type PairsResponse } from "@/lib/pairs";

interface Validation {
  valid: boolean;
  problems: string[];
  metadataStorage: string | null;
  notes: string[];
}
interface Prepared {
  transaction: string;
  lastValidBlockHeight: number;
  estimatedCostLamports: string | null;
  simulationError: string | null;
  balanceLamports: string | null;
}
type Phase = { name: "form" } | { name: "review"; prepared: Prepared; mint: Keypair; uri: string; website: string | null; pair: PairOption | null } | { name: "sending"; step: string } | { name: "done"; mint: string; signature: string };

const MAX_IMAGE = 2 * 1024 * 1024;

export function Launch({ stacked = false }: { stacked?: boolean } = {}) {
  const router = useRouter();
  const wallet = useWallet();
  const session = useSession();
  const address = wallet.publicKey?.toBase58() ?? null;
  const signedIn = Boolean(address && session.address === address);

  const [form, setForm] = useState({ name: "", symbol: "", description: "", website: "", twitter: "", telegram: "", uri: "" });
  const [image, setImage] = useState<File | null>(null);
  const [registerAfter, setRegisterAfter] = useState(true);
  // "" is SOL. Anything else is the mint of a pair from the checked list.
  const [pairMint, setPairMint] = useState("");
  const [phase, setPhase] = useState<Phase>({ name: "form" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const capabilities = useQuery({ queryKey: ["launch-capabilities"], queryFn: () => api<Validation>("/v1/launch/validate", { method: "POST", body: { name: "x", symbol: "x", creator: "11111111111111111111111111111111" } }), staleTime: 300_000 });
  const hasStorage = Boolean(capabilities.data?.metadataStorage);
  // The pair selector exists only when this deployment has pairing on and at least one pair has passed its checks.
  const pairs = useQuery({ queryKey: ["launch-pairs", signedIn ? address : null], queryFn: () => api<PairsResponse>("/v1/pairs"), staleTime: 60_000 });
  const pairOptions = pairs.data?.enabled ? pairs.data.pairs : [];
  const pair = pairOptions.find((p) => p.mint === pairMint) ?? null;
  const heldBack = pairs.data?.enabled ? notOfferedSummary(pairs.data.notOffered) : null;
  // Where vaults buy, lock and burn, a new coin's website is its own page here. That needs the
  // metadata to be written by this site, so it only applies when metadata storage is available.
  const autoWebsite = BURNS && hasStorage;

  const imageUrl = useMemo(() => (image ? URL.createObjectURL(image) : null), [image]);
  useEffect(() => () => void (imageUrl && URL.revokeObjectURL(imageUrl)), [imageUrl]);

  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const optional = (v: string) => (v.trim() ? v.trim() : undefined);

  const prepare = async () => {
    setBusy(true);
    setError(null);
    try {
      if (!address) throw new Error("Connect the wallet that should become the token's creator.");
      if (!signedIn) await session.signIn();
      // The mint keypair is generated here in the browser and never leaves it. It is made first
      // so the coin's own page on this site can be written into the metadata as its website.
      const mint = Keypair.generate();
      const website = autoWebsite ? `${window.location.origin}/coin/${mint.publicKey.toBase58()}` : optional(form.website);
      const validation = await api<Validation>("/v1/launch/validate", { method: "POST", body: { name: form.name, symbol: form.symbol, description: form.description, website, twitter: optional(form.twitter), telegram: optional(form.telegram), creator: address } });
      if (!validation.valid) throw new Error(validation.problems.join(" "));

      let uri = form.uri.trim();
      if (hasStorage) {
        if (!image) throw new Error("Choose a token image.");
        if (image.size > MAX_IMAGE) throw new Error("The image is larger than 2 MB.");
        const body = new FormData();
        // Fields first: the server reads them alongside the file part.
        for (const key of ["name", "symbol", "description", "website", "twitter", "telegram"] as const) body.append(key, key === "website" ? (website ?? "") : form[key].trim());
        body.append("image", image);
        const response = await fetch(`${API_URL}/v1/launch/metadata`, { method: "POST", credentials: "include", headers: { "x-hf-csrf": "1" }, body });
        const payload = (await response.json()) as { uri?: string; error?: { message: string } };
        if (!response.ok || !payload.uri) throw new Error(payload.error?.message ?? "Metadata upload failed.");
        uri = payload.uri;
      }
      if (!uri) throw new Error("Enter the metadata URI of your token.");

      const prepared = await api<Prepared>("/v1/launch/prepare", { method: "POST", body: { name: form.name.trim(), symbol: form.symbol.trim(), uri, mint: mint.publicKey.toBase58(), ...(pair ? { quoteMint: pair.mint } : {}) } });
      setPhase({ name: "review", prepared, mint, uri, website: autoWebsite ? (website ?? null) : null, pair });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const launch = async (review: Extract<Phase, { name: "review" }>) => {
    setError(null);
    try {
      if (!wallet.signTransaction) throw new Error("This wallet cannot sign transactions.");
      setPhase({ name: "sending", step: "Waiting for your wallet's approval" });
      const transaction = VersionedTransaction.deserialize(Buffer.from(review.prepared.transaction, "base64"));
      const signed = await wallet.signTransaction(transaction);
      signed.sign([review.mint]);
      setPhase({ name: "sending", step: "Broadcasting the transaction" });
      // The API relays the signed transaction; this page never talks to a Solana node itself.
      const wire = Buffer.from(signed.serialize()).toString("base64");
      const mint = review.mint.publicKey.toBase58();
      const { signature } = await api<{ signature: string }>("/v1/launch/send", { method: "POST", body: { transaction: wire, mint } });

      setPhase({ name: "sending", step: "Waiting for the network to finalize it" });
      // A blockhash is valid for roughly a minute and finality takes a little longer.
      for (let attempt = 0; attempt < 40; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 3_000));
        // A failed check is not a failed launch: the transaction is already on its way.
        const check = await api<{ status: string }>("/v1/launch/confirm", { method: "POST", body: { signature, mint } }).catch((e: unknown) => {
          if (e instanceof ApiError && e.code === "LAUNCH_NOT_VERIFIED") throw e;
          return { status: "PENDING" };
        });
        if (check.status === "CONFIRMED") {
          setPhase({ name: "done", mint, signature });
          if (registerAfter) router.push(`/register?mint=${mint}`);
          return;
        }
        // Sending the same signed transaction again is harmless and helps it land.
        if (attempt % 4 === 3 && attempt < 20) await api("/v1/launch/send", { method: "POST", body: { transaction: wire, mint, rebroadcast: true } }).catch(() => undefined);
      }
      throw new Error(`The transaction was sent but is not finalized yet. Check ${solscanTx(signature)}: if it shows as successful, your token exists and you can register it; if it never appears, nothing was created and nothing was charged.`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : (e as Error).message || "The wallet declined the request.");
      setPhase(review);
    }
  };

  const required = phase.name === "review" && phase.prepared.estimatedCostLamports ? BigInt(phase.prepared.estimatedCostLamports) : null;
  const held = phase.name === "review" && phase.prepared.balanceLamports ? BigInt(phase.prepared.balanceLamports) : null;
  const enough = required !== null && held !== null ? held >= required : held === 0n ? false : null;

  return (
    <div className={stacked ? "grid gap-6" : "grid gap-8 lg:grid-cols-[1.3fr_1fr]"}>
      <Panel className={stacked ? "border-0 p-0" : "p-6"}>
        {phase.name === "done" ? (
          <div className="grid gap-4">
            <Notice tone="good" title="Token created">
              The creation transaction is finalized. <a className="text-sky underline" href={solscanTx(phase.signature)} target="_blank" rel="noreferrer noopener">View it on Solscan</a>.
            </Notice>
            <Button onClick={() => router.push(`/register?mint=${phase.mint}`)}>Register a campaign for this token</Button>
          </div>
        ) : phase.name === "review" || phase.name === "sending" ? (
          <div className="grid gap-5">
            <h2 className="text-xl">Review the launch</h2>
            {phase.name === "review" && (
              <>
                <dl className="text-sm">
                  {[
                    ["Network", NETWORK],
                    ["Program", "Pump.fun (create_v2), no initial buy"],
                    ["Paired with", phase.pair ? `${phase.pair.symbol} (${phase.pair.mint})` : "SOL"],
                    ["Mint address", phase.mint.publicKey.toBase58()],
                    ...(phase.website ? [["Website (set automatically)", phase.website]] : []),
                    ["Metadata URI", phase.uri],
                    ["Estimated cost (rent + fees)", phase.prepared.estimatedCostLamports ? fmtSol(phase.prepared.estimatedCostLamports, 6) : "Could not be estimated"],
                    ["Your wallet balance", phase.prepared.balanceLamports ? fmtSol(phase.prepared.balanceLamports, 6) : "Could not be read"],
                    ["Creator-fee routing", "Not changed by launching. You configure it on Pump.fun after registering a campaign."],
                  ].map(([k, v]) => (
                    <div key={k} className="flex items-baseline justify-between gap-4 border-b border-line-soft py-2.5">
                      <dt className="text-muted">{k}</dt>
                      <dd className="tabular min-w-0 break-all text-right">{v}</dd>
                    </div>
                  ))}
                </dl>
                {enough === false ? (
                  <Notice tone="bad" title="Not enough SOL in this wallet">
                    Creating a token costs about 0.004 SOL in rent and fees on {NETWORK}. Send SOL to this wallet and prepare the launch again. Wallets such as Phantom block a transaction that cannot be paid for and may call the site unsafe.
                  </Notice>
                ) : (
                  phase.prepared.simulationError && (
                    <Notice tone="bad" title="This transaction would fail">
                      {phase.prepared.simulationError}. Nothing has been sent. Go back and prepare the launch again.
                    </Notice>
                  )
                )}
                {phase.pair && (
                  <Notice tone="warn" title={`Paired with ${phase.pair.symbol}, permanently`}>
                    A coin's pair is set when it is created and cannot be changed. This coin trades against {phase.pair.symbol}, and its creator fees are paid in {phase.pair.symbol}.
                  </Notice>
                )}
                <Notice tone="info" title="You sign this yourself">
                  Your wallet will ask you to approve one transaction that creates the token. This site never sees your wallet key or the mint key, and never asks for a seed phrase. Creation cannot be undone.
                </Notice>
                <div className="flex justify-between gap-3">
                  <Button variant="ghost" onClick={() => setPhase({ name: "form" })}>
                    Back to the form
                  </Button>
                  <Button onClick={() => void launch(phase)} disabled={enough === false || Boolean(phase.prepared.simulationError)}>
                    Sign and launch token
                  </Button>
                </div>
              </>
            )}
            {phase.name === "sending" && (
              <p className="flex items-center gap-3 text-sm" role="status" aria-live="polite">
                <span className="size-2 animate-pulse-dot rounded-full bg-flow" /> {phase.step}. Keep this tab open.
              </p>
            )}
          </div>
        ) : (
          <form
            className="grid gap-5"
            onSubmit={(e) => {
              e.preventDefault();
              void prepare();
            }}
          >
            <div className={stacked ? "grid gap-5" : "grid gap-5 sm:grid-cols-2"}>
              <Field label="Token name" htmlFor="name" hint="Up to 32 characters.">
                <Input id="name" required maxLength={32} value={form.name} onChange={set("name")} />
              </Field>
              <Field label="Symbol" htmlFor="symbol" hint="Up to 13 characters.">
                <Input id="symbol" required maxLength={13} value={form.symbol} onChange={set("symbol")} className="tabular uppercase" />
              </Field>
            </div>
            <Field label="Description" htmlFor="description">
              <textarea id="description" maxLength={1000} rows={3} value={form.description} onChange={set("description")} className="w-full rounded-[16px] border-2 border-[var(--color-ice-edge)] bg-[#f6fafd] px-4 py-3 text-base focus:border-flow" />
            </Field>
            {hasStorage ? (
              <Field label="Token image" htmlFor="image" hint="PNG, JPEG, GIF or WebP, up to 2 MB. The file type is checked from its contents.">
                <input id="image" type="file" accept="image/png,image/jpeg,image/gif,image/webp" onChange={(e) => setImage(e.target.files?.[0] ?? null)} className="text-sm file:mr-3 file:rounded-md file:border file:border-line file:bg-surface file:px-3 file:py-1.5 file:text-text" />
              </Field>
            ) : (
              <Field label="Metadata URI" htmlFor="uri" hint="This deployment has no metadata storage. Upload your image and metadata JSON to permanent storage (for example IPFS or Arweave) and paste the https link to the JSON.">
                <Input id="uri" type="url" required maxLength={200} value={form.uri} onChange={set("uri")} placeholder="https://" />
              </Field>
            )}
            {pairOptions.length > 0 && (
              <Field label="Pair" htmlFor="pair" hint="What your coin trades against on Pump.fun. It is set at creation and cannot be changed.">
                <select id="pair" value={pairMint} onChange={(e) => setPairMint(e.target.value)} className="h-12 w-full rounded-[16px] border-2 border-[var(--color-ice-edge)] bg-[#f6fafd] px-4 text-base focus:border-flow">
                  <option value="">SOL</option>
                  {pairOptions.map((p) => (
                    <option key={p.mint} value={p.mint}>
                      {p.symbol === p.name ? p.symbol : `${p.symbol} (${p.name})`} · {p.mint.slice(0, 4)}…{p.mint.slice(-4)}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {pair && (
              <Notice tone="warn" title={`What pairing with ${pair.symbol} means`}>
                <ul className="list-disc pl-4">
                  <li>
                    Creator fees are paid in {pair.symbol}, not SOL. Your coin's vault buys the coin with {pair.symbol}; the central vault's share is exchanged for SOL.
                  </li>
                  <li>The vault earns no SOL but pays network fees in SOL. It starts on the SOL you send it at registration and then tops itself up by exchanging a little {pair.symbol}.</li>
                  {pairWarnings(pair).map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                  <li className="break-all">Token address: {pair.mint}</li>
                </ul>
              </Notice>
            )}
            {pairOptions.length > 0 && heldBack && <p className="-mt-2 text-xs text-muted">{heldBack}</p>}
            {autoWebsite && (
              <div className="rounded-[16px] bg-sky-dim px-4 py-3 text-sm">
                <p className="font-bold">Website</p>
                <p className="text-muted">Set automatically to your coin's own page on this site (…/coin/your-mint-address). You see the exact address before you sign.</p>
              </div>
            )}
            <div className={autoWebsite ? "grid gap-5 sm:grid-cols-2" : "grid gap-5 sm:grid-cols-3"}>
              {!autoWebsite && (
                <Field label="Website" htmlFor="website">
                  <Input id="website" type="url" value={form.website} onChange={set("website")} placeholder="https://" />
                </Field>
              )}
              <Field label="X account" htmlFor="twitter">
                <Input id="twitter" type="url" value={form.twitter} onChange={set("twitter")} placeholder="https://x.com/…" />
              </Field>
              <Field label="Telegram" htmlFor="telegram">
                <Input id="telegram" type="url" value={form.telegram} onChange={set("telegram")} placeholder="https://t.me/…" />
              </Field>
            </div>
            <label className="flex items-start gap-2.5 text-sm">
              <input type="checkbox" className="mt-1 size-4 accent-[#3d93c6]" checked={registerAfter} onChange={(e) => setRegisterAfter(e.target.checked)} />
              <span>
                After launch, continue to campaign registration.
                <span className="block text-muted">Launching alone starts no campaign and routes no fees.</span>
              </span>
            </label>
            <Button type="submit" size={stacked ? "lg" : "md"} className={stacked ? "display h-[4.5rem] text-2xl md:text-3xl" : undefined} loading={busy} disabled={!address}>
              {address ? (signedIn ? (stacked ? "Launch Igloo" : "Prepare launch") : "Sign in and prepare launch") : "Connect a wallet to continue"}
            </Button>
          </form>
        )}
        {error && (
          <div className="mt-5">
            <Notice tone="bad" title="This did not go through">
              {error}
            </Notice>
          </div>
        )}
      </Panel>

      <aside className="grid content-start gap-4">
        <Panel className="p-5">
          <p className="mb-4 text-sm text-muted">Preview</p>
          <div className="flex items-center gap-3">
            {imageUrl ? (
              <img src={imageUrl} alt="" className="size-14 rounded-full border border-line object-cover" />
            ) : (
              <TokenMark symbol={form.symbol || null} size={56} />
            )}
            <div className="min-w-0">
              <p className="truncate text-lg font-medium">{form.name || "Token name"}</p>
              <p className="tabular text-muted">${(form.symbol || "SYMBOL").toUpperCase()}</p>
            </div>
          </div>
          <p className="mt-4 text-sm text-muted">{form.description || "Your description appears here."}</p>
        </Panel>
        <Notice tone="warn" title="Before you launch">
          <ul className="list-disc pl-4">
            <li>Most new tokens lose most of their value. Launching is not a path to guaranteed returns.</li>
            <li>The token is created by Pump.fun's program under Pump.fun's terms and fees.</li>
            <li>Token name, symbol and metadata are public and permanent.</li>
          </ul>
        </Notice>
      </aside>
    </div>
  );
}
