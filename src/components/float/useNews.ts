import { useEffect, useRef, useState } from "react";
import { taskList } from "../../activities/tasksStore";
import { formatTimer } from "../../activities/timerStore";
import { Activity, ActivityPriority, CardActivity } from "../../activities/types";
import {
  answerClaudeAsk, CalendarEvent, ClaudeAsk, clipboardImageFile, ConnectivityState, copyHotspotPassword, copyImageText, DriveNews,
  dragClipboardImage, ejectDrive, getClaudeAsks, getConnectivity, getQuick, getScore, openBrowserUrl, openDrive, openNotificationApp, QuickState, Recording,
  getRecording, openDownload, subscribeToRecording, subscribeToRecordingFinished, subscribeToClaudeAsks, subscribeToConnectivity, subscribeToDrives, subscribeToKeys, subscribeToQuick, subscribeToScreenshots,
} from "../../platform";
import { daysUntil } from "../../services/birthdays";
import { countToday } from "../../services/day";
import { Match, scoreLine, scoreNews } from "../../services/scores";
import type { FloatSettings } from "../../services/settings";
import { snooze, takeSnoozed } from "../../services/snoozed";
import { tellOnce } from "../../services/told";
import { leftText, travelStage, Trip, tripOf } from "../../services/travel";
import { whenText } from "../../services/when";
import { RECORDER } from "./RecordingHud";
import { shelf } from "./Shelf";
import { playChime } from "./Timer";

const CONNECTION_MS = 3200;
const HOTSPOT_ON_MS = 7000;
const DRIVE_MS = 9000;
const KEY_MS = 1600;
const SHOT_MS = 9000;
const REMINDER_MS = 30_000;
const SNOOZED_MS = 12_000;
const HEADS_UP_MS = 8000;
const SCORE_MS = 7000;
const VIDEO_MS = 10_000;
/** A little less than Claude Code waits for the hook (asks.rs). */
const ASK_MS = 55_000;
const LATER_MS = 10 * 60_000;
const DUE_EVERY_MS = 5000;
const HOUR = 60 * 60_000;
/** From here on the island counts down to a departure. */
const TRIP_LIVE_MS = HOUR;
const BIRTHDAY_DAYS = 3;
/** A command this short can be judged at a glance; more is read in the panel. */
const GLANCE_CHARS = 60;

const size = (bytes: number) => (bytes >= 1e12 ? `${(bytes / 1e12).toFixed(1)} TB` : bytes >= 1e9 ? `${Math.round(bytes / 1e9)} GB` : `${Math.round(bytes / 1e6)} MB`);

const ASKS_TO: Record<string, string> = { Bash: "run a command", PowerShell: "run a command", Edit: "edit a file", Write: "write a file", WebFetch: "open a web page", WebSearch: "search the web" };
export const asksTo = (tool: string) => `Claude wants to ${ASKS_TO[tool] ?? `use ${tool}`}`;

interface Around {
  settings: FloatSettings;
  /** Ticks every 15 s. */
  clock: number;
  events: CalendarEvent[];
  playing: boolean;
  trip: NextTrip | null;
  onMatch: (match: Match | null) => void;
  onRecording: (recording: Recording | null) => void;
  openTab: (tab: "agents" | "calendar" | "tasks") => void;
}

export interface NextTrip extends Trip {
  event: CalendarEvent;
  live: boolean;
}

/** The next departure in the calendar, until a little after it left. */
export function nextTrip(events: CalendarEvent[], clock: number): NextTrip | null {
  for (const event of events) {
    const trip = event.start > clock - 5 * 60_000 ? tripOf(event) : null;
    if (trip) return { ...trip, event, live: event.start - clock <= TRIP_LIVE_MS };
  }
  return null;
}

/** Everything the island tells you about this PC, your day and your agents
 *  that comes as a card (types.ts). */
export function useNews(show: (activity: Activity, lifetimeMs: number) => void, dismiss: (key: string) => void, around: Around) {
  const { settings, clock, events, playing, trip } = around;
  const latest = useRef(around);
  latest.current = around;

  const card = useRef((id: string, ms: number, c: Omit<CardActivity, "kind" | "id" | "priority">, priority: number = ActivityPriority.card) =>
    show({ kind: "card", id, priority, ...c }, ms)
  ).current;

  // --- Wi-Fi, hotspot, airplane mode -------------------------------------------
  useEffect(() => {
    let net: ConnectivityState | null = null;
    let quick: QuickState | null = null;
    getConnectivity().then((s) => (net ??= s));
    getQuick().then((s) => (quick ??= s));
    const on = () => latest.current.settings.connectionAlerts;

    const offNet = subscribeToConnectivity((next) => {
      const was = net;
      net = next;
      // Airplane mode speaks for the Wi-Fi it switched off.
      if (!was || !on() || quick?.airplane || was.wifi.ssid === next.wifi.ssid) return;
      if (next.wifi.ssid) card("wifi", CONNECTION_MS, { icon: "wifi", title: "Wi-Fi connected", sub: next.wifi.ssid });
      else if (next.wired) return;
      else card("wifi", CONNECTION_MS, { icon: "offline", title: next.wifi.on ? "Wi-Fi disconnected" : "Wi-Fi is off", sub: was.wifi.ssid ?? undefined });
    });

    const offQuick = subscribeToQuick((next) => {
      const was = quick;
      quick = next;
      if (!was || !on()) return;
      if (was.airplane !== next.airplane) {
        dismiss("wifi");
        card("airplane", CONNECTION_MS, { icon: "airplane", title: next.airplane ? "Airplane mode on" : "Airplane mode off", sub: next.airplane ? "Wi-Fi and Bluetooth are off" : "Wi-Fi and Bluetooth are back" });
      }
      if (was.awake !== next.awake) {
        card("awake", CONNECTION_MS, { icon: "awake", title: next.awake ? "Staying awake" : "Stay awake is off", sub: next.awake ? "The screen stays on until you turn this off" : undefined });
      }
      const [a, b] = [was.hotspot, next.hotspot];
      if (!!a?.on !== !!b?.on) {
        if (b?.on) {
          card("hotspot", HOTSPOT_ON_MS, {
            icon: "hotspot",
            title: "Hotspot on",
            sub: b.name,
            actions: [{ label: "Copy password", run: () => copyHotspotPassword().catch((e) => card("hotspot", CONNECTION_MS, { icon: "hotspot", title: "No password copied", sub: String(e) })) }],
          });
        } else card("hotspot", CONNECTION_MS, { icon: "offline", title: "Hotspot off" });
      } else if (a?.on && b?.on && a.clients !== b.clients) {
        card("hotspot", CONNECTION_MS, { icon: "device", title: b.clients > a.clients ? "A device joined your hotspot" : "A device left your hotspot", sub: b.clients === 0 ? "Nobody is using it" : `${b.clients} connected` });
      }
    });
    return () => {
      offNet.then((fn) => fn());
      offQuick.then((fn) => fn());
    };
  }, [card, dismiss]);

  // --- USB drives, keys, screenshots ----------------------------------------------
  useEffect(() => {
    // Asked to go, so its going is good news.
    const ejecting = new Set<string>();
    const offDrives = subscribeToDrives((d: DriveNews) => {
      if (!latest.current.settings.driveAlerts) return;
      if (!d.present) {
        const safe = ejecting.delete(d.letter);
        card("drive", CONNECTION_MS, { icon: "usb", title: safe ? "Safe to unplug" : `${d.name} is gone`, sub: safe ? d.name : undefined });
        return;
      }
      card("drive", DRIVE_MS, {
        icon: "usb",
        title: d.name,
        sub: `${size(d.free)} free of ${size(d.total)}`,
        actions: [
          { label: "Eject", run: () => { ejecting.add(d.letter); ejectDrive(d.letter).catch(() => ejecting.delete(d.letter)); } },
          { label: "Open", primary: true, run: () => void openDrive(d.letter).catch(() => {}) },
        ],
      });
    });

    const offKeys = subscribeToKeys((notice) => {
      if (!latest.current.settings.keyAlerts) return;
      show({ kind: "key", id: "key", priority: ActivityPriority.key, notice }, KEY_MS);
    });

    const offShots = subscribeToScreenshots((shot) => {
      if (!latest.current.settings.screenshotAlerts || !shot.thumb) return;
      const failed = (e: unknown) => card("screenshot", CONNECTION_MS, { icon: "reminder", title: "That didn't work", sub: String(e) });
      card("screenshot", SHOT_MS, {
        picture: `data:image/png;base64,${shot.thumb}`,
        title: "Screenshot",
        sub: "Drag it anywhere",
        onDragOut: () => void dragClipboardImage(shot.id),
        actions: [
          {
            label: "Copy text",
            run: () => void copyImageText(shot.id).then((lines) => show({ kind: "textCopied", id: "textCopied", priority: ActivityPriority.textCopied, lines, preview: lines === 1 ? "1 line" : "" }, CONNECTION_MS), failed),
          },
          {
            label: "Keep",
            primary: true,
            run: () => void clipboardImageFile(shot.id).then((path) => {
              shelf.add([path]);
              show({ kind: "shelf", id: "shelf", priority: ActivityPriority.shelf, count: 1 }, CONNECTION_MS);
            }, failed),
          },
        ],
      });
    });
    return () => {
      offDrives.then((fn) => fn());
      offKeys.then((fn) => fn());
      offShots.then((fn) => fn());
    };
  }, [card, show]);

  // --- Screen recordings of Snipping Tool and OBS -----------------------------------------
  useEffect(() => {
    getRecording().then((r) => r && latest.current.onRecording(r));
    const offs = [
      subscribeToRecording((r) => {
        // The last video makes room for the next recording.
        if (r) dismiss("video");
        latest.current.onRecording(r);
      }),
      subscribeToRecordingFinished(({ by, path, ms, failed }) => {
        const program = RECORDER[by];
        if (failed) return card("video", VIDEO_MS, { icon: "video", title: `${program} didn't save the video`, sub: "It got stuck while finishing the file" });
        if (!path) return card("video", VIDEO_MS, { icon: "video", title: "Recording is ready", sub: `Save it in ${program}` });
        card("video", VIDEO_MS, {
          icon: "video",
          title: "Recording saved",
          sub: `${formatTimer(ms)} · ${program}`,
          actions: [
            { label: "Show in folder", run: () => void openDownload(path, true) },
            { label: "Play", primary: true, run: () => void openDownload(path) },
          ],
        });
      }),
    ];
    return () => offs.forEach((off) => off.then((fn) => fn()));
  }, [card, dismiss]);

  // --- Claude asking whether it may --------------------------------------------------
  const [asks, setAsks] = useState<ClaudeAsk[]>([]);
  useEffect(() => {
    let known: string[] = [];
    const update = (next: ClaudeAsk[]) => {
      setAsks(next);
      // Answered here, in Claude's window, or not in time.
      known.filter((id) => !next.some((a) => a.id === id)).forEach((id) => dismiss(`ask:${id}`));
      for (const ask of next.filter((a) => !known.includes(a.id))) {
        const review = () => latest.current.openTab("agents");
        const glance = !ask.cut && ask.what.length <= GLANCE_CHARS && !ask.what.includes("\n");
        card(
          `ask:${ask.id}`,
          ASK_MS,
          {
            icon: "claude",
            title: asksTo(ask.tool),
            sub: ask.what.split("\n")[0],
            wide: true,
            onOpen: review,
            actions: glance
              ? [{ label: "Deny", run: () => void answerClaudeAsk(ask.id, false) }, { label: "Allow", primary: true, run: () => void answerClaudeAsk(ask.id, true) }]
              : [{ label: "Review", primary: true, run: review }],
          },
          ActivityPriority.ask
        );
      }
      known = next.map((a) => a.id);
    };
    getClaudeAsks().then((list) => list.length > 0 && update(list));
    const off = subscribeToClaudeAsks(update);
    return () => {
      off.then((fn) => fn());
    };
  }, [card, dismiss]);

  // --- Tasks with a time, and messages put off ------------------------------------------
  useEffect(() => {
    const look = () => {
      const now = Date.now();
      const due = taskList.all().filter((t) => !t.done && t.due && t.due <= now && !t.reminded);
      for (const task of due) {
        taskList.updateTask(task.id, { reminded: true });
        card(
          `reminder:${task.id}`,
          REMINDER_MS,
          {
            icon: "reminder",
            title: task.title,
            sub: `Reminder · ${whenText(task.due!, new Date())}`,
            onOpen: () => latest.current.openTab("tasks"),
            actions: [
              { label: "10 min", run: () => taskList.updateTask(task.id, { due: Date.now() + LATER_MS, reminded: false }) },
              { label: "Done", primary: true, run: () => taskList.toggle(task.id) },
            ],
          },
          ActivityPriority.reminder
        );
      }
      if (due.length > 0) playChime();

      const back = takeSnoozed(now);
      if (!back) return;
      const { until, ...message } = back;
      const shown = latest.current.settings.notificationContent;
      card(
        `snoozed:${until}`,
        SNOOZED_MS,
        {
          app: message,
          title: shown ? message.title || message.appName : message.appName,
          sub: shown ? message.body : "You asked to see this again",
          onOpen: () => void openNotificationApp(message.appId, message.appName, message.launchArgs),
          actions: [{ label: "1 h", run: () => snooze(message) }],
        },
        ActivityPriority.reminder
      );
    };
    look();
    const id = setInterval(look, DUE_EVERY_MS);
    return () => clearInterval(id);
  }, [card]);

  // --- Trips and birthdays ahead -----------------------------------------------------------
  useEffect(() => {
    const now = new Date(clock);
    const openCalendar = () => latest.current.openTab("calendar");
    const stage = trip && travelStage(trip.event.start, now);
    if (trip && stage && tellOnce(`trip:${stage}:${trip.event.title}:${trip.event.start}`)) {
      const at = whenText(trip.event.start, now);
      card("trip", HEADS_UP_MS, { icon: trip.by, title: trip.event.title, sub: stage === "eve" ? at : `Leaves in ${leftText(trip.event.start - clock)} · ${at}`, onOpen: openCalendar });
    }
    if (now.getHours() < 8) return;
    for (const event of events) {
      const days = event.kind === "birthday" ? daysUntil(event.start, now) : 0;
      if (days < 1 || days > BIRTHDAY_DAYS || !tellOnce(`birthday-soon:${event.title}:${new Date(event.start).getFullYear()}`)) continue;
      const day = new Date(event.start).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short" });
      card(`birthday-soon:${event.title}`, HEADS_UP_MS, { icon: "birthday", title: event.title, sub: `${days === 1 ? "Tomorrow" : `In ${days} days`} · ${day}`, onOpen: openCalendar });
    }
  }, [clock, events, trip, card]);

  // --- Your team ------------------------------------------------------------------------------
  const { scoreSport, scoreTeam } = settings;
  useEffect(() => {
    const live = (m: Match | null) => latest.current.onMatch(m?.state === "in" && !/stumps/i.test(m.summary) ? m : null);
    live(null);
    if (scoreSport === "off" || !scoreTeam) return;
    let last: Match | null = null;
    let timer: ReturnType<typeof setTimeout>;
    let over = false;
    const look = async () => {
      const next = await getScore(scoreSport, scoreTeam).catch(() => last);
      if (over) return;
      const news = next && scoreNews(last, next, scoreSport);
      if (news) card("score", SCORE_MS, { icon: "score", title: news, sub: scoreLine(next), onOpen: next.url ? () => void openBrowserUrl(next.url!) : undefined });
      last = next;
      // Overnight a Test match is still "in".
      live(next);
      const soon = next?.state === "pre" && next.start - Date.now() < HOUR;
      timer = setTimeout(look, next?.state === "in" ? 45_000 : soon ? 2 * 60_000 : 15 * 60_000);
    };
    look();
    return () => {
      over = true;
      clearTimeout(timer);
    };
  }, [scoreSport, scoreTeam, card]);

  // --- For the day in one line ---------------------------------------------------------------------
  const heardAt = useRef(clock);
  useEffect(() => {
    const ms = clock - heardAt.current;
    heardAt.current = clock;
    // More than a couple of ticks apart: the PC slept.
    if (playing && ms > 0 && ms < 60_000) countToday({ musicMs: ms });
  }, [clock, playing]);

  return asks;
}
