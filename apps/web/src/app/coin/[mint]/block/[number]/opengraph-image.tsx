import { brand } from "@holderflow/config/branding";
import { ImageResponse } from "next/og";
import { BURNS } from "@/lib/api";
import { GEIST_SEMIBOLD_TTF_BASE64, TITAN_ONE_TTF_BASE64 } from "@/lib/card-fonts";
import { fmtCompactToken, fmtPpm } from "@/lib/format";
import { CX, DOME, DOOR, GROUND, RX, RY, SLOTS } from "@/lib/igloo-geometry";
import { milestonesOf } from "@/lib/milestones";
import { fetchBlock } from "@/lib/server-api";

export const alt = "A receipt for one block of an igloo: what the vault bought and burned.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
/** A finished block does not change; a fresh one settles within the minute. */
export const revalidate = 60;

const C = { paper: "#FDFAF4", line: "#B5D9EE", flow: "#3D93C6", flowDim: "#D3E9F6", sky: "#1D6C9C", text: "#131517", muted: "#5A6672", dome: "#DBEEF9", edge: "#7FBFE3", door: "#2F7396", fracture: "#C4622D" };
/** Printable ASCII only: the card's typefaces carry no other glyphs. */
const plain = (value: string | null | undefined): string => (value ?? "").replace(/[^\x20-\x7E]/g, "").trim();

/** The igloo as it stood at this block: `count` blocks laid, the newest one outlined. */
function iglooSvg(count: number): string {
  const laid = SLOTS.slice(0, Math.min(count, SLOTS.length));
  const blocks = laid.map((s, i) => `<rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" rx="9" fill="${i === laid.length - 1 ? C.flowDim : "#fff"}" stroke="${i === laid.length - 1 ? C.flow : C.edge}" stroke-width="${i === laid.length - 1 ? 5 : 3}"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 240" width="560" height="336">
    <defs><clipPath id="d"><path d="${DOME}"/></clipPath></defs>
    <ellipse cx="${CX}" cy="${GROUND + 4}" rx="198" ry="20" fill="${C.flowDim}"/>
    <path d="${DOME}" fill="${C.dome}"/>
    <g clip-path="url(#d)">${blocks}</g>
    <path d="M${CX - RX} ${GROUND}A${RX} ${RY} 0 0 1 ${CX + RX} ${GROUND}" fill="none" stroke="${C.edge}" stroke-width="3" stroke-linecap="round"${count >= SLOTS.length ? "" : ' stroke-dasharray="3 9"'}/>
    <path d="M${CX - DOOR} ${GROUND + 2}V${GROUND - 38}a${DOOR} ${DOOR} 0 0 1 ${2 * DOOR} 0V${GROUND + 2}Z" fill="${C.flowDim}" stroke="${C.edge}" stroke-width="3" stroke-linejoin="round"/>
    <path d="M${CX - 27} ${GROUND + 2}V${GROUND - 38}a27 27 0 0 1 54 0V${GROUND + 2}Z" fill="${C.door}"/>
  </svg>`;
}

export default async function Image({ params }: { params: Promise<{ mint: string; number: string }> }) {
  const { mint, number } = await params;
  const r = BURNS && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint) && /^[1-9]\d{0,8}$/.test(number) ? await fetchBlock(mint, Number(number)) : null;
  const host = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const symbol = plain(r?.symbol).slice(0, 14);
  const title = r ? (symbol ? `$${symbol}` : plain(r.name).slice(0, 18) || "This igloo") : brand.name;
  const burn = r?.block.burn ?? null;
  const burned = burn && burn.burned !== "0" ? burn.burned : null;
  const when = r ? `${new Date(r.block.completedAt ?? r.block.startedAt).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC` : "";
  // Each figure is straight from the API. With no block (or no answer in time) the card carries none.
  const figures: Array<[string, string]> = r
    ? [
        [fmtCompactToken(r.block.tokensPurchased, r.decimals), "bought"],
        [burned ? fmtCompactToken(burned, r.decimals) : "-", burned ? "burned" : "burned yet"],
        ...(r.burnedPpm && r.burnedPpm !== "0" ? ([[fmtPpm(r.burnedPpm), "of supply"]] as Array<[string, string]>) : []),
      ]
    : [];
  // A milestone block says so on its card, in place of the plain seal or fracture mark.
  const milestone = milestonesOf(r?.milestones)[0]?.label ?? null;
  const signature = burn?.signature ? `burn tx ${burn.signature.slice(0, 6)}...${burn.signature.slice(-6)}` : "";
  const igloo = `data:image/svg+xml;base64,${Buffer.from(iglooSvg(r ? Math.max(1, r.built ?? r.block.number) : SLOTS.length)).toString("base64")}`;

  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", background: C.paper, padding: "52px 64px", fontFamily: "Geist", color: C.text }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ display: "flex", fontFamily: "Titan One", fontSize: 40, color: C.sky }}>{brand.name.toLowerCase()}.</div>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            {milestone && <div style={{ display: "flex", background: C.flow, borderRadius: 999, padding: "10px 24px", fontSize: 24, color: "#fff" }}>{milestone}</div>}
            {burn && (
              <div style={{ display: "flex", border: `3px solid ${burn.decision === "SEAL" ? C.flow : C.fracture}`, borderRadius: 999, padding: "8px 22px", fontSize: 24, color: burn.decision === "SEAL" ? C.sky : C.fracture }}>
                {burn.decision === "SEAL" ? "Seal" : "Fracture"}
              </div>
            )}
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 24 }}>
          <div style={{ display: "flex", flexDirection: "column", maxWidth: 560 }}>
            <div style={{ display: "flex", fontSize: 34, color: C.sky }}>{r ? title : ""}</div>
            <div style={{ display: "flex", fontFamily: "Titan One", fontSize: r ? (r.block.number > 9999 ? 72 : r.block.number > 999 ? 82 : r.block.number > 99 ? 90 : r.block.number > 9 ? 100 : 112) : 112, lineHeight: 1.05, whiteSpace: "nowrap" }}>{r ? `Block #${r.block.number}` : title}</div>
            <div style={{ display: "flex", flexDirection: "column", marginTop: 16, fontSize: 28, color: C.muted, lineHeight: 1.3 }}>
              {(r ? ["Bought with creator fees.", ...(burned ? ["Burned on-chain."] : []), when] : [brand.tagline]).map((line) => (
                <div key={line} style={{ display: "flex" }}>
                  {line}
                </div>
              ))}
            </div>
          </div>
          <img src={igloo} width={460} height={276} />
        </div>

        <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between" }}>
          <div style={{ display: "flex", gap: 20 }}>
            {figures.map(([value, label]) => (
              <div key={label} style={{ display: "flex", flexDirection: "column", background: "#fff", border: `3px solid ${C.line}`, borderRadius: 26, padding: "14px 26px" }}>
                <div style={{ display: "flex", fontFamily: "Titan One", fontSize: 46, lineHeight: 1.1 }}>{value}</div>
                <div style={{ display: "flex", fontSize: 22, color: C.muted }}>{label}</div>
              </div>
            ))}
          </div>
          <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end" }}>
            <div style={{ display: "flex", fontSize: 20, color: C.muted }}>{signature}</div>
            <div style={{ display: "flex", fontSize: 26, color: C.sky }}>{host}</div>
          </div>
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
