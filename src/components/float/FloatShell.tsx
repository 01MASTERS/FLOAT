import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { motion, LayoutGroup, AnimatePresence } from "framer-motion";
import { FloatPill } from "./FloatPill";
import { FloatSurface, SurfaceRequest, SurfaceTab } from "./FloatSurface";
import { FloatOrb, OrbNotificationState } from "./FloatOrb";
import { AGENT_NAME, agentOf } from "./AgentMark";
import { SplitBubble } from "./SplitBubble";
import { useAlbumArt } from "./useAlbumArt";
import { useArtColor } from "./useArtColor";
import {
  startWindowDrag,
  subscribeToMultiSessionState,
  subscribeToSessionPosition,
  subscribeToNotificationPresence,
  NotificationPresencePayload,
  NotificationItem,
  removeNotification,
  clearAllNotifications,
  openNotificationApp,
  getActiveNotifications,
  setHitRegions,
  setAutoHideTrigger,
  setLowMemory,
  subscribeToIslandHover,
  subscribeToIslandPeek,
  subscribeToIslandBack,
  subscribeToWindowFocus,
  subscribeToIslandCommand,
  changeVolume,
  subscribeToVolumeChanged,
  subscribeToPower,
  subscribeToPrivacy,
  getPrivacyState,
  subscribeToBluetoothAttempts,
  subscribeToBluetoothDevice,
  isGlassSupported,
  getBluetoothBattery,
  subscribeToAudioDevice,
  subscribeToFileDrag,
  subscribeToBrightness,
  subscribeToDownloads,
  subscribeToDownloadStarted,
  subscribeToFileOps,
  FileOp,
  getChromeDownloads,
  subscribeToChromeDownloads,
  subscribeToChromeDownloadCompleted,
  ChromeDownloadItem,
  getAntigravityTasks,
  subscribeToAntigravityTasks,
  AntigravityTaskItem,
  getMail,
  subscribeToMail,
  MailStatus,
  checkForUpdate,
  subscribeToTextGrabbed,
  subscribeToMicMuted,
  getMicMuted,
  getIslandAttached,
  subscribeToIslandAttached,
  islandDragStarted,
  setBackdrop,
  PrivacyState,
  HitRect,
  getMultiSessionState,
  selectMediaSession,
  mediaPlayPause,
  mediaNext,
  mediaPrev,
  Recording,
  startRecording,
  stopRecording,
} from "../../platform";
import { MediaSession, MultiSessionState, SessionPositionPayload } from "../../platform/media";
import { mediaTimeline } from "./mediaTimeline";
import { loadSettings, saveSettings, subscribeToSettings, FloatSettings } from "../../services/settings";
import { useActivities } from "../../activities/useActivities";
import { Activity, ActivityKind, ActivityPriority, isStatusActivity } from "../../activities/types";
import { useCalendarStore, extractMeetingLink, isToday } from "../../services/calendar";
import { timer, useTimerState } from "../../activities/timerStore";
import { useNextEvent } from "./Widgets";
import { MicOff } from "lucide-react";
import { playChime } from "./Timer";
import { shelf } from "./Shelf";
import { islandPath } from "../../island/shape";
import { seasonOn } from "../../services/messages";
import { showsMedia } from "../../services/mediaKind";
import type { Match } from "../../services/scores";
import { catchUp, CatchUpItem } from "../../services/catchUp";
import { useHello } from "./useHello";
import { nextTrip, useNews } from "./useNews";
import { snooze } from "../../services/snoozed";
import { countToday } from "../../services/day";
import { addDownloadToHistory, addToFileHistory, clearFileHistory, isDone, loadFileHistory, PastDownload, removeFromFileHistory } from "../../services/fileHistory";
import { DRESS_UP, playDemosOnRequest } from "../../services/demo";
import { SnowCap, Snowfall } from "./Winter";
import { GoldDust, LightString } from "./NewYear";
import { isSetupStepDone, SETUP_CHECK_MS, SETUP_STEPS, setupStep } from "./SetupSteps";
import { shouldShowWelcome } from "./Welcome";
import { loadUpdateCheck, pendingUpdate, saveUpdateCheck } from "../../services/updates";
import { version } from "../../../package.json";
import "./FloatShell.css";

export type IslandVisualMode = "orb" | "compact" | "compactPreview" | "expanded";

// Notch geometry per state (logical px). The island hangs flush from the
// top edge, so only its bottom corners are rounded.
// MacBook Pro notch proportions (~6:1).
const NOTCH_IDLE_WIDTH = 196;
const NOTCH_IDLE_HEIGHT = 32;
const ACTIVITY_HEIGHT = 36;
const PREVIEW_HEIGHT = 50;
const PREVIEW_EXTRA_WIDTH = 30;
// Whatever pops up, whichever app it is from, is the same capsule.
const POPUP_WIDTH = 360;
const POPUP_HEIGHT = 48;
// A command to say yes or no to needs reading.
const CARD_WIDE = 460;
const DROP_WIDTH = 360;
const DROP_HEIGHT = 86;
const BUBBLE_SIZE = 38;
// Floating shapes (the orb, and the pill once dragged off the edge) sit
// just below the top of the window.
const FLOAT_TOP = 8;
// Apple-style continuous corners (see island/shape.ts); capsules stay circular.
const CORNER_SMOOTHING = 0.6;
// Concave ears joining the docked notch to the screen edge.
const EAR_SIZE = 7;
const FLOATING_IDLE_WIDTH = 150;
// Room for the Christmas tree, and for seconds beside the unread dot.
const TREE_WIDTH = 20;
// How long Settings shows the New Year theme.
const DRESSED_UP_MS = 45_000;
const SECONDS_WIDTH = 14;
const FLOATING_IDLE_HEIGHT = 36;
// The detached pill (default shape) docks a few px below the screen edge,
// like the Dynamic Island on iPhone and the new MacBook Pro.
const PILL_DOCK_TOP = 6;
const SURFACE_WIDTH = 580;

/** What the island and the orb show of a notification. */
const noticeOf = ({ id, appId, appName, iconUrl, title, body, launchArgs, canReply, code }: NotificationItem, isNew: boolean): OrbNotificationState => ({
  hasNotification: true, isNew, notificationId: id, appId, appName, iconUrl, title, body, launchArgs, canReply, code,
});
/** What goes on for a while has the pill to itself, and what answers your own
 *  keys is a small gauge. Everything else pops up. */
const NOT_POPUPS: ReadonlySet<ActivityKind> = new Set(["media", "timer", "meeting", "volume", "brightness", "mic", "key", "score", "recording"]);
const isPopup = (a: Activity) => !NOT_POPUPS.has(a.kind);

/** The one width, unless a sentence of FLOAT's own needs more: an icon and some room, then its words. */
const popupWidth = (a: Activity): number =>
  a.kind === "greeting"
    ? Math.min(480, Math.max(POPUP_WIDTH, a.text.length * 7.4 + 76))
    : a.kind === "catchUp"
    ? Math.min(640, Math.max(POPUP_WIDTH, a.items.reduce((sum, item) => sum + item.text.length * 7.1 + 42, a.more ? 68 : 44)))
    : a.kind === "card" && a.wide
    ? CARD_WIDE
    : POPUP_WIDTH;

const MAIL_CLEARED_KEY = "float_mail_cleared_at_v1";

const MAIL_HIDDEN_KEY = "float_mail_hidden_v1";
// Gmail lists 20 at a time, so older ids than this can't come back.
const MAIL_HIDDEN_MAX = 100;

function loadHiddenMail(): string[] {
  try {
    const ids = JSON.parse(localStorage.getItem(MAIL_HIDDEN_KEY) ?? "[]");
    return Array.isArray(ids) ? ids : [];
  } catch {
    return [];
  }
}

/** Clearing mail, one or all, only hides it here: FLOAT can't mark it read.
 *  By time, not id: Gmail lists the newest 20, so older mail would slide back in.
 *  shortcut: once cleared, the count stops at those 20; have Gmail count from a date if that matters. */
function hideClearedMail(mail: MailStatus | null, clearedAt: number, hidden: string[]): MailStatus | null {
  if (!mail || (!clearedAt && hidden.length === 0)) return mail;
  const messages = mail.messages.filter((m) => m.receivedMs > clearedAt && !hidden.includes(m.id));
  const unreadCount = clearedAt ? messages.length : mail.unreadCount - (mail.messages.length - messages.length);
  return { ...mail, messages, unreadCount };
}
const SURFACE_HEIGHT = 244;
// Agents: room for a whole checklist at a glance.
const SURFACE_TALL_HEIGHT = 336;
// The Control Center: connections and sliders, or with its last row.
const CONTROLS_HEIGHT = 208;
const CONTROLS_OPEN_HEIGHT = 270;
const PANEL_GONE_MS = 380;
const QUICK_ACTIONS_WIDTH = 176;
const QUICK_ACTIONS_HEIGHT = 48;

// Must match the native window width (window.rs) and #root's padding-top.
const WINDOW_WIDTH = 720;
const ROOT_SCALE = 0.85;
// --r-tile, for the native glass.
const TILE_RADIUS = 14;
const HIT_BUFFER = 2; // 2px buffer to eliminate border-crossing hover jitter (Decision D-12)
const BUBBLE_GAP = 8;
// Long enough for the morph spring to settle before hit regions shrink.
const MORPH_SETTLE_MS = 700;
const NOTIFICATION_DWELL_MS = 3500;
const NOTIFICATION_REPLY_DWELL_MS = 6000;
const VOLUME_HUD_MS = 1600;
const STATUS_HUD_MS = 2600;
// FLOAT waits this long for a Bluetooth device to answer (connectivity.rs), plus a margin.
const BT_CONNECTING_MS = 20_000;
const TIMER_DONE_MS = 10_000;
const DOWNLOAD_MS = 7000;
const DOWNLOAD_STARTED_MS = 3500;
const TASK_STARTED_MS = 3500;
// Asked for longer ago than this, a run was only found now: no news.
const TASK_FRESH_MS = 60_000;
const CATCH_UP_MS = 8000;
const CATCH_UP_ITEMS = 4;
// A progress window that closes this far along finished, rather than was cancelled.
// A call banner stays until the call's notification goes away, at most this long.
const CALL_MAX_MS = 45_000;
// A download within this long of a Nearby Share notification came from it.
const NEARBY_WINDOW_MS = 120_000;
// Touch: a flick opens/closes; moving the island needs a short hold first.
const TOUCH_SWIPE_PX = 14;
const TOUCH_HOLD_TO_MOVE_MS = 350;
const VOLUME_STEP = 0.02;
const WHEEL_NOTCH = 100;
const SKIP_COOLDOWN_MS = 600;
const SWIPE_DISMISS_PX = 12;

const DOUBLE_TAP_WINDOW_MS = 250;
const IDLE_TO_ORB_DELAY_MS = 3000;
const BDAY_STORAGE_KEY = "float_bday_alerts_v1";

function getNotifiedBirthdays(dateStr: string): string[] {
  try {
    const raw = localStorage.getItem(BDAY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed[dateStr]) ? parsed[dateStr] : [];
  } catch {
    return [];
  }
}

function recordNotifiedBirthday(dateStr: string, eventId: string) {
  try {
    const raw = localStorage.getItem(BDAY_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    const existing = Array.isArray(parsed[dateStr]) ? parsed[dateStr] : [];
    if (!existing.includes(eventId)) {
      parsed[dateStr] = [...existing, eventId];
      localStorage.setItem(BDAY_STORAGE_KEY, JSON.stringify(parsed));
    }
  } catch {
    // Ignore storage issues
  }
}

const HOVER_OPEN_MS = { short: 140, normal: 280, long: 550 };
const HOVER_CLOSE_MS = 320;
// The extension reports downloads every second; silence means Chrome is gone.
const DOWNLOAD_SILENT_MS = 15_000;
const TASK_STALE_MS = 30 * 60_000;
// Long enough to press play or resume again, then the island lets go of it.
const PAUSED_MS = 60_000;

// Morph spring per Animation Intensity. Damping ratios ~1.0 / 0.78 / 0.62:
// subtle never overshoots, balanced settles with a slight Dynamic Island
// bounce, expressive is playful.
const MORPH_SPRINGS = {
  subtle: { type: "spring" as const, stiffness: 420, damping: 40, mass: 0.85 },
  balanced: { type: "spring" as const, stiffness: 380, damping: 28, mass: 0.85 },
  expressive: { type: "spring" as const, stiffness: 340, damping: 21, mass: 0.85 },
};
// How far the island squishes while pressed.
const PRESS_SCALE = { subtle: 0.985, balanced: 0.97, expressive: 0.955 };
const PRESS_SPRING = { type: "spring" as const, stiffness: 600, damping: 30 };

const getRestingDestination = (cfg: FloatSettings): "orb" | "compact" => {
  if (cfg.idleBehavior === "alwaysOrb") return "orb";
  if (cfg.idleBehavior === "alwaysPill") return "compact";
  return cfg.rememberedRestingMode ?? "compact";
};

const FloatShell: React.FC = () => {
  // First run (or first launch after upgrading to 2.0) opens on the welcome.
  const [visualMode, setVisualMode] = useState<IslandVisualMode>(() =>
    shouldShowWelcome() ? "expanded" : getRestingDestination(loadSettings())
  );
  const [multiState, setMultiState] = useState<MultiSessionState | null>(null);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [notificationState, setNotificationState] = useState<OrbNotificationState | null>(null);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const notificationsRef = useRef<NotificationItem[]>([]);
  const [chromeDownloads, setChromeDownloads] = useState<ChromeDownloadItem[]>([]);
  const [fileOps, setFileOps] = useState<FileOp[]>([]);
  const fileOpsRef = useRef<FileOp[]>([]);
  const [fileHistory, setFileHistory] = useState(loadFileHistory);
  const seenDownloadsRef = useRef<Set<string>>(new Set());
  const [antigravityTasks, setAntigravityTasks] = useState<AntigravityTaskItem[]>([]);
  const [mail, setMail] = useState<MailStatus | null>(null);
  const [mailClearedAt, setMailClearedAt] = useState(() => Number(localStorage.getItem(MAIL_CLEARED_KEY)) || 0);
  const [hiddenMail, setHiddenMail] = useState(loadHiddenMail);
  const shownMail = useMemo(() => hideClearedMail(mail, mailClearedAt, hiddenMail), [mail, mailClearedAt, hiddenMail]);
  const seenMailIdsRef = useRef<Set<string> | null>(null);
  const prevTaskStatusesRef = useRef<Map<string, string>>(new Map());
  const taskAskedAtRef = useRef<Map<string, number | null>>(new Map());
  const caughtUpAtRef = useRef(0);
  const downloadsPausedAt = useRef<Map<string, number>>(new Map());
  const [quickActionsOpen, setQuickActionsOpen] = useState(false);
  const [settings, setSettings] = useState<FloatSettings>(() => loadSettings());
  const [pillWidth, setPillWidth] = useState<number>(() => loadSettings().pillLength);
  const [orbSize, setOrbSize] = useState<number>(() => loadSettings().orbSize);

  const isExpanded = visualMode === "expanded";
  const previewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastClickTimeRef = useRef<number>(0);
  const notificationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idleToOrbTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // `handle`: pressed on the open panel's handle, which moves the island.
  const dragStartRef = useRef<{ x: number; y: number; handle: boolean } | null>(null);
  const isDraggingRef = useRef(false);
  const shellRef = useRef<HTMLDivElement>(null);
  const hoveringRef = useRef(false);
  // The panel was opened by hovering, so leaving it closes it again.
  const openedByHoverRef = useRef(false);
  const [pressed, setPressed] = useState(false);
  const fileDragRef = useRef(false);
  // Which tab the panel should show when it opens from a command.
  const [surfaceRequest, setSurfaceRequest] = useState<SurfaceRequest | null>(null);
  const requestNonceRef = useRef(0);
  const requestTab = useCallback((tab: SurfaceRequest["tab"]) => {
    setSurfaceRequest({ tab, nonce: ++requestNonceRef.current });
  }, []);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const searchShowingRef = useRef(false);
  // Windows 10 has no real glass; the island stays solid there.
  const [glassSupported, setGlassSupported] = useState(true);
  const [autoHidePeek, setAutoHidePeek] = useState(false);
  const peekHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The cursor rests on the reveal strip along the screen's top edge.
  const atEdgeRef = useRef(false);
  useEffect(() => {
    isGlassSupported().then(setGlassSupported);
  }, []);
  const pasteShowingRef = useRef(false);
  const [surfaceTab, setSurfaceTab] = useState<SurfaceTab>("home");
  // Dragging the brightness slider: only the slider stays, so you see the screen.
  const [peeking, setPeeking] = useState(false);
  const peekingRef = useRef(peeking);
  peekingRef.current = peeking;

  const visualModeRef = useRef(visualMode);
  visualModeRef.current = visualMode;

  const [clock, setClock] = useState(() => Date.now());
  // Players and tabs keep a paused track for hours. When each was last heard,
  // or else first seen, says whether it is still something of yours.
  const playedAtRef = useRef(new Map<string, number>());
  const seenAtRef = useRef(new Map<string, number>());
  for (const s of multiState?.sessions ?? []) {
    if (s.isPlaying) playedAtRef.current.set(s.id, Date.now());
    if (s.isPlaying || !seenAtRef.current.has(s.id)) seenAtRef.current.set(s.id, Date.now());
  }
  const allSessions = useMemo(
    () => (multiState?.sessions ?? []).filter((s) => !s.hasMedia || showsMedia(s, settings.mediaScope, seenAtRef.current.get(s.id), clock)),
    [multiState, settings.mediaScope, clock]
  );

  // Effective selected session ID:
  // Priority: explicit local selection > multiState.selectedSessionId > multiState.activeSessionId > first session with media > first session
  const effectiveSelectedId = (selectedSessionId && allSessions.some(s => s.id === selectedSessionId))
    ? selectedSessionId
    : (multiState?.selectedSessionId && allSessions.some(s => s.id === multiState.selectedSessionId))
    ? multiState.selectedSessionId
    : (multiState?.activeSessionId && allSessions.some(s => s.id === multiState.activeSessionId))
    ? multiState.activeSessionId
    : (allSessions.find(s => s.hasMedia || (s.title && s.title.trim().length > 0))?.id || allSessions[0]?.id || null);

  // Authoritative single-session snapshot: all displayed media fields MUST derive from this object
  const activeMedia: MediaSession | null = effectiveSelectedId
    ? allSessions.find(s => s.id === effectiveSelectedId) || null
    : null;

  // A running or paused timer / stopwatch is an ongoing activity.
  const timerState = useTimerState();

  // Once the panel has been closed a moment: a quick second look stays instant.
  useEffect(() => {
    if (isExpanded) {
      setLowMemory(false);
      return;
    }
    const id = setTimeout(() => setLowMemory(true), 5000);
    return () => clearTimeout(id);
  }, [isExpanded]);

  const calendar = useCalendarStore();
  const [match, setMatch] = useState<Match | null>(null);
  const [recording, setRecording] = useState<Recording | null>(null);
  // The Control Center shows its last row, or one of its lists.
  const [controlsOpen, setControlsOpen] = useState(false);
  // A departure counts down for its last hour, so it isn't also a meeting.
  const trip = useMemo(() => (settings.travelAlerts ? nextTrip(calendar.events, clock) : null), [calendar.events, settings.travelAlerts, clock]);

  // --- Next meeting: in the island from 10 min before until 5 min after it starts.
  const nextEvent = useNextEvent();
  useEffect(() => {
    const id = setInterval(() => setClock(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);
  const [dismissedMeeting, setDismissedMeeting] = useState<string | null>(null);
  const meetingKey = nextEvent ? `${nextEvent.title}@${nextEvent.start}` : null;
  const meetingLive =
    !!nextEvent &&
    !nextEvent.allDay &&
    loadSettings().meetingAlerts &&
    meetingKey !== dismissedMeeting &&
    trip?.event !== nextEvent &&
    nextEvent.start - clock <= 10 * 60_000 &&
    clock < nextEvent.start + 5 * 60_000;
  const meetingSoon = meetingLive && nextEvent!.start - clock <= 2 * 60_000;

  const tripKey = trip && `${trip.event.title}@${trip.event.start}`;
  const tripLive = !!trip?.live && tripKey !== dismissedMeeting;

  const ongoing = useMemo<Activity[]>(() => {
    const list: Activity[] = [];
    if (recording) list.push({ kind: "recording", id: "recording", priority: ActivityPriority.recording, recording });
    if (match) list.push({ kind: "score", id: "score", priority: ActivityPriority.score, match });
    if (trip && tripLive) {
      list.push({ kind: "meeting", id: "trip", priority: ActivityPriority.meeting, title: trip.event.title, start: trip.event.start, joinUrl: null, by: trip.by });
    } else if (meetingLive && nextEvent) {
      list.push({
        kind: "meeting",
        id: "meeting",
        priority: meetingSoon ? ActivityPriority.meetingNow : ActivityPriority.meeting,
        title: nextEvent.title,
        start: nextEvent.start,
        joinUrl: nextEvent.joinUrl ?? null,
      });
    }
    if (timerState.active) list.push({ kind: "timer", id: "timer", priority: ActivityPriority.timer, state: timerState });
    const downloading =
      chromeDownloads.find((d) => d.state === "in_progress") ??
      chromeDownloads.find((d) => clock - (downloadsPausedAt.current.get(d.id) ?? 0) < PAUSED_MS);
    if (downloading) {
      list.push({
        ...downloading,
        kind: "chromeDownload",
        downloadId: downloading.id,
        id: `chrome-dl:${downloading.id}`,
        priority: ActivityPriority.chromeDownload,
      });
    }
    if (fileOps.length > 0) {
      list.push({ kind: "fileOp", id: `file-op:${fileOps[0].id}`, priority: ActivityPriority.fileOp, op: fileOps[0], others: fileOps.length - 1, done: false });
    }
    // A script that died leaves its task running: stop showing it after a while.
    const runningTask = antigravityTasks.find((t) => t.status === "running" && clock - t.updatedAt < TASK_STALE_MS);
    if (runningTask) {
      list.push({
        kind: "antigravityTask",
        id: `task:${runningTask.id}`,
        priority: ActivityPriority.antigravityTask,
        taskId: runningTask.id,
        title: runningTask.title,
        status: runningTask.status,
        progress: runningTask.progress,
        detail: runningTask.detail,
        steps: runningTask.steps,
        startedAt: runningTask.startedAt,
        endedAt: null,
      });
    }
    return list;
  }, [recording, match, trip, tripLive, timerState, meetingLive, meetingSoon, nextEvent, antigravityTasks, chromeDownloads, fileOps, clock]);
  // The panel holds on to what you paused; the island only shows what is
  // playing or was a moment ago.
  const islandMedia = activeMedia && clock - (playedAtRef.current.get(activeMedia.id) ?? 0) < PAUSED_MS ? activeMedia : null;
  const { primary, secondary, show, dismissKind } = useActivities(islandMedia, ongoing, isExpanded);

  // --- Update available ---------------------------------------------------
  // Once a day (and shortly after launch) ask GitHub for the latest version.
  // A newer one is offered once in the island; Later hides that offer. A small
  // arrow on the island and in the panel stays until you update.
  const [newVersion, setNewVersion] = useState(() => pendingUpdate(version));
  const updateOfferRef = useRef<{ version: string } | null>(null);
  const showUpdate = useCallback(
    (version: string, ms: number) =>
      show({ kind: "update", id: "update", priority: ActivityPriority.update, version }, ms),
    [show]
  );
  useEffect(() => {
    const DAY = 24 * 60 * 60_000;
    const check = () => {
      if (!settingsRef.current.autoUpdateCheck) return;
      if (Date.now() - loadUpdateCheck().at < DAY) return;
      checkForUpdate()
        .then((info) => {
          saveUpdateCheck({ at: Date.now(), latest: info.latest });
          setNewVersion(pendingUpdate(version));
          if (info.available && info.latest !== loadUpdateCheck().dismissed) {
            updateOfferRef.current = { version: info.latest };
            showUpdate(info.latest, 20_000);
          }
        })
        .catch(() => {});
    };
    const first = setTimeout(check, 20_000);
    const every = setInterval(check, 60 * 60_000);
    // Found by "Check now" in Settings.
    const onStorage = () => setNewVersion(pendingUpdate(version));
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("storage", onStorage);
      clearTimeout(first);
      clearInterval(every);
    };
  }, [showUpdate]);

  const handleUpdateLater = useCallback(() => {
    saveUpdateCheck({ dismissed: updateOfferRef.current?.version ?? "" });
    dismissKind("update");
  }, [dismissKind]);

  // While downloading, keep the offer on screen; then let it fade away.
  const handleUpdateBusy = useCallback(
    (busy: boolean) => {
      const version = updateOfferRef.current?.version;
      if (version) showUpdate(version, busy ? 10 * 60_000 : 6000);
    },
    [showUpdate]
  );


  useEffect(
    () =>
      timer.onFinish((durationMs) => {
        playChime();
        show({ kind: "timerDone", id: "timerDone", priority: ActivityPriority.timerDone, durationMs }, TIMER_DONE_MS);
      }),
    [show]
  );

  // Album-art accent tints the equalizer, progress and a soft glow.
  const artAccent = useArtColor(useAlbumArt(activeMedia));
  const isBirthdayAlert = primary?.kind === "calendarAlert" && primary.alertType === "birthday";
  const accent = isBirthdayAlert ? "#ff9f0a" : artAccent;
  const accentGlow = isBirthdayAlert ? true : (!!accent && !!activeMedia?.isPlaying);

  const notifiedAlertIdsRef = useRef<Set<string>>(new Set());
  const [surfaceInitialTab, setSurfaceInitialTab] = useState<SurfaceTab>("home");

  // Calendar meeting & morning birthday alerts loop (NOTCH-03)
  useEffect(() => {
    const checkAlerts = () => {
      const now = Date.now();
      const d = new Date(now);
      const todayStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

      // 1. Meeting Alerts (D-01)
      for (const event of calendar.events) {
        if (event.kind === "birthday" || event.allDay || event.kind === "all_day" || !event.start) {
          continue;
        }

        // 5-minute heads-up (start - 5m up to start - 4m)
        if (event.start - 5 * 60_000 <= now && now < event.start - 4 * 60_000) {
          const alertId = `meet_5m:${event.title}:${event.start}`;
          if (!notifiedAlertIdsRef.current.has(alertId)) {
            notifiedAlertIdsRef.current.add(alertId);
            show(
              {
                kind: "calendarAlert",
                id: alertId,
                priority: ActivityPriority.calendarAlert,
                alertType: "meeting_5m",
                event,
                meetingLink: extractMeetingLink(event),
              },
              8000
            );
          }
        }

        // Starting now (start up to start + 1m)
        if (event.start <= now && now < event.start + 60_000) {
          const alertId = `meet_now:${event.title}:${event.start}`;
          if (!notifiedAlertIdsRef.current.has(alertId)) {
            notifiedAlertIdsRef.current.add(alertId);
            show(
              {
                kind: "calendarAlert",
                id: alertId,
                priority: ActivityPriority.calendarAlert,
                alertType: "meeting_now",
                event,
                meetingLink: extractMeetingLink(event),
              },
              8000
            );
          }
        }
      }

      // 2. Morning Birthday Alert (D-02)
      const hour = new Date(now).getHours();
      const isMorning = hour >= 8 && hour < 12;
      if (isMorning) {
        const notifiedBirthdays = getNotifiedBirthdays(todayStr);
        for (const event of calendar.events) {
          if (event.kind !== "birthday") continue;
          const isTodayEvent = isToday(event.start, now) || (event.start <= now && event.end > now);
          if (isTodayEvent) {
            const bdayKey = `bday:${event.title}:${todayStr}`;
            if (!notifiedBirthdays.includes(event.title) && !notifiedAlertIdsRef.current.has(bdayKey)) {
              notifiedAlertIdsRef.current.add(bdayKey);
              recordNotifiedBirthday(todayStr, event.title);
              show(
                {
                  kind: "calendarAlert",
                  id: bdayKey,
                  priority: ActivityPriority.calendarAlert,
                  alertType: "birthday",
                  event,
                  meetingLink: null,
                },
                8000
              );
              break;
            }
          }
        }
      }
    };

    checkAlerts();
    const interval = setInterval(checkAlerts, 5000);
    return () => clearInterval(interval);
  }, [calendar.events, show]);
  const isNotificationActive = primary?.kind === "notification";
  // Any transient (notification, volume HUD...) holds the island awake. A
  // download or task in progress is background news, like music.
  const hasTransient =
    primary !== null &&
    primary.kind !== "media" &&
    primary.kind !== "score" &&
    primary.priority !== ActivityPriority.antigravityTask &&
    primary.priority !== ActivityPriority.fileOp &&
    primary.priority !== ActivityPriority.chromeDownload;
  const hasTransientRef = useRef(hasTransient);
  hasTransientRef.current = hasTransient;
  const primaryRef = useRef(primary);
  primaryRef.current = primary;

  const clearHoverTimers = useCallback(() => {
    if (previewTimerRef.current) {
      clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    if (leaveTimerRef.current) {
      clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  }, []);

  const clearClickTimer = useCallback(() => {
    if (clickTimerRef.current) {
      clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
  }, []);

  const clearIdleToOrbTimer = useCallback(() => {
    if (idleToOrbTimerRef.current) {
      clearTimeout(idleToOrbTimerRef.current);
      idleToOrbTimerRef.current = null;
    }
  }, []);

  const transitionTo = useCallback((nextMode: IslandVisualMode, reason: string) => {
    console.log(`[ISLAND] visual: ${visualModeRef.current} -> ${nextMode} reason=${reason}`);
    clearHoverTimers();
    clearClickTimer();
    clearIdleToOrbTimer();
    lastClickTimeRef.current = 0;
    setQuickActionsOpen(false);
    if (nextMode !== "expanded" || reason !== "hover-open") {
      openedByHoverRef.current = false;
    }
    if (nextMode !== "expanded") {
      // The next open starts on Home again.
      setSurfaceRequest(null);
      searchShowingRef.current = false;
    }
    setVisualMode(nextMode);
  }, [clearHoverTimers, clearClickTimer, clearIdleToOrbTimer]);

  const resetIdleToOrbTimer = useCallback(() => {
    clearIdleToOrbTimer();
    if (
      // Island mode (and "remember" after choosing the pill) never shrinks to the orb.
      getRestingDestination(settingsRef.current) !== "orb" ||
      hasTransientRef.current ||
      visualModeRef.current !== "compact" ||
      isDraggingRef.current ||
      hoveringRef.current
    ) {
      return;
    }

    idleToOrbTimerRef.current = setTimeout(() => {
      idleToOrbTimerRef.current = null;
      if (
        !isDraggingRef.current &&
        !hoveringRef.current &&
        visualModeRef.current === "compact" &&
        !hasTransientRef.current
      ) {
        console.log("[ISLAND] idle ~3s untouched -> morph to Orb");
        transitionTo("orb", "idle-to-orb");
      }
    }, IDLE_TO_ORB_DELAY_MS);
  }, [clearIdleToOrbTimer, transitionTo]);

  const handleDismissNotification = useCallback(() => {
    const notifId =
      primaryRef.current?.kind === "notification" && typeof primaryRef.current.notificationId === "number"
        ? primaryRef.current.notificationId
        : typeof notificationState?.notificationId === "number"
        ? notificationState.notificationId
        : notifications[0]?.id;

    if (typeof notifId === "number") {
      removeNotification(notifId);
      const remaining = notificationsRef.current.filter((n) => n.id !== notifId);
      notificationsRef.current = remaining;
      setNotifications(remaining);
    }
    dismissKind("notification");
  }, [dismissKind, notificationState, notifications]);

  const handleDismissNotificationItem = useCallback((id: number) => {
    removeNotification(id);
    const remaining = notificationsRef.current.filter((n) => n.id !== id);
    notificationsRef.current = remaining;
    setNotifications(remaining);
    if (remaining.length === 0) {
      dismissKind("notification");
      setNotificationState({ hasNotification: false, isNew: false });
    } else {
      setNotificationState(noticeOf(remaining[0], false));
    }
  }, [dismissKind]);

  /** Out of sight for an hour, and then it comes back. */
  const handleSnoozeNotification = useCallback((item: NotificationItem) => {
    snooze(item);
    dismissKind("notification");
    handleDismissNotificationItem(item.id);
  }, [dismissKind, handleDismissNotificationItem]);

  const handleClearAllNotifications = useCallback(() => {
    clearAllNotifications();
    notificationsRef.current = [];
    setNotifications([]);
    setNotificationState({
      hasNotification: false,
      isNew: false,
    });
    dismissKind("notification");
  }, [dismissKind]);

  /** Reply on the banner: the panel opens with that notification's box ready. */
  const handleReplyNotification = useCallback((id: number) => {
    dismissKind("notification");
    setSurfaceRequest({ tab: "notifications", nonce: ++requestNonceRef.current, replyTo: id });
    transitionTo("expanded", "notification-reply");
  }, [dismissKind, transitionTo]);

  const newsRef = useRef({ tasks: antigravityTasks, mail: shownMail });
  newsRef.current = { tasks: antigravityTasks, mail: shownMail };
  useEffect(() => {
    const unlisten = subscribeToIslandBack((since) => {
      const { tasks, mail } = newsRef.current;
      const popups = settingsRef.current.notificationPresence && settingsRef.current.notificationPreview;
      // The one whose popup is still up speaks for itself.
      const showing = primaryRef.current?.kind === "notification" ? primaryRef.current.notificationId : null;
      const items = catchUp(
        since,
        {
          tasks,
          notifications: popups ? notificationsRef.current.filter((n) => n.id !== showing) : [],
          mail: popups ? mail?.messages ?? [] : [],
          files: loadFileHistory(),
        },
        (taskId) => AGENT_NAME[agentOf(taskId)]
      );
      if (items.length === 0) return;
      caughtUpAtRef.current = Date.now();
      dismissKind("greeting");
      show(
        { kind: "catchUp", id: `catch-up:${since}`, priority: ActivityPriority.catchUp, items: items.slice(0, CATCH_UP_ITEMS), more: Math.max(0, items.length - CATCH_UP_ITEMS) },
        CATCH_UP_MS
      );
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [show, dismissKind]);

  const handleOpenNews = useCallback((where: CatchUpItem["where"]) => {
    dismissKind("catchUp");
    if (where === "agents") requestTab("agents");
    else setSurfaceRequest({ tab: "notifications", nonce: ++requestNonceRef.current, section: where });
    transitionTo("expanded", "catch-up");
  }, [dismissKind, requestTab, transitionTo]);

  const handleDismissMail = useCallback((id: string) => {
    const next = [id, ...loadHiddenMail()].slice(0, MAIL_HIDDEN_MAX);
    setHiddenMail(next);
    try {
      localStorage.setItem(MAIL_HIDDEN_KEY, JSON.stringify(next));
    } catch {
      // Hidden until the next restart.
    }
  }, []);

  const handleClearMail = useCallback(() => {
    if (!mail?.messages.length) return;
    const newest = Math.max(...mail.messages.map((m) => m.receivedMs));
    setMailClearedAt(newest);
    try {
      localStorage.setItem(MAIL_CLEARED_KEY, String(newest));
    } catch {
      // Cleared until the next restart.
    }
    dismissKind("gmail");
  }, [mail, dismissKind]);

  const handlePillClick = useCallback(() => {


    if (isDraggingRef.current) return;
    clearIdleToOrbTimer();
    if (primaryRef.current?.kind === "notification") {
      clearClickTimer();
      const notif = primaryRef.current;
      openNotificationApp(notif.appId, notif.appName, notif.launchArgs);
      const notifId =
        typeof notif.notificationId === "number"
          ? notif.notificationId
          : notificationState?.notificationId;
      if (typeof notifId === "number") {
        removeNotification(notifId);
        const remaining = notificationsRef.current.filter((n) => n.id !== notifId);
        notificationsRef.current = remaining;
        setNotifications(remaining);
      }
      dismissKind("notification");
      return;
    }

    if (primaryRef.current?.kind === "card" && primaryRef.current.onOpen) {
      clearClickTimer();
      const { id, onOpen } = primaryRef.current;
      dismissKind(id);
      onOpen();
      return;
    }

    if (primaryRef.current?.kind === "calendarAlert") {
      clearClickTimer();
      setSurfaceInitialTab("calendar");
      requestTab("calendar");
      dismissKind("calendarAlert");
      transitionTo("expanded", "calendar-alert-click");
      return;
    }

    if (primaryRef.current?.kind === "antigravityTask") {
      requestTab("agents");
    } else if (primaryRef.current?.kind === "chromeDownload" || primaryRef.current?.kind === "fileOp") {
      requestTab("notifications");
    } else {
      setSurfaceInitialTab("home");
    }
    // The double-click (pill -> orb) gesture only exists in the orb modes.
    // In Island mode a click opens at once instead of waiting it out.
    if (settingsRef.current.idleBehavior === "alwaysPill") {
      clearClickTimer();
      transitionTo("expanded", "user-click");
      return;
    }
    const now = Date.now();
    const timeSinceLastClick = now - lastClickTimeRef.current;

    if (timeSinceLastClick < DOUBLE_TAP_WINDOW_MS) {
      // Second tap inside window -> double tap to Orb
      clearClickTimer();
      lastClickTimeRef.current = 0;
      const currentSettings = loadSettings();
      if (currentSettings.rememberedRestingMode !== "orb") {
        saveSettings({ ...currentSettings, rememberedRestingMode: "orb" });
      }
      transitionTo("orb", "double-tap");
    } else {
      // First tap -> defer single click to Expanded
      lastClickTimeRef.current = now;
      clearClickTimer();
      clickTimerRef.current = setTimeout(() => {
        clickTimerRef.current = null;
        lastClickTimeRef.current = 0;
        if (!isDraggingRef.current) {
          transitionTo("expanded", "user-click");
        }
      }, DOUBLE_TAP_WINDOW_MS);
    }
  }, [clearClickTimer, clearIdleToOrbTimer, transitionTo, requestTab, dismissKind, notificationState]);

  const popUpNotification = useCallback((notice: OrbNotificationState) => {
    show(
      { ...notice, kind: "notification", id: `notification:${notice.notificationId ?? Date.now()}`, priority: ActivityPriority.notification },
      // A moment longer when there is something to press.
      notice.canReply || notice.code ? NOTIFICATION_REPLY_DWELL_MS : NOTIFICATION_DWELL_MS
    );
  }, [show]);

  const handleOrbClick = useCallback(() => {
    if (isDraggingRef.current) return;
    clearIdleToOrbTimer();
    const now = Date.now();
    const timeSinceLastClick = now - lastClickTimeRef.current;

    if (timeSinceLastClick < DOUBLE_TAP_WINDOW_MS) {
      // Second tap on Orb -> toggle to Compact Pill
      clearClickTimer();
      lastClickTimeRef.current = 0;
      setQuickActionsOpen(false);
      const currentSettings = loadSettings();
      if (currentSettings.rememberedRestingMode !== "compact") {
        saveSettings({ ...currentSettings, rememberedRestingMode: "compact" });
      }
      transitionTo("compact", "orb-double-tap");
    } else {
      // First tap on Orb -> record timestamp & show the notification, or toggle quick actions
      lastClickTimeRef.current = now;
      clearClickTimer();
      if (quickActionsOpen) {
        clickTimerRef.current = setTimeout(() => {
          clickTimerRef.current = null;
          lastClickTimeRef.current = 0;
          if (!isDraggingRef.current) {
            setQuickActionsOpen(false);
            if (settings.idleBehavior === "alwaysPill") {
              transitionTo("compact", "quick-actions-close");
            }
          }
        }, DOUBLE_TAP_WINDOW_MS);
      } else if (
        notificationState?.hasNotification &&
        settings.notificationPresence &&
        settings.notificationPreview
      ) {
        clickTimerRef.current = setTimeout(() => {
          clickTimerRef.current = null;
          lastClickTimeRef.current = 0;
          if (!isDraggingRef.current) {
            popUpNotification(notificationState);
          }
        }, DOUBLE_TAP_WINDOW_MS);
      } else {
        // Single tap on Orb without a notification -> open Quick Actions
        clickTimerRef.current = setTimeout(() => {
          clickTimerRef.current = null;
          lastClickTimeRef.current = 0;
          if (!isDraggingRef.current) {
            setQuickActionsOpen(true);
          }
        }, DOUBLE_TAP_WINDOW_MS);
      }
    }
  }, [
    clearClickTimer,
    quickActionsOpen,
    notificationState,
    popUpNotification,
    settings.notificationPresence,
    settings.notificationPreview,
    settings.idleBehavior,
    transitionTo,
  ]);

  const collapse = useCallback(() => {
    if (isDraggingRef.current) return;
    const dest = getRestingDestination(settings);
    transitionTo(dest, "user-collapse");
  }, [settings, transitionTo]);

  // Keyboard Escape: dismiss the topmost transient surface
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (visualModeRef.current === "expanded") {
        collapse();
      } else if (quickActionsOpen) {
        setQuickActionsOpen(false);
        if (settings.idleBehavior === "alwaysPill") {
          transitionTo("compact", "escape-quick-actions");
        }
      } else if (primaryRef.current?.kind === "notification") {
        dismissKind("notification");
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [quickActionsOpen, settings.idleBehavior, transitionTo, collapse, dismissKind]);

  // Clicking anywhere outside the island (the window losing focus) collapses it
  useEffect(() => {
    let isMounted = true;
    let unlisten: (() => void) | null = null;
    subscribeToWindowFocus((focused) => {
      if (!focused && visualModeRef.current === "expanded") {
        collapse();
      }
    }).then((fn) => {
      if (isMounted) unlisten = fn;
      else fn();
    });
    return () => {
      isMounted = false;
      unlisten?.();
    };
  }, [collapse]);

  // The setup sends you to the browser or Windows Settings, which closes the
  // panel: come back by itself once that step is done.
  useEffect(() => {
    const step = setupStep();
    if (isExpanded || step === null || step >= SETUP_STEPS) return;
    let waiting = false;
    const id = setInterval(async () => {
      const done = await isSetupStepDone(step);
      if (done && waiting) transitionTo("expanded", "setup-step-done");
      waiting = !done;
    }, SETUP_CHECK_MS);
    return () => clearInterval(id);
  }, [isExpanded, transitionTo]);

  // Tray icon, global hotkey and second launches
  useEffect(() => {
    let isMounted = true;
    let unlisten: (() => void) | null = null;
    let unlistenWhatsNew: (() => void) | null = null;
    import("@tauri-apps/api/event").then(({ listen }) =>
      listen("open-whats-new", () => {
        if (!isMounted) return;
        setSurfaceRequest({ tab: "home", nonce: ++requestNonceRef.current, forceWhatsNew: true });
        if (visualModeRef.current !== "expanded") {
          transitionTo("expanded", "open-whats-new");
        }
      }).then((fn) => {
        if (isMounted) unlistenWhatsNew = fn;
        else fn();
      })
    );
    subscribeToIslandCommand((command) => {
      const expanded = visualModeRef.current === "expanded";
      if (command === "controls") {
        requestTab("controls");
        if (!expanded) transitionTo("expanded", "command-controls");
        return;
      }
      if (command === "paste") {
        // The paste key toggles too.
        if (expanded && pasteShowingRef.current) {
          collapse();
          return;
        }
        requestTab("paste");
        if (!expanded) transitionTo("expanded", "command-paste");
        return;
      }
      if (command === "search") {
        // The search key toggles: press again to put it away.
        if (expanded && searchShowingRef.current) {
          collapse();
          return;
        }
        requestTab("search");
        if (!expanded) transitionTo("expanded", "command-search");
      } else if (command === "toggle" && expanded) {
        collapse();
      } else if (!expanded) {
        transitionTo("expanded", `command-${command}`);
      }
    }).then((fn) => {
      if (isMounted) unlisten = fn;
      else fn();
    });
    return () => {
      isMounted = false;
      unlisten?.();
      unlistenWhatsNew?.();
    };
  }, [collapse, transitionTo, requestTab]);

  // The orb is too small for an alert, so it opens into the pill for it (and
  // for the start of a download or task); the idle timer turns it back.
  const orbWaker =
    primary &&
    (primary.priority >= ActivityPriority.calendarAlert || primary.kind === "recording" || primary.kind === "chromeDownload" || primary.kind === "antigravityTask" || primary.kind === "fileOp")
      ? primary.id
      : null;
  useEffect(() => {
    if (orbWaker && visualModeRef.current === "orb") transitionTo("compact", "orb-activity");
  }, [orbWaker, transitionTo]);

  // Ambient idle timer: Compact Pill -> ~3s untouched -> Orb
  useEffect(() => {
    if (visualMode === "compact" && !hasTransient) {
      resetIdleToOrbTimer();
    } else {
      clearIdleToOrbTimer();
    }
    return () => {
      clearIdleToOrbTimer();
    };
  }, [visualMode, hasTransient, resetIdleToOrbTimer, clearIdleToOrbTimer]);

  useEffect(() => {
    return () => {
      clearHoverTimers();
      clearClickTimer();
      mediaTimeline.stop();
    };
  }, [clearHoverTimers, clearClickTimer]);

  // Listen to multi-session media state & position streaming safely
  useEffect(() => {
    let isMounted = true;
    let unlistenState: (() => void) | null = null;
    let unlistenPos: (() => void) | null = null;

    subscribeToMultiSessionState((payload: MultiSessionState) => {
      if (isMounted) setMultiState(payload);
    }).then((fn) => {
      if (isMounted) unlistenState = fn;
      else fn();
    });

    subscribeToSessionPosition((payload: SessionPositionPayload) => {
      if (!isMounted) return;
      setMultiState((prev) => {
        if (!prev) return prev;
        let changed = false;
        const updated = prev.sessions.map((sess) => {
          if (sess.id === payload.id) {
            const nextLive = payload.isLive ?? sess.isLive;
            const liveEdge = payload.liveEdge ?? sess.liveEdge;
            if (sess.position === payload.position && sess.duration === payload.duration && sess.isLive === nextLive && sess.liveEdge === liveEdge) {
              return sess;
            }
            changed = true;
            return {
              ...sess,
              position: payload.position,
              duration: payload.duration,
              isLive: nextLive,
              liveEdge,
            };
          }
          return sess;
        });
        return changed ? { ...prev, sessions: updated } : prev;
      });
    }).then((fn) => {
      if (isMounted) unlistenPos = fn;
      else fn();
    });

    getMultiSessionState().then((res) => {
      if (isMounted && res) setMultiState(res);
    });

    return () => {
      isMounted = false;
      unlistenState?.();
      unlistenPos?.();
    };
  }, []);

  // The notification behind the current call banner, if any.
  const callNotificationRef = useRef<number | null>(null);
  // The one that popped up last, or is waiting to.
  const popupIdRef = useRef<number | null>(null);

  const syncNotificationSnapshot = useCallback((items: NotificationItem[]) => {
    notificationsRef.current = items;
    setNotifications(items);
    if (items.length === 0) {
      if (notificationTimerRef.current) {
        clearTimeout(notificationTimerRef.current);
        notificationTimerRef.current = null;
      }
      dismissKind("notification");
      if (callNotificationRef.current !== null) {
        callNotificationRef.current = null;
        dismissKind("call");
      }
      setNotificationState({ hasNotification: false, isNew: false });
    } else {
      setNotificationState((prev) => noticeOf(items[0], prev?.isNew ?? false));
    }
  }, [dismissKind]);

  // Reconcile notifications when the panel opens in case Windows dismissed them externally.
  useEffect(() => {
    if (!isExpanded) return;
    let active = true;
    getActiveNotifications().then((items) => {
      if (active) syncNotificationSnapshot(items);
    });
    return () => {
      active = false;
    };
  }, [isExpanded, syncNotificationSnapshot]);

  // Listen to Windows notification presence events
  useEffect(() => {
    let isMounted = true;
    let unlisten: (() => void) | null = null;

    subscribeToNotificationPresence((payload: NotificationPresencePayload) => {
      if (!isMounted) return;
      const cfg = settingsRef.current;

      // 1. Update persistent notification collection deterministically
      let next = notificationsRef.current;
      if (payload.initialItems) {
        next = payload.initialItems;
      }
      if (payload.item) {
        const incomingItem = payload.item;
        const exists = next.some((n) => n.id === incomingItem.id);
        next = exists
          ? next.map((n) => (n.id === incomingItem.id ? incomingItem : n))
          : [incomingItem, ...next];
      }
      if (payload.removedId !== undefined) {
        const remId = payload.removedId;
        // Answered, declined or missed: the ringing banner goes too.
        if (remId === callNotificationRef.current) {
          callNotificationRef.current = null;
          dismissKind("call");
        }
        // Read elsewhere before its popup had a turn.
        if (remId === popupIdRef.current && primaryRef.current?.kind !== "notification") dismissKind("notification");
        next = next.filter((n) => n.id !== remId);
      }
      if (!payload.hasNotification) {
        next = [];
      }
      notificationsRef.current = next;
      setNotifications(next);

      // 2. Presence indicator, and a transient activity for new arrivals
      if (payload.hasNotification && next.length > 0) {
        setNotificationState(noticeOf(payload.item ?? next[0], payload.isNew));

        const item = payload.item;
        const appText = `${item?.appId ?? ""} ${payload.appName ?? ""}`.toLowerCase();
        if (payload.isNew && /nearby|nearshare/.test(appText)) {
          lastNearbyRef.current = Date.now();
        }
        // Phone Link rings as a toast; show it as a call activity instead.
        const isCall =
          payload.isNew &&
          /yourphone|phone link|phonelink/.test(appText) &&
          /incoming|calling|call from|is calling/i.test(`${payload.title ?? ""} ${payload.body ?? ""}`);
        if (isCall) {
          callNotificationRef.current = item?.id ?? null;
          const caller =
            payload.title && !/incoming call/i.test(payload.title) ? payload.title : payload.body || "Unknown caller";
          show(
            {
              kind: "call",
              id: "call",
              priority: ActivityPriority.call,
              caller: caller.replace(/^(incoming call|call) from\s*/i, ""),
              appId: item?.appId,
              appName: payload.appName,
            },
            CALL_MAX_MS
          );
        } else if (payload.isNew && cfg.notificationPresence) {
          if (cfg.notificationPreview) {
            popupIdRef.current = payload.item?.id ?? null;
            popUpNotification(payload.item ? noticeOf(payload.item, true) : { hasNotification: true, isNew: true });
          }

          if (notificationTimerRef.current) {
            clearTimeout(notificationTimerRef.current);
          }
          // Allow the one-shot arrival entrance animation (220ms) to complete and settle
          notificationTimerRef.current = setTimeout(() => {
            if (isMounted) {
              setNotificationState((prev) => (prev ? { ...prev, isNew: false } : prev));
            }
            notificationTimerRef.current = null;
          }, 500);
        }
      } else {
        // All active notifications cleared
        if (notificationTimerRef.current) {
          clearTimeout(notificationTimerRef.current);
          notificationTimerRef.current = null;
        }
        dismissKind("notification");
        if (callNotificationRef.current !== null) {
          callNotificationRef.current = null;
          dismissKind("call");
        }
        setNotificationState({
          hasNotification: false,
          isNew: false,
        });
      }
    }).then((fn) => {
      if (isMounted) unlisten = fn;
      else fn();
    });

    // The native seed event fires during startup, usually before this
    // listener exists, so fetch the current list explicitly.
    getActiveNotifications().then((items) => {
      if (!isMounted) return;
      syncNotificationSnapshot(items);
    });

    return () => {
      isMounted = false;
      if (notificationTimerRef.current) {
        clearTimeout(notificationTimerRef.current);
      }
      unlisten?.();
    };
  }, [show, popUpNotification, dismissKind, syncNotificationSnapshot]);

  // Listen to user settings changes (e.g. pill length, orb size, notifications, idle behavior)
  useEffect(() => {
    return subscribeToSettings((newSettings) => {
      setSettings(newSettings);
      setPillWidth(newSettings.pillLength);
      setOrbSize(newSettings.orbSize);

      // If currently resting at idle (not expanded, not preview, not dragging), adapt to new idle destination
      setVisualMode((currentMode) => {
        if (currentMode === "orb" || currentMode === "compact") {
          const targetDest = getRestingDestination(newSettings);
          if (targetDest !== currentMode) {
            return targetDest;
          }
        }
        return currentMode;
      });
    });
  }, []);

  const handleQuickPrev = useCallback(() => {
    mediaPrev(activeMedia?.id);
    setQuickActionsOpen(false);
    if (settings.idleBehavior === "alwaysPill") {
      transitionTo("compact", "quick-action-prev");
    }
  }, [activeMedia?.id, settings.idleBehavior, transitionTo]);

  const handleQuickPlayPause = useCallback(() => {
    mediaPlayPause(activeMedia?.id);
    setQuickActionsOpen(false);
    if (settings.idleBehavior === "alwaysPill") {
      transitionTo("compact", "quick-action-playpause");
    }
  }, [activeMedia?.id, settings.idleBehavior, transitionTo]);

  const handleQuickNext = useCallback(() => {
    mediaNext(activeMedia?.id);
    setQuickActionsOpen(false);
    if (settings.idleBehavior === "alwaysPill") {
      transitionTo("compact", "quick-action-next");
    }
  }, [activeMedia?.id, settings.idleBehavior, transitionTo]);

  // Immediate synchronous session switch handler
  const handleSelectSession = useCallback((sessionId: string) => {
    console.log(`[SESSION SELECT] requested=${sessionId}`);
    const target = allSessions.find((s) => s.id === sessionId);
    if (target) {
      setSelectedSessionId(sessionId);
      console.log(`[SESSION SELECT] resolved=${sessionId}`);
      console.log(`[MEDIA SNAPSHOT] session=${target.id} title=${target.title || "none"} artist=${target.artist || "none"} position=${target.position ?? 0} duration=${target.duration ?? 0}`);
      console.log(`[MEDIA DISPLAY] session=${target.id}`);
      mediaTimeline.sync(
        target.id,
        target.title,
        target.position ?? 0,
        target.duration ?? 0,
        target.isPlaying,
        !!target.isLive,
        target.liveEdge
      );
    }
    selectMediaSession(sessionId);
  }, [allSessions]);

  // Playback starting somewhere takes over from a source that isn't playing;
  // one that is keeps the island until you switch yourself.
  const wasPlayingRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!multiState) return;
    const playing = allSessions.filter((s) => s.isPlaying && s.hasMedia).map((s) => s.id);
    const before = wasPlayingRef.current;
    wasPlayingRef.current = new Set(playing);
    if (activeMedia?.isPlaying) return;
    const started = playing.find((id) => !before?.has(id));
    if (started) handleSelectSession(started);
  }, [multiState, allSessions, activeMedia?.isPlaying, handleSelectSession]);

  // Sync authoritative state parameter updates to the central timeline manager
  useEffect(() => {
    if (activeMedia) {
      mediaTimeline.sync(
        activeMedia.id,
        activeMedia.title,
        activeMedia.position ?? 0,
        activeMedia.duration ?? 0,
        activeMedia.isPlaying,
        !!activeMedia.isLive,
        activeMedia.liveEdge
      );
    } else {
      mediaTimeline.sync(undefined, undefined, 0, 0, false, false);
    }
  }, [activeMedia?.id, activeMedia?.title, activeMedia?.position, activeMedia?.duration, activeMedia?.isPlaying, activeMedia?.isLive, activeMedia?.liveEdge]);

  // Auto-hide: end the peek once the cursor has left both the island and the
  // reveal strip. Safe to call at any time.
  const tuckAwaySoon = useCallback(() => {
    if (peekHideTimerRef.current) clearTimeout(peekHideTimerRef.current);
    peekHideTimerRef.current = setTimeout(() => {
      peekHideTimerRef.current = null;
      if (hoveringRef.current || atEdgeRef.current || isDraggingRef.current || visualModeRef.current === "expanded") return;
      setAutoHidePeek(false);
    }, HOVER_CLOSE_MS);
  }, []);
  // The panel closing (Esc, a click outside) needn't move the cursor.
  useEffect(() => {
    if (visualMode !== "expanded") tuckAwaySoon();
  }, [visualMode, tuckAwaySoon]);

  // Hover comes from the native hit-test monitor: the window is click-through
  // outside the island, so DOM pointerenter/leave are not reliable.
  const handleHoverChange = (inside: boolean) => {
    hoveringRef.current = inside;
    if (!inside) setPressed(false);
    const mode = visualModeRef.current;
    clearHoverTimers();

    if (inside) {
      clearIdleToOrbTimer();
      if (settingsRef.current.autoHidePill) setAutoHidePeek(true);
      if (isDraggingRef.current || mode === "expanded") return;
      if (mode === "orb") {
        transitionTo("compact", "orb-hover");
      }
      if (settingsRef.current.openOnHover) {
        // Rest on the notch briefly and the whole panel opens. A passing
        // cursor, a drag, or a live banner/HUD never triggers it.
        const delay = HOVER_OPEN_MS[settingsRef.current.hoverDelay];
        const tryOpen = () => {
          // A recording keeps the pill out, but the panel may open over it.
          const busy = hasTransientRef.current && primaryRef.current?.kind !== "recording";
          if (!hoveringRef.current || isDraggingRef.current || busy || fileDragRef.current) return;
          // Resting on a control (play/pause, dismiss) means "use it", not
          // "open": wait until the pointer is back on the island itself.
          if (shellRef.current?.querySelector("button:hover, [data-no-drag]:hover")) {
            previewTimerRef.current = setTimeout(tryOpen, delay);
            return;
          }
          openedByHoverRef.current = true;
          transitionTo("expanded", "hover-open");
        };
        previewTimerRef.current = setTimeout(tryOpen, delay);
      } else if (mode === "compact") {
        previewTimerRef.current = setTimeout(() => {
          if (!isDraggingRef.current) {
            transitionTo("compactPreview", "hover-dwell");
          }
        }, 200);
      }
    } else if (mode === "expanded") {
      if (openedByHoverRef.current) {
        leaveTimerRef.current = setTimeout(() => {
          // Stay open while the user is typing (e.g. a Wi-Fi password).
          const typing = document.activeElement instanceof HTMLInputElement && document.activeElement.type !== "range";
          if (!hoveringRef.current && !isDraggingRef.current && !typing) collapse();
        }, HOVER_CLOSE_MS);
      }
    } else if (mode === "compactPreview") {
      leaveTimerRef.current = setTimeout(() => {
        if (!isDraggingRef.current) {
          transitionTo("compact", "hover-leave");
        }
      }, 160);
    } else if (mode === "compact" && !hasTransientRef.current) {
      resetIdleToOrbTimer();
    }

    if (!inside) tuckAwaySoon();
  };
  const hoverHandlerRef = useRef(handleHoverChange);
  hoverHandlerRef.current = handleHoverChange;

  useEffect(() => {
    let isMounted = true;
    let unlisten: (() => void) | null = null;
    let unlistenPeek: (() => void) | null = null;
    subscribeToIslandHover((inside) => hoverHandlerRef.current(inside)).then((fn) => {
      if (isMounted) unlisten = fn;
      else fn();
    });
    subscribeToIslandPeek((atEdge) => {
      if (!isMounted) return;
      atEdgeRef.current = atEdge;
      if (atEdge) setAutoHidePeek(true);
      else tuckAwaySoon();
    }).then((fn) => {
      if (isMounted) unlistenPeek = fn;
      else fn();
    });
    return () => {
      isMounted = false;
      if (peekHideTimerRef.current) clearTimeout(peekHideTimerRef.current);
      unlisten?.();
      unlistenPeek?.();
    };
  }, [tuckAwaySoon]);

  // --- File drops onto the notch (Shelf) --------------------------------
  // Number of files being dragged over the window, or null.
  const [fileDrag, setFileDrag] = useState<number | null>(null);
  useEffect(() => {
    let isMounted = true;
    let unlisten: (() => void) | null = null;
    subscribeToFileDrag((event) => {
      if (event.type === "enter") {
        setFileDrag(event.paths?.length || 1);
      } else if (event.type === "leave") {
        setFileDrag(null);
      } else if (event.type === "drop") {
        setFileDrag(null);
        if (event.paths.length > 0) {
          shelf.add(event.paths);
          show({ kind: "shelf", id: "shelf", priority: ActivityPriority.shelf, count: event.paths.length }, STATUS_HUD_MS);
        }
      }
    }).then((fn) => {
      if (isMounted) unlisten = fn;
      else fn();
    });
    return () => {
      isMounted = false;
      unlisten?.();
    };
  }, [show]);
  const showDrop = fileDrag !== null && !isExpanded;
  fileDragRef.current = fileDrag !== null;

  // --- Docked notch vs floating pill ------------------------------------
  // Docked to the top edge the island is the notch; dragged away it becomes
  // a floating pill until it's dropped back near the edge.
  const [attached, setAttached] = useState(true);
  useEffect(() => {
    let isMounted = true;
    let unlisten: (() => void) | null = null;
    getIslandAttached().then((value) => isMounted && setAttached(value));
    subscribeToIslandAttached((value) => isMounted && setAttached(value)).then((fn) => {
      if (isMounted) unlisten = fn;
      else fn();
    });
    return () => {
      isMounted = false;
      unlisten?.();
    };
  }, []);

  // Re-read with the 15 s clock, so it starts and ends at midnight.
  // "Show it now" in Settings.
  const [dressedUp, setDressedUp] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const dressUp = () => {
      clearTimeout(timer);
      setDressedUp(true);
      timer = setTimeout(() => setDressedUp(false), DRESSED_UP_MS);
    };
    window.addEventListener(DRESS_UP, dressUp);
    return () => {
      clearTimeout(timer);
      window.removeEventListener(DRESS_UP, dressUp);
    };
  }, []);
  const season = dressedUp ? "newYear" : seasonOn(new Date(clock), settings);

  const asks = useNews(show, dismissKind, {
    settings,
    clock,
    events: calendar.events,
    playing: !!activeMedia?.isPlaying,
    trip,
    onMatch: setMatch,
    onRecording: setRecording,
    openTab: (tab) => {
      requestTab(tab);
      transitionTo("expanded", `news-${tab}`);
    },
  });

  const recordingFailed = useCallback(
    (title: string) => (e: unknown) => show({ kind: "card", id: "video", priority: ActivityPriority.card, icon: "video", title, sub: String(e) }, DOWNLOAD_MS),
    [show]
  );
  const handleStopRecording = useCallback(() => stopRecording().catch(recordingFailed("Couldn't press Stop")), [recordingFailed]);
  const handleRecord = useCallback(() => {
    if (recording) {
      handleStopRecording();
      return;
    }
    collapse();
    // The panel has to be gone before the area is picked.
    setTimeout(() => startRecording().catch(recordingFailed("The recording didn't start")), PANEL_GONE_MS);
  }, [recording, collapse, handleStopRecording, recordingFailed]);

  // --- Geometry & hit regions -------------------------------------------
  const isOrb = visualMode === "orb" && !showDrop;
  const isPreview = visualMode === "compactPreview";

  const tallSurface = surfaceTab === "agents" && (asks.length > 0 || antigravityTasks.some((t) => t.steps.length > 3 || (t.log?.length ?? 0) > 3));
  let islandWidth: number;
  let islandHeight: number;
  let bottomRadius: number;
  if (isExpanded) {
    [islandWidth, islandHeight, bottomRadius] = [SURFACE_WIDTH, tallSurface ? SURFACE_TALL_HEIGHT : surfaceTab === "controls" ? (controlsOpen ? CONTROLS_OPEN_HEIGHT : CONTROLS_HEIGHT) : SURFACE_HEIGHT, 30];
  } else if (showDrop) {
    [islandWidth, islandHeight, bottomRadius] = [DROP_WIDTH, DROP_HEIGHT, 26];
  } else if (isOrb) {
    islandWidth = quickActionsOpen ? QUICK_ACTIONS_WIDTH : orbSize;
    islandHeight = quickActionsOpen ? QUICK_ACTIONS_HEIGHT : orbSize;
    bottomRadius = quickActionsOpen ? 24 : Math.round(orbSize / 2);
  } else if (primary && isPopup(primary)) {
    [islandWidth, islandHeight, bottomRadius] = [popupWidth(primary), POPUP_HEIGHT, POPUP_HEIGHT / 2];
  } else if (primary) {
    // The LIVE and source-count badges mustn't squeeze the title out.
    const badges = primary.kind === "media" ? (activeMedia?.isLive ? 52 : 0) + (allSessions.filter((x) => x.hasMedia).length > 1 ? 32 : 0) : 0;
    islandWidth = pillWidth + badges + (isPreview ? PREVIEW_EXTRA_WIDTH : 0);
    islandHeight = isPreview ? PREVIEW_HEIGHT : ACTIVITY_HEIGHT;
    bottomRadius = isPreview ? 20 : 15;
  } else if (attached && settings.islandShape === "notch") {
    // Nothing live: a quiet notch; hovering reveals the time.
    islandWidth = isPreview ? pillWidth : NOTCH_IDLE_WIDTH;
    islandHeight = isPreview ? ACTIVITY_HEIGHT : NOTCH_IDLE_HEIGHT;
    bottomRadius = isPreview ? 15 : 11;
  } else {
    const extra = (season ? TREE_WIDTH : 0) + (settings.showSeconds && settings.idleClock !== "off" ? SECONDS_WIDTH : 0);
    islandWidth = isPreview ? pillWidth : FLOATING_IDLE_WIDTH + extra;
    islandHeight = isPreview ? ACTIVITY_HEIGHT : FLOATING_IDLE_HEIGHT;
    bottomRadius = 18;
  }
  // Notch: square top, flush with the edge. Pill (docked below the edge or
  // floating): a full capsule, or a rounded card when expanded.
  const docked = attached && !isOrb && settings.islandShape === "notch";
  if (!docked && !isExpanded && !isOrb) {
    bottomRadius = Math.round(islandHeight / 2);
  }
  const topRadius = docked ? 0 : bottomRadius;
  const islandTop = docked ? 0 : attached && !isOrb ? PILL_DOCK_TOP : FLOAT_TOP;

  // Auto-hide tucks the pill away unless something asks for attention. Music,
  // timers and running tasks go on for a long time and don't count.
  const wantsHidden =
    settings.autoHidePill &&
    !isExpanded &&
    !autoHidePeek &&
    !showDrop &&
    (primary?.priority ?? 0) < ActivityPriority.calendarAlert &&
    !isDraggingRef.current;
  const [lingering, setLingering] = useState(false);
  useEffect(() => {
    if (!wantsHidden) {
      // It stays that long after whatever kept it out.
      setLingering(settings.autoHideSeconds > 0);
      return;
    }
    const id = setTimeout(() => setLingering(false), settings.autoHideSeconds * 1000);
    return () => clearTimeout(id);
  }, [wantsHidden, settings.autoHideSeconds]);
  const isAutoHidden = wantsHidden && !lingering;
  const isAutoHiddenRef = useRef(isAutoHidden);
  isAutoHiddenRef.current = isAutoHidden;
  const visualY = isAutoHidden ? -(islandHeight + 24) : islandTop;

  // The popup that says a run began, or a wicket fell, doesn't need the same thing beside it.
  const saidTwice =
    (primary?.kind === "antigravityTask" && primary.starting && secondary?.kind === "antigravityTask") ||
    (primary?.kind === "card" && primary.icon === "score" && secondary?.kind === "score");
  const bubbleActivity =
    !isAutoHidden && secondary && !saidTwice && (visualMode === "compact" || visualMode === "compactPreview") ? secondary : null;
  const hasBubble = bubbleActivity !== null;

  // --- Surface: solid black or liquid glass ------------------------------
  // Auto = black while docked at the top (notch or pill), glass once it floats.
  const glass = glassSupported && (settings.visualStyle === "glass" || (settings.visualStyle === "auto" && !(attached && !isOrb)));
  const glassRef = useRef(glass);
  glassRef.current = glass;
  // Floating pills and the orb are true capsules; everything else uses
  // continuous corners.
  const isCapsule = !docked && !isExpanded;
  const ear = docked ? EAR_SIZE : 0;

  // --- Outline ----------------------------------------------------------
  // The island's shape is one vector path (fill, rim and content clip). It
  // is redrawn imperatively on every animation frame of a morph, together
  // with the native blur backdrop, so nothing re-renders.
  const outlineRef = useRef<SVGGElement>(null);
  const clipRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef({ width: islandWidth, height: islandHeight, y: islandTop, top: topRadius, bottom: bottomRadius, ear, scale: 1 });
  const smoothingRef = useRef(CORNER_SMOOTHING);
  smoothingRef.current = isCapsule ? 0 : CORNER_SMOOTHING;

  const drawFrame = useCallback(() => {
    const f = frameRef.current;
    const d = islandPath({
      width: f.width,
      height: f.height,
      topRadius: f.top,
      bottomRadius: f.bottom,
      ear: f.ear,
      smoothing: smoothingRef.current,
    });
    outlineRef.current?.querySelectorAll("path").forEach((path) => path.setAttribute("d", d));
    if (clipRef.current) clipRef.current.style.clipPath = `path("${d}")`;
    const slider = peekingRef.current ? shellRef.current?.querySelector(".cc-brightness")?.getBoundingClientRect() : null;
    if (glassRef.current && !isAutoHiddenRef.current && slider) {
      // Only the brightness slider is left, so the glass shrinks to it.
      const radius = TILE_RADIUS * ROOT_SCALE;
      setBackdrop({ x: slider.x, y: slider.y, width: slider.width, height: slider.height, topRadius: radius, bottomRadius: radius });
    } else if (glassRef.current && !isAutoHiddenRef.current) {
      const width = f.width * f.scale * ROOT_SCALE;
      const height = f.height * f.scale * ROOT_SCALE;
      const y = f.y * ROOT_SCALE;
      setBackdrop({
        x: (WINDOW_WIDTH - width) / 2,
        y,
        width,
        height,
        topRadius: f.top * f.scale * ROOT_SCALE,
        bottomRadius: f.bottom * f.scale * ROOT_SCALE,
      });
    } else if (isAutoHiddenRef.current) {
      setBackdrop(null);
    }
  }, []);

  const syncFrame = (latest: Record<string, unknown>) => {
    const f = frameRef.current;
    const read = (key: string, current: number) => {
      const v = latest[key];
      return typeof v === "number" ? v : typeof v === "string" && v !== "" && !isNaN(parseFloat(v)) ? parseFloat(v) : current;
    };
    f.width = read("width", f.width);
    f.height = read("height", f.height);
    f.y = read("y", f.y);
    f.top = read("--island-top-r", f.top);
    f.bottom = read("--island-bottom-r", f.bottom);
    f.ear = read("--island-ear", f.ear);
    f.scale = read("scale", f.scale);
    drawFrame();
  };

  // Growing or shrinking while open it must not bounce: what is in it would shake.
  const wasExpandedRef = useRef(isExpanded);
  useEffect(() => {
    wasExpandedRef.current = isExpanded;
  }, [isExpanded]);

  // First paint, and whenever the corner style flips without a morph.
  useLayoutEffect(drawFrame, [drawFrame, isCapsule]);

  // Glass switching on or off outside a morph (e.g. from Settings).
  useEffect(() => {
    if (glass && !isAutoHidden) drawFrame();
    else setBackdrop(null);
  }, [glass, isAutoHidden, peeking, drawFrame]);

  // The native, click-through reveal strip along the top edge.
  useEffect(() => {
    setAutoHideTrigger(settings.autoHidePill);
  }, [settings.autoHidePill]);

  // Out of sight the pill isn't rendered at all, so its bars, marquees and
  // progress stop costing anything (once it has slid out).
  const [stowed, setStowed] = useState(false);
  useEffect(() => {
    if (!isAutoHidden) {
      setStowed(false);
      return;
    }
    const id = setTimeout(() => setStowed(true), MORPH_SETTLE_MS);
    return () => clearTimeout(id);
  }, [isAutoHidden]);

  const prevGeometryRef = useRef({ width: islandWidth, height: islandHeight });
  useEffect(() => {
    if (isAutoHidden) {
      setHitRegions([]);
      return;
    }
    const regionsFor = (width: number, height: number): HitRect[] => {
      const scaledWidth = width * ROOT_SCALE;
      const scaledHeight = height * ROOT_SCALE;
      const scaledLeft = (WINDOW_WIDTH - scaledWidth) / 2;
      const scaledTop = islandTop * ROOT_SCALE;

      const regions: HitRect[] = [{
        x: Math.round(scaledLeft - HIT_BUFFER),
        y: Math.max(0, Math.round(scaledTop - HIT_BUFFER)),
        width: Math.round(scaledWidth + HIT_BUFFER * 2),
        height: Math.round(scaledHeight + HIT_BUFFER * 2),
      }];

      if (hasBubble) {
        const scaledBubbleSize = BUBBLE_SIZE * ROOT_SCALE;
        const scaledBubbleGap = BUBBLE_GAP * ROOT_SCALE;
        regions.push({
          x: Math.round(scaledLeft + scaledWidth + scaledBubbleGap - HIT_BUFFER),
          y: Math.max(0, Math.round(scaledTop - HIT_BUFFER)),
          width: Math.round(scaledBubbleSize + HIT_BUFFER * 2),
          height: Math.round(scaledBubbleSize + HIT_BUFFER * 2),
        });
      }
      return regions;
    };

    // While morphing, cover both the old and new shape so the island never
    // turns click-through under the cursor mid-animation.
    const prev = prevGeometryRef.current;
    setHitRegions([
      ...regionsFor(Math.max(prev.width, islandWidth), Math.max(prev.height, islandHeight)),
      ...regionsFor(islandWidth, islandHeight),
    ]);
    prevGeometryRef.current = { width: islandWidth, height: islandHeight };

    const settle = setTimeout(() => {
      const shellEl = shellRef.current;
      if (shellEl) {
        const rect = shellEl.getBoundingClientRect();
        const liveRegions: HitRect[] = [{
          x: Math.round(rect.left - HIT_BUFFER),
          y: Math.max(0, Math.round(rect.top - HIT_BUFFER)),
          width: Math.round(rect.width + HIT_BUFFER * 2),
          height: Math.round(rect.height + HIT_BUFFER * 2),
        }];

        const bubbleEl = (shellEl.querySelector(".split-bubble") || document.querySelector(".split-bubble")) as HTMLElement | null;
        if (bubbleEl) {
          const bRect = bubbleEl.getBoundingClientRect();
          liveRegions.push({
            x: Math.round(bRect.left - HIT_BUFFER),
            y: Math.max(0, Math.round(bRect.top - HIT_BUFFER)),
            width: Math.round(bRect.width + HIT_BUFFER * 2),
            height: Math.round(bRect.height + HIT_BUFFER * 2),
          });
        }
        setHitRegions(liveRegions);
      } else {
        setHitRegions(regionsFor(islandWidth, islandHeight));
      }
    }, MORPH_SETTLE_MS);
    return () => clearTimeout(settle);
  }, [islandWidth, islandHeight, islandTop, hasBubble, isAutoHidden]);

  const touchRef = useRef<{ touch: boolean; at: number }>({ touch: false, at: 0 });

  const handlePointerDown = (e: React.PointerEvent) => {
    // Roomier controls while the island is being used by touch.
    document.documentElement.dataset.input = e.pointerType === "touch" ? "touch" : "mouse";
    if (e.button === 1) {
      // Middle-click: play / pause, like a headset button.
      if (settingsRef.current.middleClickPlayPause && activeMedia?.hasMedia && visualModeRef.current !== "expanded") {
        e.preventDefault();
        mediaPlayPause(activeMedia.id);
      }
      return;
    }
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    const handle = !!target.closest("[data-drag-handle]");
    if (!handle && target.closest("button, a, input, [data-no-drag]")) {
      // Pressing a control is never the start of a hover-open.
      clearHoverTimers();
      return;
    }
    // The open panel moves only by its handle, and flicks closed only from
    // its top bar, so clicking, selecting and scrolling inside never drag it.
    if (visualModeRef.current === "expanded" && !handle && !target.closest(".float-surface-top-bar")) {
      clearHoverTimers();
      return;
    }

    clearHoverTimers();
    clearIdleToOrbTimer();
    isDraggingRef.current = false;
    dragStartRef.current = { x: e.screenX, y: e.screenY, handle };
    touchRef.current = { touch: e.pointerType === "touch", at: Date.now() };
    setPressed(true);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const start = dragStartRef.current;
    if (!start) return;
    const dx = e.screenX - start.x;
    const dy = e.screenY - start.y;

    // Touch: flick down to open, flick up to close. Moving the island
    // needs a short hold first, so a flick is never mistaken for a drag;
    // the panel's handle is for moving, so it moves at once.
    if (touchRef.current.touch && !start.handle) {
      const vertical = Math.abs(dy) > Math.abs(dx) * 1.4;
      const held = Date.now() - touchRef.current.at >= TOUCH_HOLD_TO_MOVE_MS;
      if (!held) {
        const expanded = visualModeRef.current === "expanded";
        if (vertical && !expanded && dy > TOUCH_SWIPE_PX && primaryRef.current?.kind !== "notification") {
          dragStartRef.current = null;
          setPressed(false);
          transitionTo("expanded", "touch-swipe-down");
        } else if (vertical && expanded && dy < -TOUCH_SWIPE_PX) {
          dragStartRef.current = null;
          collapse();
        }
        if (primaryRef.current?.kind !== "notification") return;
      }
    }

    // Swipe up on a notification banner dismisses it instead of dragging.
    if (primaryRef.current?.kind === "notification" && dy < -SWIPE_DISMISS_PX && Math.abs(dy) > Math.abs(dx)) {
      dragStartRef.current = null;
      setPressed(false);
      clearClickTimer();
      lastClickTimeRef.current = 0;
      handleDismissNotification();
      return;
    }
    const dist = Math.sqrt(dx * dx + dy * dy);
    const movable = visualModeRef.current !== "expanded" || start.handle;

    if (dist > 5 && movable) {
      clearHoverTimers();
      clearClickTimer();
      clearIdleToOrbTimer();
      lastClickTimeRef.current = 0;
      isDraggingRef.current = true;
      // The native drag loop swallows pointerup, so release the squish now.
      setPressed(false);
      // Pulling the notch off the edge turns it into a floating pill right
      // away; the native side reports where it lands when the drag ends.
      setAttached(false);
      islandDragStarted();

      if (visualModeRef.current === "compactPreview") {
        setVisualMode("compact");
      }
      startWindowDrag();
    }
  };

  const handlePointerUp = () => {
    dragStartRef.current = null;
    setPressed(false);
    setTimeout(() => {
      isDraggingRef.current = false;
    }, 100);
  };

  // --- Wheel gestures ------------------------------------------------------
  // Vertical: system volume. Horizontal (or Shift+wheel): previous/next track.
  const wheelRef = useRef({
    volumeDelta: 0,
    flushTimer: null as ReturnType<typeof setTimeout> | null,
    skip: 0,
    lastSkip: 0,
  });

  const showVolume = useCallback((state: { level: number; muted: boolean }) => {
    show(
      { kind: "volume", id: "volume", priority: ActivityPriority.volume, level: state.level, muted: state.muted },
      VOLUME_HUD_MS
    );
  }, [show]);

  const handleWheel = (e: React.WheelEvent) => {
    if (visualModeRef.current === "expanded") return;
    const cfg = settingsRef.current;
    // Scrolling means "adjust", not "open": cancel a pending hover-open.
    clearHoverTimers();
    const wheel = wheelRef.current;
    const horizontal = e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY);

    if (horizontal) {
      if (!cfg.scrollSkip || !activeMedia?.hasMedia) return;
      wheel.skip += e.shiftKey ? e.deltaY : e.deltaX;
      const now = Date.now();
      if (Math.abs(wheel.skip) >= WHEEL_NOTCH && now - wheel.lastSkip > SKIP_COOLDOWN_MS) {
        (wheel.skip > 0 ? mediaNext : mediaPrev)(activeMedia.id);
        wheel.skip = 0;
        wheel.lastSkip = now;
      }
      return;
    }

    if (!cfg.scrollVolume) return;
    // One mouse-wheel notch (deltaY 100) = 2%. Touchpads send many small
    // deltas, so batch them into one native call per flush.
    wheel.volumeDelta += (-e.deltaY / WHEEL_NOTCH) * VOLUME_STEP;
    if (!wheel.flushTimer) {
      wheel.flushTimer = setTimeout(() => {
        const delta = Math.max(-0.2, Math.min(0.2, wheel.volumeDelta));
        wheel.volumeDelta = 0;
        wheel.flushTimer = null;
        changeVolume(delta).then((state) => state && showVolume(state));
      }, 40);
    }
  };

  // --- Microphone mute ----------------------------------------------------
  const [micMuted, setMicMuted] = useState(false);
  useEffect(() => {
    getMicMuted().then((m) => setMicMuted(!!m));
    const unlisten = subscribeToMicMuted((muted) => {
      setMicMuted(muted);
      show({ kind: "mic", id: "mic", priority: ActivityPriority.mic, muted }, VOLUME_HUD_MS);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [show]);

  // --- System status activities ------------------------------------------
  // When Nearby Share last posted a notification (its files land in Downloads).
  const lastNearbyRef = useRef(0);
  const [privacy, setPrivacy] = useState<PrivacyState>({ microphone: null, camera: null });
  const privacyRef = useRef(privacy);

  useHello(show, {
    clock,
    events: calendar.events,
    artist: activeMedia?.isPlaying ? activeMedia.artist || null : null,
    panelOpen: isExpanded,
    caughtUpAt: caughtUpAtRef.current,
    onCall: !!(privacy.camera || privacy.microphone),
  });

  useEffect(() => {
    let isMounted = true;
    const unlisteners: Promise<() => void>[] = [];

    // Hardware volume keys and other apps changing the volume.
    unlisteners.push(subscribeToVolumeChanged((state) => showVolume(state)));

    unlisteners.push(subscribeToTextGrabbed(({ text, lines }) => {
      show(
        { kind: "textCopied", id: "textCopied", priority: ActivityPriority.textCopied, lines, preview: text.split("\n")[0] ?? "" },
        STATUS_HUD_MS
      );
    }));

    // The extension and the Downloads folder both announce a finished file, and
    // only one of them may know which browser it came from.
    const downloadApps = new Map<string, string>();
    const logDownload = (done: PastDownload) => {
      if (settingsRef.current.downloadAlerts) setFileHistory(addDownloadToHistory(done));
    };
    unlisteners.push(subscribeToDownloads(({ name, path, app }) => {
      const nearby = Date.now() - lastNearbyRef.current < NEARBY_WINDOW_MS;
      logDownload({ name, path, nearby, app: app ?? downloadApps.get(path) ?? null, failed: false });
      show(
        { kind: "download", id: `download:${path}`, priority: ActivityPriority.download, name, path, nearby, app: app ?? downloadApps.get(path) ?? null },
        DOWNLOAD_MS
      );
    }));

    // Said by the extension, or else by a partial file in Downloads; whichever
    // comes second replaces the first, unless it doesn't know the name.
    let namedAt = 0;
    const showStarted = ({ name, app }: { name: string; app?: string | null }) => {
      if (!name && Date.now() - namedAt < DOWNLOAD_STARTED_MS) return;
      if (name) namedAt = Date.now();
      show({ kind: "downloadStarted", id: "download-started", priority: ActivityPriority.downloadStarted, name, app: app ?? null }, DOWNLOAD_STARTED_MS);
    };
    unlisteners.push(subscribeToDownloadStarted(showStarted));

    unlisteners.push(subscribeToFileOps((ops) => {
      const over = fileOpsRef.current.filter((was) => !ops.some((op) => op.id === was.id));
      const finished = over.find(isDone);
      fileOpsRef.current = ops;
      setFileOps(ops);
      // With file alerts just turned off the jobs go on, only unseen.
      if (over.length > 0 && settingsRef.current.downloadAlerts) setFileHistory(addToFileHistory(over));
      if (finished) {
        show({ kind: "fileOp", id: `file-op-done:${finished.id}`, priority: ActivityPriority.fileOpDone, op: finished, others: 0, done: true }, STATUS_HUD_MS);
      }
    }));

    // Live Chrome downloads via companion extension bridge.
    let downloadsTimer: ReturnType<typeof setTimeout> | undefined;
    // What the first report has was running before FLOAT was: nothing new.
    let reported = false;
    const handleChromeDl = (items: ChromeDownloadItem[]) => {
      clearTimeout(downloadsTimer);
      const fresh = items.find((d) => d.state === "in_progress" && !seenDownloadsRef.current.has(d.id));
      seenDownloadsRef.current = new Set(items.map((d) => d.id));
      if (fresh && reported && settingsRef.current.downloadAlerts) showStarted(fresh);
      reported = true;
      const before = downloadsPausedAt.current;
      downloadsPausedAt.current = new Map(
        items.filter((d) => d.state === "paused").map((d) => [d.id, before.get(d.id) ?? Date.now()])
      );
      setChromeDownloads(items);
      if (items.some((d) => d.state === "in_progress")) {
        downloadsTimer = setTimeout(() => setChromeDownloads([]), DOWNLOAD_SILENT_MS);
      }
    };
    // Empty until the extension has reported, which must not count as its first.
    getChromeDownloads().then((items) => isMounted && items.length > 0 && handleChromeDl(items));
    unlisteners.push(subscribeToChromeDownloads(handleChromeDl));
    unlisteners.push(playDemosOnRequest());
    unlisteners.push(subscribeToChromeDownloadCompleted((done) => {
      logDownload({ name: done.name, path: done.path, nearby: false, app: done.app ?? null, failed: done.state !== "complete" });
      if (done.state === "complete") {
        if (done.app) downloadApps.set(done.path, done.app);
        // Same kind as the Downloads folder's own alert, so whichever comes
        // second replaces the first instead of announcing the file twice.
        show(
          { kind: "download", id: `download:${done.path}`, priority: ActivityPriority.download, name: done.name, path: done.path, nearby: false, app: done.app ?? null },
          DOWNLOAD_MS
        );
      } else {
        show(
          { ...done, kind: "chromeDownload", downloadId: done.id, id: `chrome-dl-failed:${done.id}`, priority: ActivityPriority.download },
          DOWNLOAD_MS
        );
      }
    }));

    // Real-time Antigravity tasks / builds from loopback bridge.
    const handleTasks = (tasks: AntigravityTaskItem[]) => {
      setAntigravityTasks(tasks);
      for (const t of tasks) {
        const prev = prevTaskStatusesRef.current.get(t.id);
        prevTaskStatusesRef.current.set(t.id, t.status);
        // By when it was asked for: a turn that goes on after a background job isn't a new one.
        const isNewRun = t.status === "running" && taskAskedAtRef.current.get(t.id) !== t.startedAt;
        taskAskedAtRef.current.set(t.id, t.startedAt);
        if (isNewRun && t.startedAt !== null && Date.now() - t.startedAt < TASK_FRESH_MS) {
          show(
            {
              kind: "antigravityTask",
              id: `task-started:${t.id}`,
              priority: ActivityPriority.antigravityDone,
              taskId: t.id,
              title: t.title,
              status: t.status,
              progress: null,
              detail: null,
              steps: [],
              starting: true,
              startedAt: t.startedAt,
              endedAt: null,
            },
            TASK_STARTED_MS
          );
        }
        if (prev === "running" && (t.status === "done" || t.status === "failed")) {
          if (t.status === "done" && !t.question) countToday({ runs: 1 });
          show(
            {
              kind: "antigravityTask",
              id: `task-done:${t.id}`,
              priority: ActivityPriority.antigravityDone,
              taskId: t.id,
              title: t.title,
              status: t.status,
              progress: t.status === "done" ? 1 : t.progress,
              detail: t.detail,
              steps: t.steps,
              question: t.question,
              startedAt: t.startedAt,
              endedAt: t.updatedAt,
            },
            5000
          );
        }
      }
    };
    getAntigravityTasks().then((list) => isMounted && handleTasks(list));
    unlisteners.push(subscribeToAntigravityTasks(handleTasks));

    // Unread Gmail, from the browser that is signed in to it.
    const handleMail = (status: MailStatus) => {
      setMail(status);
      if (!status.checked || !status.signedIn) return;
      const seen = seenMailIdsRef.current;
      seenMailIdsRef.current = new Set([...(seen ?? []), ...status.messages.map((m) => m.id)]);
      // Mail already waiting must not be announced as new at every launch.
      const newest = seen && status.messages.find((m) => !seen.has(m.id));
      if (newest && settingsRef.current.notificationPresence && settingsRef.current.notificationPreview) {
        show(
          {
            kind: "gmail",
            id: `gmail:${newest.id}`,
            priority: ActivityPriority.gmail,
            from: newest.from,
            subject: newest.subject,
            url: newest.url,
            code: newest.code,
          },
          6000
        );
      }
    };
    getMail().then((m) => isMounted && m && handleMail(m));
    unlisteners.push(subscribeToMail(handleMail));

    unlisteners.push(subscribeToBrightness((level) => {
      show({ kind: "brightness", id: "brightness", priority: ActivityPriority.brightness, level }, VOLUME_HUD_MS);
    }));

    const unlistenAttempts = subscribeToBluetoothAttempts(({ name, state }) => {
      if (state === "failed") {
        dismissKind("bluetooth");
        return;
      }
      const connecting = state === "connecting";
      show(
        { kind: "bluetooth", id: "bluetooth", priority: ActivityPriority.bluetooth, device: name, connected: !connecting, connecting },
        connecting ? BT_CONNECTING_MS : STATUS_HUD_MS
      );
    });
    unlisteners.push(subscribeToBluetoothDevice(({ name, connected }) => {
      const isHeadphones = /headphone|headset|earphone|airpod|buds|wh-|wf-|freebuds|galaxy/i.test(name);
      show(
        { kind: "bluetooth", id: "bluetooth", priority: ActivityPriority.bluetooth, device: name, connected, isHeadphones },
        STATUS_HUD_MS
      );
      // Headsets report their battery a few seconds after connecting.
      if (connected) {
        const ask = (tries: number) =>
          getBluetoothBattery(name).then((battery) => {
            if (battery != null) {
              show(
                { kind: "bluetooth", id: "bluetooth", priority: ActivityPriority.bluetooth, device: name, connected, battery },
                STATUS_HUD_MS + 1000
              );
            } else if (tries > 1) {
              setTimeout(() => ask(tries - 1), 2500);
            }
          });
        setTimeout(() => ask(4), 2500);
      }
    }));

    unlisteners.push(subscribeToAudioDevice(({ name, isHeadphones }) => {
      show(
        { kind: "bluetooth", id: "audio-device", priority: ActivityPriority.bluetooth, device: name, connected: true, isHeadphones },
        STATUS_HUD_MS
      );
    }));

    unlisteners.push(subscribeToPower(({ percent, charging, low, lifeTime }) => {
      show(
        { kind: "battery", id: "battery", priority: ActivityPriority.battery, percent, charging, low, lifeTime },
        charging ? 3200 : STATUS_HUD_MS
      );
    }));

    getPrivacyState().then((state) => {
      if (!isMounted) return;
      privacyRef.current = state;
      setPrivacy(state);
    });
    unlisteners.push(subscribeToPrivacy((next) => {
      const prev = privacyRef.current;
      privacyRef.current = next;
      setPrivacy(next);
      // Announce whichever device just started (or stopped) being used.
      const changed = (["camera", "microphone"] as const).find((d) => prev[d] !== next[d]);
      if (changed) {
        show(
          { kind: "privacy", id: "privacy", priority: ActivityPriority.privacy, device: changed, app: next[changed], appId: next[`${changed}App`] },
          STATUS_HUD_MS
        );
      }
    }));

    return () => {
      isMounted = false;
      unlistenAttempts();
      unlisteners.forEach((p) => p.then((fn) => fn()));
    };
  }, [show, showVolume, dismissKind]);

  const effectiveNotificationState: OrbNotificationState | null =
    notifications.length > 0 && notificationState?.hasNotification ? notificationState : null;

  const pillNotification: OrbNotificationState | null =
    primary?.kind === "notification"
      ? {
          hasNotification: true,
          appId: primary.appId,
          appName: primary.appName,
          iconUrl: primary.iconUrl,
          title: primary.title,
          body: primary.body,
          notificationId: primary.notificationId,
          launchArgs: primary.launchArgs,
          canReply: primary.canReply,
          code: primary.code,
        }
      : effectiveNotificationState;

  return (
    <motion.div
      ref={shellRef}
      className={`float-shell ${accentGlow ? "accent-glow" : ""} ${docked ? "attached" : "floating"} ${glass ? "glass" : "solid"} ${isExpanded ? "expanded" : ""} ${isCapsule ? "capsule" : ""} ${peeking ? "peeking" : ""}`}
      onUpdate={syncFrame}
      style={accent ? ({ "--float-accent": accent } as React.CSSProperties) : undefined}
      animate={{
        width: islandWidth,
        height: islandHeight,
        y: visualY,
        opacity: isAutoHidden ? 0 : 1,
        "--island-top-r": topRadius,
        "--island-bottom-r": bottomRadius,
        "--island-ear": ear,
        scale: pressed && !isExpanded ? PRESS_SCALE[settings.animationIntensity] : 1,
      }}
      transition={{ ...MORPH_SPRINGS[isExpanded && wasExpandedRef.current ? "subtle" : settings.animationIntensity], scale: PRESS_SPRING, opacity: { duration: 0.2 } }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onWheel={handleWheel}
    >
      <svg className="island-outline" aria-hidden="true">
        <defs>
          {/* Glass: light catches the top-left and bottom-right corners. */}
          <linearGradient id="island-rim" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#fff" stopOpacity="0.9" />
            <stop offset="0.18" stopColor="#fff" stopOpacity="0.3" />
            <stop offset="0.45" stopColor="#fff" stopOpacity="0.1" />
            <stop offset="0.6" stopColor="#fff" stopOpacity="0.1" />
            <stop offset="0.85" stopColor="#fff" stopOpacity="0.45" />
            <stop offset="1" stopColor="#fff" stopOpacity="0.7" />
          </linearGradient>
          <radialGradient id="island-gloss" cx="0.3" cy="-0.2" r="1.1">
            <stop offset="0" stopColor="#fff" stopOpacity="0.18" />
            <stop offset="0.55" stopColor="#fff" stopOpacity="0" />
          </radialGradient>
          {/* The rim gathers light, like the edge of a lens, and the bottom sinks into shade. */}
          <linearGradient id="island-edge" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#fff" stopOpacity="0.2" />
            <stop offset="0.6" stopColor="#fff" stopOpacity="0.08" />
            <stop offset="1" stopColor="#000" stopOpacity="0.3" />
          </linearGradient>
          <filter id="island-edge-blur" x="-10%" y="-10%" width="120%" height="120%">
            <feGaussianBlur stdDeviation="6" />
          </filter>
        </defs>
        <g ref={outlineRef}>
          <clipPath id="island-shape">
            <path />
          </clipPath>
          <path className="island-fill" />
          <g clipPath="url(#island-shape)">
            <path className="island-edge" />
          </g>
          <path className="island-gloss" />
          <path className="island-rim" />
        </g>
      </svg>
      {(privacy.camera || privacy.microphone || micMuted) && (
        <span className="privacy-dots" aria-label="Camera or microphone in use">
          {micMuted && <MicOff className="privacy-mic-off" strokeWidth={2.6} aria-label="Microphone muted" />}
          {privacy.camera && <span className="privacy-dot camera" title={`Camera: ${privacy.camera}`} />}
          {privacy.microphone && <span className="privacy-dot microphone" title={`Microphone: ${privacy.microphone}`} />}
        </span>
      )}
      <div className="island-clip" ref={clipRef}>
      {season && !stowed && !isExpanded && (season === "newYear" ? <GoldDust /> : <Snowfall />)}
      <LayoutGroup>
        {stowed && isAutoHidden ? null : isExpanded ? (
          <FloatSurface
            key="surface"
            onCollapse={collapse}
            initialTab={surfaceInitialTab}
            media={activeMedia}
            multiState={multiState}
            onSelectSession={handleSelectSession}
            notifications={notifications}
            onDismissNotification={handleDismissNotificationItem}
            onClearAllNotifications={handleClearAllNotifications}
            chromeDownloads={chromeDownloads}
            fileOps={fileOps}
            fileHistory={fileHistory}
            onDismissFileOp={(id) => setFileHistory(removeFromFileHistory(id))}
            onClearFileHistory={() => setFileHistory(clearFileHistory())}
            antigravityTasks={antigravityTasks}
            asks={asks}
            recording={recording}
            onRecord={handleRecord}
            onControlsOpen={setControlsOpen}
            onSnoozeNotification={handleSnoozeNotification}
            mail={shownMail}
            onClearMail={handleClearMail}
            onDismissMail={handleDismissMail}
            onPeek={setPeeking}
            newVersion={newVersion}
            season={season}
            request={surfaceRequest}
            onTabChange={(tab) => {
              setSurfaceTab(tab);
              searchShowingRef.current = tab === "search";
              pasteShowingRef.current = tab === "paste";
            }}
          />
        ) : isOrb ? (
          <FloatOrb
            key="orb"
            media={quickActionsOpen ? activeMedia : islandMedia}
            work={primary?.kind === "chromeDownload" || primary?.kind === "antigravityTask" || primary?.kind === "fileOp" ? primary : null}
            onClick={handleOrbClick}
            notification={effectiveNotificationState}
            isQuickActionsOpen={quickActionsOpen}
            onCloseQuickActions={() => {
              setQuickActionsOpen(false);
              if (settings.idleBehavior === "alwaysPill") {
                transitionTo("compact", "quick-actions-close");
              }
            }}
            onPrev={handleQuickPrev}
            onPlayPause={handleQuickPlayPause}
            onNext={handleQuickNext}
            showPresence={settings.notificationPresence}
          />
        ) : (
          <FloatPill
            key="pill"
            onClick={handlePillClick}
            media={islandMedia}
            sessionCount={allSessions.filter((x) => x.hasMedia).length}
            isPreview={visualMode === "compactPreview"}
            notification={pillNotification}
            isNotificationActive={isNotificationActive}
            onDismissNotification={handleDismissNotification}
            onReplyNotification={handleReplyNotification}
            showPresence={settings.notificationPresence}
            showContent={settings.notificationContent}
            idleClock={settings.idleClock}
            newVersion={newVersion}
            season={season}
            calendarAlert={primary?.kind === "calendarAlert" ? primary : null}
            onDismissAlert={() => dismissKind("calendarAlert")}
            volume={primary?.kind === "volume" ? primary : null}
            status={isStatusActivity(primary) ? primary : null}
            onOpenNews={handleOpenNews}
            onCardDone={dismissKind}
            onStopRecording={handleStopRecording}
            onSnoozeNotification={() => {
              const item = notifications.find((n) => n.id === pillNotification?.notificationId);
              if (item) handleSnoozeNotification(item);
            }}
            pet={settings.islandPet}
            timer={primary?.kind === "timer" ? primary : null}
            meeting={primary?.kind === "meeting" ? primary : null}
            onDismissMeeting={() => setDismissedMeeting(tripLive ? tripKey : meetingKey)}
            update={primary?.kind === "update" ? primary : null}
            onUpdateLater={handleUpdateLater}
            onUpdateBusy={handleUpdateBusy}
            dropCount={showDrop ? fileDrag : null}
            onVolumeChange={showVolume}
          />
        )}
      </LayoutGroup>
      {season && !isOrb && (season === "newYear" ? <LightString /> : <SnowCap />)}
      </div>
      <AnimatePresence>
        {bubbleActivity && (
          <SplitBubble
            key={bubbleActivity.kind}
            activity={bubbleActivity}
            size={BUBBLE_SIZE}
            docked={docked}
            gap={BUBBLE_GAP}
            onClick={() => {
              if (bubbleActivity.kind === "antigravityTask") requestTab("agents");
              else if (bubbleActivity.kind === "recording") requestTab("controls");
              else if (bubbleActivity.kind === "chromeDownload" || bubbleActivity.kind === "fileOp") requestTab("notifications");
              transitionTo("expanded", "bubble-click");
            }}
          />
        )}
      </AnimatePresence>
    </motion.div>
  );
};

export default FloatShell;
