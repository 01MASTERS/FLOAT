import React, { useEffect, useState } from "react";

/** "48s", "12m 04s", "1h 20m". */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const pad = (n: number) => String(n).padStart(2, "0");
  return s < 3600 ? `${Math.floor(s / 60)}m ${pad(s % 60)}s` : `${Math.floor(s / 3600)}h ${pad(Math.floor((s % 3600) / 60))}m`;
}

/** How long a run has been going, or took once `until` is set. */
export const Elapsed: React.FC<{ since: number | null; until?: number | null; className?: string }> = ({ since, until = null, className = "" }) => {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (since === null || until !== null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [since, until]);
  if (since === null) return null;
  return <span className={`elapsed ${className}`}>{formatElapsed((until ?? now) - since)}</span>;
};
