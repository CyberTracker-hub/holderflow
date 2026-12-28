"use client";

import { cn } from "@holderflow/ui-igloo/variants";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { api } from "@/lib/api";
import type { Features } from "@/lib/village-types";

/** The Village's own places. A place whose feature is switched off on the server is left out. */
const PLACES: Array<{ href: string; label: string; feature?: keyof Features }> = [
  { href: "/map", label: "Village Map", feature: "map" },
  { href: "/residents", label: "Residents", feature: "residents" },
  { href: "/race", label: "The Race" },
  { href: "/battles", label: "Battles", feature: "battles" },
  { href: "/great-freeze", label: "Great Freeze" },
  { href: "/terminal", label: "Terminal", feature: "terminal" },
  { href: "/wrapped", label: "Wrapped", feature: "wrapped" },
];

export function useFeatures() {
  return useQuery({ queryKey: ["features"], queryFn: () => api<Features>("/v1/features"), staleTime: 300_000, retry: false });
}

/** Second row of navigation, shown on the Village's pages. */
export function VillageNav() {
  const path = usePathname();
  const features = useFeatures().data;
  const list = useRef<HTMLUListElement>(null);
  // On a narrow screen the row scrolls sideways: bring the current place into view.
  useEffect(() => {
    const row = list.current;
    const here = row?.querySelector<HTMLElement>("[aria-current=page]");
    if (row && here) row.scrollLeft = here.offsetLeft - (row.clientWidth - here.offsetWidth) / 2;
  }, [path, features]);
  return (
    <nav aria-label="The Village" className="flex justify-center">
      <ul ref={list} className="relative flex max-w-full gap-1 overflow-x-auto rounded-full border-2 border-line bg-surface p-1.5">
        {PLACES.filter((p) => !p.feature || !features || features[p.feature]).map(({ href, label }) => {
          const here = path === href || path.startsWith(`${href}/`);
          return (
            <li key={href}>
              <Link href={href} aria-current={here ? "page" : undefined} className={cn("block rounded-full px-3.5 py-2 text-sm font-semibold whitespace-nowrap sm:px-4 sm:text-base", here ? "bg-flow text-white" : "text-sky hover:bg-sky-dim")}>
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** A page of the Village that the server has switched off says so instead of failing. */
export function FeatureGate({ feature, children }: { feature: keyof Features; children: React.ReactNode }) {
  const features = useFeatures();
  if (features.data && !features.data[feature]) {
    return <p className="rounded-[22px] border-2 border-dashed border-line px-6 py-10 text-center text-lg text-muted">This part of the Village is not open yet.</p>;
  }
  return <>{children}</>;
}
