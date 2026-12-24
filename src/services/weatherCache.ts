import type { Weather } from "../platform";

const STORAGE_KEY = "float_weather_cache_v1";
export const WEATHER_TTL_MS = 15 * 60_000;
const WEATHER_MAX_STALE_MS = 7 * 24 * 60 * 60_000;

interface CachedEntry {
  key: string;
  savedAt: number;
  data: Weather;
}

interface CacheEnvelope {
  latest?: CachedEntry;
  byKey?: Record<string, CachedEntry>;
}

export function weatherCacheKey(
  city: string,
  fahrenheit: boolean,
  lat?: number | null,
  lon?: number | null
): string {
  const normCity = (city.trim() || "auto").toLowerCase();
  const rLat = lat != null ? Math.round(lat * 100) : "";
  const rLon = lon != null ? Math.round(lon * 100) : "";
  return `${normCity}|${rLat}|${rLon}|${fahrenheit ? "f" : "c"}`;
}

function readEnvelope(): CacheEnvelope {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") return parsed as CacheEnvelope;
  } catch {
    // Ignore corrupt or blocked localStorage
  }
  return {};
}

export interface CachedWeatherResult {
  weather: Weather;
  savedAt: number;
  fresh: boolean;
  exactKeyMatch: boolean;
}

/** The city and the unit of a key, without the coordinates. */
function placeOf(key: string): string {
  const parts = key.split("|");
  return `${parts[0]}|${parts[parts.length - 1]}`;
}

/**
 * Returns the cached weather for `key`, along with its freshness. The latest
 * entry also counts if only its coordinates differ (they are filled in after
 * the first lookup), but never another city's.
 */
export function readCachedWeather(key: string): CachedWeatherResult | null {
  const env = readEnvelope();
  const now = Date.now();

  const exact = env.byKey?.[key];
  if (exact?.data && now - exact.savedAt <= WEATHER_MAX_STALE_MS) {
    return {
      weather: exact.data,
      savedAt: exact.savedAt,
      fresh: now - exact.savedAt < WEATHER_TTL_MS,
      exactKeyMatch: true,
    };
  }

  if (
    env.latest?.data &&
    placeOf(env.latest.key) === placeOf(key) &&
    now - env.latest.savedAt <= WEATHER_MAX_STALE_MS
  ) {
    return {
      weather: env.latest.data,
      savedAt: env.latest.savedAt,
      fresh: false,
      exactKeyMatch: false,
    };
  }

  return null;
}

export function writeCachedWeather(key: string, data: Weather): void {
  try {
    const env = readEnvelope();
    const entry: CachedEntry = { key, savedAt: Date.now(), data };
    const byKey = { ...(env.byKey ?? {}) };
    byKey[key] = entry;

    // Keep at most 4 recent locations to keep storage tiny.
    const keys = Object.keys(byKey);
    if (keys.length > 4) {
      keys
        .sort((a, b) => (byKey[a]?.savedAt ?? 0) - (byKey[b]?.savedAt ?? 0))
        .slice(0, keys.length - 4)
        .forEach((k) => delete byKey[k]);
    }

    const next: CacheEnvelope = { latest: entry, byKey };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

export function formatCacheAge(savedAt: number): string {
  const mins = Math.max(0, Math.floor((Date.now() - savedAt) / 60_000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}
