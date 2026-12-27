"use client";

import { cn } from "@holderflow/ui";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { DOCS } from "@/lib/docs";

export function DocsNav() {
  const pathname = usePathname();
  const current = pathname === "/docs" ? DOCS[0]!.slug : pathname.split("/").pop();
  return (
    <nav aria-label="Documentation" className="min-w-0 lg:sticky lg:top-28 lg:h-fit">
      <ul className="flex gap-1 overflow-x-auto pb-2 lg:grid lg:overflow-visible lg:pb-0">
        {DOCS.map((doc) => (
          <li key={doc.slug} className="shrink-0">
            <Link href={`/docs/${doc.slug}`} aria-current={current === doc.slug ? "page" : undefined} className={cn("block rounded-md px-3 py-2 text-sm font-semibold text-muted hover:text-text", current === doc.slug && "bg-pine text-paper hover:text-paper")}>
              {doc.title}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
