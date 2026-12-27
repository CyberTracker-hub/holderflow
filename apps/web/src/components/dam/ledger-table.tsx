import type { ReactNode } from "react";

/** One line of a dam's books: what it is, how much, and a note in plain words. Indented lines are parts of the line above. */
export interface BookLine {
  label: string;
  value: string;
  note?: ReactNode;
  indent?: boolean;
  strong?: boolean;
}

export function Books({ title, lines, caption }: { title: string; lines: BookLine[]; caption?: ReactNode }) {
  return (
    <section>
      <h3 className="text-xl">{title}</h3>
      {caption && <p className="mt-1 max-w-[62ch] text-sm text-muted">{caption}</p>}
      <dl className="ledger mt-3 border-y-2 border-pine">
        {lines.map((line, i) => (
          <div key={`${i}-${line.label}`} className={`flex items-baseline justify-between gap-4 py-2 ${line.indent ? "pl-5" : ""}`}>
            <dt className={`min-w-0 ${line.strong ? "font-bold" : line.indent ? "text-muted" : "font-medium"}`}>
              {line.label}
              {line.note && <span className="block text-xs font-normal text-muted">{line.note}</span>}
            </dt>
            <dd className={`tabular shrink-0 text-right ${line.strong ? "display text-lg" : line.indent ? "text-muted" : "font-semibold"}`}>{line.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
