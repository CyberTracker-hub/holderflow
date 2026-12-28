import { RESIDENT_RANKS, residentLabel, type ResidentCosmetics, type ResidentRankKey } from "@holderflow/types";

/**
 * The Residents' penguin. Drawn here from plain shapes in the site's own colours, so it sits
 * beside the igloos as the same hand. Every fill is a literal colour (no CSS variables): the
 * same drawing is turned into a PNG for a profile picture and into the share card, and
 * neither of those can read the page's styles. The share-card renderer also accepts only SVG
 * elements inside <svg>, so the parts below are called as plain functions, not as components.
 */
const C = {
  paper: "#FDFAF4",
  white: "#FFFFFF",
  line: "#B5D9EE",
  flow: "#3D93C6",
  flowDim: "#D3E9F6",
  skyDim: "#E2F0F9",
  sky: "#1D6C9C",
  door: "#2F7396",
  edge: "#7FBFE3",
  warm: "#DD8433",
  warmDim: "#FBE4CD",
  text: "#131517",
  night: "#0F2E40",
  pole: "#123347",
};

/** Three coat tones and three head tufts: a Resident's number picks one of each, so neighbours differ a little. */
const COATS = ["#1B4A66", "#173F56", "#205571"];
const FLIPPERS = ["#153C53", "#123347", "#19465F"];

const SCARVES: Record<string, { fill: string; stroke?: string }> = {
  blue: { fill: C.flow },
  ice: { fill: C.edge },
  navy: { fill: C.sky },
  snow: { fill: C.white, stroke: C.line },
};

function Scene({ scene }: { scene: string }) {
  const ground = "M0 196Q120 170 240 196V204a36 36 0 0 1-36 36H36a36 36 0 0 1-36-36Z";
  if (scene === "ice") {
    return (
      <g>
        <rect width="240" height="240" rx="36" fill={C.skyDim} />
        <path d="M14 200l22-74 20 74Z" fill={C.line} />
        <path d="M40 200l14-46 16 46Z" fill={C.flowDim} />
        <path d="M184 200l18-62 24 62Z" fill={C.line} />
        <path d="M168 200l12-36 14 36Z" fill={C.flowDim} />
        <path d={ground} fill={C.white} />
      </g>
    );
  }
  if (scene === "dusk") {
    return (
      <g>
        <rect width="240" height="240" rx="36" fill={C.door} />
        <circle cx="48" cy="46" r="17" fill={C.paper} />
        {[
          [96, 30],
          [200, 40],
          [176, 84],
          [30, 104],
          [214, 124],
          [150, 26],
        ].map(([x, y]) => (
          <circle key={`${x}-${y}`} cx={x} cy={y} r="2.2" fill={C.white} />
        ))}
        <path d={ground} fill={C.flowDim} />
      </g>
    );
  }
  if (scene === "lights") {
    return (
      <g>
        <rect width="240" height="240" rx="36" fill={C.night} />
        <path d="M-10 84C40 40 80 96 124 60S200 30 250 70" fill="none" stroke={C.edge} strokeWidth="13" strokeLinecap="round" opacity="0.9" />
        <path d="M-10 112C44 72 86 122 130 90S204 62 250 100" fill="none" stroke={C.flow} strokeWidth="10" strokeLinecap="round" opacity="0.85" />
        <path d="M-10 58C36 22 84 66 122 36S196 8 250 40" fill="none" stroke={C.flowDim} strokeWidth="7" strokeLinecap="round" opacity="0.7" />
        {[
          [30, 30],
          [208, 22],
          [222, 132],
          [20, 140],
        ].map(([x, y]) => (
          <circle key={`${x}-${y}`} cx={x} cy={y} r="2.2" fill={C.white} />
        ))}
        <path d={ground} fill={C.flowDim} />
      </g>
    );
  }
  return (
    <g>
      <rect width="240" height="240" rx="36" fill={C.flowDim} />
      {[
        [36, 40],
        [204, 58],
        [70, 96],
        [188, 118],
        [26, 132],
        [150, 34],
      ].map(([x, y]) => (
        <circle key={`${x}-${y}`} cx={x} cy={y} r="4" fill={C.white} />
      ))}
      <path d={ground} fill={C.white} />
    </g>
  );
}

function Hat({ hat }: { hat: string }) {
  if (hat === "beanie") {
    return (
      <g>
        <path d="M82 84C82 48 158 48 158 84Z" fill={C.flow} />
        <rect x="77" y="76" width="86" height="13" rx="6.5" fill={C.white} stroke={C.line} strokeWidth="2" />
        <circle cx="120" cy="50" r="9" fill={C.white} stroke={C.line} strokeWidth="2" />
      </g>
    );
  }
  if (hat === "builder") {
    return (
      <g>
        <path d="M84 82C84 48 156 48 156 82Z" fill={C.edge} />
        <rect x="114" y="50" width="12" height="30" rx="6" fill={C.flowDim} />
        <rect x="73" y="77" width="94" height="10" rx="5" fill={C.flow} />
      </g>
    );
  }
  if (hat === "hood") {
    return (
      <g>
        <path d="M120 46C172 46 190 92 184 138H56C50 92 68 46 120 46Z" fill={C.sky} />
        <path d="M76 136C68 78 172 78 164 136" fill="none" stroke={C.white} strokeWidth="10" strokeLinecap="round" />
      </g>
    );
  }
  if (hat === "fur") {
    return (
      <g>
        <rect x="68" y="76" width="18" height="36" rx="9" fill={C.white} stroke={C.line} strokeWidth="2" />
        <rect x="154" y="76" width="18" height="36" rx="9" fill={C.white} stroke={C.line} strokeWidth="2" />
        <circle cx="94" cy="70" r="15" fill={C.white} stroke={C.line} strokeWidth="2" />
        <circle cx="146" cy="70" r="15" fill={C.white} stroke={C.line} strokeWidth="2" />
        <circle cx="120" cy="60" r="19" fill={C.white} stroke={C.line} strokeWidth="2" />
        <rect x="78" y="68" width="84" height="20" rx="10" fill={C.white} />
        <path d="M80 88h80" stroke={C.line} strokeWidth="2" strokeLinecap="round" />
      </g>
    );
  }
  if (hat === "crown") {
    return (
      <g>
        <path d="M84 86L88 50 104 70 120 40 136 70 152 50 156 86Z" fill={C.white} stroke={C.edge} strokeWidth="3" strokeLinejoin="round" />
        <circle cx="120" cy="72" r="4.5" fill={C.edge} />
        <circle cx="100" cy="77" r="3" fill={C.flowDim} stroke={C.edge} strokeWidth="1.5" />
        <circle cx="140" cy="77" r="3" fill={C.flowDim} stroke={C.edge} strokeWidth="1.5" />
      </g>
    );
  }
  return null;
}

function Item({ item }: { item: string }) {
  if (item === "snowflake") {
    return (
      <g stroke={C.edge} strokeWidth="4.5" strokeLinecap="round">
        <path d="M206 160v34" />
        <path d="M191.3 168.5l29.4 17" />
        <path d="M191.3 185.5l29.4-17" />
        <circle cx="206" cy="177" r="3.5" fill={C.white} strokeWidth="2.5" />
      </g>
    );
  }
  if (item === "map") {
    return (
      <g>
        <rect x="186" y="162" width="38" height="30" rx="4" fill={C.paper} stroke={C.line} strokeWidth="2.5" />
        <path d="M199 163v28M212 163v28" stroke={C.line} strokeWidth="1.5" />
        <path d="M191 184q8-12 14-6t14-10" fill="none" stroke={C.flow} strokeWidth="2" strokeDasharray="3 3" strokeLinecap="round" />
        <path d="M216 168l5 5m0-5l-5 5" stroke={C.warm} strokeWidth="2" strokeLinecap="round" />
      </g>
    );
  }
  if (item === "block") {
    return <rect x="184" y="168" width="42" height="30" rx="8" fill={C.white} stroke={C.edge} strokeWidth="3" />;
  }
  if (item === "lantern") {
    return (
      <g>
        <path d="M198 164a8 8 0 0 1 16 0" fill="none" stroke={C.sky} strokeWidth="3" />
        <rect x="199" y="162" width="14" height="6" rx="2" fill={C.sky} />
        <rect x="194" y="168" width="24" height="32" rx="6" fill={C.warmDim} stroke={C.sky} strokeWidth="3" />
        <path d="M206 176c5 6 5 10 5 12a5 5 0 0 1-10 0c0-2 0-6 5-12Z" fill={C.warm} />
      </g>
    );
  }
  if (item === "staff") {
    return (
      <g>
        <path d="M208 122v126" stroke={C.pole} strokeWidth="7" strokeLinecap="round" />
        <path d="M208 124v122" stroke={C.edge} strokeWidth="2.5" strokeLinecap="round" />
        <path d="M208 92l11 15-11 15-11-15Z" fill={C.flowDim} stroke={C.edge} strokeWidth="3" strokeLinejoin="round" />
      </g>
    );
  }
  if (item === "flag") {
    return (
      <g>
        <path d="M204 96v152" stroke={C.pole} strokeWidth="7" strokeLinecap="round" />
        <path d="M204 98v148" stroke={C.edge} strokeWidth="2.5" strokeLinecap="round" />
        <path d="M208 98l28 11-28 13Z" fill={C.flow} stroke={C.white} strokeWidth="2.5" strokeLinejoin="round" />
        <circle cx="217" cy="109.5" r="3" fill={C.white} />
      </g>
    );
  }
  return null;
}

export function Penguin({ number, cosmetics, className, animate = false, label, size, bare = false }: { number: number; cosmetics: ResidentCosmetics; className?: string; animate?: boolean; label?: string; size?: number; bare?: boolean }) {
  const coat = COATS[number % 3]!;
  const flipper = FLIPPERS[number % 3]!;
  const tuft = Math.floor(number / 3) % 3;
  const scarf = SCARVES[cosmetics.scarf];
  const hooded = cosmetics.hat === "hood";
  return (
    <svg viewBox="0 0 240 240" width={size} height={size} xmlns="http://www.w3.org/2000/svg" role="img" aria-label={label ?? `The penguin of ${residentLabel(number)}.`} className={className}>
      {!bare && Scene({ scene: cosmetics.scene })}
      <g transform="translate(12 -22) scale(0.9)">
        <ellipse cx="120" cy="252" rx="64" ry="8" fill={C.line} opacity="0.7" />
        <g className={animate ? "penguin-bob" : undefined}>
          <ellipse cx="99" cy="249" rx="20" ry="9" fill={C.warm} />
          <ellipse cx="141" cy="249" rx="20" ry="9" fill={C.warm} />
          <path d="M60 138C36 158 32 196 44 216 56 204 64 184 68 158Z" fill={flipper} />
          <path d="M180 138C204 158 208 196 196 216 184 204 176 184 172 158Z" fill={flipper} />
          <path d="M120 58C168 58 186 110 186 170 186 222 160 250 120 250 80 250 54 222 54 170 54 110 72 58 120 58Z" fill={coat} />
          {!hooded && tuft === 1 && <path d="M113 62Q117 44 122 58 126 48 129 63Z" fill={coat} />}
          {!hooded && tuft === 2 && <path d="M108 64Q110 48 116 59 119 42 124 58 129 49 132 65Z" fill={coat} />}
          <path d="M120 140C148 140 164 164 164 194 164 226 146 242 120 242 94 242 76 226 76 194 76 164 92 140 120 140Z" fill={C.white} />
          {hooded && Hat({ hat: "hood" })}
          <rect x="82" y="88" width="76" height="42" rx="21" fill={C.white} />
          <ellipse cx="93" cy="116" rx="6" ry="4" fill={C.flowDim} />
          <ellipse cx="147" cy="116" rx="6" ry="4" fill={C.flowDim} />
          <g className={animate ? "penguin-blink" : undefined}>
            <circle cx="103" cy="106" r="5" fill={C.text} />
            <circle cx="137" cy="106" r="5" fill={C.text} />
            <circle cx="104.6" cy="104.4" r="1.6" fill={C.white} />
            <circle cx="138.6" cy="104.4" r="1.6" fill={C.white} />
          </g>
          <path d="M111 111Q120 106 129 111L120 122Z" fill={C.warm} stroke={C.warm} strokeWidth="2" strokeLinejoin="round" />
          {scarf && (
            <g>
              <path d="M148 146l15-4 6 34-15 4Z" fill={scarf.fill} stroke={scarf.stroke} strokeWidth={scarf.stroke ? 2 : 0} strokeLinejoin="round" />
              <path d="M68 128Q120 150 172 128L174 142Q120 164 66 142Z" fill={scarf.fill} stroke={scarf.stroke} strokeWidth={scarf.stroke ? 2 : 0} strokeLinejoin="round" />
            </g>
          )}
          {!hooded && Hat({ hat: cosmetics.hat })}
          {Item({ item: cosmetics.item })}
        </g>
      </g>
    </svg>
  );
}

/** What a rank looks like the day it is reached, for the ladder that shows how a penguin grows. */
export const RANK_LOOK: Record<ResidentRankKey, ResidentCosmetics> = {
  SNOWFLAKE: { scarf: "blue", hat: "none", item: "snowflake", scene: "snow" },
  EXPLORER: { scarf: "ice", hat: "beanie", item: "map", scene: "ice" },
  BUILDER: { scarf: "navy", hat: "builder", item: "block", scene: "ice" },
  GUARDIAN: { scarf: "snow", hat: "hood", item: "lantern", scene: "snow" },
  ELDER: { scarf: "snow", hat: "fur", item: "staff", scene: "dusk" },
  LEGEND: { scarf: "ice", hat: "crown", item: "flag", scene: "lights" },
};

export const rankName = (key: ResidentRankKey): string => RESIDENT_RANKS.find((r) => r.key === key)?.name ?? key;
