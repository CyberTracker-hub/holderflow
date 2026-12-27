import { ImageResponse } from "next/og";
import { GEIST_SEMIBOLD_TTF_BASE64 } from "@/lib/card-fonts";

export const alt = "DAM.FUN: Every trade builds the dam.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const INK = "#192E27";

/** The share card. Drawn here from the brand's own shapes; the image renderer cannot load the site's fonts, so the wordmark is paths. */
export default function Image() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", background: "#F5F1E5", fontFamily: "Geist" }}>
        <div style={{ display: "flex", flexDirection: "column", padding: "64px 72px 0" }}>
          <svg width="412" height="64" viewBox="0 0 412 64">
            <g fill={INK} fillRule="evenodd">
              <path d="M0 0h29c15 0 23 8 23 22v20c0 14-8 22-23 22H0Zm19 16v32h8c4 0 6-2 6-7V23c0-5-2-7-6-7Z" />
              <path d="M76 0h28l16 64h-20l-2-11H82l-2 11H60Zm9 38h10l-5-25Z" />
              <path d="M128 0h21l11 30 11-30h21v64h-18V31l-9 23h-10l-9-23v33h-18Z" />
              <path d="M236 0h46v16h-27v11h22v15h-22v22h-19Z" />
              <path d="M292 0h19v41c0 5 2 7 7 7s7-2 7-7V0h19v43c0 14-9 21-26 21s-26-7-26-21Z" />
              <path d="M356 0h18l19 33V0h19v64h-18l-19-33v33h-19Z" />
            </g>
            <circle cx="214" cy="53" r="10" fill="#F36B2B" stroke={INK} strokeWidth="3" />
          </svg>
          <div style={{ display: "flex", flexDirection: "column", marginTop: 56, fontSize: 84, lineHeight: 1.02, color: INK, letterSpacing: -2 }}>
            <span>Every trade</span>
            <span>builds the dam.</span>
          </div>
          <div style={{ display: "flex", marginTop: 28, fontSize: 30, color: "#4F5D56", maxWidth: 900 }}>Launch a token on X Layer. The tax on each trade is burned, kept as liquidity, and shared with The Big DAM.</div>
        </div>
        <svg width="1200" height="170" viewBox="0 0 1200 170" style={{ marginTop: "auto" }}>
          <path d="M0 40H700L760 150H1080L1140 40H1200V170H0Z" fill="#ECE6D4" />
          <path d="M727 90H1113L1080 150H760Z" fill="#BFD9DC" />
          <path d="M0 40H700L760 150H1080L1140 40H1200" fill="none" stroke={INK} strokeWidth="5" />
          {[0, 1, 2, 3].map((i) => (
            <rect key={i} x={762 + i * 80} y="124" width="76" height="24" rx="12" fill="#90532F" stroke={INK} strokeWidth="4" />
          ))}
          {[0, 1, 2].map((i) => (
            <rect key={`b${i}`} x={790 + i * 86} y="98" width="82" height="24" rx="12" fill="#90532F" stroke={INK} strokeWidth="4" />
          ))}
        </svg>
      </div>
    ),
    { ...size, fonts: [{ name: "Geist", data: Buffer.from(GEIST_SEMIBOLD_TTF_BASE64, "base64"), weight: 600, style: "normal" }] },
  );
}
