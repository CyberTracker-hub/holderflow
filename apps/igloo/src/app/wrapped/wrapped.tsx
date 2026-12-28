"use client";

import { ErrorState, Skeleton } from "@holderflow/ui-igloo";
import { buttonStyles, cn } from "@holderflow/ui-igloo/variants";
import { useQuery } from "@tanstack/react-query";
import { Download, ExternalLink } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { rankName } from "@/components/penguin";
import { api } from "@/lib/api";
import { fmtCompactToken, fmtCount, fmtPpm, fmtSol } from "@/lib/format";
import type { CampaignSummary } from "@/lib/types";
import { coinName, type WrappedIgloo, type WrappedResident } from "@/lib/village-types";

const FORMATS: Array<[string, string]> = [["wide", "Wide 1200×630"], ["square", "Square 1080×1080"], ["story", "Story 1080×1920"]];
const utcDate = (iso: string): string => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function Tiles({ tiles }: { tiles: Array<[string, string]> }) {
  return (
    <dl className="grid grid-cols-2 gap-4 md:grid-cols-3">
      {tiles.map(([label, value]) => (
        <div key={label} className="rounded-[22px] border-2 border-line bg-surface px-5 py-4">
          <dt className="text-base text-muted">{label}</dt>
          <dd className="display tabular mt-1 text-3xl break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The card in three sizes, and a post for X that links back here. Nothing is posted by the site. */
function Cards({ query, text, link, name }: { query: string; text: string; link: string; name: string }) {
  const origin = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/+$/, "") || (typeof window === "undefined" ? "" : window.location.origin);
  const intent = `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(`${origin}${link}`)}`;
  return (
    <section className="grid gap-5 lg:grid-cols-[1.3fr_1fr] lg:items-start">
      <img src={`/wrapped/card?${query}&format=wide`} alt={`Wrapped card: ${text}`} width={1200} height={630} className="w-full rounded-[18px] border-2 border-line" />
      <div className="grid gap-3">
        <h3 className="text-2xl">Share cards</h3>
        {FORMATS.map(([format, label]) => (
          <a key={format} href={`/wrapped/card?${query}&format=${format}`} download={`igloo-wrapped-${name}-${format}.png`} className={cn(buttonStyles({ variant: "secondary" }), "justify-between")}>
            {label} <Download className="size-4" aria-hidden />
          </a>
        ))}
        <a href={intent} target="_blank" rel="noopener noreferrer" className={buttonStyles({ variant: "primary" })}>
          Share on X <ExternalLink className="size-4" aria-hidden />
        </a>
        <p className="text-sm text-muted">Opens X with a draft. Nothing is posted for you. The cards never show a wallet address or what a wallet holds.</p>
      </div>
    </section>
  );
}

function IglooWrapped({ mint }: { mint: string }) {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["wrapped", "igloo", mint], queryFn: () => api<WrappedIgloo>(`/v1/wrapped/igloo/${mint}`), retry: false });
  if (isLoading) return <Skeleton className="h-72 rounded-[22px]" />;
  if (error || !data) return <ErrorState detail={error?.message ?? "No answer."} onRetry={() => void refetch()} />;
  const w = data;
  const name = coinName(w);
  return (
    <div className="grid gap-8">
      <div>
        <h2 className="text-5xl">{name} Wrapped</h2>
        <p className="mt-2 text-xl text-muted">
          In the Village since {utcDate(w.registeredAt)}. {w.blocks === 0 ? "Its vault has not built a block yet." : `Its own vault built every block below.`}
        </p>
      </div>
      <Tiles
        tiles={[
          ["Blocks built", fmtCount(w.blocks)],
          ["Seals / fractures", `${fmtCount(w.seals)} / ${fmtCount(w.fractures)}`],
          ["Burned by its vault", w.tokensBurned === "0" ? "0" : fmtCompactToken(w.tokensBurned, w.decimals)],
          ["Of the registered supply", w.burnedPpm === null ? "Unavailable" : w.burnedPpm === "0" ? "0%" : fmtPpm(w.burnedPpm)],
          ["SOL spent on buybacks", fmtSol(w.solSpentLamports, 3)],
          ["Largest burn", w.biggestBurn ? `${fmtCompactToken(w.biggestBurn.amount, w.decimals)}${w.biggestBurn.block ? ` (block ${w.biggestBurn.block})` : ""}` : "none yet"],
          ["Busiest day", w.busiestDay ? `${fmtCount(w.busiestDay.blocks)} ${w.busiestDay.blocks === 1 ? "block" : "blocks"}, ${utcDate(`${w.busiestDay.day}T00:00:00Z`)}` : "none yet"],
          ["Weeks won", w.isMain ? "Not in the race" : fmtCount(w.crowns)],
          ["Weeks on the podium", w.isMain ? "Not in the race" : fmtCount(w.podiums)],
        ]}
      />
      <Cards query={`kind=igloo&mint=${w.mint}`} name={(w.symbol ?? "igloo").replace(/[^a-zA-Z0-9]/g, "").toLowerCase() || "igloo"} link={`/wrapped?igloo=${w.mint}`} text={`${name} Wrapped on IGLOO: ${fmtCount(w.blocks)} ${w.blocks === 1 ? "block" : "blocks"} built by its own vault.`} />
      <p className="text-base text-muted">
        Every figure is from the vault&apos;s recorded rounds and burns. See them on <Link href={`/coin/${w.mint}`} className="font-semibold text-sky hover:underline">{name}&apos;s page</Link>. What a vault has done says nothing about a coin&apos;s future price.
      </p>
    </div>
  );
}

function ResidentWrapped({ number }: { number: number }) {
  const { data, isLoading, error } = useQuery({ queryKey: ["wrapped", "resident", number], queryFn: () => api<WrappedResident>(`/v1/wrapped/resident/${number}`), retry: false });
  if (isLoading) return <Skeleton className="h-72 rounded-[22px]" />;
  if (error || !data) return <p className="rounded-[22px] border-2 border-dashed border-line px-6 py-8 text-center text-lg text-muted">No Resident has number {number}.</p>;
  const r = data.resident;
  return (
    <div className="grid gap-8">
      <div>
        <h2 className="text-5xl">{r.label} Wrapped</h2>
        <p className="mt-2 text-xl text-muted">
          {rankName(r.rank)}. Moved in {utcDate(r.joinedAt)}.
        </p>
      </div>
      <Tiles
        tiles={[
          ["Days counted", fmtCount(r.days)],
          ["Rank", rankName(r.rank)],
          ["Achievements", fmtCount(r.achievements.length)],
          ["Community Pick votes", fmtCount(data.votes)],
          ["Snowballs thrown", fmtCount(data.snowballs)],
          ["Direct hits", fmtCount(data.directHits)],
        ]}
      />
      <Cards query={`kind=resident&number=${r.number}`} name={`resident-${r.number}`} link={`/wrapped?resident=${r.number}`} text={`${r.label} Wrapped: ${rankName(r.rank)} of the IGLOO Village, ${fmtCount(r.days)} ${r.days === 1 ? "day" : "days"} counted.`} />
      <p className="text-base text-muted">
        A Resident&apos;s Wrapped shows what it did in the Village. It never shows the wallet address or what the wallet holds. <Link href={`/residents/${r.number}`} className="font-semibold text-sky hover:underline">Open the profile</Link>.
      </p>
    </div>
  );
}

export function Wrapped({ igloo, resident }: { igloo: string | null; resident: number | null }) {
  const [kind, setKind] = useState<"igloo" | "resident">(resident ? "resident" : "igloo");
  const [mint, setMint] = useState<string | null>(igloo);
  const [number, setNumber] = useState<number | null>(resident);
  const [typed, setTyped] = useState(resident ? String(resident) : "");
  const tokens = useQuery({ queryKey: ["tokens", "map"], queryFn: () => api<{ items: CampaignSummary[] }>("/v1/tokens?limit=100"), staleTime: 60_000 });
  const coins = [...(tokens.data?.items ?? [])].sort((a, b) => Number(b.isMain ?? false) - Number(a.isMain ?? false) || (b.blocksBuilt ?? 0) - (a.blocksBuilt ?? 0));
  const chosen = mint ?? coins[0]?.mint ?? null;
  return (
    <div className="grid gap-10">
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex gap-1 rounded-full border-2 border-line bg-surface p-1.5" role="group" aria-label="Whose Wrapped">
          {(["igloo", "resident"] as const).map((key) => (
            <button key={key} type="button" aria-pressed={kind === key} onClick={() => setKind(key)} className={cn("rounded-full px-4 py-1.5 text-base font-semibold", kind === key ? "bg-flow text-white" : "text-sky hover:bg-sky-dim")}>
              {key === "igloo" ? "An igloo" : "A Resident"}
            </button>
          ))}
        </div>
        {kind === "igloo" ? (
          <label className="flex items-center gap-3 text-lg">
            <span className="text-muted">Igloo</span>
            <select value={chosen ?? ""} onChange={(e) => setMint(e.target.value)} className="h-11 max-w-56 rounded-full border-2 border-line bg-surface px-4 text-base font-semibold text-sky">
              {coins.map((c) => (
                <option key={c.mint} value={c.mint}>
                  {coinName(c)}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <form
            className="flex items-center gap-3 text-lg"
            onSubmit={(e) => {
              e.preventDefault();
              const n = Number(typed);
              setNumber(Number.isInteger(n) && n > 0 ? n : null);
            }}
          >
            <label htmlFor="wrapped-resident" className="text-muted">
              Resident number
            </label>
            <input id="wrapped-resident" inputMode="numeric" pattern="[0-9]*" value={typed} onChange={(e) => setTyped(e.target.value.replace(/\D/g, "").slice(0, 9))} placeholder="42" className="h-11 w-28 rounded-full border-2 border-line bg-surface px-4 text-base font-semibold" />
            <button type="submit" className={buttonStyles({ variant: "secondary", size: "md" })}>
              Show
            </button>
          </form>
        )}
      </div>
      {kind === "igloo" ? (
        chosen ? (
          <IglooWrapped key={chosen} mint={chosen} />
        ) : tokens.isLoading ? (
          <Skeleton className="h-72 rounded-[22px]" />
        ) : (
          <p className="text-lg text-muted">No igloo is registered yet.</p>
        )
      ) : number ? (
        <ResidentWrapped key={number} number={number} />
      ) : (
        <p className="rounded-[22px] border-2 border-dashed border-line px-6 py-8 text-center text-lg text-muted">Type a Resident number to see its Wrapped. Yours is on your Resident Pass.</p>
      )}
    </div>
  );
}
