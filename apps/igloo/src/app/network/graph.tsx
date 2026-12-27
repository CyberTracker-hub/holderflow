"use client";

import type { RealtimeEvent } from "@holderflow/types";
import { Address, Button, EmptyState, ErrorState, Field, Input, Notice, Panel, Skeleton } from "@holderflow/ui-igloo";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Minus, Plus, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, solscanAccount, solscanTx } from "@/lib/api";
import { fmtDate, timeAgo } from "@/lib/format";
import { useLiveEvents, usePrefersReducedMotion } from "@/lib/hooks";
import type { NetworkGraph } from "@/lib/types";

interface Point {
  id: string;
  kind: "token" | "wallet";
  label: string;
  x: number;
  y: number;
  r: number;
  /** null = not yet observed, true/false = last observation. Tokens: undefined. */
  retained?: boolean | null;
  cluster?: number;
}

const RANGES = [
  ["all", "All time", 0],
  ["30d", "30 days", 30 * 86_400_000],
  ["7d", "7 days", 7 * 86_400_000],
  ["24h", "24 hours", 86_400_000],
] as const;

/** Wallets beyond this are drawn as one cluster node per token (level of detail). */
const DETAIL_LIMIT = 220;

/**
 * Deterministic radial layout: tokens on a ring, each token's recipients on a
 * golden-angle spiral around it. No physics, so it is stable, cheap and reproducible.
 */
function layout(graph: NetworkGraph): { points: Point[]; links: Array<[number, number]> } {
  const points: Point[] = [];
  const links: Array<[number, number]> = [];
  const tokenCount = Math.max(graph.tokens.length, 1);
  const ring = tokenCount === 1 ? 0 : 260 + tokenCount * 18;
  const walletIndex = new Map<string, number>();

  graph.tokens.forEach((token, t) => {
    const angle = (t / tokenCount) * Math.PI * 2 - Math.PI / 2;
    const cx = Math.cos(angle) * ring;
    const cy = Math.sin(angle) * ring;
    const tokenIdx = points.push({ id: token.id, kind: "token", label: token.symbol ? `$${token.symbol}` : token.id.slice(0, 4), x: cx, y: cy, r: 13 }) - 1;
    const edges = graph.edges.filter((e) => e.token === token.id);
    const visible = edges.slice(0, Math.floor(DETAIL_LIMIT / tokenCount) || 1);
    visible.forEach((edge, i) => {
      let idx = walletIndex.get(edge.wallet);
      if (idx === undefined) {
        const a = i * 2.39996;
        const d = 38 + 13 * Math.sqrt(i + 1);
        idx = points.push({ id: edge.wallet, kind: "wallet", label: edge.wallet, x: cx + Math.cos(a) * d, y: cy + Math.sin(a) * d, r: 3.2, retained: edge.retained }) - 1;
        walletIndex.set(edge.wallet, idx);
      }
      links.push([tokenIdx, idx]);
    });
    if (edges.length > visible.length) {
      const idx = points.push({ id: `cluster:${token.id}`, kind: "wallet", label: `${edges.length - visible.length} more recipients`, x: cx, y: cy + 38 + 13 * Math.sqrt(visible.length + 8), r: 9, cluster: edges.length - visible.length, retained: null }) - 1;
      links.push([tokenIdx, idx]);
    }
  });
  return { points, links };
}

export function NetworkView() {
  const client = useQueryClient();
  const reduced = usePrefersReducedMotion();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const view = useRef({ x: 0, y: 0, k: 1 });
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const pulses = useRef<Array<{ token: string; start: number }>>([]);
  const [mint, setMint] = useState("");
  const [range, setRange] = useState<(typeof RANGES)[number][0]>("all");
  const [search, setSearch] = useState("");
  const [hover, setHover] = useState<Point | null>(null);
  const [selected, setSelected] = useState<Point | null>(null);
  const [, redraw] = useState(0);

  const since = useMemo(() => {
    const ms = RANGES.find((r) => r[0] === range)![2];
    // Rounded to the hour so the query key is stable between renders.
    return ms ? new Date(Math.floor((Date.now() - ms) / 3_600_000) * 3_600_000).toISOString() : null;
  }, [range]);

  const graph = useQuery({
    queryKey: ["network", mint, since],
    queryFn: () => {
      const params = new URLSearchParams({ limit: "600" });
      if (mint) params.set("mint", mint);
      if (since) params.set("since", since);
      return api<NetworkGraph>(`/v1/network?${params}`);
    },
  });
  const tokens = useQuery({ queryKey: ["network", "tokens"], queryFn: () => api<NetworkGraph>("/v1/network?limit=10") });

  const { points, links } = useMemo(() => (graph.data ? layout(graph.data) : { points: [], links: [] }), [graph.data]);
  const needle = search.trim().toLowerCase();
  const matches = useMemo(() => (needle ? new Set(points.filter((p) => p.id.toLowerCase().includes(needle) || p.label.toLowerCase().includes(needle)).map((p) => p.id)) : null), [points, needle]);

  useLiveEvents(
    useCallback(
      (event: RealtimeEvent) => {
        if (event.type !== "distribution.confirmed" || !event.mint) return;
        pulses.current.push({ token: event.mint, start: performance.now() });
        void client.invalidateQueries({ queryKey: ["network"] });
      },
      [client],
    ),
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    let frame = 0;
    const draw = (time: number) => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (canvas.width !== width * ratio || canvas.height !== height * ratio) {
        canvas.width = width * ratio;
        canvas.height = height * ratio;
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);
      const { x: ox, y: oy, k } = view.current;
      const sx = (p: Point) => width / 2 + (p.x + ox) * k;
      const sy = (p: Point) => height / 2 + (p.y + oy) * k;

      context.lineWidth = 1;
      for (const [a, b] of links) {
        const from = points[a]!;
        const to = points[b]!;
        const dim = matches && !matches.has(to.id) && !matches.has(from.id);
        context.strokeStyle = dim ? "rgba(32,42,53,0.35)" : to.retained ? "rgba(0,229,160,0.28)" : "rgba(132,146,166,0.22)";
        context.beginPath();
        context.moveTo(sx(from), sy(from));
        context.lineTo(sx(to), sy(to));
        context.stroke();
      }

      for (const p of points) {
        const dim = matches && !matches.has(p.id);
        const x = sx(p);
        const y = sy(p);
        const r = p.kind === "token" ? p.r : Math.max(1.6, p.r * Math.min(1.6, Math.sqrt(k)));
        context.globalAlpha = dim ? 0.18 : 1;
        if (p.kind === "token") {
          context.fillStyle = "#ffffff";
          context.strokeStyle = "#7fbfe3";
          context.lineWidth = 1.5;
          context.beginPath();
          context.arc(x, y, r, 0, Math.PI * 2);
          context.fill();
          context.stroke();
          context.fillStyle = "#f4f7fa";
          context.font = "500 11px var(--font-geist-mono), monospace";
          context.textAlign = "center";
          context.fillText(p.label, x, y + r + 14);
        } else if (p.cluster) {
          context.fillStyle = "#18212b";
          context.strokeStyle = "#8492a6";
          context.setLineDash([3, 3]);
          context.beginPath();
          context.arc(x, y, r, 0, Math.PI * 2);
          context.fill();
          context.stroke();
          context.setLineDash([]);
          context.fillStyle = "#8492a6";
          context.font = "10px var(--font-geist-mono), monospace";
          context.textAlign = "center";
          context.fillText(`+${p.cluster}`, x, y + 3.5);
        } else {
          // Retained: solid green. Not retained: hollow. Not yet observed: grey.
          context.beginPath();
          context.arc(x, y, r, 0, Math.PI * 2);
          if (p.retained === true) {
            context.fillStyle = "#3d93c6";
            context.fill();
          } else if (p.retained === false) {
            context.strokeStyle = "#8492a6";
            context.lineWidth = 1;
            context.stroke();
          } else {
            context.fillStyle = "#3a4856";
            context.fill();
          }
        }
        if (p.id === selected?.id || p.id === hover?.id) {
          context.globalAlpha = 1;
          context.strokeStyle = "#f4f7fa";
          context.lineWidth = 1.5;
          context.beginPath();
          context.arc(x, y, r + 4, 0, Math.PI * 2);
          context.stroke();
        }
        context.globalAlpha = 1;
      }

      // A confirmed distribution arriving live: one ring expanding from its token.
      pulses.current = pulses.current.filter((pulse) => time - pulse.start < 1_600);
      for (const pulse of pulses.current) {
        const token = points.find((p) => p.id === pulse.token);
        if (!token) continue;
        const t = (time - pulse.start) / 1_600;
        context.strokeStyle = `rgba(0,229,160,${0.7 * (1 - t)})`;
        context.lineWidth = 2;
        context.beginPath();
        context.arc(sx(token), sy(token), token.r + (reduced ? 20 : 90 * t), 0, Math.PI * 2);
        context.stroke();
      }
      if (pulses.current.length > 0) frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    // Redraw on demand (state changes bump `redraw`), not on a permanent animation loop.
    const interval = setInterval(() => pulses.current.length > 0 && (frame = requestAnimationFrame(draw)), 400);
    const observer = new ResizeObserver(() => (frame = requestAnimationFrame(draw)));
    observer.observe(canvas);
    return () => {
      cancelAnimationFrame(frame);
      clearInterval(interval);
      observer.disconnect();
    };
  });

  const pointAt = (clientX: number, clientY: number): Point | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const { x: ox, y: oy, k } = view.current;
    const wx = (clientX - rect.left - rect.width / 2) / k - ox;
    const wy = (clientY - rect.top - rect.height / 2) / k - oy;
    let best: Point | null = null;
    let bestDistance = Infinity;
    for (const p of points) {
      const d = Math.hypot(p.x - wx, p.y - wy);
      if (d < Math.max(p.r + 4, 9 / k) && d < bestDistance) {
        best = p;
        bestDistance = d;
      }
    }
    return best;
  };

  const zoom = (factor: number) => {
    view.current.k = Math.min(6, Math.max(0.25, view.current.k * factor));
    redraw((n) => n + 1);
  };

  const selectedEdges = selected && graph.data ? graph.data.edges.filter((e) => (selected.kind === "wallet" ? e.wallet === selected.id : e.token === selected.id)) : [];

  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_20rem]">
      <div className="grid gap-4">
        <div className="grid gap-4 rounded-lg border border-line bg-ink-2 p-4 sm:grid-cols-3">
          <Field label="Token" htmlFor="token">
            <select id="token" value={mint} onChange={(e) => setMint(e.target.value)} className="h-10 rounded-md border border-line bg-ink px-3 text-base">
              <option value="">All registered tokens</option>
              {tokens.data?.tokens.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.symbol ? `$${t.symbol}` : t.id.slice(0, 8)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Time range" htmlFor="range">
            <select id="range" value={range} onChange={(e) => setRange(e.target.value as typeof range)} className="h-10 rounded-md border border-line bg-ink px-3 text-base">
              {RANGES.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Find a wallet or token" htmlFor="find">
            <Input id="find" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Address or symbol" className="tabular" />
          </Field>
        </div>

        <Panel className="relative h-[34rem] overflow-hidden bg-ink">
          {graph.isLoading ? (
            <Skeleton className="size-full rounded-none" />
          ) : graph.error ? (
            <div className="p-6">
              <ErrorState detail={graph.error.message} onRetry={() => void graph.refetch()} />
            </div>
          ) : points.length === 0 ? (
            <div className="p-6">
              <EmptyState title="Nothing to draw yet">The network view shows confirmed distributions. There are none for this selection.</EmptyState>
            </div>
          ) : (
            <>
              <canvas
                ref={canvasRef}
                className="size-full cursor-grab touch-none active:cursor-grabbing"
                role="img"
                aria-label={`Distribution graph: ${graph.data?.tokens.length ?? 0} tokens, ${graph.data?.coverage.returned ?? 0} distribution events shown.`}
                onPointerDown={(e) => {
                  drag.current = { x: e.clientX, y: e.clientY, moved: false };
                  e.currentTarget.setPointerCapture(e.pointerId);
                }}
                onPointerMove={(e) => {
                  if (drag.current) {
                    const dx = e.clientX - drag.current.x;
                    const dy = e.clientY - drag.current.y;
                    if (Math.abs(dx) + Math.abs(dy) > 3) drag.current.moved = true;
                    view.current.x += dx / view.current.k;
                    view.current.y += dy / view.current.k;
                    drag.current.x = e.clientX;
                    drag.current.y = e.clientY;
                    redraw((n) => n + 1);
                  } else {
                    const p = pointAt(e.clientX, e.clientY);
                    if (p?.id !== hover?.id) setHover(p);
                  }
                }}
                onPointerUp={(e) => {
                  if (drag.current && !drag.current.moved) setSelected(pointAt(e.clientX, e.clientY));
                  drag.current = null;
                }}
                onPointerLeave={() => setHover(null)}
                onWheel={(e) => zoom(e.deltaY < 0 ? 1.12 : 0.89)}
              />
              <div className="absolute top-3 right-3 flex flex-col gap-1.5">
                <Button variant="secondary" size="sm" className="size-8 px-0" aria-label="Zoom in" onClick={() => zoom(1.3)}>
                  <Plus className="size-4" />
                </Button>
                <Button variant="secondary" size="sm" className="size-8 px-0" aria-label="Zoom out" onClick={() => zoom(0.77)}>
                  <Minus className="size-4" />
                </Button>
                <Button variant="secondary" size="sm" className="size-8 px-0" aria-label="Reset view" onClick={() => ((view.current = { x: 0, y: 0, k: 1 }), redraw((n) => n + 1))}>
                  <RotateCcw className="size-4" />
                </Button>
              </div>
              {hover && (
                <div className="pointer-events-none absolute bottom-3 left-3 rounded-md border border-line bg-surface px-3 py-2 text-xs">
                  <span className="tabular">{hover.cluster ? hover.label : hover.kind === "token" ? `${hover.label}  ${hover.id.slice(0, 8)}…` : `${hover.id.slice(0, 8)}…${hover.id.slice(-6)}`}</span>
                  {hover.kind === "wallet" && !hover.cluster && <span className="ml-2 text-muted">{hover.retained === true ? "retained" : hover.retained === false ? "no longer holds" : "not yet observed"}</span>}
                </div>
              )}
              <ul className="absolute top-3 left-3 grid gap-1 rounded-md border border-line bg-ink/85 px-3 py-2 text-xs text-muted">
                <li className="flex items-center gap-2"><span className="size-2.5 rounded-full border border-sky bg-ink-2" /> Registered token</li>
                <li className="flex items-center gap-2"><span className="size-2 rounded-full bg-flow" /> Recipient, still holding</li>
                <li className="flex items-center gap-2"><span className="size-2 rounded-full border border-muted" /> Recipient, no longer holding</li>
                <li className="flex items-center gap-2"><span className="size-2 rounded-full bg-[#3a4856]" /> Recipient, not yet observed</li>
              </ul>
            </>
          )}
        </Panel>
        {graph.data && (
          <Notice tone={graph.data.coverage.sampled ? "warn" : "info"} title={graph.data.coverage.sampled ? `Sampled: showing the ${graph.data.coverage.returned.toLocaleString("en-US")} most recent of ${graph.data.coverage.total.toLocaleString("en-US")} distributions` : `Showing all ${graph.data.coverage.total.toLocaleString("en-US")} distributions for this selection`}>
            {graph.data.coverage.note} Updated {timeAgo(graph.data.asOf)}.
          </Notice>
        )}
      </div>

      <Panel className="h-fit p-5">
        <h2 className="text-lg">Details</h2>
        {!selected ? (
          <p className="mt-2 text-sm text-muted">Select a token or wallet in the graph. Drag to pan, scroll or use the buttons to zoom.</p>
        ) : selected.cluster ? (
          <p className="mt-2 text-sm text-muted">{selected.label} are not drawn individually. Filter by token or time range, or open the campaign page for the full paginated list.</p>
        ) : (
          <div className="mt-3 grid gap-3 text-sm">
            <Address value={selected.id} href={solscanAccount(selected.id)} chars={8} />
            <Link href={selected.kind === "token" ? `/coin/${selected.id}` : `/wallet/${selected.id}`} className="text-sky hover:underline">
              {selected.kind === "token" ? "Open campaign dashboard" : "Open wallet lookup"}
            </Link>
            <p className="text-muted">{selectedEdges.length} distribution{selectedEdges.length === 1 ? "" : "s"} in view</p>
            <ul className="grid max-h-72 gap-2 overflow-y-auto">
              {selectedEdges.slice(0, 30).map((e) => (
                <li key={`${e.token}-${e.wallet}`} className="rounded-md border border-line-soft px-3 py-2">
                  <p className="tabular">{selected.kind === "token" ? `${e.wallet.slice(0, 6)}…${e.wallet.slice(-4)}` : `${e.token.slice(0, 6)}…${e.token.slice(-4)}`}</p>
                  <p className="text-xs text-muted">
                    Round {e.round}, {fmtDate(e.at)}
                    {e.signature && (
                      <>
                        {" "}
                        <a href={solscanTx(e.signature)} target="_blank" rel="noreferrer noopener" className="text-sky hover:underline">
                          transaction
                        </a>
                      </>
                    )}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Panel>
    </div>
  );
}
