import { holidayOn } from "./holidays";
import { batteryLine, doneLine, failedLine, timerLine, workingLine } from "./hello";
import { loadSettings } from "./settings";

/** Dec 15 to Jan 1: when it snows on the island. */
export function isChristmasTime(d = new Date()): boolean {
  const [month, day] = [d.getMonth() + 1, d.getDate()];
  return (month === 12 && day >= 15) || (month === 1 && day === 1);
}

const GREETED_KEY = "float_holiday_greeted_v1";

/** From 8 in the morning, until it has been said: a PC left on should hear about it too. */
export const holidayDue = (d = new Date()): boolean =>
  d.getHours() >= 8 && holidayOn(d) !== null && localStorage.getItem(GREETED_KEY) !== d.toDateString();

export function markGreeted(d = new Date()): void {
  try {
    localStorage.setItem(GREETED_KEY, d.toDateString());
  } catch {
    // It may say it once more.
  }
}

export const friendly = () => loadSettings().messageFrequency !== "off";

/** The lines of hello.ts, or plain words with Friendly messages off. */
export const say = {
  working: (...args: Parameters<typeof workingLine>) => (friendly() ? workingLine(...args) : "Running"),
  done: (run: { elapsedMs: number; steps: number }, seed: string) => {
    const name = loadSettings().userName;
    return friendly() ? doneLine({ ...run, hour: new Date().getHours(), name }, seed) : "Done";
  },
  failed: (seed: string) => (friendly() ? failedLine(seed) : "Failed"),
  timer: (durationMs: number) => (friendly() ? timerLine(durationMs) : null),
  battery: (b: Parameters<typeof batteryLine>[0]) => (friendly() ? batteryLine(b) : null),
};
