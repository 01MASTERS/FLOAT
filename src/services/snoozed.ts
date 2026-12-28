import type { NotificationItem } from "../platform";

/** A message to bring back later: enough of it to show and to open its app. */
export type Snoozed = Pick<NotificationItem, "appId" | "appName" | "iconUrl" | "title" | "body" | "launchArgs"> & { until: number };

const KEY = "float_snoozed_v1";
export const SNOOZE_MS = 60 * 60_000;
const MAX = 50;

function load(): Snoozed[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((s) => typeof s?.until === "number") : [];
  } catch {
    return [];
  }
}

function save(list: Snoozed[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // Storage is full: it won't come back.
  }
}

/** Kept on this PC until it comes back, also over a restart. */
export function snooze({ appId, appName, iconUrl, title, body, launchArgs }: Omit<Snoozed, "until">, now = Date.now()): void {
  save([...load(), { appId, appName, iconUrl, title, body, launchArgs, until: now + SNOOZE_MS }].slice(-MAX));
}

/** The next one whose time has come, taken off the list. */
export function takeSnoozed(now = Date.now()): Snoozed | null {
  const list = load();
  const due = list.filter((s) => s.until <= now).sort((a, b) => a.until - b.until)[0];
  if (!due) return null;
  save(list.filter((s) => s !== due));
  return due;
}
