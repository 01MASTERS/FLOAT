import React from "react";
import "./Winter.css";

/** Repeatable "random" numbers, so the snow is the same every time. */
function sequence(seed: number) {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

const TILE = { width: 290, height: 260 };

/** One tile of flakes as a picture. A whole depth of snow is then a single
 *  layer the graphics card slides down, however many flakes are in it. */
export function dustTile({ specks, small, large, blur, seed, colors }: { specks: number; small: number; large: number; blur: number; seed: number; colors: string[] }): string {
  const next = sequence(seed);
  const circles = Array.from({ length: specks }, (_, i) => {
    const r = small + next() * (large - small);
    // Clear of the edges, where the tile would cut a flake in half.
    const x = r + blur * 2 + next() * (TILE.width - 2 * (r + blur * 2));
    const y = r + blur * 2 + next() * (TILE.height - 2 * (r + blur * 2));
    return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(2)}" fill="${colors[i % colors.length]}" fill-opacity="${(0.45 + next() * 0.55).toFixed(2)}"/>`;
  }).join("");
  const soft = blur ? `<filter id="b" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="${blur}"/></filter>` : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${TILE.width}" height="${TILE.height}">${soft}<g${blur ? ' filter="url(#b)"' : ""}>${circles}</g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

interface Depth {
  name: string;
  image: string;
}

export const Falling: React.FC<{ depths: Depth[]; className?: string }> = ({ depths, className = "" }) => (
  <div className={`snowfall ${className}`} aria-hidden="true">
    {depths.map((d) => (
      <span key={d.name} className={d.name} style={{ backgroundImage: d.image }} />
    ))}
  </div>
);

// Smaller, dimmer and slower with distance.
const SNOW = [
  { name: "far", image: dustTile({ specks: 30, small: 0.5, large: 0.9, blur: 0, seed: 11, colors: ["#fff"] }) },
  { name: "near", image: dustTile({ specks: 14, small: 1, large: 1.9, blur: 0.3, seed: 47, colors: ["#fff"] }) },
];

export const Snowfall: React.FC = () => <Falling depths={SNOW} />;

// Where the little lights hang on a tree 40 wide and 60 high, base at 0,0.
const BULBS: [number, number, string][] = [
  [-3, -41, "#ffd27a"], [4, -34, "#ff7b6b"], [-7, -27, "#ffd27a"], [2, -23, "#8fd0ff"],
  [10, -17, "#ffd27a"], [-11, -12, "#ff7b6b"], [-1, -11, "#ffd27a"], [7, -7, "#8fd0ff"],
];

/** A small snow-dusted Christmas tree standing at (x, y). */
const Tree: React.FC<{ x: number; y: number; scale: number }> = ({ x, y, scale }) => (
  <g transform={`translate(${x} ${y}) scale(${scale})`}>
    <rect x="-2" y="-5" width="4" height="6" fill="#4a3526" />
    {/* Bottom tier first, so each one overlaps the tier below. */}
    <path d="M-18-4 0-30 18-4Q9-1 0-3T-18-4z" fill="#1d4a37" />
    <path d="M-14-17 0-40 14-17Q7-14 0-16T-14-17z" fill="#23573f" />
    <path d="M-9.5-30 0-50 9.5-30Q5-28 0-29.5T-9.5-30z" fill="#2a6549" />
    <g fill="#eaf3fb">
      <path d="M0-50 9.5-30Q7-30.5 5.5-33.5 3.5-31.5 1.5-35.5 0-34-1-38z" opacity="0.9" />
      <path d="M8-26.8 14-17Q11-17 9.5-20 8-18.5 6.5-21.500z" opacity="0.8" />
      <path d="M11-14 18-4Q14.5-4 12.5-7.5 11-6 9-9z" opacity="0.8" />
    </g>
    {BULBS.map(([bx, by, color]) => (
      <circle key={`${bx},${by}`} cx={bx} cy={by} r="1.25" fill={color} />
    ))}
    <path d="M0-56.5 1.5-52.8 5.4-52.5 2.4-50 3.4-46.2 0-48.3-3.4-46.2-2.4-50-5.4-52.5-1.5-52.800z" fill="#ffd27a" />
  </g>
);

/** One tree on its own, for the resting island. */
export const LittleTree: React.FC<{ height: number }> = ({ height }) => (
  <svg width={height * 0.64} height={height} viewBox="-19 -58 38 60" aria-hidden="true">
    <Tree x={0} y={0} scale={1} />
  </svg>
);

/** Behind the open panel: soft snowfall, and on a quiet Home (`full`) a few
 *  trees on a line of snow. The island keeps its own colour. */
export const WinterScene: React.FC<{ full: boolean }> = ({ full }) => (
  <div className={`winter ${full ? "full" : ""}`} aria-hidden="true">
    <Snowfall />
    <svg className="winter-ground" viewBox="0 0 580 130" preserveAspectRatio="xMidYMax slice">
      <defs>
        <linearGradient id="w-snow" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#dce9f7" stopOpacity="0.5" />
          <stop offset="0.25" stopColor="#8fa9c9" stopOpacity="0.14" />
          <stop offset="1" stopColor="#8fa9c9" stopOpacity="0.04" />
        </linearGradient>
      </defs>
      {/* The snow line runs above Home's bottom row, so nothing stands on its text. */}
      <Tree x={432} y={84} scale={0.78} />
      <Tree x={526} y={83} scale={0.92} />
      <Tree x={480} y={86} scale={1.3} />
      <path d="M0 93C120 89 240 92 340 88S440 81 500 82 560 84 580 83V130H0z" fill="url(#w-snow)" />
      <path d="M0 93C120 89 240 92 340 88S440 81 500 82 560 84 580 83" fill="none" stroke="#eaf3fb" strokeOpacity="0.75" strokeWidth="1.6" />
    </svg>
  </div>
);

/** Snow settled along the top of the island. */
export const SnowCap: React.FC = () => <span className="snow-cap" aria-hidden="true" />;
