import { brand } from "@holderflow/config/branding";
import { ImageResponse } from "next/og";
import { BURNS } from "@/lib/api";
import { GEIST_SEMIBOLD_TTF_BASE64, TITAN_ONE_TTF_BASE64 } from "@/lib/card-fonts";
import { fmtCompactToken, fmtCount, fmtPpm } from "@/lib/format";
import { CX, DOME, DOOR, GROUND, RX, RY, SLOTS } from "@/lib/igloo-geometry";
import { fetchCoin, frozenPpm } from "@/lib/server-api";
import { burnFigures } from "@/lib/supply";

export const alt = "A coin's igloo: blocks built and share of supply burned.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
/** The card is redrawn from the API at most once a minute. */
export const revalidate = 60;

const C = { paper: "#FDFAF4", line: "#B5D9EE", flow: "#3D93C6", flowDim: "#D3E9F6", sky: "#1D6C9C", text: "#131517", muted: "#5A6672", dome: "#DBEEF9", edge: "#7FBFE3", door: "#2F7396" };

/** The igloo with `count` blocks laid, as a standalone SVG. Places without a block stay bare dome, exactly as on the site. */
function iglooSvg(count: number): string {
  const laid = SLOTS.slice(0, Math.min(count, SLOTS.length));
  const complete = count >= SLOTS.length;
  const blocks = laid.map((s) => `<rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" rx="9" fill="#fff" stroke="${C.edge}" stroke-width="3"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 240" width="560" height="336">
    <defs><clipPath id="d"><path d="${DOME}"/></clipPath></defs>
    <ellipse cx="${CX}" cy="${GROUND + 4}" rx="198" ry="20" fill="${C.flowDim}"/>
    <path d="${DOME}" fill="${C.dome}"/>
    <g clip-path="url(#d)">${blocks}</g>
    <path d="M${CX - RX} ${GROUND}A${RX} ${RY} 0 0 1 ${CX + RX} ${GROUND}" fill="none" stroke="${C.edge}" stroke-width="3" stroke-linecap="round"${complete ? "" : ' stroke-dasharray="3 9"'}/>
    <path d="M${CX - DOOR} ${GROUND + 2}V${GROUND - 38}a${DOOR} ${DOOR} 0 0 1 ${2 * DOOR} 0V${GROUND + 2}Z" fill="${C.flowDim}" stroke="${C.edge}" stroke-width="3" stroke-linejoin="round"/>
    <path d="M${CX - 27} ${GROUND + 2}V${GROUND - 38}a27 27 0 0 1 54 0V${GROUND + 2}Z" fill="${C.door}"/>
  </svg>`;
}

/** Printable ASCII only: the card's typefaces carry no other glyphs. */
const plain = (value: string | null | undefined): string => (value ?? "").replace(/[^\x20-\x7E]/g, "").trim();

export default async function Image({ params }: { params: Promise<{ mint: string }> }) {
  const { mint } = await params;
  const c = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint) ? await fetchCoin(mint) : null;

  const symbol = plain(c?.symbol).slice(0, 14);
  const title = c ? (symbol ? `$${symbol}` : plain(c.name).slice(0, 18) || "This igloo") : brand.name;
  const blocks = c?.blocksBuilt ?? 0;
  const ppm = c ? frozenPpm(c) : null;
  // Three figures, each straight from the API. With no coin (or no answer in time) the card carries no figures at all.
  const figures: Array<[string, string]> =
    c && BURNS
      ? [
          [fmtCount(blocks), blocks === 1 ? "ice block built" : "ice blocks built"],
          [ppm === null ? "-" : fmtPpm(ppm), "of supply burned"],
          [fmtCompactToken(burnFigures(c).total.toString(), c.decimals), "burned"],
        ]
      : [];
  const host = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const igloo = `data:image/svg+xml;base64,${Buffer.from(iglooSvg(c ? blocks : SLOTS.length)).toString("base64")}`;

  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", background: C.paper, padding: "52px 64px", fontFamily: "Geist", color: C.text }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ display: "flex", fontFamily: "Titan One", fontSize: 40, color: C.sky }}>{brand.name.toLowerCase()}.</div>
          {c?.isMain && <div style={{ display: "flex", border: `3px solid ${C.line}`, borderRadius: 999, padding: "8px 22px", fontSize: 24, color: C.sky }}>Central Igloo</div>}
        </div>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 24 }}>
          <div style={{ display: "flex", flexDirection: "column", maxWidth: 540 }}>
            <div style={{ display: "flex", fontFamily: "Titan One", fontSize: title.length > 10 ? 76 : title.length > 7 ? 96 : 120, lineHeight: 1 }}>{title}</div>
            <div style={{ display: "flex", flexDirection: "column", marginTop: 20, fontSize: 30, color: C.muted, lineHeight: 1.3 }}>
              {(c ? (blocks === 0 ? ["Laying the foundation", "of its igloo."] : ["Bought with creator fees.", "Burned on-chain."]) : [brand.tagline]).map((line) => (
                <div key={line} style={{ display: "flex" }}>
                  {line}
                </div>
              ))}
            </div>
          </div>
          <img src={igloo} width={500} height={300} />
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
