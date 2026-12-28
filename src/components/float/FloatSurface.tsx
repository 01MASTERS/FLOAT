import React, { useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { ArrowDownCircle, Bell, Calendar, CircleCheck, CloudSun, House, Inbox, ListChecks, Search, SlidersHorizontal, Timer } from "lucide-react";
import { MediaSession, MultiSessionState } from "../../platform/media";
import { AntigravityTaskItem, ClaudeAsk, ChromeDownloadItem, FileOp, getPasteHotkey, getSearchHotkey, MailStatus, NotificationItem, openSettingsWindow, Recording } from "../../platform";
import type { PastFileOp } from "../../services/fileHistory";
import { HomeView } from "./HomeView";
import { CalendarView } from "./CalendarView";
import { TrayView } from "./TrayView";
import { TasksView } from "./TasksView";
import { TimerView } from "./TimerView";
import { WeatherView } from "./WeatherView";
import { ActivityTab, FloatNotificationsView } from "./FloatNotificationsView";
import { AgentsView } from "./AgentsView";
import { AskView } from "./AskView";
import { ControlsView } from "./ControlCenter";
import { SearchView } from "./SearchView";
import { PasteView } from "./PasteView";
import { WinterScene } from "./Winter";
import { NewYearScene } from "./NewYear";
import type { Season } from "../../services/messages";
import { shouldShowWelcome, Welcome } from "./Welcome";
import "./ui.css";
import "./FloatSurface.css";

interface FloatSurfaceProps {
  onCollapse: () => void;
  initialTab?: SurfaceTab;
  media: MediaSession | null;
  multiState?: MultiSessionState | null;
  onSelectSession?: (sessionId: string) => void;
  notifications?: NotificationItem[];
  onDismissNotification?: (id: number) => void;
  onClearAllNotifications?: () => void;
  chromeDownloads?: ChromeDownloadItem[];
  fileOps?: FileOp[];
  fileHistory?: PastFileOp[];
  onDismissFileOp?: (id: string) => void;
  onClearFileHistory?: () => void;
  antigravityTasks?: AntigravityTaskItem[];
  asks?: ClaudeAsk[];
  recording?: Recording | null;
  /** The Control Center needs room for more than its first two rows. */
  onControlsOpen?: (open: boolean) => void;
  onRecord?: () => void;
  onSnoozeNotification?: (item: NotificationItem) => void;
  mail?: MailStatus | null;
  onClearMail?: () => void;
  onDismissMail?: (id: string) => void;
  /** The brightness slider is being dragged: show the screen behind the panel. */
  onPeek?: (peeking: boolean) => void;
  /** A newer FLOAT that is out, or null. */
  newVersion?: string | null;
  season?: Season | null;
  /** Switch to a tab from outside (the search hotkey); a new nonce re-applies it. */
  request?: SurfaceRequest | null;
  onTabChange?: (tab: SurfaceTab) => void;
}

export interface SurfaceRequest {
  tab: SurfaceTab;
  nonce: number;
  query?: string;
  forceWhatsNew?: boolean;
  /** Notifications: open the reply box of this one. */
  replyTo?: number;
  /** Notifications: open on this tab. */
  section?: ActivityTab;
}

export type SurfaceTab = "paste" | "search" | "home" | "calendar" | "tray" | "tasks" | "timer" | "weather" | "agents" | "notifications" | "controls";

type BarTab = Exclude<SurfaceTab, "paste">;

const TABS: Record<BarTab, { label: string; Icon: React.ComponentType<{ size?: number; strokeWidth?: number }> }> = {
  search: { label: "Search", Icon: Search },
  home: { label: "Home", Icon: House },
  calendar: { label: "Calendar", Icon: Calendar },
  tray: { label: "Tray", Icon: Inbox },
  tasks: { label: "Tasks & Notes", Icon: CircleCheck },
  timer: { label: "Timer & Stopwatch", Icon: Timer },
  weather: { label: "Weather", Icon: CloudSun },
  agents: { label: "Agents & Builds", Icon: ListChecks },
  notifications: { label: "Notifications", Icon: Bell },
  controls: { label: "Controls", Icon: SlidersHorizontal },
};

// Things you do on the left; utilities & system things on the right.
const LEFT_TABS: BarTab[] = ["home", "calendar", "tray", "tasks", "timer"];
const RIGHT_TABS: BarTab[] = ["weather", "search", "agents", "notifications", "controls"];

const tabTransition = { duration: 0.18, ease: [0.16, 1, 0.3, 1] as const };

export const FloatSurface: React.FC<FloatSurfaceProps> = ({
  onCollapse,
  initialTab,
  media,
  multiState,
  onSelectSession,
  notifications = [],
  onDismissNotification = () => {},
  onClearAllNotifications = () => {},
  chromeDownloads = [],
  fileOps = [],
  fileHistory = [],
  onDismissFileOp = () => {},
  onClearFileHistory = () => {},
  antigravityTasks = [],
  asks = [],
  recording = null,
  onRecord = () => {},
  onControlsOpen = () => {},
  onSnoozeNotification,
  mail = null,
  onClearMail = () => {},
  onDismissMail = () => {},
  onPeek = () => {},
  newVersion = null,
  season = null,
  request = null,
  onTabChange,
}) => {
  const [activeTab, setActiveTab] = useState<SurfaceTab>(request?.tab ?? initialTab ?? "home");
  const [searchSeed, setSearchSeed] = useState(request?.query ?? "");
  const [welcome, setWelcome] = useState(() => shouldShowWelcome() && request?.tab !== "search" && request?.tab !== "paste");
  const [welcomeMode, setWelcomeMode] = useState<"welcome" | "whats-new" | undefined>(undefined);
  const [searchHotkey, setSearchHotkey] = useState<string | null>(null);
  // Search opening a task or note in its tab.
  const [tasksOpen, setTasksOpen] = useState<{ mode: "tasks" | "notes"; noteId?: string } | null>(null);

  const [pasteHotkey, setPasteHotkey] = useState<string | null>(null);
  useEffect(() => {
    getSearchHotkey().then(setSearchHotkey);
    getPasteHotkey().then(setPasteHotkey);
  }, []);

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  useEffect(() => {
    if (!request) return;
    if (request.forceWhatsNew) {
      setWelcomeMode("whats-new");
      setWelcome(true);
      return;
    }
    setWelcome(false);
    setSearchSeed(request.query ?? "");
    setActiveTab(request.tab);
  }, [request?.nonce]);

  useEffect(() => {
    onTabChange?.(welcome ? "home" : activeTab);
  }, [activeTab, welcome]);

  // Type-to-search: typing on any tab without a text field jumps to search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (activeTab === "search" || activeTab === "paste" || welcome || e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key.length !== 1 || e.key === " ") return;
      e.preventDefault();
      setSearchSeed(e.key);
      setActiveTab("search");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeTab, welcome]);

  const tabButton = (tab: BarTab) => {
    const { label, Icon } = TABS[tab];
    // Settings lives under Controls, so keep that icon lit there too.
    const active = activeTab === tab;
    return (
      <button
        key={tab}
        type="button"
        className={`float-surface-nav-btn ${active ? "active" : ""}`}
        onClick={(e) => {
          e.stopPropagation();
          setTasksOpen(null);
          setActiveTab(tab);
        }}
        data-no-drag="true"
        aria-label={label}
        title={label}
      >
        <Icon size={16} strokeWidth={2} />
        {(tab === "notifications"
          ? notifications.length > 0 || chromeDownloads.length > 0 || fileOps.length > 0 || (mail?.unreadCount ?? 0) > 0
          : tab === "agents" && antigravityTasks.some((t) => t.status === "running")) && <span className="float-nav-badge" />}
      </button>
    );
  };

  const body = (() => {
    if (welcome) return <Welcome forceMode={welcomeMode} onDone={() => { setWelcomeMode(undefined); setWelcome(false); }} />;
    switch (activeTab) {
      case "paste":
        return <PasteView onDone={onCollapse} onExit={onCollapse} hotkey={pasteHotkey} />;
      case "search":
        return (
          <SearchView
            initialQuery={searchSeed}
            onDone={onCollapse}
            onExit={() => setActiveTab("home")}
            onNavigate={(mode, noteId) => {
              setTasksOpen({ mode, noteId });
              setActiveTab("tasks");
            }}
            hotkey={searchHotkey}
          />
        );
      case "home":
        return (
          <HomeView
            media={media}
            multiState={multiState}
            onSelectSession={onSelectSession}
            onOpenTasks={() => setActiveTab("tasks")}
            onOpenCalendar={() => setActiveTab("calendar")}
            onOpenWeather={() => setActiveTab("weather")}
          />
        );
      case "calendar":
        return (
          <CalendarView
            onOpenTasks={() => setActiveTab("tasks")}
            onOpenSettings={() => {
              openSettingsWindow();
              onCollapse();
            }}
          />
        );
      case "tray":
        return <TrayView />;
      case "tasks":
        return <TasksView mode={tasksOpen?.mode} noteId={tasksOpen?.noteId ?? null} />;
      case "timer":
        return <TimerView />;
      case "weather":
        return <WeatherView />;
      case "notifications":
        return (
          <FloatNotificationsView
            notifications={notifications}
            onDismiss={onDismissNotification}
            onSnooze={onSnoozeNotification}
            onClearAll={onClearAllNotifications}
            chromeDownloads={chromeDownloads}
            fileOps={fileOps}
            fileHistory={fileHistory}
            onDismissFileOp={onDismissFileOp}
            onClearFileHistory={onClearFileHistory}
            mail={mail}
            onClearMail={onClearMail}
            onDismissMail={onDismissMail}
            replyTo={request?.replyTo}
            section={request?.section}
            onOpenSettings={(section) => {
              openSettingsWindow(section);
              onCollapse();
            }}
          />
        );
      case "agents":
        return (
          asks.length > 0 ? <AskView asks={asks} /> :
          <AgentsView
            tasks={antigravityTasks}
            onOpenStatus={() => {
              openSettingsWindow("status");
              onCollapse();
            }}
          />
        );
      case "controls":
        return (
          <ControlsView
            onPeek={onPeek}
            onCollapse={onCollapse}
            recording={recording}
            onRecord={onRecord}
            onOpen={onControlsOpen}
            onOpenSettings={() => {
              // Settings is its own window; the island steps aside.
              openSettingsWindow();
              onCollapse();
            }}
          />
        );
    }
  })();

  const quietHome = activeTab === "home" && !welcome && !media?.hasMedia;
  return (
    <div className="float-surface-content island-glass">
      {season && (season === "newYear" ? <NewYearScene full={quietHome} /> : <WinterScene full={quietHome} />)}
      <motion.div
        className="float-surface-top-bar"
        initial={{ opacity: 0, filter: "blur(10px)" }}
        animate={{ opacity: 1, filter: "blur(0px)" }}
        transition={{ duration: 0.3, delay: 0.05, ease: [0.2, 0.8, 0.2, 1] }}
      >
        <div className="float-surface-nav">{LEFT_TABS.map(tabButton)}</div>

        <button
          className="float-surface-header-center"
          onClick={onCollapse}
          data-drag-handle="true"
          aria-label="Drag to move, click to close"
          title="Drag to move · Click to close"
        >
          <div className="float-surface-handle" />
        </button>

        <div className="float-surface-nav">
          {newVersion && (
            <button
              type="button"
              className="float-surface-nav-btn update"
              onClick={(e) => {
                e.stopPropagation();
                openSettingsWindow("updates-check");
                onCollapse();
              }}
              data-no-drag="true"
              aria-label={`Update to FLOAT ${newVersion}`}
              title={`FLOAT ${newVersion} is available`}
            >
              <ArrowDownCircle size={16} strokeWidth={2.2} />
            </button>
          )}
          {RIGHT_TABS.map(tabButton)}
        </div>
      </motion.div>

      <motion.div
        className="float-surface-body"
        initial={{ opacity: 0, scale: 0.94, filter: "blur(12px)" }}
        animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
        transition={{ duration: 0.36, delay: 0.08, ease: [0.2, 0.8, 0.2, 1] }}
        style={{ transformOrigin: "50% 0%" }}
      >
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={welcome ? "welcome" : activeTab}
            initial={{ opacity: 0, scale: 0.98, filter: "blur(6px)" }}
            animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
            exit={{ opacity: 0, scale: 0.98, filter: "blur(6px)" }}
            transition={tabTransition}
            style={{ width: "100%", height: "100%" }}
          >
            {body}
          </motion.div>
        </AnimatePresence>
      </motion.div>
    </div>
  );
};

export default FloatSurface;
