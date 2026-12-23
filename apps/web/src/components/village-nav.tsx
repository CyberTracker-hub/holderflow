"use client";

import { cn } from "@holderflow/ui/variants";
import Link from "next/link";
import { usePathname } from "next/navigation";

/** The Village's own places. New ones are added here as they open. */
const PLACES: Array<[string, string]> = [
  ["/explore", "The Village"],
  ["/residents", "Residents"],
  ["/race", "The Race"],
];

/** Second row of navigation, shown on the Village's pages. */
export function VillageNav() {
  const path = usePathname();
  return (
    <nav aria-label="The Village" className="flex justify-center">
      <ul className="flex max-w-full gap-1.5 overflow-x-auto rounded-full border-2 border-line bg-surface p-1.5">
        {PLACES.map(([href, label]) => {
          const here = path === href || path.startsWith(`${href}/`);
          return (
            <li key={href}>
              <Link href={href} aria-current={here ? "page" : undefined} className={cn("block rounded-full px-3.5 py-2 text-sm font-semibold whitespace-nowrap sm:px-5 sm:text-base", here ? "bg-flow text-white" : "text-sky hover:bg-sky-dim")}>
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
