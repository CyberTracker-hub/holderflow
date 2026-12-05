/**
 * Global branding. Everything user-visible that names the product reads from here,
 * so the product can be rebranded with environment variables alone.
 * (Next.js only inlines NEXT_PUBLIC_* variables that are referenced literally.)
 */
export const brand = {
  name: process.env.NEXT_PUBLIC_BRAND_NAME || "HOLDERFLOW",
  ticker: process.env.NEXT_PUBLIC_BRAND_TICKER || "FLOW",
  tagline: process.env.NEXT_PUBLIC_BRAND_TAGLINE || "Turn creator fees into measurable distribution.",
  secondaryTagline: process.env.NEXT_PUBLIC_BRAND_SECONDARY_TAGLINE || "Every distribution builds a stronger network.",
  heroHeadline: process.env.NEXT_PUBLIC_BRAND_HERO || "Turn trading fees into distribution.",
  heroSubheadline:
    process.env.NEXT_PUBLIC_BRAND_HERO_SUB ||
    "Convert creator fees into automated token purchases and transparent distribution campaigns powered by Solana.",
  supportUrl: process.env.NEXT_PUBLIC_BRAND_SUPPORT_URL || "",
  theme: {
    background: "#07090D",
    backgroundSecondary: "#0D1117",
    card: "#111820",
    border: "#202A35",
    primary: "#00E5A0",
    secondary: "#35BFFF",
    text: "#F4F7FA",
    textSecondary: "#8492A6",
    warning: "#F5B942",
    error: "#FF5263",
  },
} as const;

export type Brand = typeof brand;
