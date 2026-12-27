"use client";

import { DAM_SPLIT, DEAD_ADDRESS, explorerAddress, explorerTx, flapTokenUrl, splitTax } from "@holderflow/xlayer";
import { buttonStyles } from "@holderflow/ui/variants";
import Link from "next/link";
import { useState } from "react";
import { Beaver } from "@/components/dam/art";
import { Chip, SimStamp } from "@/components/dam/bits";
import { percent, shortAddress, useXConfig, useXToken, useXTokens, type XToken } from "@/lib/xlayer";

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function Mark({ token }: { token: Pick<XToken, "symbol"> }) {
  return (
    <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-full border-2 border-pine bg-water font-display text-lg font-extrabold">
      {token.symbol.slice(0, 1)}
    </span>
  );
}

/** Where 100 OKB of trading tax goes: the split every token here was launched with. */
function Split() {
  const parts = splitTax(100n);
  const rows: Array<[string, bigint, string, string]> = [
    ["Burned", parts.burn, "bg-timber", "The tokens the tax buys are destroyed."],
    ["Liquidity, for good", parts.liquidity, "bg-river", "Added to the token's pool. The LP tokens go to the dead address, so nobody can take the liquidity out."],
    ["The Big DAM", parts.bigDam, "bg-signal", "Paid to The Big DAM's address."],
  ];
  return (
    <section className="sheet p-6" aria-label="Where the tax goes">
      <h2 className="text-2xl">Where the tax goes</h2>
      <p className="mt-1 max-w-[62ch]">Of every 100 OKB of tax on a token&apos;s trades. The split is written into the token when it is created; Flap&apos;s contracts carry it out, and nobody can change it.</p>
      <div className="mt-4 flex h-8 overflow-hidden rounded-md border-2 border-pine" role="img" aria-label={`${parts.burn} burned, ${parts.liquidity} to liquidity, ${parts.bigDam} to The Big DAM`}>
        {rows.map(([label, amount, tone]) => (
          <div key={label} className={tone} style={{ width: `${amount}%` }} />
        ))}
      </div>
      <ul className="mt-4 grid gap-3 sm:grid-cols-3">
        {rows.map(([label, amount, tone, text]) => (
          <li key={label}>
            <p className="flex items-center gap-2 font-semibold">
              <span aria-hidden className={`size-3 rounded-sm border border-pine ${tone}`} />
              <span className="tabular">{String(amount)} OKB</span> {label}
            </p>
            <p className="mt-1 text-sm text-muted">{text}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function XHome() {
  const config = useXConfig();
  const tokens = useXTokens();
  const [search, setSearch] = useState("");
  const q = search.trim().toLowerCase();
  const items = (tokens.data?.items ?? []).filter((t) => !q || t.name.toLowerCase().includes(q) || t.symbol.toLowerCase().includes(q) || t.address.toLowerCase() === q);
  return (
    <div className="container-page pt-10">
      <header className="grid items-end gap-8 lg:grid-cols-[1fr_auto]">
        <div>
          <h1 className="text-5xl md:text-6xl">DAM.FUN on X Layer</h1>
          <p className="mt-3 max-w-[62ch] text-lg">Launch a token on X Layer through Flap. A tax on each trade is burned, turned into liquidity that stays, and shared with The Big DAM. You sign one transaction in your own wallet.</p>
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <Link href="/x/launch" className={buttonStyles({ size: "lg" })}>
              Launch on X Layer
            </Link>
            {config.data?.simulated && <SimStamp />}
          </div>
        </div>
        <Beaver pose="wave" className="hidden h-40 w-auto lg:block" />
      </header>

      <div className="pt-8">
        <Split />
      </div>

      <section className="pt-10" aria-label="Tokens">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <h2 className="text-2xl">Launched here</h2>
          <label className="grid gap-1 text-sm">
            <span className="sr-only">Search tokens by name, ticker or address</span>
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, ticker or address" aria-label="Search tokens by name, ticker or address" className="h-10 w-72 max-w-full rounded-md border-2 border-pine bg-surface px-3" />
          </label>
        </div>
        {tokens.isLoading ? (
          <div className="mt-4 h-40 animate-pulse rounded-lg bg-paper-2" aria-busy />
        ) : tokens.isError ? (
          <p className="sheet mt-4 p-6">The list could not be read: the API did not answer. The tokens themselves are on X Layer and are not affected.</p>
        ) : items.length === 0 ? (
          <div className="sheet mt-4 flex flex-wrap items-center gap-6 p-8">
            <Beaver pose="survey" className="h-24 w-auto" />
            <div>
              <h3 className="text-xl">{q ? `No token matches "${search.trim()}"` : "No token has been launched here yet"}</h3>
              <p className="mt-1 max-w-[52ch]">{q ? "Search by name, by ticker, or paste the whole address." : "A token is listed once its launch transaction is on X Layer and shows the DAM split."}</p>
            </div>
          </div>
        ) : (
          <ul className="mt-4 grid gap-2">
            {items.map((token) => (
              <li key={token.address} className="sheet">
                <Link href={`/x/${token.address}`} className="flex flex-wrap items-center gap-4 p-4 hover:bg-paper-2">
                  <Mark token={token} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-lg font-semibold">
                      {token.name} <span className="tabular font-normal text-muted">${token.symbol}</span>
                    </span>
                    <span className="tabular block text-sm text-muted">{shortAddress(token.address)}</span>
                  </span>
                  <Chip tone="water">Tax {percent(token.taxBuyBps)}</Chip>
                  <Chip>DAM split</Chip>
                  {token.simulated && <SimStamp />}
                  <span className="tabular text-sm text-muted">{day(token.createdAtMs)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export function XTokenPage({ address }: { address: string }) {
  const token = useXToken(address);
  const config = useXConfig();
  const [copied, setCopied] = useState(false);
  if (token.isLoading) return <div className="container-page pt-10"><div className="h-64 animate-pulse rounded-lg bg-paper-2" aria-busy /></div>;
  if (!token.data) {
    return (
      <div className="container-page pt-10">
        <h1 className="text-4xl">No DAM launch at this address</h1>
        <p className="mt-3 max-w-[60ch]">{token.isError && (token.error as { status?: number }).status !== 404 && (token.error as { status?: number }).status !== 400 ? "The API did not answer, so the register could not be read." : "Only tokens launched on X Layer with the DAM split are listed here. A token launched on Flap with another split is not."}</p>
        <Link href="/x" className={`${buttonStyles({ variant: "secondary" })} mt-5`}>
          Back to X Layer
        </Link>
      </div>
    );
  }
  const t = token.data;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(t.address);
      setCopied(true);
      setTimeout(() => setCopied(false), 1_500);
    } catch {
      /* the address is on the page to select by hand */
    }
  };
  const facts: Array<[string, React.ReactNode]> = [
    ["Tax on buys", percent(t.taxBuyBps)],
    ["Tax on sells", percent(t.taxSellBps)],
    ["Of the tax", `${percent(DAM_SPLIT.burnBps)} burned, ${percent(DAM_SPLIT.liquidityBps)} to liquidity for good, ${percent(DAM_SPLIT.bigDamBps)} to The Big DAM`],
    ["Created by", t.simulated ? shortAddress(t.creator) : <a key="c" href={explorerAddress(t.creator)} target="_blank" rel="noreferrer" className="text-river-deep underline">{shortAddress(t.creator)}</a>],
    ["Launched", day(t.createdAtMs)],
  ];
  return (
    <div className="container-page pt-10">
      <header className="flex flex-wrap items-center gap-4">
        <Mark token={t} />
        <div className="min-w-0">
          <h1 className="text-4xl md:text-5xl">{t.name}</h1>
          <p className="tabular mt-1 flex flex-wrap items-center gap-2 text-muted">
            <span>${t.symbol}</span>
            <span className="break-all">{t.address}</span>
            <button type="button" onClick={() => void copy()} className="font-semibold text-river-deep underline">
              {copied ? "Copied" : "Copy address"}
            </button>
          </p>
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          <Chip>X Layer</Chip>
          <Chip tone="water">DAM split</Chip>
          {t.simulated && <SimStamp />}
        </div>
      </header>

      <section className="sheet mt-8 p-6" aria-label="Who receives the tax">
        <h2 className="text-2xl">Who receives the tax</h2>
        <dl className="mt-3 grid gap-x-8 gap-y-2 sm:grid-cols-[auto_1fr]">
          {facts.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="font-semibold">{label}</dt>
              <dd className="tabular">{value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <div className="pt-6">
        <Split />
      </div>

      <section className="sheet mt-6 p-6" aria-label="Where to verify">
        <h2 className="text-2xl">Where to verify it</h2>
        {t.simulated ? (
          <p className="mt-2 max-w-[62ch]">Nowhere: this token comes from the local test data, so there is nothing to look up on a chain.</p>
        ) : (
          <>
            <p className="mt-2 max-w-[66ch]">The split is in the transaction that created the token. This site read it from X Layer before it listed the token; you can read the same thing yourself.</p>
            <ul className="mt-4 flex flex-wrap gap-3">
              <li><a href={explorerTx(t.txHash)} target="_blank" rel="noreferrer" className={buttonStyles({ variant: "secondary" })}>The launch transaction</a></li>
              <li><a href={explorerAddress(t.address)} target="_blank" rel="noreferrer" className={buttonStyles({ variant: "secondary" })}>The token on the explorer</a></li>
              {config.data?.bigDam && <li><a href={explorerAddress(config.data.bigDam)} target="_blank" rel="noreferrer" className={buttonStyles({ variant: "secondary" })}>The Big DAM&apos;s address</a></li>}
              <li><a href={explorerAddress(DEAD_ADDRESS)} target="_blank" rel="noreferrer" className={buttonStyles({ variant: "secondary" })}>The dead address that holds the LP tokens</a></li>
            </ul>
          </>
        )}
      </section>

      {!t.simulated && (
        <section className="sheet mt-6 flex flex-wrap items-center justify-between gap-4 p-6" aria-label="Trade">
          <div>
            <h2 className="text-2xl">Trade it on Flap</h2>
            <p className="mt-1 max-w-[56ch]">Buying and selling happen on Flap, where the token lives. DAM.FUN takes no part in a trade.</p>
          </div>
          <a href={flapTokenUrl(t.address)} target="_blank" rel="noreferrer" className={buttonStyles({ size: "lg" })}>
            Open on Flap
          </a>
        </section>
      )}
    </div>
  );
}
