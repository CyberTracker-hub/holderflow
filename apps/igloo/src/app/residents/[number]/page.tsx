import { brand } from "@holderflow/config/branding";
import { residentLabel } from "@holderflow/types";
import { Address } from "@holderflow/ui-igloo";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { rankName } from "@/components/penguin";
import { Achievements, RankLadder, ResidentPass } from "@/components/resident-pass";
import { DownloadPfp, ShareResident } from "@/components/resident-tools";
import { VillageNav } from "@/components/village-nav";
import { BURNS, solscanAccount } from "@/lib/api";
import { fetchResident } from "@/lib/server-api";

/** Rendered when asked for: a Resident's rank and days change, and at build time there is no API to read them from. */
export const dynamic = "force-dynamic";

type Params = Promise<{ number: string }>;

const numberOf = (raw: string): number | null => (/^\d{1,9}$/.test(raw) && Number(raw) > 0 ? Number(raw) : null);

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const number = numberOf((await params).number);
  const r = number && BURNS ? await fetchResident(number) : null;
  if (!r) return { title: "Resident" };
  const description = `${rankName(r.rank)} in the ${brand.name} Village, ${r.days} ${r.days === 1 ? "day" : "days"} counted. Cosmetic only.`;
  return { title: r.label, description, openGraph: { title: `${r.label} | ${brand.name}`, description, type: "profile" }, twitter: { card: "summary_large_image", title: `${r.label} | ${brand.name}`, description } };
}

export default async function ResidentPage({ params }: { params: Params }) {
  const number = numberOf((await params).number);
  if (!BURNS || !number) notFound();
  const r = await fetchResident(number);
  if (!r) notFound();
  return (
    <div className="container-page pt-10 pb-4">
      <VillageNav />
      <div className="mx-auto grid max-w-5xl gap-10 pt-10">
        <ResidentPass r={r} animate />
        <div className="flex flex-wrap items-center gap-3">
          <DownloadPfp number={r.number} cosmetics={r.cosmetics} />
          <ShareResident number={r.number} rank={r.rank} days={r.days} />
          <Link href="/residents" className="text-lg font-semibold text-sky hover:underline">
            All Residents
          </Link>
        </div>
        {!r.qualifies && (
          <p className="rounded-[22px] border-2 border-fracture/40 bg-fracture-dim px-5 py-4 text-lg">
            The count is paused: at the last check this wallet held less than the line. The rank and everything unlocked stay.
          </p>
        )}
        {r.wallet && (
          <p className="text-lg text-muted">
            Wallet, shown by its owner&apos;s choice: <Address value={r.wallet} href={solscanAccount(r.wallet)} chars={6} />
          </p>
        )}
        <section>
          <h2 className="mb-5 text-4xl">The road so far</h2>
          <RankLadder reached={r.rank} number={r.number} />
        </section>
        {r.achievements.length > 0 && (
          <section>
            <h2 className="mb-5 text-4xl">Achievements</h2>
            <Achievements r={r} />
          </section>
        )}
        <p className="text-base text-muted">
          {residentLabel(r.number)} is a wallet that holds the Village&apos;s main token. Days are counted by the server between balance checks. Everything on this page is cosmetic: no payout and no promise about the token.
        </p>
      </div>
    </div>
  );
}
