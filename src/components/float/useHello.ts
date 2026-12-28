import { useCallback, useEffect, useRef } from "react";
import { taskList } from "../../activities/tasksStore";
import { Activity, ActivityPriority } from "../../activities/types";
import { CalendarEvent, getPowerState, getUserIdle } from "../../platform";
import { getActiveFeeds, isToday } from "../../services/calendar";
import { RECAP_NOW, SAY_NOW } from "../../services/demo";
import { loadDays, markRecapped, recap, recapDue } from "../../services/day";
import { chooseHello, countLateNight, EVERY_MS, Situation } from "../../services/hello";
import { holidayOn } from "../../services/holidays";
import { friendly, holidayDue, markGreeted } from "../../services/messages";
import { loadSettings } from "../../services/settings";
import { readCachedWeather, weatherCacheKey } from "../../services/weatherCache";
import { shouldShowWelcome } from "./Welcome";
import { isAppointment, skyFor } from "./Widgets";

const START_MS = 1200;
const SHOWN_MS = 4800;
const RECAP_MS = 8000;
/** Touched the PC this recently: someone is there to read it. */
const PRESENT_MS = 60_000;
/** Gone this long: worth a welcome back. */
const AWAY_MS = 60 * 60_000;
/** Gone this long counts as a break from sitting. */
const BREAK_MS = 10 * 60_000;
/** What you missed was said this recently: welcome enough. */
const CAUGHT_UP_MS = 60_000;
const WEATHER_FRESH_MS = 2 * 60 * 60_000;
const RECENT_MAX = 12;

const KEYS = { seen: "float_last_seen_v1", nights: "float_late_nights_v1", recent: "float_hello_recent_v1", said: "float_hello_at_v1" };
function read<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? "null") as T) ?? fallback;
  } catch {
    return fallback;
  }
}
function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Not remembered; it may repeat itself.
  }
}

interface Around {
  /** Ticks while the island runs. */
  clock: number;
  events: CalendarEvent[];
  artist: string | null;
  /** The open panel would hide the message. */
  panelOpen: boolean;
  /** When the island last told you what you missed (Unix ms). */
  caughtUpAt: number;
  /** Camera or microphone in use: probably a call. */
  onCall: boolean;
}

async function lookAround(now: Date, moment: Situation["moment"], awayMs: number | null, sittingMs: number, { events, artist }: Around): Promise<Situation> {
  const s = loadSettings();
  const left = events.filter((e) => isAppointment(e) && e.start > now.getTime() && isToday(e.start, now.getTime()));
  const next = left.sort((a, b) => a.start - b.start)[0];
  const tasks = taskList.all();
  const cached = s.weatherEnabled ? readCachedWeather(weatherCacheKey(s.weatherCity, s.weatherFahrenheit, s.weatherLat, s.weatherLon)) : null;
  const weather = cached && now.getTime() - cached.savedAt < WEATHER_FRESH_MS ? cached.weather : null;
  const nights = countLateNight(read(KEYS.nights, null), now);
  write(KEYS.nights, nights);
  return {
    now,
    moment,
    sittingMs,
    name: s.userName,
    holiday: holidayOn(now),
    awayMs,
    lateNights: now.getHours() < 5 ? nights?.count ?? 0 : 0,
    battery: await getPowerState(),
    next: next ? { title: next.title, start: next.start } : null,
    calendarClear: getActiveFeeds(s).length > 0 && events.length > 0 && !next,
    openTasks: tasks.length > 0 ? tasks.filter((t) => !t.done).length : null,
    weather: weather && {
      sky: skyFor(weather.code),
      celsius: s.weatherFahrenheit ? ((weather.temperature - 32) * 5) / 9 : weather.temperature,
      text: `${Math.round(weather.temperature)}°`,
    },
    artist,
  };
}

/** Says hello when FLOAT starts, when you come back and on holidays, and drops
 *  by now and then (Settings › Appearance): once you are there to see it, and
 *  about what is going on. */
export function useHello(show: (activity: Activity, lifetimeMs: number) => void, around: Around) {
  const latest = useRef(around);
  latest.current = around;
  const started = useRef(false);
  // A hello owed, and how long you had been gone.
  const owed = useRef<{ awayMs: number | null } | null>(null);
  const satDownAt = useRef(Date.now());

  const speak = useCallback(
    async (moment: Situation["moment"], awayMs: number | null) => {
      const now = new Date();
      const recent = read<string[]>(KEYS.recent, []);
      const situation = await lookAround(now, moment, awayMs, now.getTime() - satDownAt.current, latest.current);
      const { text, line, icon } = chooseHello(situation, recent);
      write(KEYS.recent, [line, ...recent].slice(0, RECENT_MAX));
      write(KEYS.said, now.getTime());
      show({ kind: "greeting", id: "greeting", priority: ActivityPriority.greeting, text, icon }, SHOWN_MS);
    },
    [show]
  );

  const checkIn = useCallback(async () => {
    const recapping = loadSettings().dayRecap && recapDue(new Date());
    if (!(friendly() || recapping) || shouldShowWelcome()) return;
    const idle = await getUserIdle();
    if (idle === null || idle > PRESENT_MS) return;
    const now = new Date();
    const seen = read<number | null>(KEYS.seen, null);
    const awayMs = seen === null ? null : now.getTime() - seen;
    write(KEYS.seen, now.getTime());
    if (awayMs === null || awayMs >= BREAK_MS) satDownAt.current = now.getTime();
    if (!started.current || (awayMs !== null && awayMs >= AWAY_MS)) owed.current = { awayMs };
    started.current = true;

    const { panelOpen, onCall, caughtUpAt } = latest.current;
    if (panelOpen) return;
    if (recapping && !onCall) {
      markRecapped(now);
      const text = recap(loadDays(), now);
      if (text) {
        show({ kind: "greeting", id: "greeting", priority: ActivityPriority.greeting, text, icon: null }, RECAP_MS);
        return;
      }
    }
    if (!friendly()) return;
    if (owed.current || holidayDue(now)) {
      const away = owed.current?.awayMs ?? null;
      owed.current = null;
      if (now.getTime() - caughtUpAt < CAUGHT_UP_MS && !holidayDue(now)) return;
      markGreeted(now);
      speak("hello", away);
    } else if (!onCall && now.getTime() - read<number>(KEYS.said, 0) >= EVERY_MS[loadSettings().messageFrequency]) {
      speak("during", null);
    }
  }, [speak, show]);

  useEffect(() => {
    const id = setTimeout(checkIn, START_MS);
    return () => clearTimeout(id);
  }, [checkIn]);
  const { clock } = around;
  const startedAt = useRef(clock);
  useEffect(() => {
    if (clock !== startedAt.current) checkIn();
  }, [clock, checkIn]);

  // "Show one" and "Show now" in Settings.
  useEffect(() => {
    const now = () => speak("during", null);
    const day = () => show({ kind: "greeting", id: "greeting", priority: ActivityPriority.greeting, text: recap(loadDays(), new Date()) ?? "Nothing to count yet today", icon: null }, RECAP_MS);
    window.addEventListener(SAY_NOW, now);
    window.addEventListener(RECAP_NOW, day);
    return () => {
      window.removeEventListener(SAY_NOW, now);
      window.removeEventListener(RECAP_NOW, day);
    };
  }, [speak, show]);
}
