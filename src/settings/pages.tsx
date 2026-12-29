import React, { useEffect, useRef, useState } from "react";
import {
  Activity,
  Bell,
  CalendarDays,
  ChartArea,
  ClipboardList,
  Compass,
  Hand,
  Info,
  Keyboard,
  MousePointer2,
  Palette,
  RefreshCw,
  RotateCcw,
  Settings2,
  Trash2,
} from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { ask, open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { reloadFromDisk } from "../services/persist";
import {
  BridgeInfo,
  checkForUpdate,
  clearClipboardHistory,
  getAutostart,
  AntigravityTaskItem,
  ChromeDownloadItem,
  getAntigravityTasks,
  getBridgeInfo,
  getChromeDownloads,
  getMail,
  MailStatus,
  subscribeToAntigravityTasks,
  subscribeToChromeDownloads,
  subscribeToMail,
  getCalendarEvents,
  getClaudeHook,
  setClaudeHook,
  getScore,
  getConnectivity,
  getNotificationAccess,
  getShortcuts,
  installUpdate,
  openSettingsPage,
  pauseShortcuts,
  saveCompanionFiles,
  setAutostart,
  setShortcut,
  ShortcutAction,
  subscribeToAutostart,
  subscribeToUpdateProgress,
  UpdateInfo,
} from "../platform";
import {
  CalendarFeedConfig,
  DEFAULT_FLOAT_SETTINGS,
  FloatSettings,
  GLASS_TINT_MAX,
  GLASS_TINT_MIN,
  loadSettings,
  NAME_MAX,
  PILL_LENGTH_MAX,
  PILL_LENGTH_MIN,
  saveSettings,
  subscribeToSettings,
} from "../services/settings";
import { DemoKind, requestDemo } from "../services/demo";
import { scoreLine } from "../services/scores";
import { saveUpdateCheck } from "../services/updates";
import type { MessageFrequency } from "../services/hello";
import type { MediaScope } from "../services/mediaKind";
import { snippetList, useSnippets } from "../activities/snippetsStore";
import { isAppointment } from "../components/float/Widgets";
import { feedOf, withLink } from "../services/calendarFeeds";
import birthdaysScript from "../../docs/google-birthdays.gs?raw";
import { GmailIcon } from "../components/float/AppIcon";
import { AgentIcon, AgentId, agentOf, AgentPet } from "../components/float/AgentMark";
import { Elapsed } from "../components/float/Elapsed";
import { MemoryGraph } from "./MemoryGraph";
import { Field, Group, Popup, Row, Segmented, Slider, Switch } from "./controls";

type Icon = React.ComponentType<{ size?: number; strokeWidth?: number; color?: string }>;

/** The island itself: a capsule, as the Island section's icon. */
const IslandGlyph: Icon = ({ size = 14, color = "#fff" }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
    <rect x="3" y="8" width="18" height="8" rx="4" fill={color} />
  </svg>
);

export interface Section {
  id: string;
  title: string;
  blurb: string;
  Icon: Icon;
  /** Icon tile colours (gradient), like System Settings. */
  tile: [string, string];
  /** Rows, for search: [id, label, extra words]. */
  rows: [string, string, string?][];
  Page: React.FC;
}

// --- State ---------------------------------------------------------------------

export function useSettings(): [FloatSettings, (patch: Partial<FloatSettings>) => void] {
  const [settings, setSettings] = useState(loadSettings);
  useEffect(() => subscribeToSettings(setSettings), []);
  const update = (patch: Partial<FloatSettings>) => saveSettings({ ...loadSettings(), ...patch });
  return [settings, update];
}

const link = (url: string) => () => openUrl(url).catch(() => {});

// --- Pages -----------------------------------------------------------------------

const GeneralPage: React.FC = () => {
  const [s, update] = useSettings();
  const [autostart, setAuto] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  useEffect(() => {
    getAutostart().then(setAuto);
    const un = subscribeToAutostart(setAuto);
    return () => {
      un.then((fn) => fn());
    };
  }, []);
  return (
    <>
      <Group>
        <Row id="name" label="Your name" desc="FLOAT uses it to say hello. It stays on this PC">
          <Field label="Your name" width={180} value={s.userName} placeholder="What should I call you?" onCommit={(userName) => update({ userName: userName.slice(0, NAME_MAX) })} />
        </Row>
      </Group>
      <Group>
        <Row id="autostart" label="Open at login" desc="Start FLOAT when you sign in to Windows">
          <Switch label="Open at login" on={autostart} onChange={(on) => setAutostart(on).then(setAuto)} />
        </Row>
        <Row id="fullscreen" label="Hide in full screen" desc="Get out of the way of full-screen games, videos and presentations">
          <Switch label="Hide in full screen" on={s.hideInFullscreen} onChange={(hideInFullscreen) => update({ hideInFullscreen })} />
        </Row>
        <Row id="downloads" label="Downloads and file progress" desc="When a download starts and finishes, with Open and Show in folder, Nearby Share, and files being copied, moved or extracted">
          <Switch label="Downloads and file progress" on={s.downloadAlerts} onChange={(downloadAlerts) => update({ downloadAlerts })} />
        </Row>
      </Group>
      <YourData />
      <Group foot="Puts every setting back to how FLOAT comes. Your tasks, notes and pinned snippets are kept.">
        <Row id="reset" label="Reset all settings">
          {confirmReset ? (
            <span style={{ display: "flex", gap: 6 }}>
              <button type="button" className="sw-btn" onClick={() => setConfirmReset(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="sw-btn danger"
                onClick={() => {
                  saveSettings({ ...DEFAULT_FLOAT_SETTINGS });
                  setConfirmReset(false);
                }}
              >
                Reset
              </button>
            </span>
          ) : (
            <button type="button" className="sw-btn" onClick={() => setConfirmReset(true)}>
              Reset…
            </button>
          )}
        </Row>
      </Group>
    </>
  );
};

/** Back up, restore, and where your data lives. */
const YourData: React.FC = () => {
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const today = new Date().toISOString().slice(0, 10);

  const exportAll = async () => {
    const path = await saveDialog({ defaultPath: `FLOAT backup ${today}.json`, filters: [{ name: "FLOAT backup", extensions: ["json"] }] }).catch(() => null);
    if (!path) return;
    invoke("export_data", { path })
      .then(() => setStatus({ ok: true, text: "Backup saved" }))
      .catch((e) => setStatus({ ok: false, text: String(e) }));
  };

  const importAll = async () => {
    const path = await openDialog({ multiple: false, filters: [{ name: "FLOAT backup", extensions: ["json"] }] }).catch(() => null);
    if (!path || Array.isArray(path)) return;
    const sure = await ask("This replaces your current tasks, notes, pinned snippets and settings with the ones in the backup. Today's data is kept in the daily backups.", {
      title: "Restore from this backup?",
      kind: "warning",
      okLabel: "Restore",
      cancelLabel: "Cancel",
    }).catch(() => false);
    if (!sure) return;
    try {
      await invoke("import_data", { path });
      await reloadFromDisk();
      // Every FLOAT window starts again from the restored data.
      await emit("float-data-restored");
      location.reload();
    } catch (e) {
      setStatus({ ok: false, text: String(e) });
    }
  };

  return (
    <Group title="Your data" foot="Your tasks, notes, pinned snippets and settings are saved on this PC, with the previous version of each kept in case of a crash. FLOAT also keeps a daily backup of the last 7 days, all in its own folder. To keep a copy somewhere else, or move to another PC, use Export. Nothing leaves your PC.">
      <Row id="export" label="Back up everything" desc={status ? <span className={`sw-status ${status.ok ? "ok" : "error"}`}>{status.text}</span> : "One file you can keep, or move to another PC"}>
        <button type="button" className="sw-btn" onClick={exportAll}>
          Export…
        </button>
      </Row>
      <Row id="import" label="Restore from a backup" desc="An exported file, or one from the daily backups">
        <button type="button" className="sw-btn" onClick={importAll}>
          Import…
        </button>
      </Row>
      <Row id="backups" label="Daily backups" desc="The last 7 days, in FLOAT's own folder">
        <button type="button" className="sw-btn" onClick={() => invoke("store_reveal", { backups: true }).catch(() => {})}>
          Show in Explorer
        </button>
      </Row>
    </Group>
  );
};

const MEDIA_NOTE: Record<MediaScope, string> = {
  all: "Anything with sound that you open",
  long: "Not Instagram, TikTok, X and the like, nor YouTube Shorts",
  music: "Spotify, YouTube Music and the like, and players on this PC",
};

const IslandPage: React.FC = () => {
  const [s, update] = useSettings();
  return (
    <>
      <Group>
        <Row id="shape" label="Shape" desc="A pill just below the top edge, like the new MacBook Pro, or a notch joined to the edge">
          <Popup label="Shape" value={s.islandShape} options={[["pill", "Island"], ["notch", "Notch"]] as const} onChange={(islandShape) => update({ islandShape })} />
        </Row>
        <Row id="idle" label="When idle" desc="What the island becomes when nothing is happening">
          <Popup
            label="When idle"
            value={s.idleBehavior}
            options={[["alwaysPill", "Stay as the island"], ["alwaysOrb", "Shrink to an orb"], ["remember", "Remember last"]] as const}
            onChange={(idleBehavior) => update({ idleBehavior })}
          />
        </Row>
        <Row id="autohide" label="Hide the island" desc="When nothing needs you. Touch the top edge of the screen to bring it back">
          <Popup
            label="Hide the island"
            value={s.autoHidePill ? `${s.autoHideSeconds}` : "never"}
            options={[["never", "Never"], ["0", "At once"], ["1", "After 1 second"], ["3", "After 3 seconds"], ["5", "After 5 seconds"]] as const}
            onChange={(v) => update(v === "never" ? { autoHidePill: false } : { autoHidePill: true, autoHideSeconds: Number(v) as 0 | 1 | 3 | 5 })}
          />
        </Row>
        <Row id="clock" label="Show the time" desc="On the left of the island when nothing is happening">
          <Popup
            label="Show the time"
            value={s.idleClock}
            options={[["off", "Off"], ["time", "Time"], ["timeDate", "Time and date"]] as const}
            onChange={(idleClock) => update({ idleClock })}
          />
        </Row>
        <Row id="seconds" label="Show seconds" desc="In the island's time and the clock on Home">
          <Switch label="Show seconds" on={s.showSeconds} onChange={(showSeconds) => update({ showSeconds })} />
        </Row>
        <Row id="width" label="Activity width" desc="How wide the island grows for music, timers and alerts">
          <Slider label="Activity width" min={PILL_LENGTH_MIN} max={PILL_LENGTH_MAX} value={s.pillLength} onChange={(pillLength) => update({ pillLength })} left="Narrow" right="Wide" />
        </Row>
        {s.idleBehavior !== "alwaysPill" && (
          <Row id="orb" label="Orb size">
            <Slider label="Orb size" min={44} max={56} value={s.orbSize} onChange={(orbSize) => update({ orbSize })} left="S" right="L" />
          </Row>
        )}
      </Group>
      <Group title="Media" foot="Previews that play under the pointer, muted videos and closed tabs never show. A web video you leave paused goes away after 10 minutes; music stays until you close it.">
        <Row id="media-scope" label="Show on the island" desc={MEDIA_NOTE[s.mediaScope]}>
          <Popup
            label="Show on the island"
            value={s.mediaScope}
            options={[["all", "Everything, reels and shorts too"], ["long", "Music, videos and live streams"], ["music", "Only music"]] as const}
            onChange={(mediaScope) => update({ mediaScope })}
          />
        </Row>
      </Group>
      <Group title="Motion">
        <Row id="animation" label="Animation" desc="How lively the island's springs feel">
          <Segmented value={s.animationIntensity} options={[["subtle", "Subtle"], ["balanced", "Balanced"], ["expressive", "Expressive"]] as const} onChange={(animationIntensity) => update({ animationIntensity })} />
        </Row>
      </Group>
    </>
  );
};

const MESSAGE_NOTE: Record<MessageFrequency, string> = {
  off: "FLOAT keeps to itself",
  hello: "At start, when you come back, and on holidays",
  few: "Hellos, and a word every three hours or so",
  hourly: "Hellos, and a word about once an hour",
};

const AppearancePage: React.FC = () => {
  const [s, update] = useSettings();
  return (
    <>
      <Group foot="Auto is black while docked at the top and liquid glass once you drag the island away. Glass needs Windows 11.">
        <Row id="style" label="Style">
          <Segmented value={s.visualStyle} options={[["auto", "Auto"], ["glass", "Glass"], ["black", "Black"]] as const} onChange={(visualStyle) => update({ visualStyle })} />
        </Row>
        <Row id="tint" label="Glass tint" disabled={s.visualStyle === "black"}>
          <Slider
            label="Glass tint"
            min={GLASS_TINT_MIN * 100}
            max={GLASS_TINT_MAX * 100}
            value={Math.round(s.transparency * 100)}
            onChange={(v) => update({ transparency: v / 100 })}
            left="Clear"
            right="Dark"
          />
        </Row>
      </Group>
      <Group title="Music">
        <Row id="waves" label="Music waves" desc="Glowing waves behind the player that move with the music">
          <Switch label="Music waves" on={s.musicWaves} onChange={(musicWaves) => update({ musicWaves })} />
        </Row>
      </Group>
      <Group title="Personality">
        <Row id="christmas" label="Christmas snow" desc="Soft snow on the island and a few small trees, from December 15 until New Year">
          <Switch label="Christmas snow" on={s.christmasTheme} onChange={(christmasTheme) => update({ christmasTheme })} />
        </Row>
        <Row id="newyear" label="New Year fireworks" desc="Rockets over the city on Home, fairy lights and a countdown, from December 31 to January 3">
          <button type="button" className="sw-btn" onClick={() => requestDemo("newYear")}>
            Show now
          </button>
          <Switch label="New Year fireworks" on={s.newYearTheme} onChange={(newYearTheme) => update({ newYearTheme })} />
        </Row>
        <Row id="messages" label="Friendly messages" desc={MESSAGE_NOTE[s.messageFrequency]}>
          {s.messageFrequency !== "off" && (
            <button type="button" className="sw-btn" onClick={() => requestDemo("message")}>
              Show one
            </button>
          )}
          <Popup
            label="Friendly messages"
            value={s.messageFrequency}
            options={[["off", "Off"], ["hello", "Only hellos"], ["few", "A few a day"], ["hourly", "Every hour"]] as const}
            onChange={(messageFrequency) => update({ messageFrequency })}
          />
        </Row>
        <Row id="day-recap" label="Your day in one line" desc="After 9 in the evening: tasks done, agent runs and music. On Sundays, your week. Counted on this PC only">
          <button type="button" className="sw-btn" onClick={() => requestDemo("day")}>
            Show now
          </button>
          <Switch label="Your day in one line" on={s.dayRecap} onChange={(dayRecap) => update({ dayRecap })} />
        </Row>
        <Row id="pet" label="Island pet" desc="Comes out when something goes on: dances to your music and celebrates when a build passes">
          {s.islandPet !== "off" && <AgentPet agent={s.islandPet} mood="idle" height={20} />}
          <Popup label="Island pet" value={s.islandPet} options={[["off", "Nobody"], ["claude", "The crab"], ["antigravity", "The floater"]] as const} onChange={(islandPet) => update({ islandPet })} />
        </Row>
      </Group>
    </>
  );
};

const MousePage: React.FC = () => {
  const [s, update] = useSettings();
  return (
    <>
      <Group>
        <Row id="hover" label="Open on hover" desc="Rest the pointer on the island to open it; it closes when you move away. Off: click or tap">
          <Switch label="Open on hover" on={s.openOnHover} onChange={(openOnHover) => update({ openOnHover })} />
        </Row>
        <Row id="delay" label="Hover delay" disabled={!s.openOnHover}>
          <Popup label="Hover delay" value={s.hoverDelay} options={[["short", "Quick"], ["normal", "Normal"], ["long", "Relaxed"]] as const} onChange={(hoverDelay) => update({ hoverDelay })} />
        </Row>
      </Group>
      <Group title="Scroll and click">
        <Row id="scroll" label="Scroll for volume">
          <Switch label="Scroll for volume" on={s.scrollVolume} onChange={(scrollVolume) => update({ scrollVolume })} />
        </Row>
        <Row id="skip" label="Swipe sideways to skip" desc="Scroll sideways (or Shift + scroll) for the next or previous track">
          <Switch label="Swipe sideways to skip" on={s.scrollSkip} onChange={(scrollSkip) => update({ scrollSkip })} />
        </Row>
        <Row id="middle" label="Middle-click to play or pause">
          <Switch label="Middle-click to play or pause" on={s.middleClickPlayPause} onChange={(middleClickPlayPause) => update({ middleClickPlayPause })} />
        </Row>
      </Group>
      <Group title="Touch" foot="Tap to open, flick down to open, flick up to close. Touch and hold, then drag, to move the island. Controls grow when you use a finger.">
        <></>
      </Group>
    </>
  );
};

// --- Keyboard: record your own shortcuts -----------------------------------------

const ACTIONS: [ShortcutAction, string, string][] = [
  ["open", "Open FLOAT", "Opens or closes the island from anywhere"],
  ["search", "Search", "Opens the island straight into search"],
  ["paste", "Paste from history", "Clipboard history and pinned snippets, pasted where you were typing"],
  ["text", "Copy Text from Anything", "Drag over any part of the screen to copy its text"],
  ["mic", "Mute microphone", "Mutes or unmutes your default microphone"],
];

/** "Ctrl+Alt+V" from a key event, or null while only modifiers are held. */
function accelerator(e: React.KeyboardEvent): string | null {
  if (["Control", "Alt", "Shift", "Meta"].includes(e.key)) return null;
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push("Super");
  const code = e.code;
  const key = code.startsWith("Key") ? code.slice(3) : code.startsWith("Digit") ? code.slice(5) : code;
  // A global shortcut needs Ctrl, Alt or Win (Shift alone would block typing), unless it's an F-key.
  if (!(e.ctrlKey || e.altKey || e.metaKey) && !/^F\d+$/.test(key)) return "";
  return [...parts, key].join("+");
}

const Keys: React.FC<{ label: string | null }> = ({ label }) =>
  label ? (
    <>
      {label.split("+").map((k) => (
        <span key={k} className="kbd">
          {k}
        </span>
      ))}
    </>
  ) : (
    <span style={{ color: "var(--label-3)" }}>Off</span>
  );

const ShortcutRow: React.FC<{ action: ShortcutAction; title: string; desc: string; label: string | null; onLabel: (l: string | null) => void }> = ({
  action,
  title,
  desc,
  label,
  onLabel,
}) => {
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState("");
  const ref = useRef<HTMLButtonElement>(null);

  const stop = () => {
    setRecording(false);
    pauseShortcuts(false);
  };
  const save = (accel: string | null) => {
    const s = loadSettings();
    const shortcuts = { ...s.shortcuts };
    if (accel === "default") delete shortcuts[action];
    else shortcuts[action] = accel;
    setShortcut(action, accel)
      .then((l) => {
        onLabel(l);
        setError("");
        saveSettings({ ...loadSettings(), shortcuts });
      })
      .catch((e) => setError(String(e)));
  };

  return (
    <Row id={`key-${action}`} label={title} desc={error ? <span style={{ color: "#ff3b30" }}>{error}</span> : desc}>
      <button
        ref={ref}
        type="button"
        className={`sw-keys ${recording ? "recording" : ""}`}
        onClick={() => {
          setError("");
          setRecording(true);
          pauseShortcuts(true);
        }}
        onBlur={() => recording && stop()}
        onKeyDown={(e) => {
          if (!recording) return;
          e.preventDefault();
          if (e.key === "Escape") return stop();
          if (e.key === "Backspace" || e.key === "Delete") {
            stop();
            return save(null);
          }
          const accel = accelerator(e);
          if (accel === null) return;
          if (accel === "") {
            setError("Add Ctrl, Alt or Win, so the shortcut doesn't block typing");
            return;
          }
          stop();
          save(accel);
        }}
        aria-label={`${title} shortcut`}
      >
        {recording ? "Type a shortcut…" : <Keys label={label} />}
      </button>
      <button type="button" className="sw-nav-btn" title="Use FLOAT's default" aria-label="Reset to default" onClick={() => save("default")}>
        <RotateCcw size={14} strokeWidth={2.2} />
      </button>
    </Row>
  );
};

const KeyboardPage: React.FC = () => {
  const [labels, setLabels] = useState<Partial<Record<ShortcutAction, string | null>>>({});
  useEffect(() => {
    getShortcuts().then((list) => setLabels(Object.fromEntries(list.map((s) => [s.action, s.label]))));
  }, []);
  return (
    <Group foot="Click a shortcut, then press the new keys. Backspace turns it off, Esc cancels, and the arrow puts back FLOAT's default. If another app already uses a combination, FLOAT says so and keeps the old one.">
      {ACTIONS.map(([action, title, desc]) => (
        <ShortcutRow key={action} action={action} title={title} desc={desc} label={labels[action] ?? null} onLabel={(l) => setLabels((x) => ({ ...x, [action]: l }))} />
      ))}
    </Group>
  );
};

const NotificationsPage: React.FC = () => {
  const [s, update] = useSettings();
  return (
    <>
      <Group>
        <Row id="notif-presence" label="Show notifications" desc="Banners and the unread dot in the island">
          <Switch label="Show notifications" on={s.notificationPresence} onChange={(notificationPresence) => update({ notificationPresence })} />
        </Row>
        <Row id="notif-preview" label="Preview banners" disabled={!s.notificationPresence}>
          <Switch label="Preview banners" on={s.notificationPreview} disabled={!s.notificationPresence} onChange={(notificationPreview) => update({ notificationPreview })} />
        </Row>
        <Row id="notif-content" label="Show message text" desc="Off: only the app's name" disabled={!s.notificationPresence || !s.notificationPreview}>
          <Switch label="Show message text" on={s.notificationContent} disabled={!s.notificationPresence || !s.notificationPreview} onChange={(notificationContent) => update({ notificationContent })} />
        </Row>
      </Group>
      <Group>
        <Row id="notif-list" label="Activity tab" desc="Notifications, Gmail and files each on their own tab, or all in one list">
          <Segmented value={s.singleActivityList ? "one" : "tabs"} options={[["tabs", "Separate tabs"], ["one", "One list"]] as const} onChange={(v) => update({ singleActivityList: v === "one" })} />
        </Row>
      </Group>
      <Group title="Also tell me about">
        <Row id="alert-connections" label="Connections" desc="Wi-Fi, the hotspot and who joins it, airplane mode, staying awake">
          <Switch label="Connections" on={s.connectionAlerts} onChange={(connectionAlerts) => update({ connectionAlerts })} />
        </Row>
        <Row id="alert-drives" label="USB drives" desc="Free space, Open and Eject when you plug one in">
          <Switch label="USB drives" on={s.driveAlerts} onChange={(driveAlerts) => update({ driveAlerts })} />
        </Row>
        <Row id="alert-keys" label="Caps Lock and typing language" desc="A short word when either changes">
          <Switch label="Caps Lock and typing language" on={s.keyAlerts} onChange={(keyAlerts) => update({ keyAlerts })} />
        </Row>
        <Row id="alert-screenshots" label="Screenshots" desc={s.clipboardHistory ? "Copy the text, drag it into an app or keep it in the Tray" : "Needs Clipboard history, which is off"} disabled={!s.clipboardHistory}>
          <Switch label="Screenshots" on={s.screenshotAlerts} disabled={!s.clipboardHistory} onChange={(screenshotAlerts) => update({ screenshotAlerts })} />
        </Row>
      </Group>
      <Group title="Private while sharing" foot="You still see the island. People on your call don't, and neither do screenshots or recordings. Needs Windows 10 version 2004 or newer.">
        <Row id="hide-capture" label="Hide while sharing my screen">
          <Switch label="Hide while sharing my screen" on={s.hideFromCapture} onChange={(hideFromCapture) => update({ hideFromCapture })} />
        </Row>
      </Group>
      <Group>
        <Row id="notif-windows" label="Windows notification settings" desc="Do not disturb, and which apps may notify">
          <button type="button" className="sw-btn" onClick={() => openSettingsPage("notifications")}>
            Open…
          </button>
        </Row>
      </Group>
    </>
  );
};

const ClipboardPage: React.FC = () => {
  const [s, update] = useSettings();
  const snippets = useSnippets();
  const [draft, setDraft] = useState("");
  const [cleared, setCleared] = useState(false);
  return (
    <>
      <Group foot="History stays in memory only, never on disk, and is gone when FLOAT quits. Things apps mark as private, like passwords, are never kept.">
        <Row id="clip-history" label="Clipboard history">
          <Switch label="Clipboard history" on={s.clipboardHistory} onChange={(clipboardHistory) => update({ clipboardHistory })} />
        </Row>
        <Row id="clip-clear" label="Clear history">
          <button
            type="button"
            className="sw-btn"
            onClick={() => {
              clearClipboardHistory();
              setCleared(true);
            }}
          >
            {cleared ? "Cleared" : "Clear"}
          </button>
        </Row>
      </Group>
      <Group title="Pinned snippets" foot="Pinned text stays at the top of the paste picker, even after a restart. Pin from the picker with Ctrl+P, or add one here.">
        {snippets.map((snip) => (
          <Row key={snip.id} label={<span style={{ whiteSpace: "pre-wrap" }}>{snip.text.length > 140 ? `${snip.text.slice(0, 140)}…` : snip.text}</span>}>
            <button type="button" className="sw-nav-btn" aria-label="Unpin" title="Unpin" onClick={() => snippetList.unpin(snip.id)}>
              <Trash2 size={14} strokeWidth={2.2} />
            </button>
          </Row>
        ))}
        <Row id="snippet-add" label={<input className="sw-field" style={{ width: "100%" }} value={draft} placeholder="New snippet, e.g. your email address" onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === "Enter" && draft.trim() && (snippetList.pin(draft), setDraft(""))} aria-label="New snippet" />}>
          <button
            type="button"
            className="sw-btn"
            disabled={!draft.trim()}
            onClick={() => {
              snippetList.pin(draft);
              setDraft("");
            }}
          >
            Add
          </button>
        </Row>
      </Group>
    </>
  );
};

/** Whether a calendar link works, or why not. */
const CalendarStatus: React.FC<{ feed?: CalendarFeedConfig }> = ({ feed }) => {
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    setStatus(null);
    if (!feed) return;
    const birthdays = feed.id === "birthdays";
    let cancelled = false;
    setStatus({ ok: true, text: "Checking the link…" });
    getCalendarEvents([feed])
      .then((events) => {
        if (cancelled) return;
        const next = events.find((e) => birthdays || isAppointment(e));
        setStatus({
          ok: true,
          text: next
            ? `Connected · next: ${next.title}, ${new Date(next.start).toLocaleString(undefined, birthdays ? { weekday: "short", day: "numeric", month: "short" } : { weekday: "short", hour: "numeric", minute: "2-digit" })}`
            : birthdays ? "Connected · no birthdays in the next year" : "Connected · no upcoming meetings in the next 30 days",
        });
      })
      .catch((e) => !cancelled && setStatus({ ok: false, text: String(e) }));
    return () => {
      cancelled = true;
    };
  }, [feed?.url]);
  return status ? <span className={`sw-status ${status.ok ? "ok" : "error"}`}>{status.text}</span> : null;
};

/** The match it found, or that there is none. */
const ScoreStatus: React.FC<{ sport: string; team: string }> = ({ sport, team }) => {
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    setStatus(null);
    if (sport === "off" || !team) return;
    let cancelled = false;
    getScore(sport, team)
      .then((m) => !cancelled && setStatus({ ok: true, text: m ? `${scoreLine(m)}${m.summary ? ` · ${m.summary}` : ""}` : `No match of ${team} right now` }))
      .catch(() => !cancelled && setStatus({ ok: false, text: "Couldn't reach the scoreboard" }));
    return () => {
      cancelled = true;
    };
  }, [sport, team]);
  return status ? <span className={`sw-status ${status.ok ? "ok" : "error"}`}>{status.text}</span> : null;
};

const CalendarPage: React.FC = () => {
  const [s, update] = useSettings();
  const [copied, setCopied] = useState(false);
  const main = feedOf(s.calendarFeeds, "main");
  const birthdays = feedOf(s.calendarFeeds, "birthdays");
  return (
    <>
      <Group title="Calendar" foot="In Google Calendar: Settings › your calendar › Integrate calendar › Secret address in iCal format. Outlook and iCloud have one too. FLOAT downloads it to show your next event.">
        <Row id="calendar" label="Calendar link" desc={<CalendarStatus feed={main} />}>
          <Field label="Calendar link" value={main?.url ?? ""} placeholder="https://…/basic.ics" onCommit={(calendarUrl) => update({ calendarUrl, calendarFeeds: withLink(s.calendarFeeds, "main", calendarUrl) })} />
        </Row>
        <Row id="meetings" label="Meeting countdown" desc="Your next meeting in the island 10 minutes before, with Join for Teams, Zoom and Meet">
          <Switch label="Meeting countdown" on={s.meetingAlerts} onChange={(meetingAlerts) => update({ meetingAlerts })} />
        </Row>
        <Row id="travel" label="Trains and flights" desc="Told the evening before an early one and on the day, then counted down for the last hour. By the calendar: FLOAT doesn't know about delays">
          <Switch label="Trains and flights" on={s.travelAlerts} onChange={(travelAlerts) => update({ travelAlerts })} />
        </Row>
      </Group>
      <Group
        title="Google birthdays"
        foot="Google leaves birthdays out of the calendar link, so a small script of your own passes them on. It only reads. Copy the script and paste it over what's in the page that opens. Next to Services press +, pick Google Calendar API and Add. Then Deploy › New deployment › Web app, with access for Anyone, and paste the Web app URL here. Like the calendar link, that URL is a secret: whoever has it can see the birthdays."
      >
        <Row id="birthdays-script" label="Birthdays script" desc="Copies it and opens Google Apps Script">
          <button
            type="button"
            className="sw-btn"
            onClick={() =>
              navigator.clipboard
                .writeText(birthdaysScript)
                .then(() => {
                  setCopied(true);
                  return openUrl("https://script.google.com/home/projects/create");
                })
                .catch(() => {})
            }
          >
            {copied ? "Copied" : "Copy script"}
          </button>
        </Row>
        <Row id="birthdays" label="Birthdays link" desc={<CalendarStatus feed={birthdays} />}>
          <Field label="Birthdays link" value={birthdays?.url ?? ""} placeholder="https://script.google.com/…/exec" onCommit={(url) => update({ calendarFeeds: withLink(s.calendarFeeds, "birthdays", url) })} />
        </Row>
      </Group>
      <Group title="Live scores" foot="Asks ESPN's public scoreboard for the sport's matches while this is on; which team you follow stays on this PC. ESPN can change it without notice, so scores may stop working one day.">
        <Row id="score-sport" label="Sport">
          <Popup label="Sport" value={s.scoreSport} options={[["off", "Off"], ["cricket", "Cricket"], ["soccer", "Football"]] as const} onChange={(scoreSport) => update({ scoreSport })} />
        </Row>
        <Row id="score-team" label="Team" desc={<ScoreStatus sport={s.scoreSport} team={s.scoreTeam} />} disabled={s.scoreSport === "off"}>
          <Field label="Team" width={200} value={s.scoreTeam} placeholder="e.g. India" onCommit={(scoreTeam) => update({ scoreTeam })} />
        </Row>
      </Group>
      <Group title="Weather" foot="Sends your city name to open-meteo.com. Without a city, ip-api.com or freeipapi.com finds it from your IP address.">
        <Row id="weather" label="Show weather on Home">
          <Switch label="Show weather" on={s.weatherEnabled} onChange={(weatherEnabled) => update({ weatherEnabled })} />
        </Row>
        <Row id="city" label="City" disabled={!s.weatherEnabled}>
          <Field
            label="City"
            width={200}
            value={s.weatherCity}
            placeholder="e.g. Bengaluru"
            onCommit={(weatherCity) =>
              update({ weatherCity, weatherLat: null, weatherLon: null, weatherRegion: "", weatherCountry: "" })
            }
          />
        </Row>
        <Row id="units" label="Units" disabled={!s.weatherEnabled}>
          <Segmented value={s.weatherFahrenheit ? "f" : "c"} options={[["c", "°C"], ["f", "°F"]] as const} onChange={(v) => update({ weatherFahrenheit: v === "f" })} />
        </Row>
      </Group>
    </>
  );
};

const PrivacyPage: React.FC = () => {
  const [s, update] = useSettings();
  return (
    <>
      <Group foot="Everything else (search, clipboard, tasks, notes, Copy Text) works only on your PC. FLOAT has no account and no analytics.">
        <Row id="p-weather" label="Weather" desc="Your city name, to open-meteo.com. Without a city, a location service finds it from your IP address">
          <Switch label="Weather" on={s.weatherEnabled} onChange={(weatherEnabled) => update({ weatherEnabled })} />
        </Row>
        <Row id="p-lyrics" label="Synced lyrics" desc="The song title and artist, to lrclib.net">
          <Switch label="Synced lyrics" on={s.syncedLyrics} onChange={(syncedLyrics) => update({ syncedLyrics })} />
        </Row>
        <Row id="p-updates" label="Check for updates" desc="Asks GitHub for the latest version number, once a day">
          <Switch label="Check for updates" on={s.autoUpdateCheck} onChange={(autoUpdateCheck) => update({ autoUpdateCheck })} />
        </Row>
        <Row id="p-calendar" label="Calendar" desc={s.calendarFeeds.length > 0 ? "Downloads your calendar from the links you added" : "Off until you add a calendar link"} />
        <Row id="p-scores" label="Live scores" desc={s.scoreSport === "off" ? "Off until you pick a sport" : "Asks ESPN for the matches of your sport, not for your team"} />
      </Group>
    </>
  );
};

// Opened from the tray's "Check for Updates…": check on arrival.
let pendingCheck = false;
export const requestUpdateCheck = () => (pendingCheck = true);

const UpdatesPage: React.FC = () => {
  const [s, update] = useSettings();
  const [version, setVersion] = useState("");
  const [state, setState] = useState<{ step: "idle" | "checking" | "checked" | "downloading" | "opened" | "error"; info?: UpdateInfo; text?: string; percent?: number }>({ step: "idle" });
  useEffect(() => {
    import("@tauri-apps/api/app").then(({ getVersion }) => getVersion()).then(setVersion).catch(() => {});
    const un = subscribeToUpdateProgress(({ received, total }) => setState((x) => (x.step === "downloading" ? { ...x, percent: Math.round((received / Math.max(1, total)) * 100) } : x)));
    if (pendingCheck) {
      pendingCheck = false;
      check();
    }
    return () => {
      un.then((fn) => fn()).catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const check = () => {
    setState({ step: "checking" });
    checkForUpdate()
      .then((info) => {
        saveUpdateCheck({ latest: info.latest });
        setState({ step: "checked", info });
      })
      .catch((e) => setState({ step: "error", text: String(e) }));
  };
  const install = (info: UpdateInfo) => {
    setState({ step: "downloading", info, percent: 0 });
    installUpdate()
      .then(() => setState({ step: "opened", info }))
      .catch((e) => setState({ step: "error", info, text: String(e) }));
  };
  const status =
    state.step === "checking"
      ? "Checking…"
      : state.step === "checked"
      ? state.info!.available
        ? `FLOAT ${state.info!.latest} is available`
        : "FLOAT is up to date"
      : state.step === "downloading"
      ? `Downloading… ${state.percent ?? 0}%`
      : state.step === "opened"
      ? "The installer is open"
      : state.step === "error"
      ? state.text
      : `You have FLOAT ${version}`;
  return (
    <>
      <Group>
        <Row id="u-now" label={status} desc={state.step === "checked" && state.info?.available ? <a onClick={link(state.info.page)} style={{ color: "var(--accent)", cursor: "pointer" }}>Release notes</a> : `Version ${version}`}>
          {state.step === "checked" && state.info?.available ? (
            <button type="button" className="sw-btn primary" onClick={() => install(state.info!)}>
              Update now
            </button>
          ) : (
            <button type="button" className="sw-btn" disabled={state.step === "checking" || state.step === "downloading"} onClick={check}>
              Check now
            </button>
          )}
        </Row>
      </Group>
      <Group foot="Once a day FLOAT asks GitHub for the latest version number and offers it in the island. Nothing about you is sent.">
        <Row id="u-auto" label="Check automatically">
          <Switch label="Check automatically" on={s.autoUpdateCheck} onChange={(autoUpdateCheck) => update({ autoUpdateCheck })} />
        </Row>
      </Group>
    </>
  );
};

/** A shareable report: versions, settings switches, recent errors. No personal content. */
async function copyDiagnostics(): Promise<void> {
  const s = loadSettings();
  const ui = [
    `Screen: ${screen.width}x${screen.height} @ ${Math.round(devicePixelRatio * 100)}%, language ${navigator.language}`,
    `Island: ${s.islandShape}, ${s.visualStyle}, idle ${s.idleBehavior}, hover ${s.openOnHover ? s.hoverDelay : "off"}`,
    `Notifications: ${s.notificationPresence ? "on" : "off"}`,
    `Online features: weather ${s.weatherEnabled ? "on" : "off"}, calendar ${s.calendarFeeds.length > 0 ? "linked" : "none"}, lyrics ${s.syncedLyrics ? "on" : "off"}, scores ${s.scoreSport}, update check ${s.autoUpdateCheck ? "on" : "off"}`,
    `Changed shortcuts: ${Object.keys(s.shortcuts).join(", ") || "none"}`,
  ].join("\n");
  const report = await invoke<string>("diagnostics", { ui });
  await navigator.clipboard.writeText(report);
}

const SetupBadge: React.FC<{ ok: boolean; label?: string }> = ({ ok, label }) => (
  <span className={`sw-status ${ok ? "ok" : ""}`} style={{ marginRight: 8, whiteSpace: "nowrap" }}>
    {label ?? (ok ? "Connected" : "Pending")}
  </span>
);

/** An agent's name with its own mark. */
const AgentLabel: React.FC<{ agent: AgentId; children: React.ReactNode }> = ({ agent, children }) => (
  <span className={`sw-agent agent-${agent}`}>
    <span className="sw-agent-tile">
      <AgentIcon agent={agent} size={15} />
    </span>
    {children}
  </span>
);

const GmailLabel: React.FC = () => (
  <span className="sw-agent">
    <GmailIcon size={18} />
    Gmail
  </span>
);

const SetupGuidePage: React.FC = () => {
  const [s] = useSettings();
  const [bridge, setBridge] = useState<BridgeInfo | null>(null);
  const [mail, setMail] = useState<MailStatus | null>(null);
  const [notifAccess, setNotifAccess] = useState<boolean | null>(null);
  const [filesMsg, setFilesMsg] = useState<string | null>(null);
  const [btReady, setBtReady] = useState<boolean | null>(null);
  const [wifiReady, setWifiReady] = useState<boolean | null>(null);
  const [copiedScript, setCopiedScript] = useState(false);

  const refreshAll = () => {
    getBridgeInfo().then(setBridge);
    getMail().then(setMail);
    getNotificationAccess().then(setNotifAccess);
    getConnectivity().then((c) => {
      if (c) {
        setBtReady(c.bluetooth.available);
        setWifiReady(c.wifi.available);
      }
    });
  };

  // Every step happens in another window (Chrome, Windows Settings, a
  // browser), so coming back here is when something may have changed.
  useEffect(() => {
    refreshAll();
    window.addEventListener("focus", refreshAll);
    return () => window.removeEventListener("focus", refreshAll);
  }, []);

  const hasCalendar = Boolean(s.calendarUrl.trim() || s.calendarFeeds.some((f) => f.enabled && f.url.trim()));
  const copyTaskCommand = async () => {
    try {
      const dir = await saveCompanionFiles(false);
      await navigator.clipboard.writeText(
        `powershell -ExecutionPolicy Bypass -File "${dir}\\float-task.ps1" -Id build -Title "My build" -Status running -Progress 0.5`
      );
      setCopiedScript(true);
      setTimeout(() => setCopiedScript(false), 2000);
    } catch (e) {
      setFilesMsg(String(e));
    }
  };

  return (
    <>
      <Group
        title="1. Windows Permissions"
        foot="Notifications, Wi-Fi scanning, and direct Bluetooth audio controls use native Windows APIs locally."
      >
        <Row
          id="setup-win-notifs"
          label="Read notifications"
          desc={
            <SetupBadge
              ok={notifAccess === true && s.notificationPresence}
              label={
                notifAccess === false
                  ? "Pending: allow FLOAT under Privacy & security › Notifications"
                  : !s.notificationPresence
                  ? "Off in FLOAT's Notifications settings"
                  : notifAccess
                  ? "Allowed"
                  : "Checking…"
              }
            />
          }
        >
          <button type="button" className="sw-btn" onClick={() => openSettingsPage(notifAccess === false ? "privacy-notifications" : "notifications")}>
            Open…
          </button>
        </Row>
        <Row
          id="setup-win-radios"
          label="Wi-Fi & Bluetooth radios"
          desc={
            <span className="sw-status">
              Wi-Fi: {wifiReady == null ? "…" : wifiReady ? "Ready" : "Unavailable"} · Bluetooth:{" "}
              {btReady == null ? "…" : btReady ? "Ready" : "Unavailable"}
            </span>
          }
        >
          <button type="button" className="sw-btn" onClick={refreshAll}>
            Recheck
          </button>
        </Row>
      </Group>

      <Group
        title="2. Browser Extension"
        foot="Loading it is the whole setup: it links to FLOAT by itself. It adds your media tabs, live streams, downloads with pause and resume, and unread Gmail. Works in Chrome, Edge and Brave, and only talks to FLOAT on this PC."
      >
        <Row
          id="setup-ext-files"
          label="Get the extension"
          desc={filesMsg ?? "In chrome://extensions turn on Developer mode, choose Load unpacked and pick the chrome-extension folder"}
        >
          <button
            type="button"
            className="sw-btn"
            onClick={() =>
              saveCompanionFiles(true)
                .then((dir) => setFilesMsg(`Saved in ${dir}. Keep that folder: the browser runs the extension from it.`))
                .catch((e) => setFilesMsg(String(e)))
            }
          >
            Open folder…
          </button>
        </Row>
        <Row
          id="setup-ext-status"
          label="Link with your browser"
          desc={
            <SetupBadge
              ok={Boolean(bridge?.extensionConnected)}
              label={
                bridge?.extensionConnected
                  ? `Connected · ${bridge.activeTabCount} media tab${bridge.activeTabCount === 1 ? "" : "s"}`
                  : bridge?.running
                  ? "Pending: waiting for the extension"
                  : "Port 47823 is taken by another program; close it and restart FLOAT"
              }
            />
          }
        >
          <button type="button" className="sw-btn" onClick={refreshAll}>
            Check
          </button>
        </Row>
        <Row
          id="setup-gmail-status"
          label={<GmailLabel />}
          desc={
            <SetupBadge
              ok={Boolean(mail?.signedIn)}
              label={
                mail?.signedIn
                  ? `Connected · ${mail.unreadCount} unread`
                  : mail?.checked
                  ? "Pending: sign in to Gmail in that browser"
                  : "Comes with the extension: no key or password needed"
              }
            />
          }
        />
      </Group>

      <Group
        title="3. AI Agents & Builds"
        foot="FLOAT follows Antigravity's and Claude Code's own activity folders on this PC. The command is for other builds: run it with -Status running, then done or failed."
      >
        <Row
          id="setup-agy-status"
          label={<AgentLabel agent="antigravity">Antigravity</AgentLabel>}
          desc={
            <SetupBadge
              ok={Boolean(bridge?.antigravityFound)}
              label={bridge?.antigravityFound ? "Connected: tasks show up on their own" : "Not found on this PC. Restart FLOAT after installing it"}
            />
          }
        />
        <Row
          id="setup-claude-status"
          label={<AgentLabel agent="claude">Claude Code</AgentLabel>}
          desc={
            <SetupBadge
              ok={Boolean(bridge?.claudeFound)}
              label={bridge?.claudeFound ? "Connected: tasks show up on their own" : "Not found on this PC. Restart FLOAT after installing it"}
            />
          }
        />
        <Row
          id="setup-build-cmd"
          label={<AgentLabel agent="build">Your own builds</AgentLabel>}
          desc={bridge?.lastTaskSeenMs ? "Receiving updates from your scripts" : "Optional: report progress from any script"}
        >
          <button
            type="button"
            className="sw-btn"
            onClick={copyTaskCommand}
          >
            {copiedScript ? "Copied" : "Copy command"}
          </button>
        </Row>
      </Group>

      <Group title="4. Calendar & Weather">
        <Row
          id="setup-cal"
          label="Calendar feed"
          desc={<SetupBadge ok={hasCalendar} label={hasCalendar ? "Configured" : "Optional"} />}
        >
          <button type="button" className="sw-btn" onClick={() => emit("settings-section", "calendar")}>
            Open…
          </button>
        </Row>
        <Row
          id="setup-wx"
          label="Weather"
          desc={<SetupBadge ok={s.weatherEnabled} label={s.weatherEnabled ? s.weatherCity || "Auto location" : "Optional"} />}
        >
          <button type="button" className="sw-btn" onClick={() => emit("settings-section", "calendar")}>
            Open…
          </button>
        </Row>
      </Group>
    </>
  );
};

const DemoButtons: React.FC<{ kinds: [DemoKind, string][] }> = ({ kinds }) => (
  <span style={{ display: "flex", gap: 6 }}>
    {kinds.map(([kind, label]) => (
      <button key={kind} type="button" className="sw-btn" onClick={() => requestDemo(kind)}>
        {label}
      </button>
    ))}
  </span>
);

/** Every live feature and what it is doing right now. */
/** Opt-in: this one changes a file of Claude Code's. */
const ClaudeAsks: React.FC = () => {
  const [on, setOn] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    getClaudeHook().then(setOn).catch(() => setOn(false));
  }, []);
  return (
    <Group
      title="Answer Claude from the island"
      foot="Adds one entry to Claude Code's own settings (.claude\settings.json in your user folder) that sends its permission questions to FLOAT on this PC, and keeps a copy of the file as it was. Turning this off takes the entry out again. Without an answer within a minute, or with FLOAT closed, Claude asks in its own window. Allow lets Claude do what the island shows, so read it first."
    >
      <Row id="claude-asks" label="Allow or deny from the island" desc={error ? <span className="sw-status error">{error}</span> : "When Claude Code asks whether it may run a command or change a file"}>
        <Switch
          label="Allow or deny from the island"
          on={!!on}
          disabled={on === null}
          onChange={(next) => {
            setError(null);
            setClaudeHook(next).then(setOn).catch((e) => setError(String(e)));
          }}
        />
      </Row>
    </Group>
  );
};

const LiveStatusPage: React.FC = () => {
  const [s] = useSettings();
  const [bridge, setBridge] = useState<BridgeInfo | null>(null);
  const [notifAccess, setNotifAccess] = useState<boolean | null>(null);
  const [tasks, setTasks] = useState<AntigravityTaskItem[]>([]);
  const [downloads, setDownloads] = useState<ChromeDownloadItem[]>([]);
  const [mail, setMail] = useState<MailStatus | null>(null);

  useEffect(() => {
    const check = () => {
      getBridgeInfo().then(setBridge);
      getNotificationAccess().then(setNotifAccess);
    };
    check();
    getAntigravityTasks().then(setTasks);
    getChromeDownloads().then(setDownloads);
    getMail().then(setMail);
    const unlisten = [subscribeToAntigravityTasks(setTasks), subscribeToChromeDownloads(setDownloads), subscribeToMail(setMail)];
    const timer = setInterval(check, 5000);
    return () => {
      clearInterval(timer);
      unlisten.forEach((u) => u.then((fn) => fn()));
    };
  }, []);

  const agentRow = (id: string, label: string, agent: AgentId, found: boolean | undefined) => {
    const mine = tasks.filter((t) => agentOf(t.id) === agent);
    const running = mine.filter((t) => t.status === "running");
    return (
      <Row
        id={id}
        label={<AgentLabel agent={agent}>{label}</AgentLabel>}
        desc={
          <SetupBadge
            ok={Boolean(found)}
            label={!found ? "Not found on this PC" : running.length > 0 ? `${running.length} running` : "Ready: nothing running"}
          />
        }
      >
        <span className="sw-live-runs">
          {running.map((t) => (
            <span key={t.id} title={t.detail ?? undefined}>
              {t.steps.length > 0 && `Step ${Math.min(t.steps.length, t.steps.filter((x) => x.status === "completed").length + 1)} of ${t.steps.length} · `}
              <Elapsed since={t.startedAt} />
              {t.startedAt !== null && " · "}
              {t.title}
            </span>
          ))}
        </span>
        {running.length > 0 && <AgentPet agent={agent} height={24} />}
      </Row>
    );
  };
  const linked = Boolean(bridge?.extensionConnected);
  const active = downloads.filter((d) => d.state === "in_progress" || d.state === "paused");
  const ownBuilds = tasks.filter((t) => t.status === "running" && agentOf(t.id) === "build");

  return (
    <>
      <Group title="Try it" foot="Plays a sample on the island with made-up work, to see how each one looks. The download leaves a small text file in Downloads, so you can try Open. To test the real thing, copy a big folder or download a file.">
        <Row id="try-agents" label="Agents and builds" desc="About 12 seconds: four steps, then done">
          <DemoButtons kinds={[["claude", "Claude"], ["antigravity", "Antigravity"], ["build", "Build"]]} />
        </Row>
        <Row id="try-files" label="Downloads and files" desc="About 10 seconds each, from start to finish">
          <DemoButtons kinds={[["download", "Download"], ["extract", "Extract"], ["copy", "Copy"], ["move", "Move"]]} />
        </Row>
      </Group>
      <ClaudeAsks />
      <Group title="Agents & Builds" foot="Their steps are in the island's Agents tab.">
        {agentRow("live-claude", "Claude Code", "claude", bridge?.claudeFound)}
        {agentRow("live-agy", "Antigravity", "antigravity", bridge?.antigravityFound)}
        <Row
          id="live-builds"
          label={<AgentLabel agent="build">Your own builds</AgentLabel>}
          desc={
            <SetupBadge
              ok={ownBuilds.length > 0}
              label={ownBuilds.length > 0 ? ownBuilds.map((t) => t.title).join(", ") : "Nothing reporting"}
            />
          }
        />
      </Group>
      <Group title="Browser">
        <Row
          id="live-ext"
          label="Extension"
          desc={<SetupBadge ok={linked} label={linked ? "Linked" : bridge?.running === false ? "Another program uses port 47823" : "Not linked"} />}
        >
          <button type="button" className="sw-btn" onClick={() => emit("settings-section", "setup")}>
            Setup…
          </button>
        </Row>
        <Row
          id="live-media"
          label="Media tabs"
          desc={<SetupBadge ok={linked} label={linked ? `${bridge?.activeTabCount ?? 0} with sound` : "Needs the extension"} />}
        />
        <Row
          id="live-downloads"
          label="Downloads"
          desc={
            <SetupBadge
              ok={linked}
              label={!linked ? "Needs the extension" : active.length > 0 ? `${active.length} in progress: ${active.map((d) => d.name).join(", ")}` : "Ready: nothing downloading"}
            />
          }
        />
        <Row
          id="live-mail"
          label={<GmailLabel />}
          desc={
            <SetupBadge
              ok={linked && Boolean(mail?.signedIn)}
              label={!linked ? "Needs the extension" : mail?.signedIn ? `${mail.unreadCount} unread` : mail?.checked ? "Not signed in to Gmail in that browser" : "Checking…"}
            />
          }
        />
      </Group>
      <Group title="Windows">
        <Row
          id="live-notifs"
          label="Notifications"
          desc={
            <SetupBadge
              ok={notifAccess === true && s.notificationPresence}
              label={notifAccess === false ? "Windows doesn't let FLOAT read them" : !s.notificationPresence ? "Off in FLOAT's settings" : notifAccess ? "Listening" : "Checking…"}
            />
          }
        />
      </Group>
    </>
  );
};

const PerformancePage: React.FC = () => (
  <>
    <MemoryGraph />
    <div className="sw-group-foot">
      Everything FLOAT runs, counted as Task Manager does. This window adds to it while it's open, and so does the island's panel. Measured twice a minute, kept for a day in memory only, and it starts again when FLOAT does.
    </div>
  </>
);

const AboutPage: React.FC = () => {
  const [version, setVersion] = useState("");
  const [copied, setCopied] = useState<"idle" | "ok" | "error">("idle");
  useEffect(() => {
    import("@tauri-apps/api/app").then(({ getVersion }) => getVersion()).then(setVersion).catch(() => {});
  }, []);
  return (
    <>
      <div style={{ textAlign: "center", padding: "18px 0 8px" }}>
        <div style={{ width: 120, height: 34, margin: "0 auto", borderRadius: 17, background: "#000", boxShadow: "0 0 0 0.5px rgba(255,255,255,.2), 0 10px 30px rgba(0,0,0,.25)" }} />
        <div style={{ fontSize: 26, fontWeight: 800, letterSpacing: "-0.04em", marginTop: 16 }}>FLOAT</div>
        <div style={{ color: "var(--label-2)", marginTop: 4 }}>The Dynamic Island for Windows · Version {version}</div>
      </div>
      <Group>
        <Row id="a-whatsnew" label="What's new" desc="View the feature highlights in the island or on GitHub">
          <span style={{ display: "flex", gap: 6 }}>
            <button type="button" className="sw-btn primary" onClick={() => emit("open-whats-new").catch(() => {})}>
              Open in island
            </button>
            <button type="button" className="sw-btn" onClick={link(`https://github.com/01MASTERS/FLOAT/releases/tag/v${version}`)}>
              GitHub…
            </button>
          </span>
        </Row>
        <Row id="a-source" label="Source code" desc="Free and open source on GitHub">
          <button type="button" className="sw-btn" onClick={link("https://github.com/01MASTERS/FLOAT")}>
            GitHub…
          </button>
        </Row>
        <Row id="a-feedback" label="Feedback and bugs">
          <button type="button" className="sw-btn" onClick={link("https://github.com/01MASTERS/FLOAT/issues")}>
            Report…
          </button>
        </Row>
      </Group>
      <Group title="Troubleshooting" foot="The report has FLOAT's version, your Windows version and displays, which settings are on, and recent errors. Never your notes, tasks, clipboard or calendar link, and your Windows user name is hidden. FLOAT doesn't send it anywhere; you paste it where you choose.">
        <Row
          id="a-diagnostics"
          label="Copy diagnostics"
          desc={
            copied === "ok" ? (
              <span className="sw-status ok">Copied. Paste it into an email or a GitHub issue</span>
            ) : copied === "error" ? (
              <span className="sw-status error">Couldn't build the report</span>
            ) : (
              "A short report to include when something goes wrong"
            )
          }
        >
          <button
            type="button"
            className="sw-btn"
            onClick={() =>
              copyDiagnostics()
                .then(() => setCopied("ok"))
                .catch(() => setCopied("error"))
            }
          >
            Copy
          </button>
        </Row>
        <Row id="a-log" label="Log file" desc="Errors FLOAT has run into, kept on this PC">
          <button type="button" className="sw-btn" onClick={() => invoke("reveal_logs").catch(() => {})}>
            Show in Explorer
          </button>
        </Row>
      </Group>
      <div className="sw-group-foot" style={{ textAlign: "center", marginTop: 16 }}>
        Made by Sahaj Alatage, with Claude.
      </div>
    </>
  );
};

// --- Registry ----------------------------------------------------------------------

export const SECTIONS: Section[][] = [
  [
    { id: "general", title: "General", blurb: "Your name, startup, your data and backups.", Icon: Settings2, tile: ["#9a9aa1", "#6e6e75"], Page: GeneralPage, rows: [["name", "Your name", "user hello greeting call me"], ["autostart", "Open at login", "startup boot launch"], ["fullscreen", "Hide in full screen", "games"], ["downloads", "Downloads and file progress", "nearby share copy move extract zip"], ["export", "Back up everything", "export backup save data"], ["import", "Restore from a backup", "import restore"], ["backups", "Daily backups", "backup folder"], ["reset", "Reset all settings", "defaults"]] },
    { id: "setup", title: "Setup Guide", blurb: "Permissions, the browser extension and your AI agents.", Icon: Compass, tile: ["#30d158", "#1f9d45"], Page: SetupGuidePage, rows: [["setup-win-notifs", "Windows permissions"], ["setup-ext-files", "Get the Chrome extension", "companion install download"], ["setup-ext-status", "Chrome extension link", "connected"], ["setup-gmail-status", "Gmail", "unread mail"], ["setup-agy-status", "Antigravity tasks", "ai agent"], ["setup-claude-status", "Claude Code tasks", "ai agent"], ["setup-build-cmd", "Your own builds", "script progress"], ["setup-cal", "Calendar setup"], ["setup-wx", "Weather setup"]] },
    { id: "status", title: "Live Status", blurb: "What each live feature is doing right now.", Icon: Activity, tile: ["#ff9f0a", "#ff6b00"], Page: LiveStatusPage, rows: [["try-agents", "Try agents and builds", "sample demo test mock preview"], ["try-files", "Try downloads and files", "sample demo test mock preview zip copy move"], ["claude-asks", "Answer Claude from the island", "permission allow deny approve hook"], ["live-claude", "Claude Code status", "ai agent running build"], ["live-agy", "Antigravity status", "ai agent running build"], ["live-builds", "Your own builds status"], ["live-ext", "Extension status", "chrome linked"], ["live-media", "Media tabs"], ["live-downloads", "Downloads status"], ["live-mail", "Gmail status"], ["live-notifs", "Notifications status"]] },
    { id: "island", title: "Island", blurb: "Its shape, size and motion.", Icon: IslandGlyph, tile: ["#3a3a3c", "#000000"], Page: IslandPage, rows: [["shape", "Shape", "notch pill"], ["idle", "When idle", "orb"], ["autohide", "Hide the island", "auto-hide pill notch disappear instant seconds top center reveal always visible"], ["clock", "Show the time", "clock date"], ["seconds", "Show seconds", "clock time"], ["width", "Activity width", "size"], ["orb", "Orb size"], ["media-scope", "Which media to show", "youtube shorts reels instagram video live stream music spotify player"], ["animation", "Animation", "spring motion"]] },
    { id: "appearance", title: "Appearance", blurb: "Black, glass, music waves and a bit of fun.", Icon: Palette, tile: ["#5e9bff", "#2a5cff"], Page: AppearancePage, rows: [["style", "Style", "glass black auto"], ["tint", "Glass tint", "transparency"], ["waves", "Music waves", "visualizer glow"], ["christmas", "Christmas snow", "holiday tree winter festive theme"], ["newyear", "New Year fireworks", "holiday party 2027 countdown festive theme"], ["messages", "Friendly messages", "hello greeting startup fun frequency how often reminders"], ["day-recap", "Your day in one line", "recap summary week sunday evening"], ["pet", "Island pet", "crab animal dance sleep fun"]] },
  ],
  [
    { id: "mouse", title: "Mouse & Touch", blurb: "Hover, scroll, click and touch.", Icon: MousePointer2, tile: ["#4fb3ff", "#0a84ff"], Page: MousePage, rows: [["hover", "Open on hover"], ["delay", "Hover delay"], ["scroll", "Scroll for volume"], ["skip", "Swipe sideways to skip", "track"], ["middle", "Middle-click to play or pause"]] },
    { id: "keyboard", title: "Keyboard", blurb: "Shortcuts that work from anywhere.", Icon: Keyboard, tile: ["#a3a3aa", "#76767d"], Page: KeyboardPage, rows: [["key-open", "Open FLOAT shortcut", "hotkey"], ["key-search", "Search shortcut", "hotkey"], ["key-paste", "Paste shortcut", "hotkey clipboard"], ["key-text", "Copy Text shortcut", "hotkey ocr"], ["key-mic", "Mute microphone shortcut", "hotkey mic"]] },
  ],
  [
    { id: "notifications", title: "Notifications", blurb: "Banners and the unread dot.", Icon: Bell, tile: ["#ff6961", "#ff3b30"], Page: NotificationsPage, rows: [["notif-presence", "Show notifications"], ["notif-preview", "Preview banners"], ["notif-content", "Show message text", "privacy"], ["notif-list", "Activity tab", "separate tabs single combined list gmail downloads"], ["alert-connections", "Connection alerts", "wifi hotspot airplane mode tethering"], ["alert-drives", "USB drives", "eject stick pen drive safely remove"], ["alert-keys", "Caps Lock and typing language", "keyboard layout input"], ["alert-screenshots", "Screenshots", "snipping tool capture"], ["hide-capture", "Hide while sharing my screen", "privacy screen share meeting record"], ["notif-windows", "Windows notification settings", "do not disturb"]] },
    { id: "clipboard", title: "Clipboard", blurb: "History and pinned snippets.", Icon: ClipboardList, tile: ["#ffb340", "#ff9500"], Page: ClipboardPage, rows: [["clip-history", "Clipboard history"], ["clip-clear", "Clear history"], ["snippet-add", "Pinned snippets", "pin paste"]] },
    { id: "calendar", title: "Calendar & Weather", blurb: "Your next meeting and the weather on Home.", Icon: CalendarDays, tile: ["#ff6961", "#e0352b"], Page: CalendarPage, rows: [["calendar", "Calendar link", "ics google outlook"], ["birthdays", "Birthdays link", "google birthday script"], ["meetings", "Meeting countdown", "join teams zoom meet"], ["travel", "Trains and flights", "trip travel departure bus"], ["score-sport", "Live scores", "cricket football soccer sport"], ["score-team", "Team", "cricket football india"], ["weather", "Show weather"], ["city", "City"], ["units", "Units", "celsius fahrenheit"]] },
  ],
  [
    { id: "privacy", title: "Privacy", blurb: "What stays on your PC, and what doesn't.", Icon: Hand, tile: ["#5ea9ff", "#1f6fff"], Page: PrivacyPage, rows: [["p-weather", "Weather privacy"], ["p-lyrics", "Synced lyrics"], ["p-updates", "Update check"], ["p-calendar", "Calendar privacy"], ["p-scores", "Live scores privacy"]] },
    { id: "performance", title: "Performance", blurb: "How light FLOAT is on your PC.", Icon: ChartArea, tile: ["#5ad1c8", "#1fa39a"], Page: PerformancePage, rows: [["memory", "Memory use", "ram graph chart usage stats megabytes resource"]] },
    { id: "updates", title: "Updates", blurb: "New versions of FLOAT.", Icon: RefreshCw, tile: ["#8e8e93", "#5f5f66"], Page: UpdatesPage, rows: [["u-now", "Check for updates", "version"], ["u-auto", "Check automatically"]] },
    { id: "about", title: "About", blurb: "Version, source and feedback.", Icon: Info, tile: ["#5ea9ff", "#1f6fff"], Page: AboutPage, rows: [["a-whatsnew", "What's new", "release notes"], ["a-source", "Source code", "github"], ["a-feedback", "Feedback", "bug report"], ["a-diagnostics", "Copy diagnostics", "troubleshooting log error report"], ["a-log", "Log file", "errors crash"]] },
  ],
];

export const ALL_SECTIONS = SECTIONS.flat();
