import React, { useEffect, useState } from "react";
import { getAppIcon } from "../../platform";
import "./AppIcon.css";

// appId -> data URL, or null when the app has no readable logo.
const cache = new Map<string, string | null>();
const pending = new Map<string, Promise<string | null>>();

function loadIcon(appId: string): Promise<string | null> {
  let request = pending.get(appId);
  if (!request) {
    request = getAppIcon(appId).then((base64) => {
      const url = base64 ? `data:image/png;base64,${base64}` : null;
      cache.set(appId, url);
      pending.delete(appId);
      return url;
    });
    pending.set(appId, request);
  }
  return request;
}

interface AppIconProps {
  appId?: string;
  appName?: string;
  iconUrl?: string;
  size?: number;
  className?: string;
  /** Shown instead of the initial while there is no logo. */
  fallback?: React.ReactNode;
}

/** The sending app's logo, falling back to its initial on a tinted tile. */
export const AppIcon: React.FC<AppIconProps> = ({ appId, appName, iconUrl, size = 20, className = "", fallback }) => {
  const [url, setUrl] = useState<string | null>(() => {
    if (iconUrl) return iconUrl;
    return appId ? cache.get(appId) ?? null : null;
  });

  useEffect(() => {
    if (iconUrl) {
      setUrl(iconUrl);
      return;
    }
    if (!appId) {
      setUrl(null);
      return;
    }
    if (cache.has(appId)) {
      setUrl(cache.get(appId) ?? null);
      return;
    }
    let cancelled = false;
    loadIcon(appId).then((result) => {
      if (!cancelled) setUrl(result);
    });
    return () => {
      cancelled = true;
    };
  }, [appId, iconUrl]);

  const style = { width: size, height: size, borderRadius: Math.round(size * 0.28) };
  if (url) {
    return <img className={`app-icon ${className}`} style={style} src={url} alt="" draggable={false} />;
  }
  if (fallback) return <>{fallback}</>;
  const initial = (appName || "?").trim().charAt(0).toUpperCase() || "?";
  return (
    <span
      className={`app-icon app-icon-fallback ${className}`}
      style={{ ...style, fontSize: Math.round(size * 0.5), background: fallbackColor(appName) }}
      aria-hidden="true"
    >
      {initial}
    </span>
  );
};

/** Gmail's logo. Drawn here: mail comes through the browser, so there is no
 *  installed app to take it from. */
export const GmailIcon: React.FC<{ size?: number }> = ({ size = 20 }) => (
  <svg className="app-icon" width={size} height={size} viewBox="48 31 96 96" aria-hidden="true">
    <path fill="#4285f4" d="M58 108h14V74L52 59v43c0 3.32 2.69 6 6 6" />
    <path fill="#34a853" d="M120 108h14c3.32 0 6-2.69 6-6V59l-20 15" />
    <path fill="#fbbc04" d="M120 48v26l20-15v-8c0-7.42-8.47-11.65-14.4-7.2" />
    <path fill="#ea4335" d="M72 74V48l24 18 24-18v26L96 92" />
    <path fill="#c5221f" d="M52 51v8l20 15V48l-5.6-4.2c-5.94-4.45-14.4-.22-14.4 7.2" />
  </svg>
);

/** The icon of the program something came from, with a small mark of what it
 *  is about; just the mark when the program isn't known. */
export const OriginIcon: React.FC<{ app?: string | null; size?: number; children: React.ReactNode }> = ({ app, size = 22, children }) =>
  app ? (
    <span className="origin-icon">
      <AppIcon appId={app} appName={app.split("\\").pop()} size={size} />
      <span className="origin-mark">{children}</span>
    </span>
  ) : (
    <>{children}</>
  );

/** A solid disc with a tick in it: in the colour of the text around it, or
 *  `blue` for files and downloads that are done. */
export const DoneTick: React.FC<{ blue?: boolean }> = ({ blue }) => (
  <svg className={blue ? "done-tick-blue" : undefined} width="15" height="15" viewBox="0 0 15 15" role="img" aria-label="Done">
    <circle cx="7.5" cy="7.5" r="7" fill="currentColor" />
    <path d="M4.5 7.8l2.1 2.1 4-4.3" fill="none" stroke={blue ? "#fff" : "#000"} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

function fallbackColor(name = ""): string {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  return `hsl(${Math.abs(hash) % 360} 45% 38%)`;
}

export default AppIcon;
