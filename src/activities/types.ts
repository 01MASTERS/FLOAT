import { CalendarEvent, TaskStep } from "../platform";
import { MediaSession } from "../platform/media";
import { MeetingLinkMatch } from "../services/calendar";
import { TimerState } from "./timerStore";
import { FocusState } from "./focusStore";

/**
 * Live activities are the things the island can show. At most two are
 * visible at once: the highest-priority one owns the pill, and the next one
 * detaches into a split bubble beside it.
 */
export const ActivityPriority = {
  media: 10,
  // A running timer outranks music, which moves to the split bubble.
  timer: 30,
  // A meeting coming up soon, below a running focus session.
  meeting: 31,
  // A focus session outranks music and timers.
  session: 32,
  // In progress for minutes: above music, below anything that just happened.
  chromeDownload: 33,
  antigravityTask: 34,
  calendarAlert: 75,
  // What came in while you focused.
  focusSummary: 114,
  // The session ran out and needs a choice (Done / +5 / Break).
  sessionEnd: 116,
  // The meeting is about to start (or just has).
  meetingNow: 117,
  notification: 100,
  gmail: 102,
  focus: 104,
  privacy: 105,
  bluetooth: 108,
  shelf: 112,
  battery: 110,
  // A newer FLOAT is out.
  update: 111,
  download: 113,
  antigravityDone: 112,
  timerDone: 115,
  // A ringing phone beats everything but your own adjustments.
  call: 118,
  // User-initiated feedback wins over everything else.
  textCopied: 119,
  mic: 120,
  volume: 120,
  brightness: 120,
} as const;

export interface NotificationActivity {
  kind: "notification";
  id: string;
  priority: number;
  notificationId?: number;
  appId?: string;
  appName?: string;
  iconUrl?: string;
  launchArgs?: string;
  title?: string;
  body?: string;
}

export interface MediaActivity {
  kind: "media";
  id: string;
  priority: number;
  session: MediaSession;
}

export interface VolumeActivity {
  kind: "volume";
  id: string;
  priority: number;
  level: number;
  muted: boolean;
}

export interface BatteryActivity {
  kind: "battery";
  id: string;
  priority: number;
  percent: number;
  charging: boolean;
  low: boolean;
  lifeTime?: number;
}

export interface PrivacyActivity {
  kind: "privacy";
  id: string;
  priority: number;
  device: "camera" | "microphone";
  /** App now using the device, or null when it stopped. */
  app: string | null;
}

export interface BluetoothActivity {
  kind: "bluetooth";
  id: string;
  priority: number;
  device: string;
  connected: boolean;
  /** Battery %, once the device reports it. */
  battery?: number | null;
  isHeadphones?: boolean;
}

export interface BrightnessActivity {
  kind: "brightness";
  id: string;
  priority: number;
  /** 0-100 */
  level: number;
}

export interface ShelfActivity {
  kind: "shelf";
  id: string;
  priority: number;
  /** Number of items just added. */
  count: number;
}

export interface DownloadActivity {
  kind: "download";
  id: string;
  priority: number;
  name: string;
  path: string;
  /** Arrived with Nearby Share rather than a browser download. */
  nearby: boolean;
}

export interface ChromeDownloadActivity {
  kind: "chromeDownload";
  id: string;
  downloadId: string;
  priority: number;
  name: string;
  path: string;
  received: number;
  total: number;
  speedBps: number;
  etaSec: number | null;
  state: "in_progress" | "paused" | "complete" | "interrupted";
}

export interface GmailActivity {
  kind: "gmail";
  id: string;
  priority: number;
  from: string;
  subject: string;
  url: string;
}

export interface AntigravityTaskActivity {
  kind: "antigravityTask";
  id: string;
  priority: number;
  taskId: string;
  title: string;
  status: "running" | "done" | "failed" | "cancelled";
  progress: number | null;
  detail: string | null;
  steps: TaskStep[];
}

export interface CallActivity {
  kind: "call";
  id: string;
  priority: number;
  caller: string;
  /** App showing the call (Phone Link), for its icon. */
  appId?: string;
  appName?: string;
}

export interface SessionActivity {
  kind: "session";
  id: string;
  priority: number;
  state: FocusState;
}

export interface MeetingActivity {
  kind: "meeting";
  id: string;
  priority: number;
  title: string;
  /** Unix ms. */
  start: number;
  joinUrl: string | null;
}

export interface MicActivity {
  kind: "mic";
  id: string;
  priority: number;
  muted: boolean;
}

export interface UpdateActivity {
  kind: "update";
  id: string;
  priority: number;
  version: string;
}

export interface TextCopiedActivity {
  kind: "textCopied";
  id: string;
  priority: number;
  lines: number;
  /** First line, for the preview. */
  preview: string;
}

export interface FocusSummaryActivity {
  kind: "focusSummary";
  id: string;
  priority: number;
  count: number;
  /** App names, most frequent first. */
  apps: string[];
}

export interface FocusActivity {
  kind: "focus";
  id: string;
  priority: number;
  active: boolean;
}

export interface TimerActivity {
  kind: "timer";
  id: string;
  priority: number;
  state: TimerState;
}

export interface TimerDoneActivity {
  kind: "timerDone";
  id: string;
  priority: number;
  durationMs: number;
}

export interface CalendarAlertActivity {
  kind: "calendarAlert";
  id: string;
  priority: number;
  alertType: "meeting_5m" | "meeting_now" | "birthday";
  event: CalendarEvent;
  meetingLink: MeetingLinkMatch | null;
}

export type Activity =
  | SessionActivity
  | MeetingActivity
  | FocusSummaryActivity
  | TextCopiedActivity
  | UpdateActivity
  | MicActivity
  | TimerActivity
  | TimerDoneActivity
  | NotificationActivity
  | CalendarAlertActivity
  | MediaActivity
  | VolumeActivity
  | BatteryActivity
  | PrivacyActivity
  | FocusActivity
  | BluetoothActivity
  | ShelfActivity
  | DownloadActivity
  | ChromeDownloadActivity
  | GmailActivity
  | AntigravityTaskActivity
  | CallActivity
  | BrightnessActivity;

/** Short system-status activities rendered by StatusHud. */
export type StatusActivity =
  | BatteryActivity
  | PrivacyActivity
  | FocusActivity
  | TimerDoneActivity
  | BluetoothActivity
  | ShelfActivity
  | DownloadActivity
  | ChromeDownloadActivity
  | GmailActivity
  | AntigravityTaskActivity
  | CallActivity
  | FocusSummaryActivity
  | TextCopiedActivity
  | MicActivity
  | BrightnessActivity;

const STATUS_KINDS = new Set<string>([
  "battery",
  "privacy",
  "focus",
  "timerDone",
  "bluetooth",
  "shelf",
  "download",
  "chromeDownload",
  "gmail",
  "antigravityTask",
  "call",
  "focusSummary",
  "textCopied",
  "mic",
  "brightness",
]);

export const isStatusActivity = (a: Activity | null): a is StatusActivity => a !== null && STATUS_KINDS.has(a.kind);

export type ActivityKind = Activity["kind"];
