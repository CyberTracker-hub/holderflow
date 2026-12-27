import { GeistMono } from "geist/font/mono";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { DamChrome, DamFooter } from "@/components/dam/chrome";
import { Providers } from "@/components/providers";
import "@fontsource-variable/bricolage-grotesque/wdth.css";
import "@fontsource-variable/figtree/wght.css";
import "./globals.css";

const DESCRIPTION = "Every token gets a dam. A share of its creator fees funds buybacks, adds liquidity and fills a reserve. Each verified permanent LP lock adds a new section to the dam.";

export const metadata: Metadata = {
  title: { default: "DAM.FUN: Pump launches it. DAM builds it.", template: "%s | DAM.FUN" },
  description: DESCRIPTION,
  applicationName: "DAM.FUN",
  metadataBase: new URL(process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000"),
  openGraph: { siteName: "DAM.FUN", type: "website", title: "DAM.FUN: Pump launches it. DAM builds it.", description: DESCRIPTION },
  twitter: { card: "summary_large_image", title: "DAM.FUN: Pump launches it. DAM builds it.", description: DESCRIPTION },
};

export const viewport: Viewport = { themeColor: "#F5F1E5", colorScheme: "light" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={GeistMono.variable}>
      <body className="min-h-dvh">
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:border-2 focus:border-pine focus:bg-signal focus:px-3 focus:py-2 focus:font-semibold focus:text-pine">
          Skip to content
        </a>
        <Providers>
          <DamChrome />
          <main id="main">{children}</main>
          <DamFooter />
        </Providers>
      </body>
    </html>
  );
}
