/**
 * Global branding. Everything user-visible that names the product reads from here,
 * so the product can be rebranded with environment variables alone.
 * (Next.js only inlines NEXT_PUBLIC_* variables that are referenced literally.)
 */
export const brand = {
  name: process.env.NEXT_PUBLIC_BRAND_NAME || "IGLOO",
  ticker: process.env.NEXT_PUBLIC_BRAND_TICKER || "IGLOO",
  tagline: process.env.NEXT_PUBLIC_BRAND_TAGLINE || "Snow falls. Igloos are built.",
  secondaryTagline: process.env.NEXT_PUBLIC_BRAND_SECONDARY_TAGLINE || "Creator fees that buy the coin back and burn it.",
  heroHeadline: process.env.NEXT_PUBLIC_BRAND_HERO || "Snow falls. Igloos are built.",
  heroSubheadline:
    process.env.NEXT_PUBLIC_BRAND_HERO_SUB ||
    "Launch a Pump.fun coin whose creator fees are locked to a vault. The vault can only buy the coin back and burn it, and every step is a transaction anyone can open.",
  supportUrl: process.env.NEXT_PUBLIC_BRAND_SUPPORT_URL || "",
  theme: {
    background: "#060B14",
    backgroundSecondary: "#0A1320",
    card: "#0F1B2C",
    border: "#1F3147",
    primary: "#BFE6FF",
    secondary: "#5CB6FF",
    text: "#EEF5FB",
    textSecondary: "#8196AE",
    warning: "#F5B942",
    error: "#FF5D6C",
  },
} as const;

export type Brand = typeof brand;
