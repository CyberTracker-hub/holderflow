"use client";

import { Button, Notice, shortAddress } from "@holderflow/ui";
import { WalletReadyState } from "@solana/wallet-adapter-base";
import { useWallet } from "@solana/wallet-adapter-react";
import { ChevronDown, LogOut, ShieldCheck, Wallet, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { BURNS, PAYS_HOLDERS } from "@/lib/api";
import { useSession } from "@/lib/hooks";

/** Connect button, wallet picker (Wallet Standard discovery) and account dropdown. */
export function WalletButton() {
  const { wallets, wallet, publicKey, connected, connecting, select, connect, disconnect } = useWallet();
  const session = useSession();
  const [picker, setPicker] = useState(false);
  const [menu, setMenu] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (picker && !dialog.open) dialog.showModal();
    if (!picker && dialog.open) dialog.close();
  }, [picker]);

  // A wallet was picked: connect to it.
  useEffect(() => {
    if (wallet && !connected && !connecting && picker) {
      connect()
        .then(() => setPicker(false))
        .catch((e: Error) => setError(e.message || "The wallet declined the connection."));
    }
  }, [wallet, connected, connecting, picker, connect]);

  useEffect(() => {
    if (!menu) return;
    const close = (event: MouseEvent) => !menuRef.current?.contains(event.target as Node) && setMenu(false);
    const escape = (event: KeyboardEvent) => event.key === "Escape" && setMenu(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [menu]);

  const installed = wallets.filter((w) => w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable);
  const address = publicKey?.toBase58() ?? null;
  const signedIn = Boolean(address && session.address === address);

  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {address ? (
        <div className="relative" ref={menuRef}>
          <Button variant="secondary" size="md" className="h-11 px-3 text-sm sm:px-4 sm:text-base" onClick={() => setMenu((open) => !open)} aria-haspopup="menu" aria-expanded={menu}>
            <span className={`size-2 rounded-full ${signedIn ? "bg-river" : "bg-line"}`} aria-hidden />
            <span className="tabular">{shortAddress(address)}</span>
            <ChevronDown className="size-3.5" aria-hidden />
          </Button>
          {menu && (
            <div role="menu" className="absolute right-0 z-50 mt-2 w-64 rounded-lg border-2 border-pine bg-surface p-1.5 shadow-[4px_4px_0_0_var(--color-pine)]">
              <p className="px-2.5 pt-1.5 pb-2 text-xs text-muted">{signedIn ? "Signed in. You can manage your dams." : "Connected. Sign in to manage your dams."}</p>
              {!signedIn && (
                <button role="menuitem" disabled={busy} onClick={() => run(session.signIn)} className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm hover:bg-ink-2">
                  <ShieldCheck className="size-4 text-flow" aria-hidden /> Sign in with wallet
                </button>
              )}
              {!BURNS && (
                <>
                  <Link role="menuitem" href={`/wallet/${address}`} onClick={() => setMenu(false)} className="flex items-center gap-2 rounded-md px-2.5 py-2 text-sm hover:bg-ink-2">
                <Wallet className="size-4 text-muted" aria-hidden /> My distributions
              </Link>
              <Link role="menuitem" href="/enroll" onClick={() => setMenu(false)} className="flex items-center gap-2 rounded-md px-2.5 py-2 text-sm hover:bg-ink-2">
                <ShieldCheck className="size-4 text-muted" aria-hidden /> {PAYS_HOLDERS ? "Opt out or come back" : "Enrollment"}
              </Link>
                </>
              )}
              <button
                role="menuitem"
                onClick={() =>
                  run(async () => {
                    if (signedIn) await session.signOut();
                    await disconnect();
                    setMenu(false);
                  })
                }
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm hover:bg-ink-2"
              >
                <LogOut className="size-4 text-muted" aria-hidden /> Disconnect
              </button>
              {error && <p className="px-2.5 py-1.5 text-xs text-bad">{error}</p>}
            </div>
          )}
        </div>
      ) : (
        <Button variant="secondary" size="md" className="h-11 px-3 text-sm sm:px-4 sm:text-base" onClick={() => setPicker(true)} loading={connecting}>
          <Wallet className="size-4" aria-hidden />
          <span>
            Connect<span className="max-[26rem]:sr-only"> wallet</span>
          </span>
        </Button>
      )}

      <dialog ref={dialogRef} onClose={() => setPicker(false)} className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-lg border-2 border-pine bg-surface p-0 text-text backdrop:bg-pine/60">
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <h2 className="text-lg">Connect a wallet</h2>
          <button onClick={() => setPicker(false)} aria-label="Close" className="text-muted hover:text-text">
            <X className="size-5" />
          </button>
        </div>
        <div className="grid gap-2 p-5">
          {installed.length === 0 && (
            <Notice tone="warn" title="No Solana wallet found">
              Install a Solana wallet extension that supports the Wallet Standard (for example Phantom, Solflare or Backpack), then reload this page.
            </Notice>
          )}
          {installed.map((w) => (
            <button
              key={w.adapter.name}
              onClick={() => {
                setError(null);
                select(w.adapter.name);
              }}
              className="flex items-center gap-3 rounded-md border border-line bg-ink-2 px-3.5 py-3 text-left hover:border-muted/60"
            >
              {/* Wallet icons are data URIs supplied by the wallet itself. */}
              <img src={w.adapter.icon} alt="" className="size-7 rounded" />
              <span className="font-medium">{w.adapter.name}</span>
            </button>
          ))}
          {error && <p className="text-sm text-bad">{error}</p>}
          <p className="mt-1 text-xs text-muted">This site never asks for a seed phrase or private key. Connecting only shares your public address.</p>
        </div>
      </dialog>
    </>
  );
}
