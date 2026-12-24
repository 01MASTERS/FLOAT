import React from "react";
import { AntigravityTaskActivity, BatteryActivity, ChromeDownloadActivity, DownloadActivity, GmailActivity, StatusActivity } from "../../activities/types";
import { TimerIcon } from "./Timer";
import { TrayIcon } from "./Shelf";
import { formatTimer } from "../../activities/timerStore";
import { AlertCircle, ArrowDownToLine, BellDot, Bluetooth, CheckCircle2, FolderOpen, Headphones, Loader2, Mail, Mic, MicOff, Moon, Pause, Phone, Play, ScanText, Share2, Speaker, Sun, Zap } from "lucide-react";
import { controlChromeDownload, openBrowserUrl, openDownload } from "../../platform";
import { AppIcon } from "./AppIcon";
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

/** Brief system-status live activities: charging, low battery, camera/mic, audio/Bluetooth, Focus. */
export const StatusHud: React.FC<{ activity: StatusActivity }> = ({ activity }) => {
  switch (activity.kind) {
    case "battery":
      return <BatteryHud activity={activity} />;
    case "privacy":
      return (
        <div className="status-hud">
          <span className={`status-hud-dot ${activity.device}`} />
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
          <span className="status-hud-detail">{formatTimer(activity.durationMs)}</span>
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
      const label = isHeadphones
        ? (activity.connected ? "Headphones Connected" : "Headphones Disconnected")
        : isSpeaker
        ? (activity.connected ? "Speakers Connected" : "Speakers Disconnected")
        : (activity.connected ? "Connected" : "Disconnected");

      return (
        <div className={`status-hud audio-device-hud ${isHeadphones ? "headphones-active" : ""}`}>
          {isHeadphones ? (
            <Headphones className="status-hud-icon headphones" strokeWidth={2.2} />
          ) : isSpeaker ? (
            <Speaker className="status-hud-icon speaker" strokeWidth={2.2} />
          ) : (
            <Bluetooth className="status-hud-icon bluetooth" strokeWidth={2.2} />
          )}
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
    case "focusSummary":
      return (
        <div className="status-hud">
          <BellDot className="status-hud-icon focus" strokeWidth={2.2} />
          <span className="status-hud-label">
            {activity.count} {activity.count === 1 ? "notification" : "notifications"} while you focused
          </span>
          <span className="status-hud-detail">{activity.apps.slice(0, 2).join(", ")}</span>
        </div>
      );
    case "call":
      return (
        <div className="status-hud">
          {activity.appId ? (
            <AppIcon appId={activity.appId} appName={activity.appName} size={22} />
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
    case "focus":
      return (
        <div className="status-hud">
          <Moon className="status-hud-icon focus" fill="currentColor" strokeWidth={0} />
          <span className="status-hud-label">Focus</span>
          <span className="status-hud-detail">{activity.active ? "On" : "Off"}</span>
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
      {done ? (
        <CheckCircle2 className="status-hud-icon task-done" strokeWidth={2.2} />
      ) : failed ? (
        <AlertCircle className="status-hud-icon task-failed" strokeWidth={2.2} />
      ) : (
        <ArrowDownToLine className="status-hud-icon download" strokeWidth={2.2} />
      )}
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

const GmailHud: React.FC<{ activity: GmailActivity }> = ({ activity }) => (
  <button
    type="button"
    className="status-hud status-hud-click"
    onClick={(e) => {
      e.stopPropagation();
      openBrowserUrl(activity.url);
    }}
    data-no-drag="true"
    title={`Open email: ${activity.subject}`}
  >
    <Mail className="status-hud-icon gmail" strokeWidth={2.2} />
    <div className="status-hud-text-col status-hud-grow">
      <span className="status-hud-label status-hud-file">{activity.subject}</span>
      <span className="status-hud-sublabel">{activity.from}</span>
    </div>
  </button>
);

const AntigravityTaskHud: React.FC<{ activity: AntigravityTaskActivity }> = ({ activity }) => {
  const pct = activity.progress != null ? Math.round(Math.min(1, Math.max(0, activity.progress)) * 100) : null;
  const doing = activity.steps.find((s) => s.status === "in_progress");
  const count = `${activity.steps.filter((s) => s.status === "completed").length}/${activity.steps.length}`;
  const done = activity.status === "done";
  const failed = activity.status === "failed";
  return (
    <div className="status-hud live-progress-hud">
      {done ? (
        <CheckCircle2 className="status-hud-icon task-done" strokeWidth={2.2} />
      ) : failed ? (
        <AlertCircle className="status-hud-icon task-failed" strokeWidth={2.2} />
      ) : (
        <Loader2 className="status-hud-icon task-run spin" strokeWidth={2.4} />
      )}
      <div className="status-hud-progress-col">
        <div className="status-hud-progress-top">
          <span className="status-hud-label status-hud-file" title={activity.title}>
            {activity.title}
          </span>
          <span className="status-hud-sublabel">
            {done ? "Done" : failed ? "Failed" : activity.steps.length > 0 ? `${count}${doing ? ` · ${doing.title}` : ""}` : pct != null ? `${pct}%` : activity.detail || "Running"}
          </span>
        </div>
        {!done && !failed && pct != null && (
          <div className="status-hud-mini-track">
            <span className="status-hud-mini-fill task" style={{ width: `${Math.max(4, pct)}%` }} />
          </div>
        )}
      </div>
    </div>
  );
};

const DownloadHud: React.FC<{ activity: DownloadActivity }> = ({ activity }) => {
  const Icon = activity.nearby ? Share2 : ArrowDownToLine;
  return (
    <div className="status-hud">
      <Icon className="status-hud-icon download" strokeWidth={2.2} />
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
  const remaining = !charging ? formatRemainingTime(lifeTime) : null;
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
