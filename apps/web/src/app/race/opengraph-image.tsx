import { brand } from "@holderflow/config/branding";
import { ImageResponse } from "next/og";
import { BURNS } from "@/lib/api";
import { GEIST_SEMIBOLD_TTF_BASE64, TITAN_ONE_TTF_BASE64 } from "@/lib/card-fonts";
import { fmtCount } from "@/lib/format";
import { fetchRace } from "@/lib/server-api";

export const alt = "This week's race: the igloos that built the most blocks.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** Rendered when asked for, not when the site is built: the standing changes all week, and at build time there is no API to read it from. */
export const dynamic = "force-dynamic";

const C = { paper: "#FDFAF4", line: "#B5D9EE", flow: "#3D93C6", flowDim: "#D3E9F6", sky: "#1D6C9C", text: "#131517", muted: "#5A6672", edge: "#7FBFE3" };
/** Printable ASCII only: the card's typefaces carry no other glyphs. */
const plain = (value: string | null | undefined): string => (value ?? "").replace(/[^\x20-\x7E]/g, "").trim();
const day = (iso: string, shift = 0): string => new Date(new Date(iso).getTime() + shift).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

export default async function Image() {
  const race = BURNS ? await fetchRace() : null;
  const top = race?.items.slice(0, 3) ?? [];
  const most = top[0]?.blocks ?? 1;
  const host = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/^https?:\/\//, "").replace(/\/+$/, "");
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", background: C.paper, padding: "52px 64px", fontFamily: "Geist", color: C.text }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ display: "flex", fontFamily: "Titan One", fontSize: 40, color: C.sky }}>{brand.name.toLowerCase()}.</div>
          {race && (
            <div style={{ display: "flex", border: `3px solid ${C.line}`, borderRadius: 999, padding: "8px 22px", fontSize: 24, color: C.sky }}>
              {day(race.week.start)} to {day(race.week.end, -86_400_000)}, UTC
            </div>
          )}
        </div>

        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", fontFamily: "Titan One", fontSize: 92, lineHeight: 1 }}>The Race</div>
          <div style={{ display: "flex", marginTop: 12, fontSize: 30, color: C.muted }}>Blocks each igloo's own vault built this week.</div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {top.length === 0 ? (
            <div style={{ display: "flex", fontSize: 32, color: C.muted }}>{race ? "No block has been built this week yet." : ""}</div>
          ) : (
            top.map((e) => {
              const name = e.symbol ? `$${plain(e.symbol).slice(0, 14)}` : plain(e.name).slice(0, 18) || "An igloo";
              return (
                <div key={e.mint} style={{ display: "flex", alignItems: "center", gap: 22 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 62, height: 62, borderRadius: 999, background: e.rank === 1 ? C.flow : C.flowDim, color: e.rank === 1 ? "#fff" : C.sky, fontFamily: "Titan One", fontSize: 32 }}>{e.rank}</div>
                  <div style={{ display: "flex", width: 330, fontFamily: "Titan One", fontSize: 40 }}>{name}</div>
                  <div style={{ display: "flex", flex: 1, height: 26, borderRadius: 999, background: "#fff", border: `3px solid ${C.line}` }}>
                    <div style={{ display: "flex", width: `${Math.max(6, Math.round((e.blocks / most) * 100))}%`, borderRadius: 999, background: C.edge }} />
                  </div>
                  <div style={{ display: "flex", justifyContent: "flex-end", width: 210, fontSize: 32 }}>
                    {fmtCount(e.blocks)} {e.blocks === 1 ? "block" : "blocks"}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between" }}>
          <div style={{ display: "flex", fontSize: 22, color: C.muted }}>No prize. Says nothing about price.</div>
          <div style={{ display: "flex", fontSize: 26, color: C.sky }}>{host}</div>
        </div>
      </div>
    ),
    {
      ...size,
      fonts: [
        { name: "Titan One", data: Buffer.from(TITAN_ONE_TTF_BASE64, "base64"), weight: 400, style: "normal" },
        { name: "Geist", data: Buffer.from(GEIST_SEMIBOLD_TTF_BASE64, "base64"), weight: 600, style: "normal" },
      ],
    },
  );
}
