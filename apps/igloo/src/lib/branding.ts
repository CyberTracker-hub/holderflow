/**
 * Global branding. Everything user-visible that names the product reads from here,
 * so the product can be rebranded with environment variables alone.
 * (Next.js only inlines NEXT_PUBLIC_* variables that are referenced literally.)
 */
export const brand = {
  name: process.env.NEXT_PUBLIC_BRAND_NAME || "IGLOO",
  /** The project's account on X. Shown in the header and footer. Set NEXT_PUBLIC_BRAND_X_URL to "-" to hide it. */
  xUrl: (process.env.NEXT_PUBLIC_BRAND_X_URL || "https://x.com/igloodotfun").replace(/^-$/, ""),
  ticker: process.env.NEXT_PUBLIC_BRAND_TICKER || "IGLOO",
  tagline: process.env.NEXT_PUBLIC_BRAND_TAGLINE || "Snow falls. Igloos are built.",
  secondaryTagline: process.env.NEXT_PUBLIC_BRAND_SECONDARY_TAGLINE || "Creator fees that buy the coin back and burn it.",
  heroHeadline: process.env.NEXT_PUBLIC_BRAND_HERO || "Snow falls. Igloos are built.",
  heroSubheadline:
    process.env.NEXT_PUBLIC_BRAND_HERO_SUB ||
    "A launchpad powered by creator fees. Launch your token, build your Igloo, and become part of the Village.",
  supportUrl: process.env.NEXT_PUBLIC_BRAND_SUPPORT_URL || "",
  theme: {
    background: "#FDFAF4",
    backgroundSecondary: "#F1F6F9",
    card: "#FFFFFF",
    border: "#B5D9EE",
    primary: "#3D93C6",
    secondary: "#1D6C9C",
    text: "#131517",
    textSecondary: "#5A6672",
    warning: "#B8730F",
    error: "#C9364A",
  },
} as const;

export type Brand = typeof brand;
