import type { Metadata } from "next";
import type { ReactNode } from "react";
import { DocsNav } from "./nav";

export const metadata: Metadata = { title: "Documentation" };

export default function DocsLayout({ children }: { children: ReactNode }) {
  return (
    <div className="container-page grid gap-10 py-10 lg:grid-cols-[15rem_1fr]">
      <DocsNav />
      <article className="prose-docs min-w-0">{children}</article>
    </div>
  );
}
