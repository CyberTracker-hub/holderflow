"use client";

import { buttonStyles } from "@holderflow/ui/variants";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { RiverList } from "@/components/dam/river-list";
import { RiverMap } from "@/components/dam/river-map";
import { useRiver } from "@/lib/dam";

export function River() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const view = params.get("view") === "list" ? "list" : "map";
  const river = useRiver("");
  const dams = river.data?.items ?? [];
  const set = (next: "map" | "list") => router.replace(next === "map" ? pathname : `${pathname}?view=list`, { scroll: false });
  return (
    <div className="container-page pt-10">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-5xl md:text-6xl">The River</h1>
          <p className="mt-3 max-w-[58ch] text-lg">Every token launched here has one dam on it. Search by name, ticker or mint address; two tokens can share a ticker, never a mint.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div role="group" aria-label="View" className="flex">
            {(["map", "list"] as const).map((v) => (
              <button key={v} onClick={() => set(v)} aria-pressed={view === v} className={`h-11 border-2 border-pine px-4 font-semibold first:rounded-l-md last:-ml-0.5 last:rounded-r-md ${view === v ? "bg-pine text-paper" : "bg-surface hover:bg-paper-2"}`}>
                {v === "map" ? "Map" : "List"}
              </button>
            ))}
          </div>
          <Link href="/launch" className={buttonStyles({ size: "md" })}>
            Launch a token
          </Link>
        </div>
      </header>
      {view === "map" && (
        <div className="sheet mt-6 overflow-hidden">
          {river.isError ? (
            <p className="p-6">The map could not be drawn: the API did not answer. The list below says the same.</p>
          ) : (
            <>
              <div className="hidden md:block">
                <RiverMap dams={dams} />
              </div>
              <div className="md:hidden">
                <RiverMap dams={dams} tall />
              </div>
            </>
          )}
          <p className="border-t-2 border-pine bg-surface px-4 py-2 text-sm">
            A brown bar is a dam with permanent sections, thicker the more it has. Dashed: staked out or nothing built yet. Pale blue: Igloo blocks from before DAM. {dams.length > 14 ? "The map shows the 14 dams with the newest activity; the list has all of them." : "Every dam is also in the list below."}
          </p>
        </div>
      )}
      <div className="pt-8">
        <RiverList heading={false} />
      </div>
    </div>
  );
}
