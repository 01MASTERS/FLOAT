import type { Holiday, HolidayIconId } from "./holidays";

/**
 * What FLOAT says, and when. Plain rules over things this PC already knows;
 * nothing is sent anywhere. Kept free of the app, so the rules can be tested
 * (scripts/hello.test.mjs).
 */

export interface Situation {
  now: Date;
  /** A greeting, or just dropping by while you work. */
  moment: "hello" | "during";
  /** At the PC without a real break for this long. */
  sittingMs: number;
  /** What to call you, or "". */
  name: string;
  holiday: Holiday | null;
  /** Since you were last at the PC; null the first time ever. */
  awayMs: number | null;
  /** Nights in a row you were here past midnight, this one included. */
  lateNights: number;
  battery: { percent: number; charging: boolean } | null;
  /** The next appointment today. */
  next: { title: string; start: number } | null;
  /** A calendar is linked and nothing is left on it today. */
  calendarClear: boolean;
  /** Open tasks, or null without a to-do list. */
  openTasks: number | null;
  weather: { sky: string; celsius: number; text: string } | null;
  /** Who is playing right now. */
  artist: string | null;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const clockTime = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/** Things you'd want to know right now. */
function urgent(s: Situation): string[] {
  const out: string[] = [];
  if (s.battery && !s.battery.charging && s.battery.percent <= 15) {
    out.push(`${s.battery.percent}% battery{}. Charger, quick?`, `Running on fumes{}: ${s.battery.percent}% left`);
  }
  const mins = s.next ? Math.round((s.next.start - s.now.getTime()) / MIN) : Infinity;
  if (mins >= 0 && mins <= 15) {
    const title = clip(s.next!.title, 22);
    out.push(mins <= 1 ? `${title} is starting{}` : `${title} in ${mins} min. Deep breath{}`);
  }
  return out;
}

/** Gone in the evening or the night, back in the morning: only that was sleep. */
function overnight(now: Date, awayMs: number): boolean {
  const left = new Date(now.getTime() - awayMs).getHours();
  return awayMs >= 4 * HOUR && awayMs < 16 * HOUR && now.getHours() >= 5 && now.getHours() < 10 && (left >= 19 || left < 5);
}

/** What fits this very moment. */
function fitting(s: Situation): string[] {
  const out: string[] = [];
  const hour = s.now.getHours();
  const weekday = s.now.getDay();
  const weekend = weekday === 0 || weekday === 6;

  if (s.awayMs !== null) {
    const days = Math.floor(s.awayMs / DAY);
    if (days >= 14) out.push("Look who's back{}!", `${days} days! I kept the lights on`);
    else if (days >= 3) out.push(`${days} days{}! I missed you`, "There you are{}. Long time no see");
    else if (s.awayMs < 3 * MIN) out.push("Back already{}?", "That was a quick one");
    else if (overnight(s.now, s.awayMs)) out.push("Slept well{}?", "New day, clean slate{}", "Up and at it{}!");
    else if (s.awayMs >= 30 * MIN && hour >= 12 && hour < 15) out.push("How was lunch{}?", "Refuelled{}? Let's go");
    else if (s.awayMs >= HOUR) out.push("Welcome back{}!", "Good break{}?", "Right where you left it{}");
  }
  const sat = Math.floor(s.sittingMs / HOUR);
  if (s.moment === "during" && sat >= 2) {
    out.push(`${sat} hours straight{}. Stretch a little?`, `${sat} hours in one go. Walk around the room{}?`, "Your chair needs a break from you{}");
  }
  if (s.lateNights >= 3 && hour < 5) out.push(`Night ${s.lateNights} past midnight. Sleep soon{}?`, `${s.lateNights} late nights running. I worry{}`);

  const until = s.next ? s.next.start - s.now.getTime() : 0;
  if (s.next && until > 15 * MIN && until <= 4 * HOUR) {
    out.push(`Free until ${clockTime(s.next.start)}. Use it well{}`, `${clip(s.next.title, 22)} at ${clockTime(s.next.start)}. Plenty of time`);
  }
  if (s.calendarClear && !weekend && hour >= 8 && hour < 18) out.push("No meetings left today. Guard it{}", "Calendar's clear{}. Deep work time?");

  if (s.openTasks === 0) out.push("All tasks done{}. Suspiciously peaceful", "Empty to-do list{}. Frame it");
  else if (s.openTasks === 1) out.push("Just one task left{}. Easy");
  else if (s.openTasks !== null && s.openTasks <= 6) out.push(`${s.openTasks} things to do. Which one's first{}?`);
  else if (s.openTasks !== null) out.push(`${s.openTasks} tasks{}. Pick one, ignore the rest`);

  if (s.weather) {
    const { sky, celsius, text } = s.weather;
    if (sky === "storm") out.push("Thunder out there. Save your work{}");
    else if (sky === "rain") out.push("Rain outside. Perfect building weather", "Rainy one{}. Chai and code?");
    else if (sky === "snow") out.push("It's snowing{}! Look outside");
    else if (celsius >= 35) out.push(`${text} outside. Stay in, stay cool`);
    else if (celsius <= 5) out.push(`${text} outside. Blanket day{}`);
    else if (sky === "clear" && hour >= 17 && hour < 20) out.push("Clear skies this evening. Quick walk{}?");
  }
  if (s.artist) out.push(`${clip(s.artist, 20)}? Good choice{}`);
  if (s.battery?.charging && s.battery.percent >= 100) out.push("I'm at 100%. How about you{}?");
  if (weekend && hour >= 7) out.push(`It's ${weekday === 6 ? "Saturday" : "Sunday"}{}. Work or play?`, "It's the weekend. No rush{}");
  if (weekday === 1 && hour < 12) out.push("Monday. We've got this{}");
  if (weekday === 5 && hour >= 12) out.push("It's Friday{}! Maybe don't deploy", "Friday feeling, activated");
  return out;
}

/** The day in parts: until which hour, how it greets you, and what it says when it just drops by. */
const DAY_PARTS: { until: number; hello: string[]; during: string[] }[] = [
  {
    until: 5,
    hello: ["Burning the midnight oil{}?", "The quiet hours. Best hours", "Still up{}? Me too"],
    during: ["Everyone's asleep. Just us{}", "Tomorrow-you wants a word{}", "One more thing, then bed{}?"],
  },
  {
    until: 8,
    hello: ["Early bird{}! The worm is yours", "Up before the sun{}?", "Quiet morning{}. Nice"],
    during: ["You've got a head start on everyone{}", "Breakfast yet{}?"],
  },
  {
    until: 11,
    hello: ["Good morning{}! Coffee first?", "Morning{}. What are we making?", "Fresh day, clean island"],
    during: ["Hardest thing first{}?", "Morning brain is best brain", "Second coffee{}? No judgement"],
  },
  {
    until: 14,
    hello: ["Hello{}! Nearly lunch", "Hi{}. How's the day so far?", "Midday check: all good{}?"],
    during: ["Lunch soon{}? Don't skip it", "Halfway through the day{}", "Food first, bugs later"],
  },
  {
    until: 17,
    hello: ["Good afternoon{}! Back at it", "Afternoon{}. Where were we?", "Ready when you are{}"],
    during: ["Afternoon slump? Water helps{}", "Small win before tea{}?", "You're doing fine{}. Keep going"],
  },
  {
    until: 20,
    hello: ["Good evening{}! One more thing?", "Evening{}. Golden hour for ideas", "Back for round two{}?"],
    during: ["Good stopping point nearby{}?", "The day's done plenty. So have you{}", "Sunset check{}. Look up for a second"],
  },
  {
    until: 23,
    hello: ["Winding down, or warming up?", "Late one tonight{}?", "The night suits you{}"],
    during: ["Dinner happened, right{}?", "Save it for tomorrow{}?", "Dim the lights, ship the thing"],
  },
  {
    until: 24,
    hello: ["Almost midnight{}. Last lap?", "Nearly tomorrow{}. Still going?"],
    during: ["Midnight is close{}. Wrap up?", "Leave a note for tomorrow-you{}"],
  },
];
const partOf = (hour: number) => DAY_PARTS.find((p) => hour < p.until)!;

/** Little things worth hearing now and then. */
const NUDGES = ["Sip some water{}?", "Shoulders down{}. Better?", "Look at something far away for a bit", "Unclench that jaw{}", "Committed lately{}?"];

/** How often FLOAT drops by while you work; Infinity: only to say hello. */
export const EVERY_MS = { off: Infinity, hello: Infinity, few: 3 * HOUR, hourly: HOUR } as const;
export type MessageFrequency = keyof typeof EVERY_MS;

/** How often something that fits beats a plain hello. */
const FITTING_CHANCE = 0.8;

/** Pick a line: a holiday, else what is urgent, else mostly what fits. Lines
 *  said lately (`recent`, as returned in `line`) wait their turn. */
export function chooseHello(s: Situation, recent: string[] = [], random: () => number = Math.random): { text: string; line: string; icon: HolidayIconId | null } {
  const fresh = (lines: string[]) => lines.filter((l) => !recent.includes(l));
  const pick = (lines: string[]) => lines[Math.floor(random() * lines.length)];
  // Said once, as a hello. The battery and meetings have alerts of their own; a holiday has only this.
  const holiday = s.moment === "hello" ? s.holiday : null;
  const now = holiday ? [] : urgent(s);
  const fits = fresh(fitting(s));
  const part = partOf(s.now.getHours());
  const plain = s.moment === "hello" ? part.hello : [...part.during, ...NUDGES];
  const line = holiday
    ? pick(fresh(holiday.messages).length > 0 ? fresh(holiday.messages) : holiday.messages)
    : now.length > 0
      ? pick(now)
      : fits.length > 0 && random() < FITTING_CHANCE
      ? pick(fits)
      : pick(fresh(plain).length > 0 ? fresh(plain) : plain);
  return { text: withName(line, s.name), line, icon: holiday?.icon ?? null };
}

/** "{}" marks where your name goes, if FLOAT knows it. */
export const withName = (line: string, name: string) => line.replace("{}", name ? `, ${name}` : "");

/** The run of late nights, given the last one counted ("YYYY-MM-DD"). */
export function countLateNight(before: { day: string; count: number } | null, now: Date): { day: string; count: number } | null {
  if (now.getHours() >= 5) return before;
  const key = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const day = key(now);
  if (before?.day === day) return before;
  const yesterday = key(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  return { day, count: before?.day === yesterday ? before.count + 1 : 1 };
}

// --- While things happen -------------------------------------------------------

/** The same line for the same seed, so words don't change with every update. */
function steady(lines: string[], seed: string): string {
  let hash = 7;
  for (const ch of seed) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return lines[hash % lines.length];
}

const OWN_WORDS: Record<string, string[]> = {
  claude: ["Scuttling about…", "Pinching the details…"],
  antigravity: ["Defying gravity…", "Floating an idea…"],
  build: ["Hammering away…", "Bolting it together…"],
};

/** For an agent that hasn't said what it is doing; it changes as time goes by. */
export function workingLine(agent: string, elapsedMs: number, seed: string): string {
  const [stage, lines] =
    elapsedMs < 2 * MIN
      ? ["new", [...(OWN_WORDS[agent] ?? []), "Pondering…", "Tinkering…", "Untangling…", "Connecting dots…"]]
      : elapsedMs < 10 * MIN
      ? ["going", ["Still on it…", "Getting somewhere…", "In the zone…"]]
      : ["long", ["Deep in it now…", "This one's a big one…", "Worth the wait…"]];
  return steady(lines as string[], seed + stage);
}

export function doneLine(run: { elapsedMs: number; steps: number; hour: number; name: string }, seed: string): string {
  if (run.hour < 5) return withName(steady(["Done. Now, bed{}?", "Done! Sleep on it{}"], seed), run.name);
  if (run.elapsedMs >= 30 * MIN) return steady(["Marathon finished!", "Worth the wait", "Finally! All done"], seed);
  if (run.elapsedMs < MIN) return steady(["That was quick", "Blink and it's done", "Easy one"], seed);
  if (run.steps >= 5) return steady([`All ${run.steps} steps, done`, `${run.steps} for ${run.steps}!`], seed);
  return steady(["All done!", "Shipped it", "Nailed it", "Ta-da!", "That's a wrap"], seed);
}

export const failedLine = (seed: string) => steady(["Tripped. Take a look?", "That didn't go to plan", "Needs your eyes"], seed);

/** A timer's length says a lot about what it was for. */
export function timerLine(durationMs: number): string {
  if (durationMs <= 90_000) return "That was fast";
  if (durationMs <= 6 * MIN) return "Tea's ready?";
  if (durationMs <= 15 * MIN) return "Go and check on it";
  if (durationMs <= 35 * MIN) return "Stretch those legs";
  return "Up you get. Water?";
}

export function batteryLine(b: { percent: number; charging: boolean; low: boolean }): string | null {
  if (b.charging) return b.percent >= 100 ? "You can unplug me" : b.percent <= 20 ? "Phew, just in time" : null;
  return b.low ? (b.percent <= 10 ? "Running on fumes" : "Could use a charger") : null;
}
