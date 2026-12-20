"use client";

import { useEffect, useRef } from "react";
import { usePrefersReducedMotion } from "@/lib/hooks";

interface Node {
  angle: number;
  radius: number;
  size: number;
  reachedAt: number | null;
}
interface Pulse {
  node: number;
  start: number;
}

const TRAVEL_MS = 1_400;

/**
 * Hero illustration: a token at the centre, wallets around it, and distributions
 * travelling outward one at a time. It is a drawing of the mechanism — it is not fed by
 * chain data, and the caption says so.
 */
export function FlowIllustration({ className }: { className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const reduced = usePrefersReducedMotion();

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;

    // Deterministic layout (golden-angle spiral) so the picture is the same on every visit.
    const nodes: Node[] = Array.from({ length: 64 }, (_, i) => ({
      angle: i * 2.39996,
      radius: 0.2 + 0.78 * Math.sqrt((i + 1) / 64),
      size: 1.6 + ((i * 7) % 5) * 0.45,
      reachedAt: reduced && i % 3 === 0 ? 0 : null,
    }));
    let pulses: Pulse[] = [];
    let next = 0;
    let frame = 0;
    let lastSpawn = 0;

    const resize = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = canvas.clientWidth * ratio;
      canvas.height = canvas.clientHeight * ratio;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);

    const draw = (time: number) => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      const cx = width * 0.5;
      const cy = height * 0.5;
      const reach = Math.min(width, height) * 0.48;
      const position = (n: Node) => ({ x: cx + Math.cos(n.angle) * n.radius * reach * (width > height ? 1.35 : 1), y: cy + Math.sin(n.angle) * n.radius * reach });
      context.clearRect(0, 0, width, height);

      // Rings: the distance a distribution travels.
      context.strokeStyle = "#18212b";
      context.lineWidth = 1;
      for (const r of [0.34, 0.62, 0.9]) {
        context.beginPath();
        context.ellipse(cx, cy, r * reach * (width > height ? 1.35 : 1), r * reach, 0, 0, Math.PI * 2);
        context.stroke();
      }

      if (!reduced && time - lastSpawn > 520) {
        lastSpawn = time;
        // Reach wallets in a fixed order; start over once everyone has been reached.
        if (next >= nodes.length) {
          next = 0;
          for (const n of nodes) n.reachedAt = null;
        }
        pulses.push({ node: (next * 23) % nodes.length, start: time });
        next++;
      }

      for (const pulse of pulses) {
        const node = nodes[pulse.node]!;
        const target = position(node);
        const t = Math.min(1, (time - pulse.start) / TRAVEL_MS);
        const eased = 1 - Math.pow(1 - t, 3);
        const x = cx + (target.x - cx) * eased;
        const y = cy + (target.y - cy) * eased;
        const gradient = context.createLinearGradient(cx, cy, x, y);
        gradient.addColorStop(0, "rgba(0,229,160,0)");
        gradient.addColorStop(1, "rgba(0,229,160,0.55)");
        context.strokeStyle = gradient;
        context.lineWidth = 1.2;
        context.beginPath();
        context.moveTo(cx, cy);
        context.lineTo(x, y);
        context.stroke();
        context.fillStyle = "#bfe6ff";
        context.beginPath();
        context.arc(x, y, 2.2, 0, Math.PI * 2);
        context.fill();
        if (t >= 1 && node.reachedAt === null) node.reachedAt = time;
      }
      pulses = pulses.filter((p) => time - p.start < TRAVEL_MS + 50);

      for (const node of nodes) {
        const { x, y } = position(node);
        const reached = node.reachedAt !== null;
        const glow = reached && !reduced ? Math.max(0, 1 - (time - node.reachedAt!) / 900) : 0;
        if (glow > 0) {
          context.fillStyle = `rgba(0,229,160,${0.25 * glow})`;
          context.beginPath();
          context.arc(x, y, node.size + 9 * glow, 0, Math.PI * 2);
          context.fill();
        }
        context.fillStyle = reached ? "#bfe6ff" : "#1f3147";
        context.beginPath();
        context.arc(x, y, node.size, 0, Math.PI * 2);
        context.fill();
      }

      // The token.
      context.fillStyle = "#0a1320";
      context.strokeStyle = "#5cb6ff";
      context.lineWidth = 1.5;
      context.beginPath();
      context.arc(cx, cy, 15, 0, Math.PI * 2);
      context.fill();
      context.stroke();
      context.fillStyle = "#f4f7fa";
      context.beginPath();
      context.arc(cx, cy, 4, 0, Math.PI * 2);
      context.fill();

      if (!reduced) frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [reduced]);

  return (
    <figure className={className}>
      <canvas ref={canvasRef} className="size-full" role="img" aria-label="Illustration: a token at the centre sends distributions outward to wallets, one at a time." />
      <figcaption className="absolute right-4 bottom-3 rounded-sm border border-line bg-ink/80 px-2 py-1 text-xs text-muted">Illustration of the mechanism. Not live data.</figcaption>
    </figure>
  );
}
