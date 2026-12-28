import { CalendarEvent, FileOp, KeyNotice, Recording, TaskStep } from "../platform";
import { MediaSession } from "../platform/media";
import type { HolidayIconId } from "../services/holidays";
import type { CatchUpItem } from "../services/catchUp";
import { MeetingLinkMatch } from "../services/calendar";
import { TimerState } from "./timerStore";
import type { Match } from "../services/scores";
import type { TravelBy } from "../services/travel";

/**
 * Live activities are the things the island can show. At most two are
 * visible at once: the highest-priority one owns the pill, and the next one
 * detaches into a split bubble beside it.
 */
export const ActivityPriority = {
  // Your team is playing: only when nothing else is going on.
  score: 8,
  media: 10,
  // A running timer outranks music, which moves to the split bubble.
  timer: 30,
  // A meeting coming up soon.
  meeting: 31,
  // In progress for minutes: above music, below anything that just happened.
  chromeDownload: 33,
  antigravityTask: 34,
  fileOp: 35,
  // You are waiting to press Stop: above all that merely goes on.
  recording: 40,
  calendarAlert: 75,
  // The meeting is about to start (or just has).
  meetingNow: 117,
  notification: 100,
  gmail: 102,
  privacy: 105,
  bluetooth: 108,
  // Just a hello: anything real goes first.
  greeting: 76,
  // What you missed, said once you are back.
  catchUp: 77,
  // Connections, USB drives, screenshots, trips...
  card: 109,
  shelf: 112,
  battery: 110,
  // A newer FLOAT is out.
  update: 111,
  download: 113,
  antigravityDone: 112,
  downloadStarted: 112,
  fileOpDone: 112,
  // What you asked to be told at this time.
  reminder: 114,
  timerDone: 115,
  // Claude waits for a yes or no.
  ask: 116,
  // A ringing phone beats everything but your own adjustments.
  call: 118,
  // User-initiated feedback wins over everything else.
  textCopied: 119,
  mic: 120,
  key: 120,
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
  canReply?: boolean;
  code?: string;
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
  /** The same app, for its icon. */
  appId?: string | null;
}

export interface BluetoothActivity {
  kind: "bluetooth";
  id: string;
  priority: number;
  device: string;
  connected: boolean;
  /** Asked to connect; waiting for the device to answer. */
  connecting?: boolean;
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
  /** The browser it came from, as a path. */
  app: string | null;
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
  app?: string | null;
}

export interface DownloadStartedActivity {
  kind: "downloadStarted";
  id: string;
  priority: number;
  name: string;
  app: string | null;
}

export interface FileOpActivity {
  kind: "fileOp";
  id: string;
  priority: number;
  op: FileOp;
  /** How many more are running. */
  others: number;
  done: boolean;
}

export interface GmailActivity {
  kind: "gmail";
  id: string;
  priority: number;
  from: string;
  subject: string;
  url: string;
  code: string | null;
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
  /** It stopped to ask you this. */
  question?: string | null;
  /** The popup that says it has just begun. */
  starting?: boolean;
  startedAt: number | null;
  /** When it finished; null while it is running. */
  endedAt: number | null;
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

export interface MeetingActivity {
  kind: "meeting";
  id: string;
  priority: number;
  title: string;
  /** Unix ms. */
  start: number;
  joinUrl: string | null;
  /** A departure rather than a meeting. */
  by?: TravelBy;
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

export interface GreetingActivity {
  kind: "greeting";
  id: string;
  priority: number;
  text: string;
  /** The holiday's, or null on an ordinary day. */
  icon: HolidayIconId | null;
}

export interface CatchUpActivity {
  kind: "catchUp";
  id: string;
  priority: number;
  items: CatchUpItem[];
  /** How many more there are than fit. */
  more: number;
}

export interface TextCopiedActivity {
  kind: "textCopied";
  id: string;
  priority: number;
  lines: number;
  /** First line, for the preview. */
  preview: string;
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

export type CardIconId =
  | "wifi" | "offline" | "noInternet" | "hotspot" | "device" | "airplane" | "awake" | "usb" | "reminder" | TravelBy | "birthday" | "score" | "video" | "claude";

/** A popup with something to press. Unlike the other kinds, cards with
 *  different ids don't replace each other: they take turns. */
export interface CardActivity {
  kind: "card";
  id: string;
  priority: number;
  title: string;
  sub?: string;
  /** One of these three leads the card. */
  icon?: CardIconId;
  app?: { appId?: string; appName: string; iconUrl?: string };
  picture?: string;
  /** The picture is dragged off the island. */
  onDragOut?: () => void;
  /** Pressing one ends the card. */
  actions?: { label: string; primary?: boolean; run: () => void }[];
  /** A click on the card itself. */
  onOpen?: () => void;
  wide?: boolean;
}

export interface KeyActivity {
  kind: "key";
  id: string;
  priority: number;
  notice: KeyNotice;
}

export interface RecordingActivity {
  kind: "recording";
  id: string;
  priority: number;
  recording: Recording;
}

export interface ScoreActivity {
  kind: "score";
  id: string;
  priority: number;
  match: Match;
}

export type Activity =
  | RecordingActivity
  | CardActivity
  | KeyActivity
  | ScoreActivity
  | MeetingActivity
  | TextCopiedActivity
  | GreetingActivity
  | CatchUpActivity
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
  | BluetoothActivity
  | ShelfActivity
  | DownloadActivity
  | DownloadStartedActivity
  | FileOpActivity
  | ChromeDownloadActivity
  | GmailActivity
  | AntigravityTaskActivity
  | CallActivity
  | BrightnessActivity;

/** Short system-status activities rendered by StatusHud. */
export type StatusActivity =
  | RecordingActivity
  | CardActivity
  | KeyActivity
  | ScoreActivity
  | BatteryActivity
  | PrivacyActivity
  | TimerDoneActivity
  | BluetoothActivity
  | ShelfActivity
  | DownloadActivity
  | DownloadStartedActivity
  | FileOpActivity
  | ChromeDownloadActivity
  | GmailActivity
  | AntigravityTaskActivity
  | CallActivity
  | TextCopiedActivity
  | GreetingActivity
  | CatchUpActivity
  | MicActivity
  | BrightnessActivity;

const STATUS_KINDS = new Set<string>([
  "recording",
  "card",
  "key",
  "score",
  "battery",
  "privacy",
  "timerDone",
  "bluetooth",
  "shelf",
  "download",
  "downloadStarted",
  "fileOp",
  "chromeDownload",
  "gmail",
  "antigravityTask",
  "call",
  "textCopied",
  "greeting",
  "catchUp",
  "mic",
  "brightness",
]);

export const isStatusActivity = (a: Activity | null): a is StatusActivity => a !== null && STATUS_KINDS.has(a.kind);

export type ActivityKind = Activity["kind"];
