import { brand } from "@holderflow/config/branding";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageTitle } from "@/components/igloo-home";
import { FeatureGate, VillageNav } from "@/components/village-nav";
import { BURNS } from "@/lib/api";
import { Wrapped } from "./wrapped";

type Search = Promise<{ igloo?: string; resident?: string }>;

const clean = (q: { igloo?: string; resident?: string }) => ({
  igloo: q.igloo && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q.igloo) ? q.igloo : null,
  resident: q.resident && /^\d{1,9}$/.test(q.resident) && Number(q.resident) > 0 ? Number(q.resident) : null,
});

const description = "An igloo's or a Resident's story so far, as cards to share. From recorded blocks and burns. No wallet address and no balances.";

/** A shared Wrapped link previews with its own card. */
export async function generateMetadata({ searchParams }: { searchParams: Search }): Promise<Metadata> {
  const q = clean(await searchParams);
  const origin = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/+$/, "");
  const card = q.resident ? `kind=resident&number=${q.resident}` : q.igloo ? `kind=igloo&mint=${q.igloo}` : null;
  const images = card && origin ? [{ url: `${origin}/wrapped/card?${card}&format=wide`, width: 1200, height: 630 }] : undefined;
  return { title: "Wrapped", description, openGraph: { title: `Wrapped | ${brand.name}`, description, type: "website", images }, twitter: { card: "summary_large_image", title: `Wrapped | ${brand.name}`, description, images: images?.map((i) => i.url) } };
}

export default async function WrappedPage({ searchParams }: { searchParams: Search }) {
  if (!BURNS) notFound();
  const q = clean(await searchParams);
  return (
    <div className="container-page pt-10 pb-4">
      <PageTitle title="Wrapped" sub="A story so far, as a card to share." />
      <div className="pt-7">
        <VillageNav />
      </div>
      <div className="pt-10">
        <FeatureGate feature="wrapped">
          <Wrapped igloo={q.igloo} resident={q.resident} />
        </FeatureGate>
      </div>
    </div>
  );
}
