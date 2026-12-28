/** What a day came to. Counted and kept on this PC. */
export interface Day {
  /** "2026-12-28" */
  date: string;
  tasks: number;
  runs: number;
  musicMs: number;
}

const KEY = "float_days_v1";
const KEPT = 7;
const SAID_KEY = "float_day_said_v1";
/** The recap comes from 9 in the evening on. */
const EVENING = 21;

export const dateKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export function loadDays(): Day[] {
  try {
    const days = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(days) ? days.filter((d) => typeof d?.date === "string") : [];
  } catch {
    return [];
  }
}

/** One more of something today, newest day first. */
export function countToday(add: Partial<Omit<Day, "date">>, now = new Date()): void {
  const date = dateKey(now);
  const days = loadDays();
  const today = days.find((d) => d.date === date) ?? { date, tasks: 0, runs: 0, musicMs: 0 };
  const next = {
    date,
    // A task ticked off and back on again wasn't done.
    tasks: Math.max(0, today.tasks + (add.tasks ?? 0)),
    runs: today.runs + (add.runs ?? 0),
    musicMs: today.musicMs + (add.musicMs ?? 0),
  };
  try {
    localStorage.setItem(KEY, JSON.stringify([next, ...days.filter((d) => d.date !== date)].slice(0, KEPT)));
  } catch {
    // Not counted.
  }
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

function musicText(ms: number): string | null {
  const min = Math.round(ms / 60_000);
  if (min < 10) return null;
  if (min < 60) return `${min} min of music`;
  const h = Math.round(min / 30) / 2;
  return `${h} hour${h === 1 ? "" : "s"} of music`;
}

/** "6 tasks done, 3 agent runs, 2 hours of music"; on Sundays the whole week's. Null for a day with nothing in it. */
export function recap(days: Day[], now: Date): string | null {
  const week = now.getDay() === 0;
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (week ? 6 : 0));
  const picked = days.filter((d) => d.date >= dateKey(from) && d.date <= dateKey(now));
  const sum = (key: "tasks" | "runs" | "musicMs") => picked.reduce((n, d) => n + d[key], 0);
  const parts = [sum("tasks") > 0 && `${count(sum("tasks"), "task")} done`, sum("runs") > 0 && count(sum("runs"), "agent run"), musicText(sum("musicMs"))].filter(Boolean);
  return parts.length === 0 ? null : `${week ? "Your week" : "Today"}: ${parts.join(", ")}`;
}

export const recapDue = (now: Date) => now.getHours() >= EVENING && localStorage.getItem(SAID_KEY) !== dateKey(now);

export function markRecapped(now: Date): void {
  try {
    localStorage.setItem(SAID_KEY, dateKey(now));
  } catch {
    // It may say it once more.
  }
}
