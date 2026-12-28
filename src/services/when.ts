/** A time said in a task: "call mom at 6pm", "pay rent tomorrow", "tea in 20 min". */
export interface When {
  /** The task without the time. */
  title: string;
  /** Unix ms, or null when no time was said. */
  due: number | null;
}

const MIN = 60_000;
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
/** A day without a time means its morning. */
const MORNING = 9;
const EVENING = 20;

const IN = /\bin (?:(an?|\d{1,3}) ?(minutes?|mins?|m|hours?|hrs?|h|days?))\b/i;
const DAY = new RegExp(`\\b(?:on |this |next )?(today|tonight|tomorrow|${DAYS.join("|")})\\b`, "i");
// Bare "at 6" only at the end, or it might be "at 5 Star Cafe".
const CLOCK = /\b(?:at |by )?(\d{1,2})(?:[:.](\d{2}))? ?(am|pm)\b|\b(?:at |by )?(\d{1,2}):(\d{2})\b|\b(?:at|by) (\d{1,2})$|\b(?:at |by )?(noon|midnight)\b/i;

function clockOf(m: RegExpMatchArray): { h: number; m: number; sure: boolean } | null {
  if (m[7]) return { h: m[7].toLowerCase() === "noon" ? 12 : 24, m: 0, sure: true };
  if (m[3]) {
    const h = Number(m[1]);
    const min = Number(m[2] ?? 0);
    return h >= 1 && h <= 12 && min < 60 ? { h: (h % 12) + (m[3].toLowerCase() === "pm" ? 12 : 0), m: min, sure: true } : null;
  }
  const h = Number(m[4] ?? m[6]);
  const min = Number(m[5] ?? 0);
  // "at 6" and "6:30" can be either half of the day; "18:30" can't.
  return h < 24 && min < 60 ? { h, m: min, sure: h === 0 || h > 12 } : null;
}

export function parseWhen(text: string, now: Date): When {
  const plain = { title: text.trim(), due: null };
  const without = (...parts: (string | undefined)[]) => {
    const title = parts.reduce<string>((t, p) => (p ? t.replace(p, " ") : t), text).replace(/\s+/g, " ").replace(/^[\s,:-]+|[\s,:-]+$/g, "");
    return title || plain.title;
  };

  const soon = text.match(IN);
  if (soon) {
    const n = /^an?$/i.test(soon[1]) ? 1 : Number(soon[1]);
    const unit = soon[2][0].toLowerCase();
    if (n > 0) return { title: without(soon[0]), due: now.getTime() + n * MIN * (unit === "m" ? 1 : unit === "h" ? 60 : 1440) };
  }

  const day = text.match(DAY);
  const said = text.trim().match(CLOCK);
  const clock = said && clockOf(said);
  if (!day && !clock) return plain;

  const word = day?.[1].toLowerCase();
  const due = new Date(now);
  if (word === "tomorrow") due.setDate(due.getDate() + 1);
  else if (word && DAYS.includes(word)) due.setDate(due.getDate() + ((DAYS.indexOf(word) - now.getDay() + 7) % 7 || 7));
  const time = clock ?? { h: word === "tonight" ? EVENING : MORNING, m: 0, sure: true };
  due.setHours(time.h, time.m, 0, 0);
  if (!time.sure) {
    // Today the next 6 o'clock there is; tonight the evening one; another day
    // an hour people are up at.
    const later = word === "tonight" || (word && word !== "today" ? time.h < 7 : due <= now);
    if (later && time.h < 12) due.setHours(time.h + 12);
  }
  if (due <= now) {
    // "today" that is already over is no reminder; a bare time is tomorrow's.
    if (word) return plain;
    due.setDate(due.getDate() + 1);
    if (!time.sure) due.setHours(time.h, time.m);
  }
  return { title: without(day?.[0], clock ? said![0] : undefined), due: due.getTime() };
}

/** "6:00 PM", "Tomorrow 9:00 AM", "Fri 9:00 AM", "Mar 3, 9:00 AM". */
export function whenText(ms: number, now: Date): string {
  const d = new Date(ms);
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const midnight = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((midnight(d) - midnight(now)) / (1440 * MIN));
  if (days === 0) return time;
  if (days === 1) return `Tomorrow ${time}`;
  if (days === -1) return `Yesterday ${time}`;
  const date = days > 1 && days < 7 ? d.toLocaleDateString(undefined, { weekday: "short" }) : `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })},`;
  return `${date} ${time}`;
}
