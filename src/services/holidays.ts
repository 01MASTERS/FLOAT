/** Days worth a mention, worked out on this PC: nothing is looked up online. */

export type HolidayIconId = "snow" | "gift" | "party" | "flag" | "lamp" | "colors" | "moon" | "heart" | "egg" | "ghost" | "lantern" | "thanks" | "book" | "pi" | "star";

export interface Holiday {
  name: string;
  icon: HolidayIconId;
  /** "{}" marks where your name goes. */
  messages: string[];
}

const DAY = 24 * 60 * 60_000;

/** Every year on the same date: "month-day". */
const FIXED: Record<string, Holiday> = {
  "1-1": { name: "New Year's Day", icon: "party", messages: ["Happy New Year{}!", "Fresh year, fresh branch"] },
  "2-14": { name: "Valentine's Day", icon: "heart", messages: ["Roses are red, your build is green", "Happy Valentine's Day{}"] },
  "3-8": { name: "International Women's Day", icon: "star", messages: ["Happy Women's Day{}"] },
  "3-14": { name: "Pi Day", icon: "pi", messages: ["Happy Pi Day, roughly 3.14159"] },
  "4-22": { name: "Earth Day", icon: "star", messages: ["Happy Earth Day. Nice planet, let's keep it"] },
  "5-1": { name: "Labour Day", icon: "star", messages: ["Happy Labour Day. Take it easy"] },
  "5-4": { name: "Star Wars Day", icon: "star", messages: ["May the Fourth be with you"] },
  "10-31": { name: "Halloween", icon: "ghost", messages: ["Happy Halloween{}. Boo!", "No tricks today, only treats"] },
  "12-24": { name: "Christmas Eve", icon: "snow", messages: ["It's Christmas Eve. Wrap it up", "Quiet night, falling snow"] },
  "12-25": { name: "Christmas Day", icon: "snow", messages: ["Merry Christmas{}!", "Merry Christmas{}. Stay cosy"] },
  "12-26": { name: "Boxing Day", icon: "gift", messages: ["Happy Boxing Day{}. Leftovers time", "It's Boxing Day{}. Take it slow"] },
  "12-31": { name: "New Year's Eve", icon: "party", messages: ["One last commit this year?", "See you next year{}. Or in a bit"] },
};

const INDIA: Record<string, Holiday> = {
  "1-26": { name: "Republic Day", icon: "flag", messages: ["Happy Republic Day{}!", "Jai Hind! Happy Republic Day{}"] },
  "8-15": { name: "Independence Day", icon: "flag", messages: ["Happy Independence Day{}!", "Jai Hind! Happy Independence Day{}"] },
  "9-5": { name: "Teachers' Day", icon: "book", messages: ["Happy Teachers' Day. Thank one today"] },
  "10-2": { name: "Gandhi Jayanti", icon: "flag", messages: ["Gandhi Jayanti. Be the change"] },
  "11-14": { name: "Children's Day", icon: "party", messages: ["Happy Children's Day, big kid"] },
};

const USA: Record<string, Holiday> = {
  "7-4": { name: "Independence Day", icon: "flag", messages: ["Happy Fourth of July{}!"] },
};

const HOLI: Holiday = { name: "Holi", icon: "colors", messages: ["Happy Holi{}! Go get colourful", "Holi hai!"] };
const DIWALI: Holiday = { name: "Diwali", icon: "lamp", messages: ["Happy Diwali{}! Light it up", "Shubh Deepavali{}"] };
const LUNAR_NEW_YEAR: Holiday = { name: "Lunar New Year", icon: "lantern", messages: ["Happy Lunar New Year{}!"] };
/** The browser has no Hindu lunar calendar, and its Chinese one is a day late in 2027.
 *  shortcut: these dates run out after 2030; add more then. */
const LUNAR: Record<string, Holiday> = {
  "2027-3-22": HOLI, "2028-3-11": HOLI, "2029-3-1": HOLI, "2030-3-20": HOLI,
  "2027-10-29": DIWALI, "2028-10-17": DIWALI, "2029-11-5": DIWALI, "2030-10-26": DIWALI,
  "2027-2-6": LUNAR_NEW_YEAR, "2028-1-26": LUNAR_NEW_YEAR, "2029-2-13": LUNAR_NEW_YEAR, "2030-2-3": LUNAR_NEW_YEAR,
};

const key = (d: Date) => `${d.getMonth() + 1}-${d.getDate()}`;

/** Easter Sunday (the anonymous Gregorian algorithm), as "month-day". */
function easter(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return `${Math.floor(n / 31)}-${(n % 31) + 1}`;
}

/** Whether `d` is the nth given weekday (0 = Sunday) of a month (1-12). */
const isNth = (d: Date, month: number, weekday: number, nth: number) =>
  d.getMonth() + 1 === month && d.getDay() === weekday && Math.ceil(d.getDate() / 7) === nth;

/** Month and day in the Islamic calendar. */
function hijriDay(d: Date): string {
  try {
    const parts = new Intl.DateTimeFormat("en-u-ca-islamic-umalqura", { month: "numeric", day: "numeric" }).formatToParts(d);
    const part = (type: string) => parts.find((p) => p.type === type)?.value;
    return `${part("month")}-${part("day")}`;
  } catch {
    return "";
  }
}

const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";

/** The holiday on this day where this PC is, if there is one. */
export function holidayOn(d = new Date(), zone = localZone()): Holiday | null {
  const india = zone === "Asia/Kolkata" || zone === "Asia/Calcutta";
  const usa = zone.startsWith("America/") && typeof navigator !== "undefined" && navigator.language === "en-US";
  const own = (india && INDIA[key(d)]) || (usa && USA[key(d)]) || LUNAR[`${d.getFullYear()}-${key(d)}`] || FIXED[key(d)];
  if (own) return own;

  if (key(d) === easter(d.getFullYear())) return { name: "Easter", icon: "egg", messages: ["Happy Easter{}!", "Happy egg hunting"] };
  if (isNth(d, 5, 0, 2)) return { name: "Mother's Day", icon: "heart", messages: ["It's Mother's Day. Call her!"] };
  if (isNth(d, 6, 0, 3)) return { name: "Father's Day", icon: "heart", messages: ["It's Father's Day. Call him!"] };
  if (usa && isNth(d, 11, 4, 4)) return { name: "Thanksgiving", icon: "thanks", messages: ["Happy Thanksgiving{}!"] };

  // India sights the moon, and celebrates, about a day after Saudi Arabia.
  const hijri = hijriDay(india ? new Date(d.getTime() - DAY) : d);
  if (hijri === "10-1") return { name: "Eid al-Fitr", icon: "moon", messages: ["Eid Mubarak{}!"] };
  if (hijri === "12-10") return { name: "Eid al-Adha", icon: "moon", messages: ["Eid Mubarak{}!"] };
  return null;
}
