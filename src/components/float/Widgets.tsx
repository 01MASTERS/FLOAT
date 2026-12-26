import React, { useEffect, useState } from "react";
import {
  CalendarEvent,
  getSystemStats,
  getWeather,
  runSystemCommand,
  SystemStats,
  Weather,
} from "../../platform";
import { FloatSettings, loadSettings, subscribeToSettings } from "../../services/settings";
import { useCalendarStore, upcomingLabel } from "../../services/calendar";
import { formatCacheAge, readCachedWeather, weatherCacheKey, WEATHER_TTL_MS, writeCachedWeather } from "../../services/weatherCache";
import "./Widgets.css";

export { upcomingLabel };

function useSettings(): FloatSettings {
  const [settings, setSettings] = useState(() => loadSettings());
  useEffect(() => subscribeToSettings(setSettings), []);
  return settings;
}

/* ---- Weather ------------------------------------------------------------------ */

export type Sky = "clear" | "partly" | "cloud" | "fog" | "rain" | "snow" | "storm";

/** WMO weather interpretation codes -> a small icon family. */
export function skyFor(code: number): Sky {
  if (code === 0) return "clear";
  if (code <= 2) return "partly";
  if (code === 3) return "cloud";
  if (code === 45 || code === 48) return "fog";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
  if (code >= 95) return "storm";
  return "rain";
}

export const SKY_LABEL: Record<Sky, string> = {
  clear: "Clear",
  partly: "Partly cloudy",
  cloud: "Cloudy",
  fog: "Fog",
  rain: "Rain",
  snow: "Snow",
  storm: "Thunderstorm",
};

const cloudPath = "M7 18h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.1 11.1 3.5 3.5 0 0 0 7 18z";

export const SkyIcon: React.FC<{ sky: Sky; day: boolean; className?: string }> = ({ sky, day, className }) => (
  <svg className={`wx-icon ${sky} ${day ? "day" : "night"} ${className ?? ""}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    {(sky === "clear" || sky === "partly") &&
      (day ? (
        <g className="wx-sun" transform={sky === "partly" ? "translate(4 -3) scale(0.7)" : undefined}>
          <circle cx="12" cy="12" r="4" fill="currentColor" />
          <path d="M12 2.5v2M12 19.5v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2.5 12h2M19.5 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
        </g>
      ) : (
        <path
          className="wx-moon"
          d="M20 13.5A8 8 0 1 1 10.5 4a6.2 6.2 0 0 0 9.5 9.5z"
          fill="currentColor"
          transform={sky === "partly" ? "translate(5 -3) scale(0.65)" : undefined}
        />
      ))}
    {sky !== "clear" && <path className="wx-cloud" d={cloudPath} fill="currentColor" stroke="none" />}
    {sky === "rain" && <path className="wx-drops" d="M9 20.5l-.6 1.6M13 20.5l-.6 1.6M17 20.5l-.6 1.6" />}
    {sky === "snow" && <path className="wx-drops" d="M9 21h.01M13 22h.01M17 21h.01" strokeWidth="2.4" />}
    {sky === "storm" && <path className="wx-bolt" d="m13 17-2.5 3.5h3L12 23" />}
    {sky === "fog" && <path className="wx-drops" d="M5 21h14" />}
  </svg>
);

/** Temperature and sky for the configured city (opt-in). Renders nothing when off. */
export const WeatherChip: React.FC<{ onClick?: () => void }> = ({ onClick }) => {
  const { weatherEnabled, weatherCity, weatherLat, weatherLon, weatherRegion, weatherCountry, weatherFahrenheit } = useSettings();
  const cacheKey = weatherCacheKey(weatherCity, weatherFahrenheit, weatherLat, weatherLon);
  const [weather, setWeather] = useState<Weather | null>(() =>
    weatherEnabled ? readCachedWeather(cacheKey)?.weather ?? null : null
  );
  const [cachedAt, setCachedAt] = useState<number | null>(() =>
    weatherEnabled ? readCachedWeather(cacheKey)?.savedAt ?? null : null
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!weatherEnabled) {
      setWeather(null);
      setCachedAt(null);
      setError(null);
      return;
    }

    const cached = readCachedWeather(cacheKey);
    if (cached) {
      setWeather(cached.weather);
      setCachedAt(cached.savedAt);
    }
    setError(null);

    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retryDelay = 30_000;
    const queryCity = weatherCity.trim() || "auto";

    const load = (force = false) => {
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      getWeather(queryCity, weatherFahrenheit, {
        lat: weatherLat,
        lon: weatherLon,
        region: weatherRegion,
        country: weatherCountry,
        forceRefresh: force,
      })
        .then((w) => {
          if (cancelled) return;
          setWeather(w);
          setCachedAt(Date.now());
          setError(null);
          retryDelay = 30_000;
          writeCachedWeather(cacheKey, w);
        })
        .catch((e) => {
          if (cancelled) return;
          setError(String(e));
          // Retry with backoff only while online; keep showing cached data.
          if (navigator.onLine) {
            retryTimer = setTimeout(() => load(false), retryDelay);
            retryDelay = Math.min(5 * 60_000, retryDelay * 2);
          }
        });
    };

    // Always render cached immediately; refresh silently if stale or mismatched.
    if (!cached || !cached.fresh || !cached.exactKeyMatch) {
      load(false);
    }

    const onOnline = () => load(false);
    window.addEventListener("online", onOnline);
    const timer = setInterval(() => load(false), WEATHER_TTL_MS);
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      window.removeEventListener("online", onOnline);
      clearInterval(timer);
    };
  }, [weatherEnabled, cacheKey, weatherCity, weatherLat, weatherLon, weatherRegion, weatherCountry, weatherFahrenheit]);

  if (!weatherEnabled) return null;
  if (!weather) {
    return (
      <button
        type="button"
        className="wx-chip wx-chip-btn muted"
        title={error ?? "Open Weather"}
        onClick={(e) => {
          e.stopPropagation();
          onClick?.();
        }}
        data-no-drag="true"
      >
        {error ? "Weather unavailable" : "Loading weather…"}
      </button>
    );
  }
  const sky = skyFor(weather.code);
  const range =
    weather.high != null && weather.low != null ? ` · H ${Math.round(weather.high)}° L ${Math.round(weather.low)}°` : "";
  const ageNote = error && cachedAt ? ` · updated ${formatCacheAge(cachedAt)}` : "";
  return (
    <button
      type="button"
      className="wx-chip wx-chip-btn"
      title={`${weather.city}: ${SKY_LABEL[sky]}${range}${ageNote}`}
      onClick={(e) => {
        e.stopPropagation();
        onClick?.();
      }}
      data-no-drag="true"
    >
      <SkyIcon sky={sky} day={weather.isDay} />
      <span className="wx-temp">{Math.round(weather.temperature)}°</span>
    </button>
  );
};

/* ---- Calendar -------------------------------------------------------------------- */

// Longer than this, an event is a span (a trip, a course), not an appointment.
const SPAN_MS = 12 * 60 * 60_000;

/**
 * Whether an event is an appointment worth showing as "next", like Apple's
 * Up Next: not all-day, and not a multi-day span that's just in progress.
 */
export const isAppointment = (e: CalendarEvent) => !e.allDay && e.end - e.start < SPAN_MS;

/** The next event from the centralized calendar store, or null (none, or no feeds). */
export function useNextEvent(): CalendarEvent | null {
  const { events } = useCalendarStore();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(tick);
  }, []);

  return events.find((e) => e.end > now && isAppointment(e)) ?? events.find((e) => e.end > now) ?? null;
}

/* ---- System stats ------------------------------------------------------------------ */

function rate(bytesPerSec: number): string {
  if (bytesPerSec >= 1024 * 1024) return `${(bytesPerSec / 1024 / 1024).toFixed(1)} MB/s`;
  if (bytesPerSec >= 1024) return `${Math.round(bytesPerSec / 1024)} KB/s`;
  return "0 KB/s";
}

const Meter: React.FC<{ label: string; percent: number }> = ({ label, percent }) => (
  <button
    type="button"
    className="stat"
    title={`${label} ${Math.round(percent)}% · Open Task Manager`}
    onClick={(e) => {
      e.stopPropagation();
      runSystemCommand("taskmanager").catch(() => {});
    }}
    data-no-drag="true"
  >
    <span className="stat-label">{label}</span>
    <span className="stat-bar">
      <span className={percent > 85 ? "hot" : ""} style={{ width: `${Math.min(100, percent)}%` }} />
    </span>
    <span className="stat-value">{Math.round(percent)}%</span>
  </button>
);

/** CPU, memory and network speed; sampled only while mounted. */
export const StatsStrip: React.FC = () => {
  const [stats, setStats] = useState<SystemStats | null>(null);
  useEffect(() => {
    let isMounted = true;
    const load = () => getSystemStats().then((s) => isMounted && s && setStats(s));
    load();
    const timer = setInterval(load, 1500);
    return () => {
      isMounted = false;
      clearInterval(timer);
    };
  }, []);
  if (!stats) return <div className="cc-card stats-strip" />;
  return (
    <div className="cc-card stats-strip">
      <Meter label="CPU" percent={stats.cpu} />
      <Meter label="RAM" percent={(stats.memoryUsed / stats.memoryTotal) * 100} />
      <span className="stat net" title="Download / upload">
        <span>↓ {rate(stats.down)}</span>
        <span>↑ {rate(stats.up)}</span>
      </span>
    </div>
  );
};
