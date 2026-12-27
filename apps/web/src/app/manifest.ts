import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "DAM.FUN",
    short_name: "DAM",
    description: "Launch a token on X Layer. The tax on each trade is burned, added as liquidity that stays, and shared with The Big DAM.",
    start_url: "/",
    display: "standalone",
    background_color: "#F5F1E5",
    theme_color: "#192E27",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }],
  };
}
