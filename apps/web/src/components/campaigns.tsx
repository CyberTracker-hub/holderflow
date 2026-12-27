/** A token's picture, or its first letter when it has none. Used by the launch form and the pair picker. */
export function TokenMark({ symbol, logoUri, size = 36 }: { symbol: string | null; logoUri?: string | null; size?: number }) {
  if (logoUri && logoUri.startsWith("https://")) {
    return <img src={logoUri} alt="" width={size} height={size} className="rounded-full border border-line object-cover" style={{ width: size, height: size }} loading="lazy" referrerPolicy="no-referrer" />;
  }
  return (
    <span className="tabular grid shrink-0 place-items-center rounded-full border border-line bg-ink-2 text-xs text-muted" style={{ width: size, height: size }} aria-hidden>
      {(symbol ?? "?").slice(0, 3)}
    </span>
  );
}

