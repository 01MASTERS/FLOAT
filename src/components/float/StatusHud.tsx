import React from "react";
import { AntigravityTaskActivity, BatteryActivity, CatchUpActivity, ChromeDownloadActivity, DownloadActivity, FileOpActivity, GmailActivity, StatusActivity } from "../../activities/types";
import { TimerIcon } from "./Timer";
import { TrayIcon } from "./Shelf";
import { formatTimer } from "../../activities/timerStore";
import { AlertCircle, Archive, ArrowDownToLine, Bell, Bluetooth, CaseUpper, Copy, FolderInput, FolderOpen, Headphones, Languages, Mic, MicOff, Pause, Phone, Play, ScanText, Share2, PackageOpen, Speaker, Sun, Trash2, Zap } from "lucide-react";
import { HolidayIcon } from "./HolidayIcon";
import { Letters } from "./Letters";
import { say } from "../../services/messages";
import { controlChromeDownload, openBrowserUrl, openDownload } from "../../platform";
import { AppIcon, DoneTick, GmailIcon, OriginIcon } from "./AppIcon";
import { CopyCode } from "./CopyCode";
import { AGENT_NAME, AgentIcon, agentOf, AgentPet } from "./AgentMark";
import type { CatchUpItem } from "../../services/catchUp";
import { Elapsed } from "./Elapsed";
import { CardHud, CardIcon } from "./CardHud";
import { IslandPet } from "./IslandPet";
import { RecordingHud } from "./RecordingHud";
import { loadSettings } from "../../services/settings";
import { scoreLine } from "../../services/scores";
import "./StatusHud.css";

function formatRemainingTime(sec?: number): string | null {
  if (!sec || sec <= 0 || sec > 86400 * 2) return null;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h > 0) {
    return `${h}h ${m}m left`;
  }
  return `${m}m left`;
}

function cleanDeviceName(raw: string): string {
  let clean = raw.trim();
  clean = clean
    .replace(/\s*\(R\)/gi, "")
    .replace(/\s*\(TM\)/gi, "")
    .replace(/\s*Audio\s*$/i, "")
    .trim();
  return clean || raw;
}

function isHeadphoneDevice(name: string): boolean {
  return /headphone|headset|earphone|airpod|buds|wh-|wf-|freebuds|galaxy/i.test(name);
}

/** Brief system-status live activities: charging, low battery, camera/mic, audio/Bluetooth. */
export const StatusHud: React.FC<{ activity: StatusActivity; onOpenNews: (where: CatchUpItem["where"]) => void; onDone: (key: string) => void; onStopRecording: () => Promise<void> }> = ({ activity, onOpenNews, onDone, onStopRecording }) => {
  switch (activity.kind) {
    case "card":
      return <CardHud card={activity} onDone={() => onDone(activity.id)} />;
    case "key": {
      const { notice } = activity;
      const Icon = notice.kind === "caps" ? CaseUpper : Languages;
      return (
        <div className="status-hud">
          <span className={`key-cap ${notice.kind === "caps" && notice.on ? "on" : ""}`}>
            <Icon size={14} strokeWidth={2.4} />
          </span>
          <span className="status-hud-label">{notice.kind === "caps" ? `Caps Lock ${notice.on ? "on" : "off"}` : notice.name}</span>
        </div>
      );
    }
    case "recording":
      return <RecordingHud recording={activity.recording} onStop={onStopRecording} />;
    case "score":
      return (
        <div className="status-hud score-hud" title={`${activity.match.league} · ${activity.match.summary}`}>
          <CardIcon icon="score" />
          <span className="status-hud-label">{scoreLine(activity.match)}</span>
          <span className="status-hud-sublabel">{activity.match.summary}</span>
        </div>
      );
    case "battery":
      return <BatteryHud activity={activity} />;
    case "privacy":
      return (
        <div className="status-hud">
          <OriginIcon app={activity.appId}>
            <span className={`status-hud-dot ${activity.device}`} />
          </OriginIcon>
          <span className="status-hud-label">
            {activity.device === "camera" ? "Camera" : "Microphone"} {activity.app ? "in use" : "off"}
          </span>
          {activity.app && <span className="status-hud-detail">{activity.app}</span>}
        </div>
      );
    case "timerDone":
      return (
        <div className="status-hud">
          <TimerIcon />
          <span className="status-hud-label">Timer done</span>
          <span className="status-hud-detail">{say.timer(activity.durationMs) ?? formatTimer(activity.durationMs)}</span>
        </div>
      );
    case "brightness":
      return (
        <div className="status-hud">
          <SunIcon className="status-hud-icon sun" />
          <div className="status-hud-track">
            <span className="status-hud-track-fill" style={{ width: `${activity.level}%` }} />
          </div>
          <span className="status-hud-percent">{activity.level}</span>
        </div>
      );
    case "shelf":
      return (
        <div className="status-hud">
          <TrayIcon className="status-hud-icon shelf" />
          <span className="status-hud-label">Added to Shelf</span>
          <span className="status-hud-detail">{activity.count === 1 ? "1 item" : `${activity.count} items`}</span>
        </div>
      );
    case "bluetooth": {
      const isHeadphones = activity.isHeadphones ?? isHeadphoneDevice(activity.device);
      const isSpeaker = !isHeadphones && /speaker/i.test(activity.device);
      const label = activity.connecting
        ? "Connecting…"
        : isHeadphones
        ? (activity.connected ? "Headphones Connected" : "Headphones Disconnected")
        : isSpeaker
        ? (activity.connected ? "Speakers Connected" : "Speakers Disconnected")
        : (activity.connected ? "Connected" : "Disconnected");

      return (
        <div className={`status-hud audio-device-hud ${isHeadphones && !activity.connecting ? "headphones-active" : ""}`}>
          <span key={String(activity.connecting)} className={`bt-signal ${activity.connecting ? "searching" : activity.connected ? "landed" : ""}`}>
            {isHeadphones ? (
              <Headphones className="status-hud-icon headphones" strokeWidth={2.2} />
            ) : isSpeaker ? (
              <Speaker className="status-hud-icon speaker" strokeWidth={2.2} />
            ) : (
              <Bluetooth className="status-hud-icon bluetooth" strokeWidth={2.2} />
            )}
          </span>
          <span className="status-hud-label">{label}</span>
          <span className="status-hud-detail" title={activity.device}>
            {cleanDeviceName(activity.device)}
          </span>
          {activity.battery != null && <BatteryBadge percent={activity.battery} />}
        </div>
      );
    }
    case "download":
      return <DownloadHud activity={activity} />;
    case "downloadStarted":
      return (
        <div className="status-hud">
          <OriginIcon app={activity.app}>
            <ArrowDownToLine className="status-hud-icon download dropping" strokeWidth={2.2} />
          </OriginIcon>
          <span className="status-hud-label">Download started</span>
          <span className="status-hud-detail status-hud-file" title={activity.name}>
            {activity.name}
          </span>
        </div>
      );
    case "fileOp":
      return <FileOpHud activity={activity} />;
    case "chromeDownload":
      return <ChromeDownloadHud activity={activity} />;
    case "gmail":
      return <GmailHud activity={activity} />;
    case "antigravityTask":
      return <AntigravityTaskHud activity={activity} />;
    case "mic":
      return (
        <div className="status-hud">
          {activity.muted ? (
            <MicOff className="status-hud-icon mic-off" strokeWidth={2.2} />
          ) : (
            <Mic className="status-hud-icon" strokeWidth={2.2} />
          )}
          <span className="status-hud-label">{activity.muted ? "Microphone off" : "Microphone on"}</span>
        </div>
      );
    case "greeting":
      return (
        <div className="status-hud greeting-hud">
          <HolidayIcon icon={activity.icon} className="status-hud-icon greeting" />
          <Letters text={activity.text} className="greeting-text" />
        </div>
      );
    case "catchUp":
      return <CatchUpHud activity={activity} onOpen={onOpenNews} />;
    case "textCopied":
      return (
        <div className="status-hud">
          <ScanText className={`status-hud-icon ${activity.lines ? "copied" : ""}`} strokeWidth={2.2} />
          <span className="status-hud-label">{activity.lines ? "Copied text" : "No text found"}</span>
          {activity.lines > 0 && (
            <span className="status-hud-detail" title={activity.preview}>
              {activity.lines > 1 ? `${activity.lines} lines` : activity.preview}
            </span>
          )}
        </div>
      );
    case "call":
      return (
        <div className="status-hud">
          {activity.appId ? (
            <AppIcon appId={activity.appId} appName={activity.appName} size={28} />
          ) : (
            <Phone className="status-hud-icon call" fill="currentColor" strokeWidth={0} />
          )}
          <span className="status-hud-label status-hud-grow">{activity.caller}</span>
          <span className="status-hud-call-badge">
            <Phone size={11} fill="currentColor" strokeWidth={0} />
            Incoming call
          </span>
        </div>
      );
  }
};

function formatBytesSpeed(bps: number): string {
  if (bps >= 1024 * 1024) return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
  if (bps >= 1024) return `${Math.round(bps / 1024)} KB/s`;
  return bps > 0 ? `${bps} B/s` : "";
}

function formatEta(sec: number | null): string {
  if (!sec || sec <= 0) return "";
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${s}s`;
}

const ChromeDownloadHud: React.FC<{ activity: ChromeDownloadActivity }> = ({ activity }) => {
  const pct = activity.total > 0 ? Math.min(100, Math.round((activity.received / activity.total) * 100)) : 0;
  const speed = formatBytesSpeed(activity.speedBps);
  const eta = formatEta(activity.etaSec);
  const done = activity.state === "complete";
  const failed = activity.state === "interrupted";
  const paused = activity.state === "paused";
  const sub = done
    ? "Complete"
    : failed
    ? "Interrupted"
    : [activity.total > 0 ? `${pct}%` : null, speed || null, eta || null].filter(Boolean).join(" · ");

  return (
    <div className="status-hud live-progress-hud">
      <OriginIcon app={activity.app}>
        {done ? (
          <DoneTick blue />
        ) : failed ? (
          <AlertCircle className="status-hud-icon task-failed" strokeWidth={2.2} />
        ) : (
          <ArrowDownToLine className="status-hud-icon download" strokeWidth={2.2} />
        )}
      </OriginIcon>
      <div className="status-hud-progress-col">
        <div className="status-hud-progress-top">
          <span className="status-hud-label status-hud-file" title={activity.name}>
            {activity.name}
          </span>
          <span className="status-hud-sublabel">{paused ? `Paused · ${pct}%` : sub || "Downloading…"}</span>
        </div>
        {!done && !failed && (
          <div className="status-hud-mini-track">
            <span className="status-hud-mini-fill download" style={{ width: `${Math.max(4, pct)}%` }} />
          </div>
        )}
      </div>
      {!done && !failed && (
        <button
          type="button"
          className="status-hud-btn"
          onClick={(e) => {
            e.stopPropagation();
            controlChromeDownload(activity.downloadId, paused ? "resume" : "pause");
          }}
          data-no-drag="true"
          aria-label={paused ? "Resume download" : "Pause download"}
          title={paused ? "Resume" : "Pause"}
        >
          {paused ? <Play size={12} fill="currentColor" strokeWidth={0} /> : <Pause size={12} fill="currentColor" strokeWidth={0} />}
        </button>
      )}
    </div>
  );
};

export const FILE_OP_ICONS = { copy: Copy, move: FolderInput, delete: Trash2, extract: PackageOpen, compress: Archive, other: FolderOpen };

/** Files being copied, moved, extracted... with the progress Windows reports. */
const FileOpHud: React.FC<{ activity: FileOpActivity }> = ({ activity: { op, others, done } }) => {
  const Icon = FILE_OP_ICONS[op.kind];
  const state = done ? "Done" : [op.percent != null ? `${op.percent}%` : null, op.left, others > 0 ? `+${others} more` : null].filter(Boolean).join(" · ");
  return (
    <div className="status-hud live-progress-hud">
      <OriginIcon app={op.app}>
        {done ? <DoneTick blue /> : <Icon className="status-hud-icon download" strokeWidth={2.2} />}
      </OriginIcon>
      <div className="status-hud-progress-col">
        <div className="status-hud-progress-top">
          <span className="status-hud-label status-hud-file" title={op.title}>
            {op.title}
          </span>
          <span className="status-hud-sublabel">{state || "Starting…"}</span>
        </div>
        {!done && (
          <div className="status-hud-mini-track">
            <span className="status-hud-mini-fill download" style={{ width: `${Math.max(4, op.percent ?? 0)}%` }} />
          </div>
        )}
      </div>
    </div>
  );
};

const NewsIcon: React.FC<{ item: CatchUpItem }> = ({ item }) => {
  if (item.taskId) return <AgentIcon agent={agentOf(item.taskId)} size={15} />;
  if (item.from) return <AppIcon appId={item.from.appId} appName={item.from.appName} iconUrl={item.from.iconUrl} size={17} />;
  if (item.where === "gmail") return <GmailIcon size={16} />;
  const Icon = item.where === "files" ? ArrowDownToLine : Bell;
  return <Icon className="status-hud-icon download" strokeWidth={2.2} />;
};

/** What you missed: a click on one shows it. */
const CatchUpHud: React.FC<{ activity: CatchUpActivity; onOpen: (where: CatchUpItem["where"]) => void }> = ({ activity, onOpen }) => (
  <div className="status-hud catch-up-hud">
    {activity.items.map((item) => (
      <button
        key={item.text}
        type="button"
        className="catch-up-item"
        onClick={(e) => {
          e.stopPropagation();
          onOpen(item.where);
        }}
        data-no-drag="true"
        title={item.text}
      >
        <NewsIcon item={item} />
        <span className="catch-up-text">{item.text}</span>
      </button>
    ))}
    {activity.more > 0 && <span className="status-hud-sublabel">+{activity.more}</span>}
  </div>
);

const GmailHud: React.FC<{ activity: GmailActivity }> = ({ activity }) => (
  <div
    className="status-hud status-hud-click"
    onClick={(e) => {
      e.stopPropagation();
      openBrowserUrl(activity.url);
    }}
    data-no-drag="true"
    title={`Open email: ${activity.subject}`}
  >
    <GmailIcon size={28} />
    <div className="status-hud-text-col status-hud-grow">
      <span className="status-hud-label status-hud-file">{activity.subject}</span>
      <span className="status-hud-sublabel">{activity.from}</span>
    </div>
    {activity.code && <CopyCode key={activity.id} code={activity.code} className="status-hud-btn" />}
  </div>
);

const AntigravityTaskHud: React.FC<{ activity: AntigravityTaskActivity }> = ({ activity }) => {
  const pct = activity.progress != null ? Math.round(Math.min(1, Math.max(0, activity.progress)) * 100) : null;
  const doing = activity.steps.find((s) => s.status === "in_progress");
  const completed = activity.steps.filter((s) => s.status === "completed").length;
  const count = `${completed}/${activity.steps.length}`;
  const done = activity.status === "done";
  // A step it never ticked off isn't one to boast about.
  const ticked = completed === activity.steps.length ? completed : 0;
  const failed = activity.status === "failed";
  const agent = agentOf(activity.taskId);
  const elapsedMs = activity.startedAt === null ? 0 : (activity.endedAt ?? Date.now()) - activity.startedAt;
  // The same words for the same run; a new request gets new ones.
  const seed = `${activity.taskId}${activity.startedAt}`;
  return (
    <div className={`status-hud live-progress-hud agent-${agent}`}>
      {/* Keyed by what it is doing, so each new action gets it moving again. */}
      {done && agent === "build" && loadSettings().islandPet !== "off" ? <IslandPet pet={loadSettings().islandPet} mood="party" height={20} /> : <AgentPet key={`${activity.status}:${activity.detail}:${count}`} agent={agent} mood={done ? "done" : failed ? "failed" : "working"} height={20} />}
      <div className="status-hud-progress-col">
        <div className="status-hud-progress-top">
          <span className="status-hud-label status-hud-file" title={activity.title}>
            {activity.title}
          </span>
          <span className="status-hud-sublabel">
            {activity.starting ? `${AGENT_NAME[agent]} started` : activity.question ? `Your turn: ${activity.question}` : done ? say.done({ elapsedMs, steps: ticked }, seed) : failed ? say.failed(seed) : activity.steps.length > 0 ? `${count}${doing ? ` · ${doing.title}` : ""}` : pct != null ? `${pct}%` : activity.detail || say.working(agent, elapsedMs, seed)}
          </span>
        </div>
        {!done && !failed && pct != null && (
          <div className="status-hud-mini-track">
            <span className="status-hud-mini-fill task" style={{ width: `${Math.max(4, pct)}%` }} />
          </div>
        )}
      </div>
      <Elapsed since={activity.startedAt} until={activity.endedAt} className="status-hud-elapsed" />
    </div>
  );
};

const DownloadHud: React.FC<{ activity: DownloadActivity }> = ({ activity }) => {
  const Icon = activity.nearby ? Share2 : ArrowDownToLine;
  return (
    <div className="status-hud">
      <OriginIcon app={activity.nearby ? null : activity.app}>
        <Icon className="status-hud-icon download" strokeWidth={2.2} />
      </OriginIcon>
      <span className="status-hud-label">{activity.nearby ? "Received" : "Downloaded"}</span>
      <span className="status-hud-detail status-hud-file" title={activity.name}>
        {activity.name}
      </span>
      <button
        type="button"
        className="status-hud-btn"
        onClick={(e) => {
          e.stopPropagation();
          openDownload(activity.path, true);
        }}
        data-no-drag="true"
        aria-label="Show in folder"
        title="Show in folder"
      >
        <FolderOpen size={13} strokeWidth={2.2} />
      </button>
      <button
        type="button"
        className="status-hud-btn primary"
        onClick={(e) => {
          e.stopPropagation();
          openDownload(activity.path);
        }}
        data-no-drag="true"
      >
        Open
      </button>
    </div>
  );
};

/** "80%" with a small battery cell, red when low. */
const BatteryBadge: React.FC<{ percent: number }> = ({ percent }) => {
  const low = percent <= 20;
  return (
    <span className={`status-hud-battery bt ${low ? "low" : ""}`}>
      <span className="status-hud-percent">{percent}%</span>
      <span className="status-hud-cell">
        <span className="status-hud-cell-fill" style={{ width: `${percent}%` }} />
      </span>
    </span>
  );
};

export const SunIcon: React.FC<{ className?: string }> = ({ className = "" }) => (
  <Sun className={className} strokeWidth={2.2} />
);

const BatteryHud: React.FC<{ activity: BatteryActivity }> = ({ activity }) => {
  const { percent, charging, low, lifeTime } = activity;
  const tone = charging ? "charging" : low ? "low" : "";
  const remaining = (!charging && formatRemainingTime(lifeTime)) || say.battery(activity);
  const label = charging
    ? percent >= 100
      ? "Fully Charged"
      : "Charging"
    : low
    ? "Low Battery"
    : "On Battery";

  return (
    <div className={`status-hud battery-hud ${tone}`}>
      {charging ? (
        <span className="battery-hud-bolt-wrap">
          <Zap className="status-hud-icon charging bolt-glow" fill="currentColor" strokeWidth={0} />
        </span>
      ) : (
        <span className={`status-hud-dot ${tone}`} />
      )}
      <div className="status-hud-text-col">
        <span className="status-hud-label">{label}</span>
        {remaining && <span className="status-hud-sublabel">{remaining}</span>}
      </div>
      <span className={`status-hud-battery ${tone}`}>
        <span className="status-hud-percent">{percent}%</span>
        <span className="status-hud-cell">
          <span
            className="status-hud-cell-fill"
            style={{ width: `${Math.min(100, Math.max(6, percent))}%` }}
          />
        </span>
      </span>
    </div>
  );
};

export default StatusHud;
