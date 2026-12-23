import { brand } from "@holderflow/config/branding";
import { ImageResponse } from "next/og";
import { Penguin, rankName } from "@/components/penguin";
import { BURNS } from "@/lib/api";
import { GEIST_SEMIBOLD_TTF_BASE64, TITAN_ONE_TTF_BASE64 } from "@/lib/card-fonts";
import { fetchResident } from "@/lib/server-api";

export const alt = "A Resident Pass: the penguin, the number, the rank and the days counted.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
export const dynamic = "force-dynamic";

const C = { paper: "#FDFAF4", line: "#B5D9EE", flow: "#3D93C6", flowDim: "#D3E9F6", sky: "#1D6C9C", text: "#131517", muted: "#5A6672" };

/** The share card. It carries the number, the rank and the days; never the wallet address or what the wallet holds. */
export default async function Image({ params }: { params: Promise<{ number: string }> }) {
  const raw = (await params).number;
  const r = BURNS && /^\d{1,9}$/.test(raw) ? await fetchResident(Number(raw)) : null;
  const host = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/^https?:\/\//, "").replace(/\/+$/, "");
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", gap: 56, background: C.paper, padding: "56px 64px", fontFamily: "Geist", color: C.text }}>
        {r && (
          <div style={{ display: "flex", width: 470, height: 470, borderRadius: 60, border: `6px solid ${C.line}`, overflow: "hidden" }}>
            {Penguin({ number: r.number, cosmetics: r.cosmetics, size: 458 })}
          </div>
        )}
        <div style={{ display: "flex", flexDirection: "column", flex: 1, height: 470, justifyContent: "space-between" }}>
          <div style={{ display: "flex", fontFamily: "Titan One", fontSize: 40, color: C.sky }}>{brand.name.toLowerCase()}.</div>
          <div style={{ display: "flex", flexDirection: "column" }}>
            <div style={{ display: "flex", fontSize: 30, color: C.muted }}>Resident Pass</div>
            <div style={{ display: "flex", fontFamily: "Titan One", fontSize: r && r.number > 99_999 ? 64 : 84, lineHeight: 1.05 }}>{r ? r.label : "Residents"}</div>
            {r && (
              <div style={{ display: "flex", gap: 14, marginTop: 22 }}>
                <div style={{ display: "flex", background: C.flow, color: "#fff", borderRadius: 999, padding: "10px 26px", fontSize: 30 }}>{rankName(r.rank)}</div>
                <div style={{ display: "flex", background: C.flowDim, color: C.sky, borderRadius: 999, padding: "10px 26px", fontSize: 30 }}>
                  {r.days} {r.days === 1 ? "day" : "days"} counted
                </div>
              </div>
            )}
          </div>
          <div style={{ display: "flex", fontSize: 26, color: C.muted }}>{host ? `${host}/residents` : "The Village"}</div>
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
