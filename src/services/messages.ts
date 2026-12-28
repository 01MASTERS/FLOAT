import { holidayOn } from "./holidays";
import { batteryLine, doneLine, failedLine, timerLine, workingLine } from "./hello";
import { loadSettings } from "./settings";

export type Season = "christmas" | "newYear";

/** How the island is dressed: snow from Dec 15 to Jan 1, and rockets, which
 *  take over from it, from Dec 31 to Jan 3. */
export function seasonOn(d: Date, wants: { christmasTheme: boolean; newYearTheme: boolean }): Season | null {
  const [month, day] = [d.getMonth() + 1, d.getDate()];
  if (wants.newYearTheme && ((month === 12 && day === 31) || (month === 1 && day <= 3))) return "newYear";
  if (wants.christmasTheme && ((month === 12 && day >= 15) || (month === 1 && day === 1))) return "christmas";
  return null;
}

const GREETED_KEY = "float_holiday_greeted_v1";

const isNewYearsDay = (d: Date) => d.getMonth() === 0 && d.getDate() === 1;

/** From 8 in the morning (at New Year, from midnight), until it has been said:
 *  a PC left on should hear about it too. */
export const holidayDue = (d = new Date()): boolean =>
  (d.getHours() >= 8 || isNewYearsDay(d)) && holidayOn(d) !== null && localStorage.getItem(GREETED_KEY) !== d.toDateString();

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
