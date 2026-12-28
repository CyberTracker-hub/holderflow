import { brand } from "@holderflow/config/branding";
import { ImageResponse } from "next/og";
import { Penguin, rankName } from "@/components/penguin";
import { BURNS } from "@/lib/api";
import { GEIST_SEMIBOLD_TTF_BASE64, TITAN_ONE_TTF_BASE64 } from "@/lib/card-fonts";
import { fmtCompactToken, fmtCount, fmtPpm } from "@/lib/format";
import { fetchWrappedIgloo, fetchWrappedResident } from "@/lib/server-api";

export const dynamic = "force-dynamic";

const C = { paper: "#FDFAF4", white: "#FFFFFF", line: "#B5D9EE", flow: "#3D93C6", flowDim: "#D3E9F6", sky: "#1D6C9C", door: "#2F7396", edge: "#7FBFE3", text: "#131517", muted: "#5A6672" };
const SIZES: Record<string, { width: number; height: number }> = { wide: { width: 1200, height: 630 }, square: { width: 1080, height: 1080 }, story: { width: 1080, height: 1920 } };
/** Printable ASCII only: the card's typefaces carry no other glyphs. */
const plain = (value: string | null | undefined): string => (value ?? "").replace(/[^\x20-\x7E]/g, "").trim();

function IglooArt({ size }: { size: number }) {
  return (
    <svg width={size} height={size * 0.68} viewBox="0 0 200 136">
      <ellipse cx="100" cy="122" rx="96" ry="12" fill={C.flowDim} />
      <path d="M18 120A82 78 0 0 1 182 120Z" fill={C.white} stroke={C.edge} strokeWidth="5" />
      <path d="M38 82Q100 64 162 82M60 52Q100 40 140 52M74 82V54M126 82V54M52 120V84M148 120V84" fill="none" stroke={C.line} strokeWidth="3.5" />
      <path d="M85 120V100A15 15 0 0 1 115 100V120Z" fill={C.door} />
      <path d="M100 42V14" stroke={C.door} strokeWidth="4" strokeLinecap="round" />
      <path d="M102 14l26 9-26 10Z" fill={C.flow} />
    </svg>
  );
}

/**
 * Wrapped share cards in three sizes: wide (1200x630), square (1080x1080) and story (1080x1920).
 * A Resident's card carries the number, the rank and what the Resident did in the Village.
 * It never carries the wallet address or what the wallet holds.
 */
export async function GET(request: Request): Promise<Response> {
  const q = new URL(request.url).searchParams;
  const format = q.get("format") ?? "wide";
  const size = SIZES[format];
  const kind = q.get("kind");
  if (!BURNS || !size || (kind !== "igloo" && kind !== "resident")) return new Response("Not found", { status: 404 });

  let title = "";
  let sub = "";
  let stats: Array<[string, string]> = [];
  let art: React.ReactNode = null;
  const artSize = format === "wide" ? 250 : format === "square" ? 330 : 520;

  if (kind === "igloo") {
    const mint = q.get("mint") ?? "";
    const w = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint) ? await fetchWrappedIgloo(mint) : null;
    if (!w) return new Response("Not found", { status: 404 });
    title = w.symbol ? `$${plain(w.symbol).slice(0, 12)}` : plain(w.name).slice(0, 16) || "An igloo";
    sub = `${fmtCount(w.daysInVillage)} ${w.daysInVillage === 1 ? "day" : "days"} in the Village`;
    stats = [
      [fmtCount(w.blocks), w.blocks === 1 ? "block built" : "blocks built"],
      [w.burnedPpm && w.burnedPpm !== "0" ? fmtPpm(w.burnedPpm) : "0%", "of supply burned by its vault"],
      [fmtCompactToken(w.tokensBurned, w.decimals), "tokens burned"],
      [`${fmtCount(w.seals)} / ${fmtCount(w.fractures)}`, "seals / fractures"],
    ];
    art = <IglooArt size={artSize} />;
  } else {
    const raw = q.get("number") ?? "";
    const w = /^\d{1,9}$/.test(raw) ? await fetchWrappedResident(Number(raw)) : null;
    if (!w) return new Response("Not found", { status: 404 });
    title = w.resident.label;
    sub = `${rankName(w.resident.rank)} of the Village`;
    stats = [
      [fmtCount(w.resident.days), w.resident.days === 1 ? "day counted" : "days counted"],
      [fmtCount(w.resident.achievements.length), w.resident.achievements.length === 1 ? "achievement" : "achievements"],
      [fmtCount(w.votes), w.votes === 1 ? "Community Pick vote" : "Community Pick votes"],
      [fmtCount(w.snowballs), w.snowballs === 1 ? "snowball thrown" : "snowballs thrown"],
    ];
    art = (
      <div style={{ display: "flex", width: artSize, height: artSize, borderRadius: artSize * 0.14, border: `6px solid ${C.line}`, overflow: "hidden" }}>{Penguin({ number: w.resident.number, cosmetics: w.resident.cosmetics, size: artSize - 12 })}</div>
    );
  }

  const host = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const wide = format === "wide";
  const story = format === "story";
  const pad = wide ? 56 : story ? 90 : 72;
  const titleSize = wide ? (title.length > 12 ? 70 : 92) : story ? (title.length > 12 ? 96 : 130) : title.length > 12 ? 84 : 112;
  const statWidth = wide ? 250 : (size.width - pad * 2 - 28) / 2;
  const Stat = ({ value, label }: { value: string; label: string }) => (
    <div style={{ display: "flex", flexDirection: "column", width: statWidth, background: C.white, border: `4px solid ${C.line}`, borderRadius: 28, padding: wide ? "16px 22px" : story ? "34px 36px" : "24px 28px" }}>
      <div style={{ display: "flex", fontFamily: "Titan One", fontSize: wide ? 46 : story ? 84 : 64, lineHeight: 1.05 }}>{value}</div>
      <div style={{ display: "flex", fontSize: wide ? 21 : story ? 34 : 27, color: C.muted, marginTop: 6 }}>{label}</div>
    </div>
  );

  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", background: C.paper, padding: pad, fontFamily: "Geist", color: C.text }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ display: "flex", fontFamily: "Titan One", fontSize: wide ? 40 : 56, color: C.sky }}>{`${brand.name.toLowerCase()}.`}</div>
          <div style={{ display: "flex", background: C.flow, color: "#fff", borderRadius: 999, padding: wide ? "8px 24px" : "12px 34px", fontSize: wide ? 26 : 36 }}>Wrapped</div>
        </div>
        <div style={{ display: "flex", flexDirection: wide ? "row" : "column", alignItems: "center", gap: wide ? 44 : 40 }}>
          {art}
          <div style={{ display: "flex", flexDirection: "column", alignItems: wide ? "flex-start" : "center" }}>
            <div style={{ display: "flex", fontFamily: "Titan One", fontSize: titleSize, lineHeight: 1.05 }}>{title}</div>
            <div style={{ display: "flex", fontSize: wide ? 30 : story ? 46 : 38, color: C.muted, marginTop: 10 }}>{sub}</div>
          </div>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: wide ? 20 : 28, justifyContent: "center" }}>
          {stats.map(([value, label]) => (
            <Stat key={label} value={value} label={label} />
          ))}
        </div>
        <div style={{ display: "flex", justifyContent: "center", fontSize: wide ? 24 : 34, color: C.muted }}>{host ? `${host}/wrapped` : "The Village"}</div>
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
