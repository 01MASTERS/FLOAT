import { setClipboardHistoryEnabled, setHideFromCapture, setDownloadAlerts, setHideInFullscreen, setShortcut, ShortcutAction } from "../platform";
import { emit, listen } from "@tauri-apps/api/event";
import { saveToDisk } from "./persist";
import { feedOf } from "./calendarFeeds";
import type { MessageFrequency } from "./hello";
import type { MediaScope } from "./mediaKind";
import type { Sport } from "./scores";

export type AnimationIntensity = "subtle" | "balanced" | "expressive";
export type IdleBehavior = "alwaysOrb" | "remember" | "alwaysPill";
export type RestingMode = "orb" | "compact";
// auto: black notch when docked, liquid glass when floating.
export type VisualStyle = "auto" | "glass" | "black";
// pill: a detached island just below the top edge (iPhone, new MacBook Pro).
// notch: fused to the screen edge like the older MacBook notch.
export type IslandShape = "pill" | "notch";
export type HoverDelay = "short" | "normal" | "long";
// What the idle island shows on its left: nothing, the time, or the time
// and the date taking turns.
export type IdleClock = "off" | "time" | "timeDate";

// Who lives on the resting island.
export type IslandPet = "off" | "claude" | "antigravity";

export interface CalendarFeedConfig {
  id: string;
  label: string;
  url: string;
  enabled: boolean;
  color: string; // Preset hex or theme token, e.g. "#0a84ff", "#30d158", "#bf5af2", "#ff9f0a", "#ff453a", "#ffd60a"
}

export interface FloatSettings {
  userName: string;     // what FLOAT calls you, asked on first run; "" = nothing
  transparency: number; // glass tint: how dark the glass is, 0.10 to 0.90, default 0.45
  pillLength: number;   // activity width, 220 to 340, default 300
  orbSize: number;      // 44 to 56, default 48
  animationIntensity: AnimationIntensity; // "subtle" | "balanced" | "expressive", default "balanced"
  notificationPresence: boolean; // default true
  notificationPreview: boolean;  // default true
  notificationContent: boolean;  // default true
  idleBehavior: IdleBehavior;    // "alwaysOrb" | "remember" | "alwaysPill", default "remember"
  rememberedRestingMode: RestingMode; // "orb" | "compact", default "compact"
  visualStyle: VisualStyle;      // "auto" | "glass" | "black", default "auto"
  hideInFullscreen: boolean;     // hide the island while a fullscreen app is focused, default true
  autoHidePill: boolean;         // hide the pill off-screen until top-center hover, default false
  autoHideSeconds: 0 | 1 | 3 | 5; // how long it stays first, default 0
  clipboardHistory: boolean;     // keep an in-memory clipboard history, default true
  syncedLyrics: boolean;         // fetch lyrics from LRCLIB (network, opt-in), default false
  openOnHover: boolean;          // hovering the notch opens the panel, default true
  weatherEnabled: boolean;       // show weather from Open-Meteo (network, opt-in), default false
  weatherCity: string;           // city name looked up for weather
  weatherRegion: string;         // optional state / region from location picker
  weatherCountry: string;        // optional country from location picker
  weatherLat: number | null;     // optional latitude from location picker
  weatherLon: number | null;     // optional longitude from location picker
  weatherFahrenheit: boolean;    // default false (Celsius)
  calendarUrl: string;           // private ICS link for the calendar widget ("" = off)
  islandShape: IslandShape;      // "pill" | "notch", default "pill"
  hoverDelay: HoverDelay;        // how long to rest on the island before it opens, default "normal"
  scrollVolume: boolean;         // scrolling on the island changes the volume, default true
  scrollSkip: boolean;           // sideways scrolling skips tracks, default true
  middleClickPlayPause: boolean; // middle-click on the island plays / pauses, default true
  downloadAlerts: boolean;       // show finished downloads and Nearby Share files, default true
  mediaScope: MediaScope;        // "all" | "long" | "music": which media the island shows, default "long" (no reels and shorts)
  musicWaves: boolean;           // glowing waves behind the player that move with the music, default true
  idleClock: IdleClock;          // "off" | "time" | "timeDate", default "off"
  singleActivityList: boolean;   // notifications, mail and downloads in one list instead of tabs, default false
  showSeconds: boolean;          // seconds in every clock FLOAT shows, default false
  christmasTheme: boolean;       // snow and small trees from Dec 15 to Jan 1, default true
  newYearTheme: boolean;         // rockets and fairy lights from Dec 31 to Jan 3, default true
  messageFrequency: MessageFrequency; // "off" | "hello" | "few" | "hourly": how often FLOAT says something, default "few"
  meetingAlerts: boolean;        // show the next meeting in the island 10 min before, default true
  connectionAlerts: boolean;     // say when Wi-Fi, the hotspot or airplane mode changes, default true
  driveAlerts: boolean;          // a card with Open and Eject for a USB drive, default true
  keyAlerts: boolean;            // say when Caps Lock or the typing language changes, default true
  screenshotAlerts: boolean;     // a screenshot lands on the island with its actions, default true
  hideFromCapture: boolean;      // keep the island out of shared screens and screenshots, default false
  travelAlerts: boolean;         // trains and flights from the calendar count down on the day, default true
  scoreSport: Sport;             // live scores (network, opt-in), default "off"
  scoreTeam: string;             // whose; never leaves the PC
  dayRecap: boolean;             // the day in one line in the evening, default true
  islandPet: IslandPet;          // default "claude"
  autoUpdateCheck: boolean;      // ask GitHub once a day for a newer version and offer it in the island, default true
  // Keyboard shortcuts the user changed: an accelerator, or null for off.
  // Missing means FLOAT's default.
  shortcuts: Partial<Record<ShortcutAction, string | null>>;
  calendarFeeds: CalendarFeedConfig[]; // configured multi-feed list
}

export const NAME_MAX = 24;
export const PILL_LENGTH_MIN = 220;
export const PILL_LENGTH_MAX = 340;

export const DEFAULT_FLOAT_SETTINGS: FloatSettings = {
  userName: "",
  transparency: 0.45,
  pillLength: 300,
  orbSize: 48,
  animationIntensity: "balanced",
  notificationPresence: true,
  notificationPreview: true,
  notificationContent: true,
  idleBehavior: "alwaysPill",
  rememberedRestingMode: "compact",
  visualStyle: "auto",
  hideInFullscreen: true,
  autoHidePill: false,
  autoHideSeconds: 0,
  clipboardHistory: true,
  syncedLyrics: false,
  openOnHover: true,
  weatherEnabled: false,
  weatherCity: "",
  weatherRegion: "",
  weatherCountry: "",
  weatherLat: null,
  weatherLon: null,
  weatherFahrenheit: false,
  calendarUrl: "",
  islandShape: "pill",
  hoverDelay: "normal",
  scrollVolume: true,
  scrollSkip: true,
  middleClickPlayPause: true,
  downloadAlerts: true,
  mediaScope: "long",
  musicWaves: true,
  idleClock: "off",
  singleActivityList: false,
  showSeconds: false,
  christmasTheme: true,
  newYearTheme: true,
  messageFrequency: "few",
  meetingAlerts: true,
  connectionAlerts: true,
  driveAlerts: true,
  keyAlerts: true,
  screenshotAlerts: true,
  hideFromCapture: false,
  travelAlerts: true,
  scoreSport: "off",
  scoreTeam: "",
  dayRecap: true,
  islandPet: "claude",
  autoUpdateCheck: true,
  shortcuts: {},
  calendarFeeds: [],
};

const SETTINGS_STORAGE_KEY = "float_settings_v1";
// Bumped when defaults change in a way saved settings should adopt once.
// v2: MacBook-notch design (solid notch style, island idle, wider activities).
// v3: real glass; styles become auto / glass / black, transparency = glass tint.
// v4: the island becomes a detached pill by default, like the new MacBook Pro.
const SETTINGS_VERSION = 4;

export const GLASS_TINT_MIN = 0.1;
export const GLASS_TINT_MAX = 0.9;

type SettingsListener = (settings: FloatSettings) => void;
const listeners = new Set<SettingsListener>();

export function subscribeToSettings(listener: SettingsListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// Settings saved in another window (Settings <-> island) apply here too.
const WINDOW_ID = Math.random().toString(36).slice(2);
listen<string>("float-settings-changed", (event) => {
  if (event.payload === WINDOW_ID) return;
  const next = loadSettings();
  applySettingsToDOM(next);
  listeners.forEach((l) => l(next));
}).catch(() => {});

/** Apply saved shortcut changes at startup (the island window only). */
export function applySavedShortcuts(settings: FloatSettings): void {
  for (const [action, accelerator] of Object.entries(settings.shortcuts)) {
    setShortcut(action as ShortcutAction, accelerator ?? null).catch(() => {});
  }
}

export function loadSettings(): FloatSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_FLOAT_SETTINGS;
    const parsed = JSON.parse(raw);
    if (parsed.settingsVersion !== SETTINGS_VERSION) {
      const version = parsed.settingsVersion ?? 1;
      const fromBeforeNotch = version < 2;
      if (version < 3) {
        Object.assign(parsed, {
          visualStyle: DEFAULT_FLOAT_SETTINGS.visualStyle,
          transparency: DEFAULT_FLOAT_SETTINGS.transparency,
        });
      }
      Object.assign(parsed, { settingsVersion: SETTINGS_VERSION, islandShape: DEFAULT_FLOAT_SETTINGS.islandShape });
      if (fromBeforeNotch) {
        Object.assign(parsed, {
          idleBehavior: DEFAULT_FLOAT_SETTINGS.idleBehavior,
          pillLength: DEFAULT_FLOAT_SETTINGS.pillLength,
        });
      }
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(parsed));
    }
    const transparency =
      typeof parsed.transparency === "number" && !isNaN(parsed.transparency)
        ? Math.min(GLASS_TINT_MAX, Math.max(GLASS_TINT_MIN, parsed.transparency))
        : DEFAULT_FLOAT_SETTINGS.transparency;
    const pillLength =
      typeof parsed.pillLength === "number" && !isNaN(parsed.pillLength)
        ? Math.min(PILL_LENGTH_MAX, Math.max(PILL_LENGTH_MIN, parsed.pillLength))
        : DEFAULT_FLOAT_SETTINGS.pillLength;
    const orbSize =
      typeof parsed.orbSize === "number" && !isNaN(parsed.orbSize)
        ? Math.min(56, Math.max(44, parsed.orbSize))
        : DEFAULT_FLOAT_SETTINGS.orbSize;
    const validIntensities: AnimationIntensity[] = ["subtle", "balanced", "expressive"];
    const animationIntensity = validIntensities.includes(parsed.animationIntensity)
      ? (parsed.animationIntensity as AnimationIntensity)
      : DEFAULT_FLOAT_SETTINGS.animationIntensity;
    const notificationPresence =
      typeof parsed.notificationPresence === "boolean"
        ? parsed.notificationPresence
        : DEFAULT_FLOAT_SETTINGS.notificationPresence;
    const notificationPreview =
      typeof parsed.notificationPreview === "boolean"
        ? parsed.notificationPreview
        : DEFAULT_FLOAT_SETTINGS.notificationPreview;
    const notificationContent =
      typeof parsed.notificationContent === "boolean"
        ? parsed.notificationContent
        : DEFAULT_FLOAT_SETTINGS.notificationContent;

    const validIdleBehaviors: IdleBehavior[] = ["alwaysOrb", "remember", "alwaysPill"];
    const idleBehavior = validIdleBehaviors.includes(parsed.idleBehavior)
      ? (parsed.idleBehavior as IdleBehavior)
      : DEFAULT_FLOAT_SETTINGS.idleBehavior;

    const validRestingModes: RestingMode[] = ["orb", "compact"];
    const rememberedRestingMode = validRestingModes.includes(parsed.rememberedRestingMode)
      ? (parsed.rememberedRestingMode as RestingMode)
      : DEFAULT_FLOAT_SETTINGS.rememberedRestingMode;

    const validVisualStyles: VisualStyle[] = ["auto", "glass", "black"];
    const visualStyle = validVisualStyles.includes(parsed.visualStyle)
      ? (parsed.visualStyle as VisualStyle)
      : DEFAULT_FLOAT_SETTINGS.visualStyle;

    const hideInFullscreen =
      typeof parsed.hideInFullscreen === "boolean"
        ? parsed.hideInFullscreen
        : DEFAULT_FLOAT_SETTINGS.hideInFullscreen;

    const clipboardHistory =
      typeof parsed.clipboardHistory === "boolean"
        ? parsed.clipboardHistory
        : DEFAULT_FLOAT_SETTINGS.clipboardHistory;

    const syncedLyrics =
      typeof parsed.syncedLyrics === "boolean" ? parsed.syncedLyrics : DEFAULT_FLOAT_SETTINGS.syncedLyrics;

    const openOnHover =
      typeof parsed.openOnHover === "boolean" ? parsed.openOnHover : DEFAULT_FLOAT_SETTINGS.openOnHover;

    const bool = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);
    const text = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : "");

    const pick = <T extends string>(value: unknown, options: readonly T[], fallback: T): T =>
      options.includes(value as T) ? (value as T) : fallback;

    // Parse and migrate calendar feeds
    const legacyCalendarUrl = text(parsed.calendarUrl, 2000);
    let calendarFeeds: CalendarFeedConfig[] = [];
    if (Array.isArray(parsed.calendarFeeds)) {
      calendarFeeds = parsed.calendarFeeds
        .filter((f: unknown): f is Record<string, unknown> => typeof f === "object" && f !== null)
        .map((f: Record<string, unknown>) => ({
          id: typeof f.id === "string" ? f.id : crypto.randomUUID(),
          label: typeof f.label === "string" && f.label.trim() ? f.label.trim().slice(0, 50) : "Calendar",
          url: typeof f.url === "string" ? f.url.trim().slice(0, 2000) : "",
          enabled: typeof f.enabled === "boolean" ? f.enabled : true,
          color: typeof f.color === "string" ? f.color : "#0a84ff",
        }));
    }

    if (calendarFeeds.length === 0 && legacyCalendarUrl.length > 0) {
      calendarFeeds = [
        {
          id: "default",
          label: "Primary",
          url: legacyCalendarUrl,
          enabled: true,
          color: "#0a84ff",
        },
      ];
    }

    return {
      userName: text(parsed.userName, NAME_MAX).trim(),
      islandShape: pick(parsed.islandShape, ["pill", "notch"] as const, DEFAULT_FLOAT_SETTINGS.islandShape),
      hoverDelay: pick(parsed.hoverDelay, ["short", "normal", "long"] as const, DEFAULT_FLOAT_SETTINGS.hoverDelay),
      scrollVolume: bool(parsed.scrollVolume, DEFAULT_FLOAT_SETTINGS.scrollVolume),
      scrollSkip: bool(parsed.scrollSkip, DEFAULT_FLOAT_SETTINGS.scrollSkip),
      middleClickPlayPause: bool(parsed.middleClickPlayPause, DEFAULT_FLOAT_SETTINGS.middleClickPlayPause),
      downloadAlerts: bool(parsed.downloadAlerts, DEFAULT_FLOAT_SETTINGS.downloadAlerts),
      mediaScope: pick(parsed.mediaScope, ["all", "long", "music"] as const, DEFAULT_FLOAT_SETTINGS.mediaScope),
      musicWaves: bool(parsed.musicWaves, DEFAULT_FLOAT_SETTINGS.musicWaves),
      idleClock: pick(parsed.idleClock, ["off", "time", "timeDate"] as const, DEFAULT_FLOAT_SETTINGS.idleClock),
      singleActivityList: bool(parsed.singleActivityList, DEFAULT_FLOAT_SETTINGS.singleActivityList),
      showSeconds: bool(parsed.showSeconds, DEFAULT_FLOAT_SETTINGS.showSeconds),
      christmasTheme: bool(parsed.christmasTheme, DEFAULT_FLOAT_SETTINGS.christmasTheme),
      newYearTheme: bool(parsed.newYearTheme, DEFAULT_FLOAT_SETTINGS.newYearTheme),
      messageFrequency: pick(parsed.messageFrequency, ["off", "hello", "few", "hourly"] as const, DEFAULT_FLOAT_SETTINGS.messageFrequency),
      meetingAlerts: bool(parsed.meetingAlerts, DEFAULT_FLOAT_SETTINGS.meetingAlerts),
      connectionAlerts: bool(parsed.connectionAlerts, DEFAULT_FLOAT_SETTINGS.connectionAlerts),
      driveAlerts: bool(parsed.driveAlerts, DEFAULT_FLOAT_SETTINGS.driveAlerts),
      keyAlerts: bool(parsed.keyAlerts, DEFAULT_FLOAT_SETTINGS.keyAlerts),
      screenshotAlerts: bool(parsed.screenshotAlerts, DEFAULT_FLOAT_SETTINGS.screenshotAlerts),
      hideFromCapture: bool(parsed.hideFromCapture, DEFAULT_FLOAT_SETTINGS.hideFromCapture),
      travelAlerts: bool(parsed.travelAlerts, DEFAULT_FLOAT_SETTINGS.travelAlerts),
      scoreSport: pick(parsed.scoreSport, ["off", "cricket", "soccer"] as const, DEFAULT_FLOAT_SETTINGS.scoreSport),
      scoreTeam: text(parsed.scoreTeam, 60).trim(),
      dayRecap: bool(parsed.dayRecap, DEFAULT_FLOAT_SETTINGS.dayRecap),
      islandPet: pick(parsed.islandPet, ["off", "claude", "antigravity"] as const, DEFAULT_FLOAT_SETTINGS.islandPet),
      autoUpdateCheck: bool(parsed.autoUpdateCheck, DEFAULT_FLOAT_SETTINGS.autoUpdateCheck),
      shortcuts: parsed.shortcuts && typeof parsed.shortcuts === "object" ? parsed.shortcuts : {},
      weatherEnabled: bool(parsed.weatherEnabled, DEFAULT_FLOAT_SETTINGS.weatherEnabled),
      weatherCity: text(parsed.weatherCity, 80),
      weatherRegion: text(parsed.weatherRegion, 80),
      weatherCountry: text(parsed.weatherCountry, 80),
      weatherLat: typeof parsed.weatherLat === "number" && Number.isFinite(parsed.weatherLat) ? parsed.weatherLat : null,
      weatherLon: typeof parsed.weatherLon === "number" && Number.isFinite(parsed.weatherLon) ? parsed.weatherLon : null,
      weatherFahrenheit: bool(parsed.weatherFahrenheit, DEFAULT_FLOAT_SETTINGS.weatherFahrenheit),
      calendarUrl: legacyCalendarUrl,
      calendarFeeds,
      transparency,
      pillLength,
      orbSize,
      animationIntensity,
      notificationPresence,
      notificationPreview,
      notificationContent,
      idleBehavior,
      rememberedRestingMode,
      visualStyle,
      hideInFullscreen,
      autoHidePill: bool(parsed.autoHidePill, DEFAULT_FLOAT_SETTINGS.autoHidePill),
      autoHideSeconds: ([0, 1, 3, 5] as const).find((n) => n === parsed.autoHideSeconds) ?? DEFAULT_FLOAT_SETTINGS.autoHideSeconds,
      clipboardHistory,
      syncedLyrics,
      openOnHover,
    };
  } catch {
    return DEFAULT_FLOAT_SETTINGS;
  }
}

export function saveSettings(settings: FloatSettings): void {
  try {
    const settingsToSave = {
      ...settings,
      calendarUrl: feedOf(settings.calendarFeeds, "main")?.url || settings.calendarUrl,
      settingsVersion: SETTINGS_VERSION,
    };
    const json = JSON.stringify(settingsToSave);
    localStorage.setItem(SETTINGS_STORAGE_KEY, json);
    saveToDisk(SETTINGS_STORAGE_KEY, json);
    applySettingsToDOM(settings);
    applySettingsToNative(settings);
    listeners.forEach((l) => l(settings));
    // The island and the Settings window are separate windows: tell the other.
    emit("float-settings-changed", WINDOW_ID).catch(() => {});
  } catch (e) {
    console.error("Failed to save FLOAT settings:", e);
  }
}

/** Push the settings the native side acts on (window visibility) to Rust. */
export function applySettingsToNative(settings: FloatSettings): void {
  setHideInFullscreen(settings.hideInFullscreen);
  setClipboardHistoryEnabled(settings.clipboardHistory);
  setDownloadAlerts(settings.downloadAlerts);
  setHideFromCapture(settings.hideFromCapture);
}

export function applySettingsToDOM(settings: FloatSettings): void {
  const clampedTransparency = Math.min(GLASS_TINT_MAX, Math.max(GLASS_TINT_MIN, settings.transparency));
  const clampedPillLength = Math.min(
    PILL_LENGTH_MAX,
    Math.max(PILL_LENGTH_MIN, settings.pillLength ?? DEFAULT_FLOAT_SETTINGS.pillLength)
  );
  const clampedOrbSize = Math.min(
    56,
    Math.max(44, settings.orbSize ?? DEFAULT_FLOAT_SETTINGS.orbSize)
  );
  const intensity = settings.animationIntensity ?? DEFAULT_FLOAT_SETTINGS.animationIntensity;
  const visualStyle = settings.visualStyle ?? DEFAULT_FLOAT_SETTINGS.visualStyle;

  document.documentElement.style.setProperty("--float-glass-tint", clampedTransparency.toString());
  document.documentElement.style.setProperty("--float-pill-width", `${clampedPillLength}px`);
  document.documentElement.style.setProperty("--float-orb-size", `${clampedOrbSize}px`);
  document.documentElement.setAttribute("data-intensity", intensity);
  document.documentElement.setAttribute("data-style", visualStyle);
}
