import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "DAM.FUN",
    short_name: "DAM",
    description: "Every token gets a dam. A share of its creator fees funds buybacks, adds liquidity and fills a reserve.",
    start_url: "/",
    display: "standalone",
    background_color: "#F5F1E5",
    theme_color: "#192E27",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }],
  };
}
