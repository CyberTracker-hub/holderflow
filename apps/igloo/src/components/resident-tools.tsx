"use client";

import { residentLabel, type ResidentCosmetics, type ResidentRankKey } from "@holderflow/types";
import { Button } from "@holderflow/ui-igloo";
import { buttonStyles } from "@holderflow/ui-igloo/variants";
import { Download, ExternalLink } from "lucide-react";
import { useRef, useState } from "react";
import { Penguin, rankName } from "./penguin";

const PFP_SIZE = 1024;

/** Draws the penguin to a 1024 px PNG in the browser and saves it. Nothing is uploaded. */
export function DownloadPfp({ number, cosmetics }: { number: number; cosmetics: ResidentCosmetics }) {
  const holder = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const svg = holder.current?.querySelector("svg");
    if (!svg) return;
    setBusy(true);
    setError(null);
    try {
      const copy = svg.cloneNode(true) as SVGSVGElement;
      copy.setAttribute("width", String(PFP_SIZE));
      copy.setAttribute("height", String(PFP_SIZE));
      const source = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(copy))}`;
      const image = new Image();
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error("The picture could not be drawn."));
        image.src = source;
      });
      const canvas = document.createElement("canvas");
      canvas.width = PFP_SIZE;
      canvas.height = PFP_SIZE;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("This browser cannot draw the picture.");
      context.drawImage(image, 0, 0, PFP_SIZE, PFP_SIZE);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("The picture could not be saved.");
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `igloo-resident-${String(number).padStart(4, "0")}.png`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 5_000);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div ref={holder} hidden>
        <Penguin number={number} cosmetics={cosmetics} />
      </div>
      <Button variant="secondary" onClick={() => void save()} loading={busy}>
        <Download className="size-4" aria-hidden /> Download PFP
      </Button>
      {error && (
        <span role="alert" className="text-base text-bad">
          {error}
        </span>
      )}
    </>
  );
}

/** Opens X with a post ready to send. The post names the Resident's number, rank and days; never the wallet or what it holds. */
export function ShareResident({ number, rank, days }: { number: number; rank: ResidentRankKey; days: number }) {
  const origin = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/+$/, "") || (typeof window === "undefined" ? "" : window.location.origin);
  const text = `I'm ${residentLabel(number)} in the IGLOO Village.\n${rankName(rank)}, ${days} ${days === 1 ? "day" : "days"} counted.`;
  const intent = `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(`${origin}/residents/${number}`)}`;
  return (
    <a href={intent} target="_blank" rel="noopener noreferrer" className={buttonStyles({ variant: "secondary" })}>
      Share on X <ExternalLink className="size-4" aria-hidden />
    </a>
  );
}
