/**
 * A small drawing for each kind of milestone a block's receipt can carry. Original shapes in
 * the site's colours; literal fills, so the same drawing works on the share image.
 */
const C = { white: "#FFFFFF", line: "#B5D9EE", flow: "#3D93C6", flowDim: "#D3E9F6", door: "#2F7396", edge: "#7FBFE3", warm: "#DD8433" };

const STACKS: Record<string, number> = { FIRST_BLOCK: 1, BLOCK_10: 2, BLOCK_50: 3, BLOCK_100: 4, BLOCK_500: 5, BLOCK_1000: 6 };

export function MilestoneArt({ code, size = 44 }: { code: string; size?: number }) {
  const blocks = STACKS[code];
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden>
      <circle cx="32" cy="32" r="31" fill={C.flowDim} />
      {blocks ? (
        <g>
          {Array.from({ length: blocks }, (_, i) => {
            const row = Math.floor(i / 2);
            const odd = blocks % 2 === 1 && i === blocks - 1;
            const x = odd ? 23 : i % 2 === 0 ? 13 : 33;
            return <rect key={i} x={x} y={44 - row * 11} width="18" height="10" rx="3" fill={C.white} stroke={C.edge} strokeWidth="2" />;
          })}
          <path d={`M32 ${46 - Math.ceil(blocks / 2) * 11}v-12`} stroke={C.door} strokeWidth="2.5" strokeLinecap="round" />
          <path d={`M33 ${34 - Math.ceil(blocks / 2) * 11}l11 4-11 4Z`} fill={C.flow} />
        </g>
      ) : code.startsWith("SUPPLY_") ? (
        <g>
          <path d="M32 12l14 20-14 20-14-20Z" fill={C.white} stroke={C.edge} strokeWidth="2.5" strokeLinejoin="round" />
          <path d="M32 12v40M18 32h28" stroke={C.line} strokeWidth="2" />
          <text x="32" y="37" textAnchor="middle" fontSize="13" fontWeight="700" fill={C.door}>
            {code.slice(7)}%
          </text>
        </g>
      ) : (
        <g>
          <path d="M32 10l5.5 13.5L52 25l-11 9.5L44.5 49 32 41l-12.5 8L23 34.5 12 25l14.5-1.5Z" fill={C.white} stroke={C.edge} strokeWidth="2.5" strokeLinejoin="round" />
          <path d="M32 24c5 5 5 9 5 11a5 5 0 0 1-10 0c0-2 0-6 5-11Z" fill={code === "LARGEST_BURN" ? C.warm : C.flow} />
        </g>
      )}
    </svg>
  );
}
