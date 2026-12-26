import { useEffect, useState } from "react";
import { loadSettings, subscribeToSettings } from "../../services/settings";

export const timeText = (d: Date, seconds = false) =>
  d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", second: seconds ? "2-digit" : undefined });

/** The time, kept on the beat: each second when seconds are shown, else each minute. */
export function useClock(active = true): { now: Date; seconds: boolean } {
  const [seconds, setSeconds] = useState(() => loadSettings().showSeconds);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => subscribeToSettings((s) => setSeconds(s.showSeconds)), []);
  useEffect(() => {
    if (!active) return;
    const every = seconds ? 1000 : 60_000;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      setNow(new Date());
      timer = setTimeout(tick, every - (Date.now() % every));
    };
    tick();
    return () => clearTimeout(timer);
  }, [active, seconds]);
  return { now, seconds };
}
