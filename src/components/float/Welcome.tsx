import React, { useEffect, useState } from "react";
import {
  Bell,
  Bluetooth,
  ClipboardList,
  Clock,
  HardDrive,
  KeyRound,
  LifeBuoy,
  ListChecks,
  Mail,
  MousePointer2,
  Pause,
  Play,
  Puzzle,
  ScanText,
  Search,
  Settings,
  Sparkles,
  Zap,
} from "lucide-react";
import { getHotkey, getPasteHotkey, getSearchHotkey, getTextHotkey } from "../../platform";
import { version } from "../../../package.json";
import { loadSettings, saveSettings } from "../../services/settings";
import { NameStep } from "./NameStep";
import { saveSetupStep, SETUP_STEPS, setupStep, SetupSteps } from "./SetupSteps";
import "./Welcome.css";

// v3: shown again once for search and the new island look.
const WELCOME_KEY = "float_welcome_v3";
// The release whose "What's new" was last seen ("3.0").
const WHATS_NEW_KEY = "float_whats_new";

type Tip = { Icon: React.ElementType; title: string; text: string };

/** What's new, per feature release. Patch releases have no entry, so they don't show it. */
const WHATS_NEW: Record<string, Tip[]> = {
  "3.6": [
    { Icon: Settings, title: "A new Control Center", text: "Hotspot, airplane mode, Night light and more, one press each." },
    { Icon: Clock, title: "Your weeks at a glance", text: "The calendar shows five weeks, and tasks can have a time." },
    { Icon: ListChecks, title: "Answer Claude here", text: "Allow or deny from the island. Turn it on in Settings." },
    { Icon: Play, title: "Recording? See the time", text: "Snipping Tool and OBS recordings show a timer and Stop." },
  ],
  "3.5": [
    { Icon: Play, title: "Only media you mean", text: "No more hover previews. Reels and Shorts are up to you: Settings › Island." },
    { Icon: ListChecks, title: "See what your agent does", text: "A live line and a log in the Agents tab, and a popup when a run starts." },
    { Icon: Bell, title: "Catch-up", text: "Back at your PC? One line tells you what you missed." },
    { Icon: Sparkles, title: "Happy New Year", text: "Fireworks, fairy lights and a countdown from December 31." },
  ],
  "3.4": [
    { Icon: KeyRound, title: "Copy a code in one tap", text: "Sign-in codes in WhatsApp, mail and other messages get a Copy button." },
    { Icon: Puzzle, title: "Setup in the island", text: "Three short steps that see for themselves when they're done." },
    { Icon: ListChecks, title: "Every agent tab on its own", text: "Side questions no longer show up as copies of the run they came from." },
    { Icon: Bell, title: "No message missed", text: "Popups wait their turn behind other banners. The list is newest first." },
  ],
  "3.3": [
    { Icon: ListChecks, title: "Agents, step by step", text: "A tab with the live checklist of every Claude Code and Antigravity run." },
    { Icon: Puzzle, title: "Nothing to pair", text: "Load the browser extension once: media, downloads and Gmail follow." },
    { Icon: Pause, title: "Pause a download", text: "Pause, resume or cancel Chrome downloads from the island." },
    { Icon: Bluetooth, title: "Bluetooth in place", text: "Connect, disconnect and add devices without leaving the island." },
  ],
  "3.2": [
    { Icon: Play, title: "Every tab, every player", text: "Switch sources or mute one. A Chrome extension adds tabs and live streams." },
    { Icon: Mail, title: "Downloads, Gmail and tasks", text: "Chrome progress, unread mail one click away, and your AI agents' work." },
    { Icon: Bluetooth, title: "Bluetooth in one tap", text: "Connect your earbuds in Controls and see their battery." },
    { Icon: Sparkles, title: "Out of the way", text: "The pill can hide until you reach for it: Settings › Island." },
  ],
  "3.1": [
    { Icon: Clock, title: "The time on the island", text: "Settings › Island › Show the time: the time, or the time and date taking turns." },
    { Icon: Sparkles, title: "A new icon", text: "FLOAT now has its own icon in the taskbar, Start and the tray." },
  ],
  "3.0": [
    { Icon: Settings, title: "A new Settings window", text: "Everything in one place, from Controls or the tray menu." },
    { Icon: HardDrive, title: "Your data, backed up", text: "Kept on disk with daily backups. Export moves it all to a new PC." },
    { Icon: Zap, title: "Lighter in the background", text: "Fewer wake-ups when you aren't using it. Easier on battery." },
    { Icon: LifeBuoy, title: "Easier to report problems", text: "About > Copy diagnostics makes a report. FLOAT never sends it." },
  ],
};

const release = version.split(".").slice(0, 2).join(".");

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Which introduction to open on, if any: the welcome on a new PC (or the setup
 *  you were in the middle of), or what's new after an update. */
export function introToShow(): "welcome" | "whats-new" | null {
  if (read(WELCOME_KEY) !== "seen" || setupStep() !== null) return "welcome";
  if (WHATS_NEW[release] && read(WHATS_NEW_KEY) !== release) return "whats-new";
  return null;
}

export function shouldShowWelcome(): boolean {
  return introToShow() !== null;
}

function markSeen() {
  saveSetupStep(null);
  try {
    localStorage.setItem(WELCOME_KEY, "seen");
    // A new install has nothing to catch up on.
    localStorage.setItem(WHATS_NEW_KEY, release);
  } catch {
    // Not persisted; it will simply show again next launch.
  }
}

/** A one-time introduction: the gestures that aren't discoverable, or what changed in this release. */
export const Welcome: React.FC<{ onDone: () => void; forceMode?: "welcome" | "whats-new" }> = ({ onDone, forceMode }) => {
  const [mode] = useState(() => forceMode ?? introToShow());
  const [hotkey, setHotkey] = useState<string | null>(null);
  const [searchHotkey, setSearchHotkey] = useState<string | null>(null);
  const [pasteHotkey, setPasteHotkey] = useState<string | null>(null);
  const [textHotkey, setTextHotkey] = useState<string | null>(null);
  useEffect(() => {
    getHotkey().then(setHotkey);
    getSearchHotkey().then(setSearchHotkey);
    getPasteHotkey().then(setPasteHotkey);
    getTextHotkey().then(setTextHotkey);
  }, []);

  const whatsNew = mode === "whats-new";
  const [asking, setAsking] = useState(() => !whatsNew && setupStep() === null && !loadSettings().userName);
  const [step, setStep] = useState(() => (whatsNew ? SETUP_STEPS : setupStep() ?? 0));
  const goTo = (next: number) => {
    saveSetupStep(next);
    setStep(next);
  };
  const name = loadSettings().userName;
  const tips: Tip[] = whatsNew
    ? (WHATS_NEW[release] ?? Object.values(WHATS_NEW)[0])
    : [
        { Icon: MousePointer2, title: "Hover or tap to open", text: "Esc or a click outside closes it. Drag it down to float it anywhere." },
        {
          Icon: Search,
          title: "Search anything",
          text: `${searchHotkey ? `${searchHotkey}, or just` : "Just"} start typing. Apps, files, settings and quick sums.`,
        },
        {
          Icon: ClipboardList,
          title: "Paste from history",
          text: `${pasteHotkey ?? "The paste shortcut"} shows what you copied lately. Pin what you paste often.`,
        },
        {
          Icon: ScanText,
          title: "Copy Text from anything",
          text: `${textHotkey ?? "The Copy Text shortcut"}, then drag over any text on screen, even in images.`,
        },
      ];

  if (asking) {
    return (
      <NameStep
        onDone={(userName) => {
          if (userName) saveSettings({ ...loadSettings(), userName });
          goTo(0);
          setAsking(false);
        }}
      />
    );
  }

  if (step < SETUP_STEPS) {
    return (
      <SetupSteps
        step={step}
        onStep={(next) => {
          if (!whatsNew || next < SETUP_STEPS) return goTo(next);
          markSeen();
          onDone();
        }}
      />
    );
  }

  return (
    <div className="view welcome">
      <div className="view-header">
        {whatsNew && <Sparkles className="welcome-badge" size={15} strokeWidth={2} />}
        <span className="view-title">{whatsNew ? `What's new in FLOAT ${release}` : name ? `Welcome, ${name}` : "Welcome to FLOAT"}</span>
        <span className="view-hint">{whatsNew ? "Thanks for updating" : hotkey ? `${hotkey} opens it from anywhere` : ""}</span>
        {whatsNew && (
          <button
            type="button"
            className="chip"
            onClick={(e) => {
              e.stopPropagation();
              markSeen();
              goTo(0);
            }}
            data-no-drag="true"
          >
            Setup Guide
          </button>
        )}
        <button
          type="button"
          className="chip welcome-done"
          onClick={(e) => {
            e.stopPropagation();
            markSeen();
            onDone();
          }}
          data-no-drag="true"
        >
          {whatsNew ? "Got it" : "Get started"}
        </button>
      </div>
      <div className={`welcome-grid ${tips.length <= 2 ? "few" : ""}`}>
        {tips.map(({ Icon, title, text }) => (
          <div key={title} className="welcome-tip">
            <Icon size={16} strokeWidth={2} />
            <div>
              <span className="welcome-tip-title">{title}</span>
              <span className="welcome-tip-text">{text}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

export default Welcome;
