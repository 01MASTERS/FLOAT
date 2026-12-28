import React from "react";
import { dustTile, Falling } from "./Winter";
import "./NewYear.css";

/** The year the party is for: all through December that is the next one. */
export const partyYear = (d = new Date()) => d.getFullYear() + (d.getMonth() === 11 ? 1 : 0);

/** "5h 12m" until midnight. */
export function untilMidnight(now: Date): string {
  const minutes = Math.ceil((new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime()) / 60_000);
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

const GOLD = [
  { name: "far", image: dustTile({ specks: 22, small: 0.4, large: 0.8, blur: 0, seed: 23, colors: ["#ffd98a", "#fff1cc"] }) },
  { name: "near", image: dustTile({ specks: 9, small: 0.8, large: 1.3, blur: 0.2, seed: 71, colors: ["#ffc960", "#ffe9b0", "#ffb38a"] }) },
];

/** What falls after the rockets: fine gold dust. */
export const GoldDust: React.FC = () => <Falling depths={GOLD} className="gold" />;

const SPARKS = Array.from({ length: 16 }, (_, i) => i * 22.5);

/** One rocket going off, as a picture: the browser then only grows and fades a layer. */
const Burst: React.FC<{ x: number; y: number; size: number; colors: [string, string]; delay: number }> = ({ x, y, size, colors, delay }) => (
  <svg className="burst" viewBox="-50 -50 100 100" style={{ left: `${x}%`, top: y, width: size, height: size, animationDelay: `${delay}s` }}>
    {SPARKS.map((deg, i) => {
      const [from, to] = i % 2 ? [15, 33] : [21, 46];
      const color = colors[i % 2];
      return (
        <g key={deg} transform={`rotate(${deg})`} stroke={color} strokeLinecap="round">
          <path d={`M0-${from}V-${to}`} strokeWidth="1.5" strokeOpacity="0.55" />
          <circle cy={-to - 1} r="1.5" fill={color} stroke="none" />
        </g>
      );
    })}
  </svg>
);

/** The mark on the resting island. */
export const LittleBurst: React.FC<{ size: number }> = ({ size }) => (
  <svg width={size} height={size} viewBox="-12 -12 24 24" aria-hidden="true">
    {Array.from({ length: 8 }, (_, i) => (
      <g key={i} transform={`rotate(${i * 45})`}>
        <path d={i % 2 ? "M0-4.5V-7.5" : "M0-4V-9.5"} stroke={i % 2 ? "#ff9d7a" : "#ffd27a"} strokeWidth="1.7" strokeLinecap="round" />
      </g>
    ))}
    <circle r="1.6" fill="#fff1cc" />
  </svg>
);

// Rooftops across the panel, left to right: [x, width, height].
const TOWERS: [number, number, number][] = [
  [300, 26, 20], [330, 20, 32], [352, 30, 24], [384, 18, 42], [404, 26, 30], [432, 22, 50], [456, 32, 34], [490, 18, 58], [510, 28, 38], [540, 40, 26],
];
const GROUND = 92;

/** Lit windows, the same ones every time. */
const WINDOWS = TOWERS.flatMap(([x, w, h], t) =>
  Array.from({ length: Math.floor(w / 6) * Math.floor(h / 8) }, (_, i) => {
    const columns = Math.floor(w / 6);
    return (i * 7 + t * 5) % 4 === 0 ? [x + 3 + (i % columns) * 6, GROUND - h + 5 + Math.floor(i / columns) * 8] : null;
  }).filter((p): p is [number, number] => p !== null)
);

/** Behind the open panel: a little gold in the air, and on a quiet Home (`full`)
 *  rockets over a city, with the year they are for. */
export const NewYearScene: React.FC<{ full: boolean }> = ({ full }) => (
  <div className={`winter new-year ${full ? "full" : ""}`} aria-hidden="true">
    <GoldDust />
    {full && (
      <div className="new-year-sky">
        <Burst x={59} y={92} size={98} colors={["#ffd27a", "#ff9d7a"]} delay={0} />
        <Burst x={79} y={86} size={128} colors={["#8fd0ff", "#c8b6ff"]} delay={1.7} />
        <Burst x={92} y={118} size={76} colors={["#ff8fb1", "#ffd27a"]} delay={3.2} />
        <span className="new-year-year">{partyYear()}</span>
      </div>
    )}
    <svg className="winter-ground" viewBox="0 0 580 130" preserveAspectRatio="xMidYMax slice">
      <defs>
        <linearGradient id="ny-city" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#27304d" stopOpacity="0" />
          <stop offset="0.35" stopColor="#27304d" stopOpacity="0.85" />
          <stop offset="1" stopColor="#1c2440" stopOpacity="0.95" />
        </linearGradient>
        <linearGradient id="ny-water" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffcf8a" stopOpacity="0.2" />
          <stop offset="1" stopColor="#4a5f9a" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="ny-fade" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#fff" stopOpacity="0" />
          <stop offset="0.4" stopColor="#fff" />
        </linearGradient>
        <mask id="ny-shore">
          <rect x="280" y="90" width="300" height="40" fill="url(#ny-fade)" />
        </mask>
      </defs>
      <path d={`M280 ${GROUND}${TOWERS.map(([x, w, h]) => `H${x}V${GROUND - h}H${x + w}V${GROUND}`).join("")}H580V${GROUND + 3}H280z`} fill="url(#ny-city)" />
      {/* Their light on the water. */}
      <rect x="280" y={GROUND + 3} width="300" height="30" fill="url(#ny-water)" mask="url(#ny-shore)" />
      {WINDOWS.map(([x, y]) => (
        <rect key={`${x},${y}`} x={x} y={y} width="2" height="3" rx="0.4" fill="#ffd98a" fillOpacity="0.75" />
      ))}
    </svg>
  </div>
);

/** Fairy lights along the top of the island. */
export const LightString: React.FC = () => <span className="light-string" aria-hidden="true" />;
