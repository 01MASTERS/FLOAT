import type { CalendarEvent } from "../platform";

export type TravelBy = "train" | "flight" | "bus";

export interface Trip {
  by: TravelBy;
  /** "Delhi", or the event's title when it doesn't say. */
  to: string;
  /** "6E 2045", the train's number... if the title has one. */
  code: string | null;
}

/** Gmail puts "Flight to Goa (6E 2045)" and "Train to Delhi (12310)" in the calendar. */
export function tripOf(event: Pick<CalendarEvent, "title" | "allDay" | "kind">): Trip | null {
  if (event.allDay || event.kind === "birthday" || event.kind === "task") return null;
  const m = event.title.match(/^\W*(train|flight|bus)\b(?:.*?\bto (.+))?/i);
  if (!m) return null;
  const [, by, rest = ""] = m;
  const code = event.title.match(/\(([A-Z0-9][A-Z0-9 -]{1,9})\)\s*$/i)?.[1] ?? null;
  const to = rest.replace(/\s*\([^)]*\)\s*$/, "").trim();
  return { by: by.toLowerCase() as TravelBy, to: to || event.title, code };
}

const HOUR = 60 * 60_000;

/** When the island tells about a trip: the evening before an early one, and on
 *  the day, a few hours ahead. The countdown itself takes over in the last hour. */
export function travelStage(start: number, now: Date): "eve" | "day" | null {
  const left = start - now.getTime();
  if (left <= HOUR) return null;
  const leaves = new Date(start);
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  if (leaves.toDateString() === tomorrow.toDateString()) return now.getHours() >= 18 && leaves.getHours() < 12 ? "eve" : null;
  return leaves.toDateString() === now.toDateString() && left <= 6 * HOUR ? "day" : null;
}

/** "3 h 20 min", "45 min". */
export function leftText(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000));
  const h = Math.floor(min / 60);
  return h === 0 ? `${min} min` : min % 60 === 0 ? `${h} h` : `${h} h ${min % 60} min`;
}
