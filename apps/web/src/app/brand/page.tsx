import type { Metadata } from "next";
import { Beaver, BeaverMark, Wordmark } from "@/components/dam/art";
import { XLAYER_ONLY } from "@/lib/api";

export const metadata: Metadata = { title: "Brand and artwork", description: "DAM.FUN's wordmark, the beaver and the pieces a dam is drawn from, as editable SVG files." };

const COLOURS: Array<[string, string, string]> = [
  ["Paper", "#F5F1E5", "The page"],
  ["Pine ink", "#192E27", "Text, lines, the frame of every sheet"],
  ["River", "#397E91", "Water, links, liquidity"],
  ["Timber", "#90532F", "What has been built"],
  ["Signal", "#F36B2B", "The one action on a page, and survey markers"],
];

const FILES: Array<[string, string]> = [
  ["wordmark.svg", "Wordmark"],
  ["wordmark-on-ink.svg", "Wordmark on ink"],
  ["beaver-head.svg", "Beaver head (works at 24 px)"],
  ["favicon.svg", "Favicon"],
  ["beaver-carry.svg", "Beaver carrying a log"],
  ["beaver-place.svg", "Beaver setting a log"],
  ["beaver-survey.svg", "Beaver checking the drawing"],
  ["beaver-wave.svg", "Beaver waving"],
  ["beaver-swim.svg", "Beaver swimming"],
  ["log.svg", "A log"],
  ["pine.svg", "A pine"],
  ["dam-stage-0-staked-out.svg", "Dam: staked out"],
  ["dam-stage-1-first-sections.svg", "Dam: first sections"],
  ["dam-stage-2-courses.svg", "Dam: two courses"],
  ["dam-stage-3-high.svg", "Dam: high"],
];

export default function Page() {
  return (
    <div className="container-page pt-10">
      <h1 className="text-5xl md:text-6xl">Brand and artwork</h1>
      <p className="mt-3 max-w-[64ch] text-lg">Everything here is drawn for DAM.FUN: one ink line, flat fills from five colours, light from the upper left. The files are plain SVG and can be edited in any vector program.</p>

      <section className="pt-10" aria-label="Wordmark">
        <div className="grid gap-4 md:grid-cols-2">
          <div className="sheet grid place-items-center bg-paper p-10">
            <Wordmark className="h-auto w-full max-w-md" />
          </div>
          <div className="grid place-items-center rounded-lg border-2 border-pine bg-pine p-10">
            <Wordmark className="h-auto w-full max-w-md" color="#F5F1E5" />
          </div>
        </div>
      </section>

      <section className="pt-10" aria-label="The beaver">
        <h2 className="text-3xl">The beaver</h2>
        <p className="mt-2 max-w-[64ch] text-muted">A flat tail, two big front teeth, an orange helmet pushed askew and a pencil behind the ear. The head is the mark; it holds at 24 pixels.</p>
        <div className="mt-5 flex flex-wrap items-end gap-6">
          {[24, 32, 48, 96].map((size) => (
            <figure key={size} className="grid justify-items-center gap-2">
              <BeaverMark size={size} />
              <figcaption className="tabular text-xs text-muted">{size} px</figcaption>
            </figure>
          ))}
        </div>
        <div className="mt-8 grid grid-cols-2 gap-4 md:grid-cols-5">
          {(["carry", "place", "survey", "wave", "swim"] as const).map((pose) => (
            <figure key={pose} className="sheet grid content-end justify-items-center gap-2 bg-paper p-4">
              <Beaver pose={pose} className="h-auto w-full" />
              <figcaption className="text-sm font-semibold capitalize">{pose}</figcaption>
            </figure>
          ))}
        </div>
      </section>

      <section className="pt-10" aria-label="Colours">
        <h2 className="text-3xl">Colours</h2>
        <ul className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {COLOURS.map(([name, hex, use]) => (
            <li key={hex} className="overflow-hidden rounded-lg border-2 border-pine">
              <div className="h-20" style={{ background: hex }} />
              <div className="bg-surface p-3">
                <p className="font-bold">{name}</p>
                <p className="tabular text-sm">{hex}</p>
                <p className="mt-1 text-sm text-muted">{use}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="pt-10" aria-label="Files">
        <h2 className="text-3xl">Files</h2>
        <ul className="ledger mt-4 max-w-2xl border-y-2 border-pine">
          {FILES.map(([file, label]) => (
            <li key={file} className="flex items-center justify-between gap-4 py-2">
              <span className="font-semibold">{label}</span>
              <a href={`/brand/${file}`} download className="tabular text-sm font-semibold text-river-deep underline underline-offset-4">
                {file}
              </a>
            </li>
          ))}
        </ul>
        <p className="mt-4 max-w-[64ch] text-sm text-muted">DAM.FUN is a brand, not a token: there is no token called DAM, and the brand is not affiliated with or endorsed by {XLAYER_ONLY ? "Flap, OKX or X Layer" : "Flap, OKX, X Layer or Pump"}.</p>
      </section>
    </div>
  );
}
