import React, { useEffect, useState } from "react";
import { getMemoryUse, MemoryUse } from "../platform";
import { gridLines, Sample, stretches, toMb } from "../services/memoryUse";
import { Segmented } from "./controls";

const RANGES = [["1", "1 hour"], ["6", "6 hours"], ["24", "24 hours"]] as const;
const REFRESH_MS = 2000;

const size = (bytes: number) => (toMb(bytes) >= 1000 ? `${(toMb(bytes) / 1024).toFixed(1)} GB` : `${Math.round(toMb(bytes))} MB`);
const clock = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/** FLOAT's own memory over the last hours, live while you look. */
export const MemoryGraph: React.FC = () => {
  const [use, setUse] = useState<MemoryUse | null>(null);
  const [hours, setHours] = useState<(typeof RANGES)[number][0]>("1");
  const [picked, setPicked] = useState<number | null>(null);

  useEffect(() => {
    let isMounted = true;
    const read = () => getMemoryUse().then((u) => isMounted && setUse(u)).catch(() => {});
    read();
    const id = setInterval(read, REFRESH_MS);
    return () => {
      isMounted = false;
      clearInterval(id);
    };
  }, []);

  if (!use) return <div className="sw-group mem mem-empty">Measuring…</div>;

  const now = Date.now();
  const samples: Sample[] = [...use.samples, [now, use.now]];
  const from = Math.max(samples[0][0], now - Number(hours) * 3_600_000);
  const span = Math.max(1, now - from);
  const seen = samples.filter(([at]) => at >= from).map(([, bytes]) => bytes);
  const highest = Math.max(...seen);
  const average = seen.reduce((sum, bytes) => sum + bytes, 0) / seen.length;

  const grid = gridLines(toMb(highest));
  const top = grid[grid.length - 1];
  const x = (at: number) => ((at - from) / span) * 100;
  const y = (bytes: number) => 100 - (toMb(bytes) / top) * 100;

  const lines = stretches(samples, from, now);
  const points = lines.flat();
  const path = (line: Sample[]) => line.map(([at, bytes], i) => `${i ? "L" : "M"}${x(at).toFixed(2)} ${y(bytes).toFixed(2)}`).join("");
  // One dot alone still shows: the line's round ends make it one.
  const drawn = lines.map((line) => path(line) + (line.length === 1 ? `L${x(line[0][0]).toFixed(2)} ${y(line[0][1]).toFixed(2)}` : "")).join("");
  const filled = lines.map((line) => `${path(line)}L${x(line[line.length - 1][0]).toFixed(2)} 100L${x(line[0][0]).toFixed(2)} 100Z`).join("");

  const point = picked === null ? null : points[Math.min(picked, points.length - 1)];
  const pick = (e: React.PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const at = from + ((e.clientX - box.left) / box.width) * span;
    setPicked(points.reduce((best, [t], i) => (Math.abs(t - at) < Math.abs(points[best][0] - at) ? i : best), 0));
  };
  const step = (e: React.KeyboardEvent) => {
    const by = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
    if (!by) return;
    e.preventDefault();
    setPicked((i) => Math.max(0, Math.min(points.length - 1, (i ?? points.length - 1) + by)));
  };

  return (
    <div className="sw-group mem" data-setting="memory">
      <div className="mem-head">
        <div>
          <span className="mem-label">Right now</span>
          <span className="mem-now">{size(use.now)}</span>
        </div>
        <Segmented value={hours} options={RANGES} onChange={setHours} />
      </div>

      <div
        className="mem-plot"
        role="img"
        tabIndex={0}
        aria-label={`FLOAT's memory since ${clock(from)}: ${size(use.now)} now, ${size(average)} on average, ${size(highest)} at most${point ? `. ${clock(point[0])}: ${size(point[1])}` : ""}`}
        onPointerMove={pick}
        onPointerLeave={() => setPicked(null)}
        onKeyDown={step}
        onBlur={() => setPicked(null)}
      >
        {grid.map((mb) => (
          <div key={mb} className="mem-line" style={{ top: `${100 - (mb / top) * 100}%` }}>
            <span>{mb === top ? `${mb} MB` : mb}</span>
          </div>
        ))}
        <svg key={hours} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id="mem-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--accent)" stopOpacity="0.26" />
              <stop offset="1" stopColor="var(--accent)" stopOpacity="0.03" />
            </linearGradient>
          </defs>
          <path d={filled} fill="url(#mem-fill)" />
          <path d={drawn} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </svg>
        {point ? (
          <>
            <div className="mem-cross" style={{ left: `${x(point[0])}%` }} />
            <div className="mem-dot" style={{ left: `${x(point[0])}%`, top: `${y(point[1])}%` }} />
            {/* Kept inside the graph at both ends. */}
            <div className="mem-tip" style={{ left: `clamp(44px, ${x(point[0])}%, calc(100% - 44px))` }}>
              <strong>{size(point[1])}</strong>
              <span>{clock(point[0])}</span>
            </div>
          </>
        ) : (
          <div className="mem-dot" style={{ left: "100%", top: `${y(use.now)}%` }} />
        )}
      </div>
      <div className="mem-times">
        <span>{clock(from)}</span>
        {span > 4 * 60_000 && <span>{clock(from + span / 2)}</span>}
        <span>Now</span>
      </div>

      <div className="mem-stats">
        <div>
          <span className="mem-label">Average</span>
          <span>{size(average)}</span>
        </div>
        <div>
          <span className="mem-label">Highest</span>
          <span>{size(highest)}</span>
        </div>
        <div>
          <span className="mem-label">Lowest</span>
          <span>{size(Math.min(...seen))}</span>
        </div>
      </div>
    </div>
  );
};
