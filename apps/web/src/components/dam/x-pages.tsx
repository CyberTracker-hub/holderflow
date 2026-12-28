"use client";

import { DAM_SPLIT, DEAD_ADDRESS, explorerAddress, explorerTx, flapTokenUrl, splitTax } from "@holderflow/xlayer";
import { buttonStyles } from "@holderflow/ui/variants";
import Link from "next/link";
import { useState } from "react";
import { Beaver } from "@/components/dam/art";
import { Chip, SimStamp } from "@/components/dam/bits";
import { XHero } from "@/components/dam/x-hero";
import { fmtCompactToken, fmtToken } from "@/lib/format";
import { POOL_STATE_LABEL, percent, shortAddress, useXBigDam, useXChain, useXConfig, useXToken, useXTokens, type XChain, type XToken } from "@/lib/xlayer";

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function Mark({ token }: { token: Pick<XToken, "symbol"> }) {
  return (
    <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-full border-2 border-pine bg-water font-display text-lg font-extrabold">
      {token.symbol.slice(0, 1)}
    </span>
  );
}

/** Where the trading tax goes: the split every token here was launched with. */
export function Split() {
  const parts = splitTax(100n);
  const rows: Array<[string, bigint, string, string]> = [
    ["Burned", parts.burn, "bg-timber", "That share of the tax is burned."],
    ["Liquidity, for good", parts.liquidity, "bg-river", "Added to the token's pool. The LP tokens go to the dead address, so nobody can take the liquidity out."],
    ["The Big DAM", parts.bigDam, "bg-signal", "Paid to The Big DAM, a vault. Half buys DAM.FUN's main token and burns it; half is set aside for that token's liquidity."],
  ];
  return (
    <section className="sheet p-6" aria-label="Where the tax goes">
      <h2 className="text-2xl">Where the tax goes</h2>
      <p className="mt-1 max-w-[66ch]">Flap, whose contracts create the token and carry this out, takes its own fee from the tax first. Of every 100 OKB that is left:</p>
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
      <p className="mt-4 max-w-[70ch] text-sm text-muted">The split is written into the token when it is created. Neither its creator nor DAM.FUN can change it. Flap&apos;s administrators can change the address that receives The Big DAM&apos;s share; each token&apos;s page shows who is paid right now.</p>
    </section>
  );
}

/** The three things a first-time reader should be able to answer after one visit. */
function ThreeAnswers() {
  const items: Array<[string, React.ReactNode]> = [
    ["Who receives the tax?", <>Flap takes its own fee first. Of the rest, 40% is burned, 40% becomes liquidity that stays in the token&apos;s pool, and 20% is paid to The Big DAM, a vault that uses half to buy DAM.FUN&apos;s main token and burn it, and sets half aside for that token&apos;s liquidity. The creator receives none of it.</>],
    ["What can change later?", <>Not the tax and not the split: they are written into the token when it is created, and neither the creator nor DAM.FUN holds a key that changes them. Flap&apos;s administrators can change who receives The Big DAM&apos;s share.</>],
    ["Where can I verify it?", <>Each token&apos;s page links the transaction that created it, and shows what its own contracts answer on X Layer: who is paid, what has been paid, and what has been added as liquidity.</>],
  ];
  return (
    <section className="grid gap-x-10 gap-y-8 pt-16 md:grid-cols-3" aria-label="Three questions">
      {items.map(([question, answer]) => (
        <div key={question} className="border-t-2 border-pine pt-4">
          <h2 className="text-2xl">{question}</h2>
          <p className="mt-2 max-w-[44ch] text-muted">{answer}</p>
        </div>
      ))}
    </section>
  );
}

export function XHome() {
  const tokens = useXTokens();
  const [search, setSearch] = useState("");
  const q = search.trim().toLowerCase();
  const items = (tokens.data?.items ?? []).filter((t) => !q || t.name.toLowerCase().includes(q) || t.symbol.toLowerCase().includes(q) || t.address.toLowerCase() === q);
  return (
    <>
    <XHero />
    <div className="container-page">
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

      <ThreeAnswers />
      <p className="pt-6">
        <Link href="/x/how-it-works" className="text-lg font-semibold text-river-deep underline decoration-2 underline-offset-[5px]">
          How a launch works, step by step
        </Link>
      </p>
    </div>
    </>
  );
}

const clock = (ms: number) => `${new Date(ms).toISOString().slice(11, 19)} UTC`;
const UNREAD = <span className="text-muted">Not read</span>;

/** What the token's own contracts answer on X Layer right now. Nothing in this section is computed or stored by DAM.FUN. */
function Books({ address, bigDam }: { address: string; bigDam: string | null }) {
  const chain = useXChain(address);
  const c: XChain | undefined = chain.data;
  if (chain.isLoading) return <div className="mt-6 h-56 animate-pulse rounded-lg bg-paper-2" aria-busy />;
  if (!c) {
    return (
      <section className="sheet mt-6 p-6" aria-label="On X Layer now">
        <h2 className="text-2xl">On X Layer now</h2>
        <p className="mt-2 max-w-[62ch]">X Layer did not answer, so this token&apos;s figures could not be read. The token itself is not affected.</p>
      </section>
    );
  }
  const unit = c.split && !c.split.paidInOkb ? "of the paired currency" : "OKB";
  const okb = (wei: string | null) => (wei === null ? null : `${fmtToken(wei, 18, 4)} ${unit}`);
  const tokens = (wei: string | null) => (wei === null ? null : fmtCompactToken(wei, 18));
  const withWaiting = (done: string | null, waiting: string | null) => (done === null ? UNREAD : waiting !== null && BigInt(waiting) > 0n ? `${done}, and ${okb(waiting)} waiting to be paid out` : done);
  const deadShare = c.deadWei !== null && c.supplyWei !== null && BigInt(c.supplyWei) > 0n ? Number((BigInt(c.deadWei) * 10_000n) / BigInt(c.supplyWei)) / 100 : null;
  const otherSplit = c.split !== null && (c.split.bigDamBps !== DAM_SPLIT.bigDamBps || c.split.burnBps !== DAM_SPLIT.burnBps || c.split.liquidityBps !== DAM_SPLIT.liquidityBps);
  const receiver =
    c.receiver === null ? (
      UNREAD
    ) : (
      <span className="flex flex-wrap items-center gap-2">
        {c.simulated ? <span className="break-all">{c.receiver}</span> : <a href={explorerAddress(c.receiver)} target="_blank" rel="noreferrer" className="break-all text-river-deep underline">{c.receiver}</a>}
        {c.receiverIsBigDam === true && <Chip tone="water">The Big DAM</Chip>}
        {c.receiverIsBigDam === false && <Chip tone="warn">Not The Big DAM</Chip>}
      </span>
    );
  const rows: Array<[string, React.ReactNode]> = [
    ["Trading", c.state === null ? UNREAD : POOL_STATE_LABEL[c.state]],
    ["Tax now", c.taxRate === null ? UNREAD : c.taxRate.buy === c.taxRate.sell ? `${percent(c.taxRate.buy)} on buys and sells` : `${percent(c.taxRate.buy)} on buys, ${percent(c.taxRate.sell)} on sells`],
    ["Flap's own fee", c.split === null ? (c.simulated ? <span className="text-muted">Not known in the simulation</span> : UNREAD) : `${percent(c.split.flapFeeBps)} of the tax, taken before the split`],
    ["Split in force", c.split === null ? (c.simulated ? <span className="text-muted">The DAM split, as launched</span> : UNREAD) : `${percent(c.split.burnBps)} burned, ${percent(c.split.liquidityBps)} to liquidity, ${percent(c.split.bigDamBps)} to the receiver${c.split.dividendBps > 0 ? `, ${percent(c.split.dividendBps)} to holders` : ""}`],
    ["The receiver is", receiver],
    ["Paid to the receiver so far", withWaiting(okb(c.sentToReceiverWei), c.waitingForReceiverWei)],
    ["Added as liquidity so far", c.liquidityQuoteWei === null ? UNREAD : withWaiting(`${okb(c.liquidityQuoteWei)}${c.liquidityTokensWei !== null ? ` and ${tokens(c.liquidityTokensWei)} tokens` : ""}`, c.waitingForLiquidityWei)],
    ["Supply now", tokens(c.supplyWei) ?? UNREAD],
    ["Held by the dead address", c.deadWei === null ? UNREAD : `${tokens(c.deadWei)}${deadShare !== null ? ` (${deadShare}% of the supply)` : ""}`],
  ];
  return (
    <section className="sheet mt-6 p-6" aria-label="On X Layer now">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 className="text-2xl">On X Layer now</h2>
        <p className="tabular text-sm text-muted">{c.simulated ? (BigInt(c.sentToReceiverWei ?? "0") === 0n && BigInt(c.deadWei ?? "0") === 0n ? "Simulated: a token that has never been traded" : "Simulated: from the trades made in this demo") : `Read from the token's own contracts at ${clock(c.readAtMs)}`}</p>
      </div>
      {c.receiverIsBigDam === false && (
        <p className="mt-3 max-w-[70ch] border-l-4 border-warn pl-3 font-semibold" role="alert">
          The receiver of this token&apos;s tax is no longer The Big DAM{bigDam ? ` (${shortAddress(bigDam)})` : ""}. It was changed after the launch, which only Flap&apos;s administrators can do.
        </p>
      )}
      {otherSplit && (
        <p className="mt-3 max-w-[70ch] border-l-4 border-warn pl-3 font-semibold" role="alert">
          The split in force is not the one this token was launched with.
        </p>
      )}
      <dl className="mt-3 grid gap-x-8 gap-y-2 sm:grid-cols-[auto_1fr]">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="font-semibold">{label}</dt>
            <dd className="tabular">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** The Big DAM on X Layer: its address and what it holds. */
export function BigDamCard() {
  const dam = useXBigDam();
  const d = dam.data;
  return (
    <section id="big-dam" className="sheet scroll-mt-6 p-6" aria-label="The Big DAM">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-2xl">The Big DAM</h2>
        {d?.simulated && <SimStamp />}
      </div>
      <p className="mt-2 max-w-[66ch]">The Big DAM is a vault on X Layer that DAM.FUN&apos;s server runs. Every token launched here is created with it as the receiver of 20% of the tax that is left after Flap&apos;s fee. That is the only thing DAM.FUN is paid.</p>
      <h3 className="mt-5 text-lg">What it does</h3>
      <p className="mt-1 max-w-[66ch]">Half of the OKB that comes in buys DAM.FUN&apos;s main token, and what is bought is burned. The server does this by itself, in small buys. The other half is set aside for the main token&apos;s liquidity. {d?.mainToken ? "" : "The main token has not been launched yet, so the vault only gathers."}</p>
      <p className="mt-2 max-w-[66ch]">The liquidity half waits in the vault for now. Liquidity can only be added once the main token has moved from Flap&apos;s curve to the exchange, and the step that adds it has not been built yet.</p>
      <p className="mt-2 max-w-[66ch] text-sm text-muted">No contract makes it do this: it rests on DAM.FUN&apos;s server, which holds the vault&apos;s key. That key is kept in a signing service built to sign two things only, a buy of the main token through Flap and a transfer of the main token to the dead address.{d?.vault ? " Every buy and every burn is listed below with its transaction." : ""}</p>
      {dam.isLoading ? (
        <div className="mt-4 h-16 animate-pulse rounded-lg bg-paper-2" aria-busy />
      ) : !d ? (
        <p className="mt-4 font-semibold">{(dam.error as { status?: number } | null)?.status === 409 ? "The Big DAM has no address on X Layer yet, so launching is not set up on this site." : "The API did not answer, so the address could not be shown."}</p>
      ) : (
        <dl className="mt-4 grid gap-x-8 gap-y-2 sm:grid-cols-[auto_1fr]">
          <dt className="font-semibold">Address</dt>
          <dd className="tabular break-all">{d.simulated ? d.address : <a href={explorerAddress(d.address)} target="_blank" rel="noreferrer" className="text-river-deep underline">{d.address}</a>}</dd>
          <dt className="font-semibold">Holds now</dt>
          <dd className="tabular">{d.balanceWei === null ? "Not read: X Layer did not answer" : `${fmtToken(d.balanceWei, 18, 4)} OKB`}</dd>
          <dt className="font-semibold">Main token</dt>
          <dd className="tabular break-all">{d.mainToken ? <a href={explorerAddress(d.mainToken)} target="_blank" rel="noreferrer" className="text-river-deep underline">{d.mainToken}</a> : "Not launched yet"}</dd>
          <dt className="font-semibold">Tokens launched here</dt>
          <dd className="tabular">{d.tokens}</dd>
          {d.vault && (
            <>
              <dt className="font-semibold">Buying and burning</dt>
              <dd>{d.vault.enabled ? "Switched on" : "Switched off: the vault only gathers"}</dd>
              <dt className="font-semibold">Spent on buys so far</dt>
              <dd className="tabular">{d.vault.readable ? `${fmtToken(d.vault.boughtWithWei, 18, 4)} OKB` : "Not read"}</dd>
              <dt className="font-semibold">Burned so far</dt>
              <dd className="tabular">{d.vault.readable ? `${fmtToken(d.vault.burnedTokens, 18, 2)} tokens` : "Not read"}</dd>
            </>
          )}
        </dl>
      )}
      {d?.vault && d.vault.actions.length > 0 && (
        <div className="mt-5">
          <h3 className="text-lg">What the vault has done</h3>
          <ol className="ledger mt-2 grid" aria-label="The vault's buys and burns">
            {d.vault.actions.map((a) => (
              <li key={a.txHash} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 py-2 text-sm">
                <span className="font-semibold">{a.kind === "BUY" ? `Bought with ${fmtToken(a.okbWei, 18, 4)} OKB` : `Burned ${fmtToken(a.tokens, 18, 2)} tokens`}</span>
                <span className="tabular text-muted">
                  {new Date(a.atMs).toISOString().slice(0, 16).replace("T", " ")} UTC, {a.status === "LANDED" ? "landed" : a.status === "FAILED" ? "failed, nothing moved" : "sent, not landed yet"}
                </span>
                <a href={explorerTx(a.txHash)} target="_blank" rel="noreferrer" className="font-semibold text-river-deep underline underline-offset-4">
                  Transaction
                </a>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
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
        <Link href="/" className={`${buttonStyles({ variant: "secondary" })} mt-5`}>
          Back to the tokens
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
    ["Of the tax, after Flap's fee", `${percent(DAM_SPLIT.burnBps)} burned, ${percent(DAM_SPLIT.liquidityBps)} to liquidity for good, ${percent(DAM_SPLIT.bigDamBps)} to The Big DAM`],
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
        <h2 className="text-2xl">As it was launched</h2>
        <dl className="mt-3 grid gap-x-8 gap-y-2 sm:grid-cols-[auto_1fr]">
          {facts.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="font-semibold">{label}</dt>
              <dd className="tabular">{value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <Books address={t.address} bigDam={config.data?.bigDam ?? null} />

      <div className="pt-6">
        <Split />
      </div>

      <section className="sheet mt-6 p-6" aria-label="Where to verify">
        <h2 className="text-2xl">Where to verify it</h2>
        {t.simulated ? (
          <p className="mt-2 max-w-[62ch]">Nowhere: this token comes from the local test data, so there is nothing to look up on a chain.</p>
        ) : (
          <>
            <p className="mt-2 max-w-[66ch]">The split is in the transaction that created the token. This site read it from X Layer before it listed the token; you can read the same thing yourself. The figures above are asked from the token and its tax processor each time, and are not stored here.</p>
            <ul className="mt-4 flex flex-wrap gap-3 [&>li]:max-w-full">
              <li><a href={explorerTx(t.txHash)} target="_blank" rel="noreferrer" className={buttonStyles({ variant: "secondary" })}>The launch transaction</a></li>
              <li><a href={explorerAddress(t.address)} target="_blank" rel="noreferrer" className={buttonStyles({ variant: "secondary" })}>The token on the explorer</a></li>
              {config.data?.bigDam && <li><a href={explorerAddress(config.data.bigDam)} target="_blank" rel="noreferrer" className={buttonStyles({ variant: "secondary" })}>The Big DAM&apos;s address</a></li>}
              <li><a href={explorerAddress(DEAD_ADDRESS)} target="_blank" rel="noreferrer" className={`${buttonStyles({ variant: "secondary" })} h-auto min-h-11 max-w-full py-2 text-left whitespace-normal`}>The dead address that holds the LP tokens</a></li>
            </ul>
          </>
        )}
      </section>

      <section className="sheet mt-6 flex flex-wrap items-center justify-between gap-4 p-6" aria-label="Trade">
        <div>
          <h2 className="text-2xl">Trade it</h2>
          <p className="mt-1 max-w-[56ch]">{t.simulated ? "Try a buy and a sell with a simulated wallet, and watch the tax being divided." : "The Terminal quotes Flap's curve and hands the order to your own wallet to sign. DAM.FUN holds no key and takes no part of a trade."}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href={`/x/${t.address}?view=terminal`} className={buttonStyles({ size: "lg" })}>
            Open the Terminal
          </Link>
          {!t.simulated && (
            <a href={flapTokenUrl(t.address)} target="_blank" rel="noreferrer" className={buttonStyles({ variant: "secondary", size: "lg" })}>
              Open on Flap
            </a>
          )}
        </div>
      </section>
    </div>
  );
}
