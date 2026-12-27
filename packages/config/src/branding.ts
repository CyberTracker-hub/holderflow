/**
 * Global branding. Everything user-visible that names the product reads from here,
 * so the product can be rebranded with environment variables alone.
 * (Next.js only inlines NEXT_PUBLIC_* variables that are referenced literally.)
 */
export const brand = {
  name: process.env.NEXT_PUBLIC_BRAND_NAME || "DAM.FUN",
  /** Short name, for places where the full wordmark does not fit. */
  shortName: "DAM",
  /**
   * The project's account on X, shown where a page links to it. Empty by default: DAM.FUN has no
   * account of its own on record, and none is invented. Set NEXT_PUBLIC_BRAND_X_URL to show one.
   */
  xUrl: (process.env.NEXT_PUBLIC_BRAND_X_URL || "").replace(/^-$/, ""),
  /** Not a token ticker: DAM.FUN is a brand, and no token called DAM is implied. Kept for older callers that print a short label. */
  /** The main token's real ticker, if the deployment names one. DAM.FUN is a brand: there is no token called DAM, so there is no default. */
  ticker: process.env.NEXT_PUBLIC_BRAND_TICKER || "",
  tagline: process.env.NEXT_PUBLIC_BRAND_TAGLINE || "Build the DAM.",
  secondaryTagline: process.env.NEXT_PUBLIC_BRAND_SECONDARY_TAGLINE || "Pump launches it. DAM builds it.",
  heroHeadline: process.env.NEXT_PUBLIC_BRAND_HERO || "Pump launches it. DAM builds it.",
  heroSubheadline:
    process.env.NEXT_PUBLIC_BRAND_HERO_SUB ||
    "Every token gets a dam. A share of its creator fees funds buybacks, adds liquidity and fills a reserve. Each verified permanent LP lock adds a new section to the dam.",
  supportUrl: process.env.NEXT_PUBLIC_BRAND_SUPPORT_URL || "",
  theme: {
    background: "#F5F1E5",
    backgroundSecondary: "#ECE6D4",
    card: "#FBF8EF",
    border: "#192E27",
    primary: "#F36B2B",
    secondary: "#397E91",
    text: "#192E27",
    textSecondary: "#4F5D56",
    warning: "#8A5210",
    error: "#A8342A",
  },
} as const;

export type Brand = typeof brand;
