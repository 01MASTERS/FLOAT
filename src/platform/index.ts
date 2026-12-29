/**
 * FLOAT — Platform Abstraction Layer
 *
 * Isolates all platform-specific (Tauri / OS) calls behind a clean API.
 * The React UI imports only from this module, never directly from Tauri APIs.
 *
 * Future OS-specific adapters (Windows, macOS, Linux) can extend or replace
 * individual functions here without touching the UI layer.
 */

import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { startDrag } from "@crabnebula/tauri-plugin-drag";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { Match } from "../services/scores";

/* ------------------------------------------------------------------ */
/*  Window management                                                  */
/* ------------------------------------------------------------------ */

/** Start a native window drag (call on pointerdown on drag-handle areas). */
export async function startWindowDrag(): Promise<void> {
  try {
    await getCurrentWindow().startDragging();
  } catch {
    // Silently fail if not in a Tauri context (e.g. browser dev)
  }
}

/** A rectangle in logical px relative to the island window's top-left. */
export interface HitRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Tell the native side where the island currently is. Everywhere outside
 * these rectangles the window is click-through.
 */
export async function setHitRegions(regions: HitRect[]): Promise<void> {
  try {
    await invoke("set_hit_regions", { regions });
  } catch {
    // Not in a Tauri context
  }
}

/** The island's shape in logical px relative to the window, for the glass backdrop. */
export interface BackdropShape {
  x: number;
  y: number;
  width: number;
  height: number;
  topRadius: number;
  bottomRadius: number;
}

/** False on Windows 10, where FLOAT uses its solid style instead of glass. */
export async function isGlassSupported(): Promise<boolean> {
  try {
    return await invoke<boolean>("glass_supported");
  } catch {
    return true;
  }
}

/** Position the native blur backdrop under the island (null = no glass). */
export function setBackdrop(shape: BackdropShape | null): void {
  invoke("set_backdrop", { shape }).catch(() => {});
}

/** Whether the island is docked to the top edge (notch) or floating (pill). */
export async function getIslandAttached(): Promise<boolean> {
  try {
    return await invoke<boolean>("get_island_attached");
  } catch {
    return true;
  }
}

/** Fires after a drag ends, with whether the island docked to the top edge. */
export async function subscribeToIslandAttached(callback: (attached: boolean) => void): Promise<UnlistenFn> {
  return await listen<boolean>("island-attached", (event) => callback(event.payload));
}

/** Tell the native side a drag began, so it settles even if nothing moves. */
export async function islandDragStarted(): Promise<void> {
  try {
    await invoke("island_drag_started");
  } catch {
    // Not in a Tauri context
  }
}

/** Fires when the cursor enters or leaves the island's hit regions. */
export async function subscribeToIslandHover(
  callback: (inside: boolean) => void
): Promise<UnlistenFn> {
  return await listen<{ inside: boolean }>("island-hover", (event) => {
    callback(event.payload.inside);
  });
}

/** Watch the click-through reveal strip at the top edge (for auto-hide). */
export async function setAutoHideTrigger(enabled: boolean): Promise<void> {
  try {
    await invoke("set_auto_hide_trigger", { enabled });
  } catch {
    // Not in a Tauri context
  }
}

/** Fires when the cursor reaches or leaves the reveal strip. */
export async function subscribeToIslandPeek(callback: (atEdge: boolean) => void): Promise<UnlistenFn> {
  return await listen<boolean>("island-peek", (e) => callback(e.payload));
}

/** You are back at the PC, or out of full screen; the payload is since when (Unix ms) you couldn't see the island. */
export async function subscribeToIslandBack(callback: (since: number) => void): Promise<UnlistenFn> {
  return await listen<number>("island-back", (e) => callback(e.payload));
}

/** Fires when the island window gains or loses keyboard focus. */
export async function subscribeToWindowFocus(
  callback: (focused: boolean) => void
): Promise<UnlistenFn> {
  try {
    return await getCurrentWindow().onFocusChanged((event) => callback(event.payload));
  } catch {
    return () => {};
  }
}

export type IslandCommand = "open" | "toggle" | "search" | "paste" | "controls";

/** Commands from the tray icon, global hotkey, or a second app launch. */
export async function subscribeToIslandCommand(
  callback: (command: IslandCommand) => void
): Promise<UnlistenFn> {
  return await listen<IslandCommand>("island-command", (event) => {
    callback(event.payload);
  });
}

/** The global hotkey that opens search, or null if none could be registered. */
export async function getSearchHotkey(): Promise<string | null> {
  try {
    return await invoke<string | null>("get_search_hotkey");
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/*  Search                                                             */
/* ------------------------------------------------------------------ */

export type SearchKind = "app" | "setting" | "folder" | "file";

export interface SearchResult {
  kind: SearchKind;
  name: string;
  /** "Application", "Settings", or the containing folder. */
  detail: string;
  /** AUMID, settings URI or path; also the result's identity. */
  target: string;
}

/** Local search over apps, Settings pages and the user's folders. */
export async function searchEverything(
  query: string,
  limit: number,
  boosts: Record<string, number>
): Promise<SearchResult[]> {
  try {
    return await invoke<SearchResult[]>("search", { query, limit, boosts });
  } catch {
    return [];
  }
}

/** False until the first index build has finished. */
export async function isSearchReady(): Promise<boolean> {
  try {
    return await invoke<boolean>("search_ready");
  } catch {
    return true;
  }
}

/** Launch an app, open a setting or file, or reveal a file in Explorer. */
export async function openSearchResult(target: string, reveal = false): Promise<void> {
  try {
    await invoke("search_open", { target, reveal });
  } catch (e) {
    console.error("openSearchResult failed:", e);
  }
}

/** Base64 PNG shell icon for a file or folder result, or null. */
export async function getSearchIcon(path: string): Promise<string | null> {
  try {
    return await invoke<string | null>("search_icon", { path });
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/*  Keyboard shortcuts and the Settings window                         */
/* ------------------------------------------------------------------ */

export type ShortcutAction = "open" | "search" | "text" | "paste" | "mic";

export async function getShortcuts(): Promise<{ action: ShortcutAction; label: string | null }[]> {
  try {
    return await invoke("get_shortcuts");
  } catch {
    return [];
  }
}

/** "Ctrl+Alt+V", "default", or null (off). Resolves to the label in use; rejects with why not. */
export async function setShortcut(action: ShortcutAction, accelerator: string | null): Promise<string | null> {
  return await invoke<string | null>("set_shortcut", { action, accelerator });
}

/** Unregister every shortcut while Settings records a new one. */
export async function pauseShortcuts(paused: boolean): Promise<void> {
  try {
    await invoke("pause_shortcuts", { paused });
  } catch {
    // Not in a Tauri context
  }
}

/** Open the Settings window, optionally at a section ("updates", "keyboard"...). */
export async function openSettingsWindow(section?: string): Promise<void> {
  try {
    await invoke("open_settings", { section: section ?? null });
  } catch {
    // Not in a Tauri context
  }
}

/* ------------------------------------------------------------------ */
/*  Paste into the previous app                                        */
/* ------------------------------------------------------------------ */

/** Copy a one-time code, which no clipboard history keeps. False: it couldn't. */
export async function copyCode(code: string): Promise<boolean> {
  try {
    await invoke("copy_code", { code });
    return true;
  } catch (e) {
    console.error("copyCode failed:", e);
    return false;
  }
}

/** Paste a clipboard-history item where the cursor was. False: nowhere to paste. */
export async function pasteHistoryEntry(id: number): Promise<boolean> {
  try {
    return await invoke<boolean>("paste_history_entry", { id });
  } catch {
    return false;
  }
}

/** Paste text (a pinned snippet) where the cursor was. */
export async function pasteText(text: string): Promise<boolean> {
  try {
    return await invoke<boolean>("paste_text", { text });
  } catch {
    return false;
  }
}

export async function getPasteHotkey(): Promise<string | null> {
  try {
    return await invoke<string | null>("get_paste_hotkey");
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/*  Microphone mute                                                    */
/* ------------------------------------------------------------------ */

export async function toggleMicMute(): Promise<boolean | null> {
  try {
    return await invoke<boolean | null>("toggle_mic_mute");
  } catch {
    return null;
  }
}

export async function getMicMuted(): Promise<boolean | null> {
  try {
    return await invoke<boolean | null>("get_mic_muted");
  } catch {
    return null;
  }
}

export async function getMicHotkey(): Promise<string | null> {
  try {
    return await invoke<string | null>("get_mic_hotkey");
  } catch {
    return null;
  }
}

export async function subscribeToMicMuted(callback: (muted: boolean) => void): Promise<UnlistenFn> {
  return await listen<boolean>("mic-muted", (event) => callback(event.payload));
}

/* ------------------------------------------------------------------ */
/*  Copy Text from Anything (on-device OCR)                            */
/* ------------------------------------------------------------------ */

/** Freeze the screen under the cursor and open the selection overlay. */
export async function textgrabStart(): Promise<void> {
  try {
    await invoke("textgrab_start");
  } catch {
    // Not in a Tauri context
  }
}

/** The frozen screen (base64 PNG) and its size in physical pixels. */
export async function textgrabImage(): Promise<[string, number, number] | null> {
  try {
    return await invoke<[string, number, number] | null>("textgrab_image");
  } catch {
    return null;
  }
}

/** Read and copy the text in a box (physical px). Rejects with a readable message. */
export async function textgrabRecognize(x: number, y: number, width: number, height: number): Promise<number> {
  return await invoke<number>("textgrab_recognize", { x, y, width, height });
}

export async function textgrabCancel(): Promise<void> {
  try {
    await invoke("textgrab_cancel");
  } catch {
    // Not in a Tauri context
  }
}

export async function getTextHotkey(): Promise<string | null> {
  try {
    return await invoke<string | null>("get_text_hotkey");
  } catch {
    return null;
  }
}

export async function subscribeToTextGrabbed(callback: (payload: { text: string; lines: number }) => void): Promise<UnlistenFn> {
  return await listen<{ text: string; lines: number }>("text-grabbed", (event) => callback(event.payload));
}

/* ------------------------------------------------------------------ */
/*  Downloads (and Nearby Share, which saves into Downloads)           */
/* ------------------------------------------------------------------ */

export interface DownloadPayload {
  name: string;
  path: string;
  size: number;
  /** The browser it came from, as a path. */
  app: string | null;
}

export async function subscribeToDownloads(callback: (payload: DownloadPayload) => void): Promise<UnlistenFn> {
  return await listen<DownloadPayload>("download-finished", (event) => callback(event.payload));
}

/** A browser began a download; the name is "" until it is known. */
export async function subscribeToDownloadStarted(
  callback: (download: { name: string; app: string | null }) => void
): Promise<UnlistenFn> {
  return await listen<{ name: string; app: string | null }>("download-started", (event) => callback(event.payload));
}

/** Files being copied, moved, extracted... as Explorer, 7-Zip and WinRAR report it. */
export interface FileOp {
  id: string;
  kind: "copy" | "move" | "delete" | "extract" | "compress" | "other";
  title: string;
  percent: number | null;
  left: string | null;
  /** The program doing it, as a path. */
  app: string;
}

export async function subscribeToFileOps(callback: (ops: FileOp[]) => void): Promise<UnlistenFn> {
  return await listen<FileOp[]>("file-ops-changed", (event) => callback(event.payload));
}

export async function setDownloadAlerts(enabled: boolean): Promise<void> {
  try {
    await invoke("set_download_alerts", { enabled });
  } catch {
    // Not in a Tauri context
  }
}

/** False when it is gone, or was never a download. */
export async function openDownload(path: string, reveal = false): Promise<boolean> {
  try {
    await invoke("open_download", { path, reveal });
    return true;
  } catch (e) {
    console.error("openDownload failed:", e);
    return false;
  }
}

/* ------------------------------------------------------------------ */
/*  Updates (manual: only when the user asks)                          */
/* ------------------------------------------------------------------ */

export interface UpdateInfo {
  current: string;
  latest: string;
  available: boolean;
  notes: string;
  page: string;
  channel: "msix" | "setup";
}

export async function checkForUpdate(): Promise<UpdateInfo> {
  return await invoke<UpdateInfo>("check_for_update");
}

/** Download, verify and open the latest installer. Rejects with a readable message. */
export async function installUpdate(): Promise<void> {
  await invoke("install_update");
}

export async function subscribeToUpdateProgress(
  callback: (progress: { received: number; total: number }) => void
): Promise<UnlistenFn> {
  return await listen<{ received: number; total: number }>("update-progress", (event) => callback(event.payload));
}

/** The global hotkey that opens the island, or null if none could be registered. */
export async function getHotkey(): Promise<string | null> {
  try {
    return await invoke<string | null>("get_hotkey");
  } catch {
    return null;
  }
}

export async function getAutostart(): Promise<boolean> {
  try {
    return await invoke<boolean>("get_autostart");
  } catch {
    return false;
  }
}

/** Returns the resulting state, which may differ from the request. */
export async function setAutostart(enabled: boolean): Promise<boolean> {
  try {
    return await invoke<boolean>("set_autostart", { enabled });
  } catch {
    return false;
  }
}

export async function subscribeToAutostart(
  callback: (enabled: boolean) => void
): Promise<UnlistenFn> {
  return await listen<boolean>("autostart-changed", (event) => {
    callback(event.payload);
  });
}

export interface VolumeState {
  /** 0..1 */
  level: number;
  muted: boolean;
}

export async function getVolume(): Promise<VolumeState | null> {
  try {
    return await invoke<VolumeState | null>("get_volume");
  } catch {
    return null;
  }
}

/** Nudge system volume by delta (-1..1); returns the new state. */
export async function changeVolume(delta: number): Promise<VolumeState | null> {
  try {
    return await invoke<VolumeState | null>("change_volume", { delta });
  } catch {
    return null;
  }
}

export async function toggleMute(): Promise<VolumeState | null> {
  try {
    return await invoke<VolumeState | null>("toggle_mute");
  } catch {
    return null;
  }
}

/** Fires when the system volume changes (including hardware volume keys). */
export async function subscribeToVolumeChanged(
  callback: (state: VolumeState) => void
): Promise<UnlistenFn> {
  return await listen<VolumeState>("volume-changed", (event) => callback(event.payload));
}

export interface PowerPayload {
  percent: number;
  charging: boolean;
  /** This change crossed a low-battery threshold while discharging. */
  low: boolean;
  /** Estimated seconds of battery life remaining while discharging. */
  lifeTime?: number;
}

/** Battery level and charging state, or null on machines without a battery. */
export async function getPowerState(): Promise<PowerPayload | null> {
  try {
    return await invoke<PowerPayload | null>("get_power_state");
  } catch {
    return null;
  }
}

/** Fires on plug / unplug and when crossing 20% / 10% on battery. */
export async function subscribeToPower(callback: (payload: PowerPayload) => void): Promise<UnlistenFn> {
  return await listen<PowerPayload>("power-changed", (event) => callback(event.payload));
}

export interface PrivacyState {
  /** Name of an app using the microphone / camera, or null. */
  microphone: string | null;
  camera: string | null;
  /** The same apps, for their icons. */
  microphoneApp?: string | null;
  cameraApp?: string | null;
}

export async function getPrivacyState(): Promise<PrivacyState> {
  try {
    return await invoke<PrivacyState>("get_privacy_state");
  } catch {
    return { microphone: null, camera: null };
  }
}

export async function subscribeToPrivacy(callback: (state: PrivacyState) => void): Promise<UnlistenFn> {
  return await listen<PrivacyState>("privacy-changed", (event) => callback(event.payload));
}

export async function setVolume(level: number): Promise<VolumeState | null> {
  try {
    return await invoke<VolumeState | null>("set_volume", { level });
  } catch {
    return null;
  }
}

/** Built-in display brightness 0-100, or null if it can't be controlled. */
export async function getBrightness(): Promise<number | null> {
  try {
    return await invoke<number | null>("get_brightness");
  } catch {
    return null;
  }
}

export async function setBrightness(level: number): Promise<void> {
  try {
    await invoke("set_brightness", { level: Math.round(level) });
  } catch (e) {
    console.error("setBrightness failed:", e);
  }
}

/** Fires when brightness changes (including the brightness keys). */
export async function subscribeToBrightness(callback: (level: number) => void): Promise<UnlistenFn> {
  return await listen<number>("brightness-changed", (event) => callback(event.payload));
}

export interface ConnectivityState {
  wifi: { available: boolean; on: boolean; ssid: string | null; signal: number | null };
  bluetooth: { available: boolean; on: boolean; devices: string[] };
  /** Name of a non-Wi-Fi internet connection (e.g. Ethernet). */
  wired: string | null;
}

export async function getConnectivity(): Promise<ConnectivityState | null> {
  try {
    return await invoke<ConnectivityState>("get_connectivity");
  } catch {
    return null;
  }
}

/** Turn a radio on or off. Rejects with a message if Windows refuses. */
export async function setRadio(kind: "wifi" | "bluetooth", on: boolean): Promise<ConnectivityState> {
  return await invoke<ConnectivityState>("set_radio", { kind, on });
}

/** The hotspot, airplane mode and the like (quick.rs). */
export interface QuickState {
  /** null when this PC can't share a connection, or has none to share. */
  hotspot: { on: boolean; name: string; clients: number } | null;
  airplane: boolean;
  dark: boolean;
  /** Night light; null when FLOAT can't tell. */
  night: boolean | null;
  awake: boolean;
}
export type QuickName = "hotspot" | "airplane" | "dark" | "night" | "awake";

export async function getQuick(): Promise<QuickState | null> {
  try {
    return await invoke<QuickState>("get_quick");
  } catch {
    return null;
  }
}

/** Rejects with a message if Windows refuses. */
export const setQuick = (name: QuickName, on: boolean): Promise<QuickState> => invoke("set_quick", { name, on });

export const subscribeToQuick = (callback: (state: QuickState) => void): Promise<UnlistenFn> =>
  listen<QuickState>("quick-changed", (event) => callback(event.payload));

/** For the phone that wants to join; no clipboard history keeps it. */
export const copyHotspotPassword = (): Promise<void> => invoke("copy_hotspot_password");

/** A screen recording made with Snipping Tool or OBS (recording.rs). */
export interface Recording {
  by: "snip" | "obs";
  /** Unix ms; while paused it moves along, so the time stands still. */
  since: number;
  paused: boolean;
}
export interface RecordingFinished {
  by: Recording["by"];
  /** null when it is still open there, unsaved. */
  path: string | null;
  ms: number;
  /** The program never finished the file. */
  failed: boolean;
}
export async function getRecording(): Promise<Recording | null> {
  try {
    return await invoke<Recording | null>("get_recording");
  } catch {
    return null;
  }
}
/** In OBS if it is open, else Snipping Tool, which asks for the area first. */
export const startRecording = (): Promise<void> => invoke("start_recording");
/** Presses the program's own Stop; rejects with what to do when that can't be reached. */
export const stopRecording = (): Promise<void> => invoke("stop_recording");
export const subscribeToRecording = (callback: (recording: Recording | null) => void): Promise<UnlistenFn> =>
  listen<Recording | null>("recording-changed", (event) => callback(event.payload));
export const subscribeToRecordingFinished = (callback: (video: RecordingFinished) => void): Promise<UnlistenFn> =>
  listen<RecordingFinished>("recording-finished", (event) => callback(event.payload));

/** A USB drive or memory card that arrived or left. */
export interface DriveNews {
  present: boolean;
  letter: string;
  name: string;
  /** Bytes. */
  free: number;
  total: number;
}
export const subscribeToDrives = (callback: (news: DriveNews) => void): Promise<UnlistenFn> =>
  listen<DriveNews>("drive-changed", (event) => callback(event.payload));
export const openDrive = (letter: string): Promise<void> => invoke("open_drive", { letter });
export const ejectDrive = (letter: string): Promise<void> => invoke("eject_drive", { letter });

/** Caps Lock, or another typing language. */
export type KeyNotice = { kind: "caps"; on: boolean } | { kind: "language"; name: string };
export const subscribeToKeys = (callback: (notice: KeyNotice) => void): Promise<UnlistenFn> =>
  listen<KeyNotice>("key-notice", (event) => callback(event.payload));

/** Keep the island out of screenshots, recordings and shared screens. */
export async function setHideFromCapture(enabled: boolean): Promise<void> {
  try {
    await invoke("set_hide_from_capture", { enabled });
  } catch (e) {
    console.error("setHideFromCapture failed:", e);
  }
}

/** The match your team plays, or null; the team stays on this PC. */
export const getScore = (sport: string, team: string): Promise<Match | null> => invoke("get_score", { sport, team });

/** Claude Code asking whether it may (asks.rs). */
export interface ClaudeAsk {
  id: string;
  /** "Bash", "Edit"... */
  tool: string;
  /** All of it: the command, or the file and its change. */
  what: string;
  /** Too long to show in full, so it can't be allowed here. */
  cut: boolean;
  folder: string;
}
export async function getClaudeAsks(): Promise<ClaudeAsk[]> {
  try {
    return (await invoke<ClaudeAsk[]>("get_claude_asks")) ?? [];
  } catch {
    return [];
  }
}
export const subscribeToClaudeAsks = (callback: (asks: ClaudeAsk[]) => void): Promise<UnlistenFn> =>
  listen<ClaudeAsk[]>("claude-asks-changed", (event) => callback(event.payload));
/** `allow` null: you'll answer in Claude's own window. */
export const answerClaudeAsk = (id: string, allow: boolean | null): Promise<void> => invoke("answer_claude_ask", { id, allow });
export const getClaudeHook = (): Promise<boolean> => invoke("get_claude_hook");
export const setClaudeHook = (on: boolean): Promise<boolean> => invoke("set_claude_hook", { on });

export async function subscribeToConnectivity(
  callback: (state: ConnectivityState) => void
): Promise<UnlistenFn> {
  return await listen<ConnectivityState>("connectivity-changed", (event) => callback(event.payload));
}

/** Fires when a Bluetooth device connects or disconnects. */
export async function subscribeToBluetoothDevice(
  callback: (event: { name: string; connected: boolean }) => void
): Promise<UnlistenFn> {
  return await listen<{ name: string; connected: boolean }>("bluetooth-device", (event) => callback(event.payload));
}

export interface AudioDevicePayload {
  name: string;
  isHeadphones: boolean;
}

/** Get the currently active default audio output device. */
export async function getCurrentAudioDevice(): Promise<AudioDevicePayload | null> {
  try {
    return await invoke<AudioDevicePayload | null>("get_current_audio_device");
  } catch {
    return null;
  }
}

/** Fires when the default audio output device (speakers, headphones, AirPods, etc.) switches. */
export async function subscribeToAudioDevice(
  callback: (payload: AudioDevicePayload) => void
): Promise<UnlistenFn> {
  return await listen<AudioDevicePayload>("audio-device-changed", (event) => callback(event.payload));
}

export interface AudioOutput {
  id: string;
  name: string;
  isDefault: boolean;
}

/** Speakers, headphones and displays that can play sound right now. */
export async function getAudioOutputs(): Promise<AudioOutput[]> {
  try {
    return await invoke<AudioOutput[]>("audio_outputs");
  } catch {
    return [];
  }
}

/** Play everything through this device, like picking it in the system tray. */
export async function setAudioOutput(id: string): Promise<AudioOutput[]> {
  return await invoke<AudioOutput[]>("set_audio_output", { id });
}

export interface MixerApp {
  /** The program's path (which also gets its icon), or "system". */
  id: string;
  name: string;
  /** 0..1 */
  level: number;
  muted: boolean;
}

/** The volume of each app that can make sound right now. */
export async function getAudioMixer(): Promise<MixerApp[]> {
  try {
    return await invoke<MixerApp[]>("audio_mixer");
  } catch {
    return [];
  }
}

export async function setAppVolume(id: string, change: { level?: number; muted?: boolean }): Promise<void> {
  await invoke("set_app_volume", { id, ...change }).catch((e) => console.error("setAppVolume failed:", e));
}

export interface SpatialFormat {
  /** "" for off. */
  id: string;
  name: string;
  isActive: boolean;
}

/** Spatial sound on the current device; empty when it has none. */
export async function getSpatialFormats(): Promise<SpatialFormat[]> {
  try {
    return await invoke<SpatialFormat[]>("spatial_formats");
  } catch {
    return [];
  }
}

export async function setSpatialFormat(id: string): Promise<SpatialFormat[]> {
  return await invoke<SpatialFormat[]>("set_spatial_format", { id });
}

export interface WifiNetwork {
  ssid: string;
  /** 0..5 */
  signal: number;
  secured: boolean;
  connected: boolean;
  /** With location off Windows only tells which networks it knows, not which are near. */
  saved?: boolean;
}

/** Nearby networks. Rejects with a message if Windows blocks Wi-Fi access. */
export async function getWifiNetworks(rescan: boolean): Promise<WifiNetwork[]> {
  return await invoke<WifiNetwork[]>("wifi_networks", { rescan });
}

/**
 * Join a network. Rejects with "password-required" when the network needs a
 * password Windows doesn't already have (or the one given was wrong).
 */
export async function wifiConnect(ssid: string, password?: string): Promise<ConnectivityState> {
  return await invoke<ConnectivityState>("wifi_connect", { ssid, password });
}

export interface BluetoothDeviceInfo {
  name: string;
  address: string;
  connected: boolean;
  deviceType: "headphones" | "speaker" | "keyboard" | "mouse" | "phone" | "controller" | "other";
  battery: number | null;
  /** False for mice, keyboards and controllers: those connect themselves. */
  connectable: boolean;
}

export interface NearbyBluetoothDevice {
  id: string;
  name: string;
}

export type SystemCommand = "lock" | "sleep" | "restart" | "shutdown" | "signout" | "dark" | "light" | "recyclebin" | "mic" | "taskmanager" | "project";

/** Run one of the fixed system commands search offers. */
export async function runSystemCommand(name: SystemCommand): Promise<void> {
  await invoke("system_command", { name });
}

/** Battery % a Bluetooth headset or phone reports, or null. */
export async function getBluetoothBattery(name: string): Promise<number | null> {
  try {
    return await invoke<number | null>("bluetooth_battery", { name });
  } catch {
    return null;
  }
}

/** Paired Bluetooth devices, connected first. */
export async function getBluetoothDevices(): Promise<BluetoothDeviceInfo[]> {
  try {
    return await invoke<BluetoothDeviceInfo[]>("bluetooth_devices");
  } catch {
    return [];
  }
}

export interface BluetoothAttempt {
  name: string;
  state: "connecting" | "connected" | "failed";
}
const btAttempts = new Set<(attempt: BluetoothAttempt) => void>();

/** Follows connections started from FLOAT, which can take over ten seconds. */
export function subscribeToBluetoothAttempts(callback: (attempt: BluetoothAttempt) => void): () => void {
  btAttempts.add(callback);
  return () => {
    btAttempts.delete(callback);
  };
}

/** Connect or disconnect a paired Bluetooth device natively in-place. */
export async function bluetoothSetConnected(
  address: string,
  name: string,
  connect: boolean
): Promise<BluetoothDeviceInfo[]> {
  const report = (state: BluetoothAttempt["state"]) => connect && btAttempts.forEach((l) => l({ name, state }));
  report("connecting");
  try {
    const devices = await invoke<BluetoothDeviceInfo[]>("bluetooth_set_connected", { address, name, connect });
    report("connected");
    return devices;
  } catch (e) {
    report("failed");
    throw e;
  }
}

/** Devices in pairing mode nearby; takes up to half a minute. */
export async function getNearbyBluetooth(): Promise<NearbyBluetoothDevice[]> {
  return await invoke<NearbyBluetoothDevice[]>("bluetooth_nearby");
}

/** Pair a nearby device. Rejects with "needs-code" when it asks for one. */
export async function pairBluetooth(id: string): Promise<BluetoothDeviceInfo[]> {
  return await invoke<BluetoothDeviceInfo[]>("bluetooth_pair", { id });
}

export interface MemoryUse {
  /** [Unix ms, bytes], oldest first: up to a day, since FLOAT started. */
  samples: [number, number][];
  now: number;
}

/** What FLOAT and its web engine take up, as Task Manager counts it. */
export async function getMemoryUse(): Promise<MemoryUse> {
  return await invoke<MemoryUse>("memory_use");
}

/** Ms since the mouse or keyboard was last used; null while the PC is locked. */
export async function getUserIdle(): Promise<number | null> {
  try {
    return await invoke<number | null>("user_idle_ms");
  } catch {
    return null;
  }
}

export type SettingsPage =
  | "network-wifi"
  | "network-mobilehotspot"
  | "nightlight"
  | "privacy-location"
  | "bluetooth"
  | "sound"
  | "batterysaver"
  | "notifications"
  // Which apps may read notifications.
  | "privacy-notifications";

export async function openSettingsPage(page: SettingsPage): Promise<void> {
  try {
    await invoke("open_settings_page", { page });
  } catch (e) {
    console.error("openSettingsPage failed:", e);
  }
}

export interface SystemStats {
  /** 0..100 across all cores. */
  cpu: number;
  memoryUsed: number;
  memoryTotal: number;
  /** Bytes per second since the previous call. */
  down: number;
  up: number;
}

export async function getSystemStats(): Promise<SystemStats | null> {
  try {
    return await invoke<SystemStats>("get_system_stats");
  } catch {
    return null;
  }
}

export interface WeatherLocation {
  name: string;
  region: string | null;
  country: string | null;
  countryCode: string | null;
  latitude: number;
  longitude: number;
}

export interface HourlyWeather {
  time: string;
  temperature: number;
  code: number;
  isDay: boolean;
  precipProb: number | null;
  uvIndex: number | null;
}

export interface DailyWeather {
  date: string;
  code: number;
  high: number;
  low: number;
  precipProbMax: number | null;
  uvIndexMax: number | null;
}

export interface Weather {
  city: string;
  region: string | null;
  country: string | null;
  latitude: number;
  longitude: number;
  timezone: string | null;
  utcOffsetSeconds: number;
  temperature: number;
  feelsLike: number | null;
  high: number | null;
  low: number | null;
  /** WMO weather code. */
  code: number;
  isDay: boolean;
  humidity: number | null;
  windSpeed: number | null;
  windGusts: number | null;
  windDirection: number | null;
  cloudCover: number | null;
  uvIndex: number | null;
  precipProb: number | null;
  sunrise: string | null;
  sunset: string | null;
  aqi: number | null;
  pm25: number | null;
  hourly: HourlyWeather[];
  daily: DailyWeather[];
  fetchedAt: number;
}

export interface WeatherOptions {
  lat?: number | null;
  lon?: number | null;
  region?: string;
  country?: string;
  forceRefresh?: boolean;
}

/** Search Open-Meteo for matching cities. */
export async function searchWeatherLocations(query: string): Promise<WeatherLocation[]> {
  return await invoke<WeatherLocation[]>("search_weather_locations", { query });
}

/** Current weather & outlook from Open-Meteo (network). Only call when the user opted in. */
export async function getWeather(city: string, fahrenheit: boolean, opts?: WeatherOptions): Promise<Weather> {
  return await invoke<Weather>("get_weather", {
    city,
    fahrenheit,
    lat: opts?.lat ?? null,
    lon: opts?.lon ?? null,
    region: opts?.region || null,
    country: opts?.country || null,
    forceRefresh: opts?.forceRefresh ?? false,
  });
}

export interface CalendarEvent {
  title: string;
  /** Unix ms. */
  start: number;
  end: number;
  allDay: boolean;
  kind: "meeting" | "birthday" | "task" | "all_day";
  location: string | null;
  /** Teams / Zoom / Meet / Webex link for a Join button. */
  joinUrl?: string | null;
  /** Direct Google Calendar link for opening this event (or its day view). */
  eventUrl?: string | null;
  feedColor?: string | null;
  feedLabel?: string | null;
}

/** Upcoming events from the user's private ICS link (network). */
export interface CalendarFeedPayload {
  id: string;
  label: string;
  url: string;
  enabled: boolean;
  color?: string | null;
}

/** Rejects with a readable reason when no calendar could be read. */
export function getCalendarEvents(feeds: CalendarFeedPayload[], force?: boolean): Promise<CalendarEvent[]> {
  return invoke<CalendarEvent[]>("get_calendar_events", { feeds, force });
}

/** Open external links (e.g. Google Meet, Zoom, maps) safely in default browser. */
export async function openBrowserUrl(url: string): Promise<void> {
  try {
    await openUrl(url);
  } catch {
    window.open(url, "_blank");
  }
}

export interface LyricLine {
  /** Seconds from the start of the track. */
  time: number;
  text: string;
}

/** Synced lyrics from LRCLIB (network). Only call when the user opted in. */
export async function getLyrics(
  title: string,
  artist: string,
  album?: string,
  duration?: number
): Promise<LyricLine[] | null> {
  try {
    return await invoke<LyricLine[] | null>("get_lyrics", { title, artist, album, duration });
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/*  Clipboard history                                                   */
/* ------------------------------------------------------------------ */

export interface ClipboardEntry {
  id: number;
  /** Unix ms when copied. */
  at: number;
  kind: "text" | "image";
  text?: string;
  /** base64 PNG thumbnail for images. */
  thumb?: string;
  width?: number;
  height?: number;
}

/** A screenshot tool just put a picture on the clipboard. */
export const subscribeToScreenshots = (callback: (shot: ClipboardEntry) => void): Promise<UnlistenFn> =>
  listen<ClipboardEntry>("screenshot-taken", (event) => callback(event.payload));
/** Copy the text in a picture (on this PC); resolves to how many lines. */
export const copyImageText = (id: number): Promise<number> => invoke("clipboard_image_text", { id });
/** The picture as a PNG file. */
export const clipboardImageFile = (id: number): Promise<string> => invoke("clipboard_image_file", { id });
/** Drag that picture into another app. */
export async function dragClipboardImage(id: number): Promise<void> {
  try {
    const path = await clipboardImageFile(id);
    await startDrag({ item: [path], icon: path });
  } catch (e) {
    console.error("dragClipboardImage failed:", e);
  }
}

export async function getClipboardHistory(): Promise<ClipboardEntry[]> {
  try {
    return await invoke<ClipboardEntry[]>("get_clipboard_history");
  } catch {
    return [];
  }
}

export async function copyClipboardEntry(id: number): Promise<boolean> {
  try {
    await invoke("copy_clipboard_entry", { id });
    return true;
  } catch (e) {
    console.error("copyClipboardEntry failed:", e);
    return false;
  }
}

export async function removeClipboardEntry(id: number): Promise<ClipboardEntry[]> {
  try {
    return await invoke<ClipboardEntry[]>("remove_clipboard_entry", { id });
  } catch {
    return [];
  }
}

export async function clearClipboardHistory(): Promise<void> {
  try {
    await invoke("clear_clipboard_history");
  } catch {
    // Not in a Tauri context
  }
}

export async function setClipboardHistoryEnabled(enabled: boolean): Promise<void> {
  try {
    await invoke("set_clipboard_history_enabled", { enabled });
  } catch {
    // Not in a Tauri context
  }
}

export async function subscribeToClipboard(callback: (entries: ClipboardEntry[]) => void): Promise<UnlistenFn> {
  return await listen<ClipboardEntry[]>("clipboard-changed", (event) => callback(event.payload));
}

/* ------------------------------------------------------------------ */
/*  File shelf                                                          */
/* ------------------------------------------------------------------ */

export interface ShelfItem {
  path: string;
  name: string;
  isDir: boolean;
}

async function shelfCall(cmd: string, args?: Record<string, unknown>): Promise<ShelfItem[]> {
  try {
    return await invoke<ShelfItem[]>(cmd, args);
  } catch (e) {
    console.error(`${cmd} failed:`, e);
    return [];
  }
}

export const getShelf = () => shelfCall("get_shelf");
export const addToShelf = (paths: string[]) => shelfCall("add_to_shelf", { paths });
export const removeFromShelf = (path: string) => shelfCall("remove_from_shelf", { path });
export const clearShelf = () => shelfCall("clear_shelf");

export async function openShelfItem(path: string, reveal = false): Promise<void> {
  try {
    await invoke("open_shelf_item", { path, reveal });
  } catch (e) {
    console.error("openShelfItem failed:", e);
  }
}

export async function getShelfThumbnail(path: string): Promise<string | null> {
  try {
    return await invoke<string | null>("get_shelf_thumbnail", { path });
  } catch {
    return null;
  }
}

/** Start a native drag of a shelf file out to other apps. */
export async function dragShelfItemOut(path: string): Promise<void> {
  try {
    const icon = await invoke<string | null>("shelf_drag_icon", { path });
    await startDrag({ item: [path], icon: icon ?? "" });
  } catch (e) {
    console.error("dragShelfItemOut failed:", e);
  }
}

export type FileDragEvent =
  | { type: "enter" | "over"; paths?: string[] }
  | { type: "drop"; paths: string[] }
  | { type: "leave" };

/** OS file drags over the island window. */
export async function subscribeToFileDrag(callback: (event: FileDragEvent) => void): Promise<UnlistenFn> {
  try {
    return await getCurrentWebview().onDragDropEvent((event) => {
      const p = event.payload;
      if (p.type === "drop") callback({ type: "drop", paths: p.paths });
      else if (p.type === "leave") callback({ type: "leave" });
      else callback({ type: p.type, paths: "paths" in p ? p.paths : undefined });
    });
  } catch {
    return () => {};
  }
}

export interface AudioLevelsPayload {
  /** Six band levels from bass to treble, 0..1. */
  levels: number[];
  silent: boolean;
}

/** Start or stop native loopback capture for the equalizer. */
export async function setVisualizerActive(active: boolean): Promise<void> {
  try {
    await invoke("set_visualizer_active", { active });
  } catch {
    // Not in a Tauri context
  }
}

export async function subscribeToAudioLevels(
  callback: (payload: AudioLevelsPayload) => void
): Promise<UnlistenFn> {
  try {
    return await listen<AudioLevelsPayload>("audio-levels", (event) => callback(event.payload));
  } catch {
    return () => {};
  }
}

/** Let the web engine give back memory while only the pill shows (see memory.rs). */
export async function setLowMemory(low: boolean): Promise<void> {
  try {
    await invoke("set_low_memory", { low });
  } catch {
    // Not in a Tauri context
  }
}

export async function setHideInFullscreen(enabled: boolean): Promise<void> {
  try {
    await invoke("set_hide_in_fullscreen", { enabled });
  } catch {
    // Not in a Tauri context
  }
}

/* ------------------------------------------------------------------ */
/*  Platform detection                                                  */
/* ------------------------------------------------------------------ */

export type Platform = "windows" | "macos" | "linux" | "unknown";

export function detectPlatform(): Platform {
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes("win")) return "windows";
  if (ua.includes("mac")) return "macos";
  if (ua.includes("linux")) return "linux";
  return "unknown";
}

/* ------------------------------------------------------------------ */
/*  Media Control (Normalized)                                          */
/* ------------------------------------------------------------------ */

import { listen, UnlistenFn } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { MultiSessionState, SessionPositionPayload } from "./media";

export async function subscribeToMultiSessionState(
  callback: (payload: MultiSessionState) => void
): Promise<UnlistenFn> {
  return await listen<MultiSessionState>("multi-session-changed", (event) => {
    callback(event.payload);
  });
}

export async function subscribeToSessionPosition(
  callback: (payload: SessionPositionPayload) => void
): Promise<UnlistenFn> {
  return await listen<SessionPositionPayload>("session-position-changed", (event) => {
    callback(event.payload);
  });
}

export interface NotificationItem {
  id: number;
  appName: string;
  title: string;
  body: string;
  timestamp: number;
  appId?: string;
  iconUrl?: string;
  isRead?: boolean;
  launchArgs?: string;
  /** It came with a reply box, as WhatsApp's do. */
  canReply?: boolean;
  /** From a chat site without a reply box: the reply is copied and the chat opened. */
  copyReply?: boolean;
  /** The one-time code in it. */
  code?: string;
}

export interface NotificationPresencePayload {
  hasNotification: boolean;
  isNew: boolean;
  item?: NotificationItem;
  removedId?: number;
  initialItems?: NotificationItem[];
  appName?: string;
  iconUrl?: string;
  title?: string;
  body?: string;
}

export async function subscribeToNotificationPresence(
  callback: (payload: NotificationPresencePayload) => void
): Promise<UnlistenFn> {
  return await listen<NotificationPresencePayload>("notification-presence", (event) => {
    callback(event.payload);
  });
}

export async function removeNotification(id: number): Promise<void> {
  try {
    await opening;
    await invoke("remove_notification", { id });
  } catch (e) {
    console.error("removeNotification failed:", e);
  }
}

/** Answer a notification from here; its app sends the message. Rejects with why it couldn't. */
export async function replyToNotification(item: NotificationItem, text: string): Promise<void> {
  await invoke("reply_to_notification", { id: item.id, appId: item.appId ?? "", appName: item.appName, text });
}

export async function clearAllNotifications(): Promise<void> {
  try {
    await invoke("clear_all_notifications");
  } catch (e) {
    console.error("clearAllNotifications failed:", e);
  }
}

/** Base64 PNG logo for an app (by AppUserModelId), or null. */
export async function getAppIcon(appId: string): Promise<string | null> {
  try {
    return await invoke<string | null>("get_app_icon", { appId });
  } catch {
    return null;
  }
}

export async function getActiveNotifications(): Promise<NotificationItem[]> {
  try {
    return await invoke<NotificationItem[]>("get_active_notifications");
  } catch (e) {
    console.error("getActiveNotifications failed:", e);
    return [];
  }
}

export async function getMultiSessionState(): Promise<MultiSessionState> {
  try {
    return await invoke<MultiSessionState>("get_multi_session_state");
  } catch (e) {
    console.error("getMultiSessionState failed:", e);
    return { sessions: [] };
  }
}

export async function getAlbumArt(sessionId: string): Promise<string | null> {
  try {
    return await invoke<string | null>("get_album_art", { sessionId });
  } catch (e) {
    console.error("getAlbumArt failed:", e);
    return null;
  }
}

export async function selectMediaSession(sessionId: string): Promise<void> {
  try {
    await invoke("select_media_session", { sessionId });
  } catch (e) {
    console.error("selectMediaSession failed:", e);
  }
}

export async function mediaPlayPause(sessionId?: string): Promise<void> {
  try {
    await invoke("media_play_pause", { sessionId });
  } catch (e) {
    console.error("[MEDIA UI ERROR] mediaPlayPause failed:", e);
  }
}

export async function mediaNext(sessionId?: string): Promise<void> {
  try {
    await invoke("media_next", { sessionId });
  } catch (e) {
    console.error("[MEDIA UI ERROR] mediaNext failed:", e);
  }
}

export async function mediaPrev(sessionId?: string): Promise<void> {
  try {
    await invoke("media_prev", { sessionId });
  } catch (e) {
    console.error("[MEDIA UI ERROR] mediaPrev failed:", e);
  }
}

export async function mediaSeek(position: number, sessionId?: string): Promise<void> {
  try {
    await invoke("media_seek", { position, sessionId });
  } catch (e) {
    console.error("[MEDIA UI ERROR] mediaSeek failed:", e);
  }
}

export async function mediaToggleMute(sessionId?: string): Promise<boolean | null> {
  try {
    return await invoke<boolean | null>("media_toggle_mute", { sessionId });
  } catch (e) {
    console.error("[MEDIA UI ERROR] mediaToggleMute failed:", e);
    return null;
  }
}

export async function mediaFocusSource(sessionId?: string): Promise<void> {
  try {
    await invoke("media_focus_source", { sessionId });
  } catch {
    // Not in a Tauri context
  }
}

/* ------------------------------------------------------------------ */
/*  Local Loopback Bridge (Chrome Extension + Antigravity Tasks)       */
/* ------------------------------------------------------------------ */

export interface BridgeInfo {
  running: boolean;
  extensionConnected: boolean;
  lastSeenMs: number;
  lastTaskSeenMs: number;
  activeTabCount: number;
  antigravityFound: boolean;
  claudeFound: boolean;
}

export interface ChromeDownloadItem {
  id: string;
  name: string;
  path: string;
  received: number;
  total: number;
  speedBps: number;
  etaSec: number | null;
  state: "in_progress" | "paused" | "complete" | "interrupted";
  /** The browser, as a path. */
  app?: string | null;
}

export interface AntigravityTaskItem {
  id: string;
  title: string;
  status: "running" | "done" | "failed" | "cancelled";
  progress: number | null;
  detail: string | null;
  /** The agent's own checklist; empty when it keeps none. */
  steps: TaskStep[];
  /** What it has been doing, oldest first. */
  log?: LogLine[];
  /** It ended its turn with this question for you. */
  question?: string | null;
  /** When you asked for it, in Unix ms. */
  startedAt: number | null;
  /** Tokens read and written since then, without what came from the cache. */
  tokens?: number | null;
  /** How much the conversation holds by now, in tokens. */
  context?: number | null;
  updatedAt: number;
}

export interface TaskStep {
  title: string;
  /** Skipped: the agent finished without ticking it off. */
  status: "pending" | "in_progress" | "completed" | "skipped";
}

/** One thing an agent did, or said. */
export interface LogLine {
  /** Unix ms. */
  at: number;
  kind: "say" | "run" | "read" | "edit" | "search" | "web" | "agent" | "ask" | "tool";
  text: string;
  /** Null while it is still going. */
  endedAt: number | null;
  failed: boolean;
}

export async function getBridgeInfo(): Promise<BridgeInfo | null> {
  try {
    return await invoke<BridgeInfo>("get_bridge_info");
  } catch {
    return null;
  }
}

/** Write the Chrome extension and task script to Documents\\FLOAT; returns the folder. */
export async function saveCompanionFiles(reveal: boolean): Promise<string> {
  return await invoke<string>("save_companion_files", { reveal });
}

/** Whether Windows lets FLOAT read notifications; null when it can't be told. */
export async function getNotificationAccess(): Promise<boolean | null> {
  try {
    return await invoke<boolean>("notification_access");
  } catch {
    return null;
  }
}

export async function getChromeDownloads(): Promise<ChromeDownloadItem[]> {
  try {
    return await invoke<ChromeDownloadItem[]>("get_chrome_downloads");
  } catch {
    return [];
  }
}

export async function subscribeToChromeDownloads(
  callback: (items: ChromeDownloadItem[]) => void
): Promise<UnlistenFn> {
  return await listen<ChromeDownloadItem[]>("chrome-downloads-changed", (e) => callback(e.payload));
}

export async function subscribeToChromeDownloadCompleted(
  callback: (item: ChromeDownloadItem) => void
): Promise<UnlistenFn> {
  return await listen<ChromeDownloadItem>("chrome-download-completed", (e) => callback(e.payload));
}

export async function controlChromeDownload(id: string, action: "pause" | "resume" | "cancel"): Promise<void> {
  await invoke("control_chrome_download", { id, action }).catch((e) => console.error("controlChromeDownload failed:", e));
}

export async function getAntigravityTasks(): Promise<AntigravityTaskItem[]> {
  try {
    return await invoke<AntigravityTaskItem[]>("get_antigravity_tasks");
  } catch {
    return [];
  }
}

export async function subscribeToAntigravityTasks(
  callback: (tasks: AntigravityTaskItem[]) => void
): Promise<UnlistenFn> {
  return await listen<AntigravityTaskItem[]>("antigravity-tasks-changed", (e) => callback(e.payload));
}

export async function dismissAntigravityTask(id: string): Promise<void> {
  try {
    await invoke("dismiss_antigravity_task", { id });
  } catch {
    // Not in a Tauri context
  }
}

/* ------------------------------------------------------------------ */
/*  Unread Gmail (through the browser extension's own sign-in)         */
/* ------------------------------------------------------------------ */

export interface MailMessage {
  id: string;
  from: string;
  subject: string;
  snippet: string;
  receivedMs: number;
  url: string;
  /** The one-time code in it. */
  code: string | null;
}

export interface MailStatus {
  /** The extension has looked at least once since FLOAT started. */
  checked: boolean;
  signedIn: boolean;
  unreadCount: number;
  messages: MailMessage[];
}

export async function getMail(): Promise<MailStatus | null> {
  try {
    return await invoke<MailStatus>("get_mail");
  } catch {
    return null;
  }
}

export async function subscribeToMail(callback: (mail: MailStatus) => void): Promise<UnlistenFn> {
  return await listen<MailStatus>("mail-changed", (e) => callback(e.payload));
}

// The app a click goes to still looks its notification up, so it isn't
// removed until that has had time to happen.
const OPEN_SETTLE_MS = 2000;
let opening: Promise<unknown> = Promise.resolve();

export async function openNotificationApp(appId?: string, appName?: string, launchArgs?: string): Promise<void> {
  try {
    const opened = invoke("open_notification_app", { appId, appName, launchArgs });
    opening = opened.catch(() => {}).then(() => new Promise((done) => setTimeout(done, OPEN_SETTLE_MS)));
    await opened;
  } catch (e) {
    console.error("openNotificationApp failed:", e);
  }
}
