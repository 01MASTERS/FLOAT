import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CloudRain,
  Compass,
  Droplets,
  MapPin,
  Pencil,
  RefreshCw,
  Search,
  Sparkles,
  Sun,
  Sunrise,
  Sunset,
  Thermometer,
  Umbrella,
  Wind,
} from "lucide-react";
import { getWeather, searchWeatherLocations, Weather, WeatherLocation } from "../../platform";
import { FloatSettings, loadSettings, saveSettings, subscribeToSettings } from "../../services/settings";
import { formatCacheAge, readCachedWeather, weatherCacheKey, WEATHER_TTL_MS, writeCachedWeather } from "../../services/weatherCache";
import { SkyIcon, skyFor, SKY_LABEL } from "./Widgets";
import "./WeatherView.css";

interface Insight {
  tone: "rain" | "uv" | "aqi" | "wind" | "temp" | "calm";
  Icon: React.ComponentType<{ size?: number; strokeWidth?: number }>;
  text: string;
}

const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

function compassDir(deg: number | null): string {
  if (deg == null) return "";
  return COMPASS[Math.round(deg / 45) % 8];
}

/** Format Open-Meteo local ISO timestamp ("2026-12-02T17:51") as "5:51 PM". */
function formatIsoClock(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const match = iso.match(/T(\d{2}):(\d{2})/);
  if (!match) return null;
  const h24 = parseInt(match[1], 10);
  const min = match[2];
  const period = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${min} ${period}`;
}

/** Format Open-Meteo hourly timestamp ("2026-12-02T22:00") as "10 PM". */
function formatHourShort(iso: string): string {
  const match = iso.match(/T(\d{2}):/);
  if (!match) return "";
  const h24 = parseInt(match[1], 10);
  const period = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12} ${period}`;
}

/** Format "2026-12-02" as "Today" or short weekday ("Thu"). */
function formatDayLabel(dateStr: string, index: number): string {
  if (index === 0) return "Today";
  const parts = dateStr.split("-").map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return dateStr;
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  return d.toLocaleDateString(undefined, { weekday: "short", timeZone: "UTC" });
}

/** Current wall-clock time at the target location using its UTC offset. */
function formatLocationTime(utcOffsetSeconds: number): string {
  const d = new Date(Date.now() + utcOffsetSeconds * 1000);
  const h24 = d.getUTCHours();
  const min = String(d.getUTCMinutes()).padStart(2, "0");
  const period = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${min} ${period}`;
}

function uvCategory(uv: number): string {
  if (uv >= 11) return "Ext";
  if (uv >= 8) return "V.High";
  if (uv >= 6) return "High";
  if (uv >= 3) return "Mod";
  return "Low";
}

function aqiCategory(aqi: number): string {
  if (aqi <= 50) return "Good";
  if (aqi <= 100) return "Mod";
  if (aqi <= 150) return "Sens";
  if (aqi <= 200) return "High";
  return "Poor";
}

function buildWeatherInsight(w: Weather, fahrenheit: boolean): Insight {
  const sky = skyFor(w.code);
  const windUnit = fahrenheit ? "mph" : "km/h";
  const nextRain = w.hourly.slice(1, 8).find((h) => (h.precipProb ?? 0) >= 45);
  const clearingHour = w.hourly.slice(1, 7).find((h) => skyFor(h.code) !== "rain" && (h.precipProb ?? 0) < 35);

  if (sky === "storm") {
    return {
      tone: "rain",
      Icon: Umbrella,
      text: "Thunderstorms active nearby — delay outdoor travel if you can.",
    };
  }
  if (sky === "rain") {
    return {
      tone: "rain",
      Icon: Umbrella,
      text: clearingHour
        ? `Rain right now, easing around ${formatHourShort(clearingHour.time)}.`
        : "Rain in the area — carry an umbrella when heading out.",
    };
  }
  if (nextRain) {
    return {
      tone: "rain",
      Icon: CloudRain,
      text: `Rain likely around ${formatHourShort(nextRain.time)} (${nextRain.precipProb}% chance) — pack an umbrella.`,
    };
  }
  if (sky === "snow") {
    return {
      tone: "temp",
      Icon: Thermometer,
      text: "Snowy conditions — layer up and allow extra travel time.",
    };
  }
  if (sky === "fog") {
    return {
      tone: "wind",
      Icon: Compass,
      text: "Foggy visibility right now — take extra care on the road.",
    };
  }
  if (w.aqi != null && w.aqi >= 101) {
    return {
      tone: "aqi",
      Icon: Wind,
      text:
        w.aqi >= 151
          ? `Unhealthy air quality (AQI ${w.aqi}) — limit prolonged outdoor exertion.`
          : `Moderate-sensitive air (AQI ${w.aqi}) — consider shorter outdoor workouts.`,
    };
  }
  if (w.isDay && w.uvIndex != null && w.uvIndex >= 6) {
    return {
      tone: "uv",
      Icon: Sun,
      text: `${uvCategory(w.uvIndex)} UV (${Math.round(w.uvIndex)}) right now — sunglasses & SPF recommended.`,
    };
  }
  const windyLimit = fahrenheit ? 19 : 30;
  const gustLimit = fahrenheit ? 28 : 45;
  if ((w.windSpeed != null && w.windSpeed >= windyLimit) || (w.windGusts != null && w.windGusts >= gustLimit)) {
    const dir = compassDir(w.windDirection);
    const speed = Math.round(w.windSpeed ?? 0);
    const gustNote = w.windGusts && w.windGusts >= gustLimit ? ` (gusts ${Math.round(w.windGusts)})` : "";
    return {
      tone: "wind",
      Icon: Wind,
      text: `Breezy ${dir ? `${dir} ` : ""}winds at ${speed} ${windUnit}${gustNote}.`,
    };
  }
  const feelDiff = w.feelsLike != null ? w.feelsLike - w.temperature : 0;
  if (Math.abs(feelDiff) >= (fahrenheit ? 6 : 3)) {
    return {
      tone: "temp",
      Icon: Thermometer,
      text:
        feelDiff > 0
          ? `Feels warmer at ${Math.round(w.feelsLike!)}° with ${w.humidity ?? "--"}% humidity.`
          : `Feels cooler at ${Math.round(w.feelsLike!)}° in the breeze — keep a layer handy.`,
    };
  }
  if (w.high != null && w.low != null && w.high - w.low >= (fahrenheit ? 18 : 10)) {
    return {
      tone: "temp",
      Icon: Thermometer,
      text: `${Math.round(w.high - w.low)}° temperature swing today (${Math.round(w.low)}° to ${Math.round(w.high)}°).`,
    };
  }

  const sunsetStr = formatIsoClock(w.sunset);
  const sunriseStr = formatIsoClock(w.sunrise);
  if (w.isDay && sunsetStr) {
    const aqiNote = w.aqi != null && w.aqi <= 50 ? ` · Crisp air (AQI ${w.aqi})` : "";
    return {
      tone: "calm",
      Icon: Sparkles,
      text: `${SKY_LABEL[sky]} through the day · Sunset at ${sunsetStr}${aqiNote}.`,
    };
  }
  if (!w.isDay) {
    const lowStr = w.low != null ? `${Math.round(w.low)}°` : `${Math.round(w.temperature)}°`;
    return {
      tone: "calm",
      Icon: Sunrise,
      text: `${SKY_LABEL[sky]} tonight, dipping near ${lowStr}${sunriseStr ? ` · Sunrise ${sunriseStr}` : ""}.`,
    };
  }
  return {
    tone: "calm",
    Icon: Sparkles,
    text: `${SKY_LABEL[sky]} · ${w.humidity != null ? `${w.humidity}% humidity` : "Comfortable conditions"}.`,
  };
}

function formatLocationPlace(w: Weather): { primary: string; secondary: string } {
  const parts = [w.region && w.region !== w.city ? w.region : null, w.country].filter(Boolean) as string[];
  return {
    primary: w.city,
    secondary: parts.join(", "),
  };
}

export const WeatherView: React.FC = () => {
  const [settings, setSettings] = useState<FloatSettings>(() => loadSettings());
  useEffect(() => subscribeToSettings(setSettings), []);

  const hasLocation = settings.weatherEnabled;
  const cacheKey = weatherCacheKey(
    settings.weatherCity,
    settings.weatherFahrenheit,
    settings.weatherLat,
    settings.weatherLon
  );
  const [editingLocation, setEditingLocation] = useState(!hasLocation);

  const [weather, setWeather] = useState<Weather | null>(() =>
    hasLocation ? readCachedWeather(cacheKey)?.weather ?? null : null
  );
  const [cachedAt, setCachedAt] = useState<number | null>(() =>
    hasLocation ? readCachedWeather(cacheKey)?.savedAt ?? null : null
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<WeatherLocation[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!hasLocation) setEditingLocation(true);
  }, [hasLocation]);

  const fetchWeather = useCallback(
    (force = false) => {
      if (!hasLocation) return;
      setLoading(true);
      setError(null);
      getWeather(settings.weatherCity.trim() || "auto", settings.weatherFahrenheit, {
        lat: settings.weatherLat,
        lon: settings.weatherLon,
        region: settings.weatherRegion,
        country: settings.weatherCountry,
        forceRefresh: force,
      })
        .then((w) => {
          setWeather(w);
          setCachedAt(Date.now());
          setError(null);
          writeCachedWeather(cacheKey, w);
        })
        .catch((e) => setError(String(e)))
        .finally(() => setLoading(false));
    },
    [
      hasLocation,
      cacheKey,
      settings.weatherCity,
      settings.weatherFahrenheit,
      settings.weatherLat,
      settings.weatherLon,
      settings.weatherRegion,
      settings.weatherCountry,
    ]
  );

  useEffect(() => {
    if (!hasLocation) {
      setWeather(null);
      setCachedAt(null);
      return;
    }
    const cached = readCachedWeather(cacheKey);
    if (cached) {
      setWeather(cached.weather);
      setCachedAt(cached.savedAt);
    }
    if (!cached || !cached.fresh || !cached.exactKeyMatch) {
      fetchWeather(false);
    }
    const onOnline = () => fetchWeather(false);
    window.addEventListener("online", onOnline);
    const timer = setInterval(() => fetchWeather(false), WEATHER_TTL_MS);
    return () => {
      window.removeEventListener("online", onOnline);
      clearInterval(timer);
    };
  }, [hasLocation, cacheKey, fetchWeather]);

  // Debounced Open-Meteo location search
  useEffect(() => {
    if (!editingLocation) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResults([]);
      setSearching(false);
      setSearchError(null);
      return;
    }
    let cancelled = false;
    setSearching(true);
    setSearchError(null);
    const timer = setTimeout(() => {
      searchWeatherLocations(trimmed)
        .then((list) => {
          if (!cancelled) {
            setResults(list);
            setSearchError(list.length === 0 ? `No places matching "${trimmed}"` : null);
          }
        })
        .catch((e) => {
          if (!cancelled) setSearchError(String(e));
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 260);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, editingLocation]);

  useEffect(() => {
    if (editingLocation) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [editingLocation]);

  const applyLocation = (loc: WeatherLocation) => {
    const current = loadSettings();
    saveSettings({
      ...current,
      weatherEnabled: true,
      weatherCity: loc.name,
      weatherRegion: loc.region ?? "",
      weatherCountry: loc.country ?? "",
      weatherLat: loc.latitude,
      weatherLon: loc.longitude,
    });
    setQuery("");
    setResults([]);
    setEditingLocation(false);
  };

  const submitCityDirect = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    if (results.length > 0) {
      applyLocation(results[0]);
      return;
    }
    setSearching(true);
    setSearchError(null);
    try {
      const list = await searchWeatherLocations(trimmed);
      if (list.length > 0) {
        applyLocation(list[0]);
      } else {
        setSearchError(`Couldn't find "${trimmed}"`);
      }
    } catch (err) {
      setSearchError(String(err));
    } finally {
      setSearching(false);
    }
  };

  const toggleUnits = (fahrenheit: boolean) => {
    if (fahrenheit === settings.weatherFahrenheit) return;
    const current = loadSettings();
    saveSettings({ ...current, weatherFahrenheit: fahrenheit });
  };

  const hourlySlots = useMemo(() => {
    if (!weather?.hourly.length) return [];
    // Sample Now, +2h, +4h, +6h, +8h (5 crisp columns)
    const indices = [0, 2, 4, 6, 8];
    return indices.map((idx) => weather.hourly[idx]).filter(Boolean);
  }, [weather]);

  const weekRange = useMemo(() => {
    if (!weather?.daily.length) return { min: 0, max: 1 };
    const lows = weather.daily.map((d) => d.low);
    const highs = weather.daily.map((d) => d.high);
    const min = Math.min(...lows);
    const max = Math.max(...highs);
    return { min, max: max === min ? min + 1 : max };
  }, [weather]);

  // ---- Location Search / Setup View ----
  if (editingLocation) {
    return (
      <div className="view wx-view" onClick={(e) => e.stopPropagation()}>
        <div className="view-header">
          <MapPin size={14} strokeWidth={2.2} className="wx-pin-accent" />
          <span className="view-title">{hasLocation ? "Change location" : "Weather"}</span>
          <span className="view-hint">Only your city name goes to open-meteo.com</span>
          {hasLocation && (
            <button
              type="button"
              className="view-action"
              onClick={() => {
                setEditingLocation(false);
                setQuery("");
                setResults([]);
              }}
              data-no-drag="true"
            >
              Cancel
            </button>
          )}
        </div>

        <form className="wx-search-bar" onSubmit={submitCityDirect}>
          <Search size={14} strokeWidth={2.2} className="wx-search-icon" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape" && hasLocation) {
                setEditingLocation(false);
                setQuery("");
              }
            }}
            placeholder="Search city (e.g. Bengaluru, London, Tokyo)…"
            aria-label="Search city for weather"
            spellCheck={false}
            data-no-drag="true"
          />
          {searching && <span className="wx-search-status">Searching…</span>}
        </form>

        <div className="wx-location-list" data-no-drag="true">
          {results.length > 0 ? (
            results.slice(0, 4).map((loc) => {
              const sub = [loc.region && loc.region !== loc.name ? loc.region : null, loc.country]
                .filter(Boolean)
                .join(", ");
              return (
                <button
                  key={`${loc.name}:${loc.latitude}:${loc.longitude}`}
                  type="button"
                  className="wx-location-row"
                  onClick={() => applyLocation(loc)}
                  data-no-drag="true"
                >
                  <MapPin size={13} strokeWidth={2.1} className="wx-row-pin" />
                  <span className="wx-location-name">{loc.name}</span>
                  {sub && <span className="wx-location-sub">{sub}</span>}
                </button>
              );
            })
          ) : searchError ? (
            <div className="wx-search-empty">{searchError}</div>
          ) : (
            <div className="wx-search-empty">
              {query.trim().length < 2
                ? "Type at least 2 letters to see live conditions, hourly trends & local insights."
                : "Press Enter to select"}
            </div>
          )}
        </div>
      </div>
    );
  }

  // ---- Loading / Error State ----
  if (!weather) {
    return (
      <div className="view wx-view" onClick={(e) => e.stopPropagation()}>
        <div className="view-header">
          <MapPin size={14} strokeWidth={2.2} className="wx-pin-accent" />
          <button
            type="button"
            className="wx-location-trigger"
            onClick={() => setEditingLocation(true)}
            data-no-drag="true"
          >
            <span>{settings.weatherCity || "Auto location"}</span>
            <Pencil size={11} strokeWidth={2.2} />
          </button>
          <button
            type="button"
            className="view-action"
            onClick={() => fetchWeather(true)}
            disabled={loading}
            data-no-drag="true"
          >
            {loading ? "Loading…" : "Retry"}
          </button>
        </div>
        <div className="view-empty">
          {error ? `Couldn't load weather: ${error}` : "Fetching local weather & forecast…"}
        </div>
      </div>
    );
  }

  const sky = skyFor(weather.code);
  const place = formatLocationPlace(weather);
  const insight = buildWeatherInsight(weather, settings.weatherFahrenheit);
  const windUnit = settings.weatherFahrenheit ? "mph" : "km/h";
  const windDir = compassDir(weather.windDirection);
  const sunsetClock = formatIsoClock(weather.sunset);
  const sunriseClock = formatIsoClock(weather.sunrise);
  const localClock = formatLocationTime(weather.utcOffsetSeconds);

  return (
    <div className="view wx-view" onClick={(e) => e.stopPropagation()}>
      <div className="wx-topbar">
        <button
          type="button"
          className="wx-location-trigger"
          onClick={() => setEditingLocation(true)}
          title="Change weather location"
          data-no-drag="true"
        >
          <MapPin size={13} strokeWidth={2.3} className="wx-pin-accent" />
          <span className="wx-loc-primary">{place.primary}</span>
          {place.secondary && <span className="wx-loc-secondary">{place.secondary}</span>}
          <span className="wx-loc-time">
            · {localClock}
            {error && cachedAt ? ` · cached ${formatCacheAge(cachedAt)}` : ""}
          </span>
          <Pencil size={10} strokeWidth={2.2} className="wx-loc-edit" />
        </button>

        <div className="wx-topbar-actions">
          <div className="segmented wx-unit-seg" role="group" aria-label="Temperature unit">
            <button
              type="button"
              className={!settings.weatherFahrenheit ? "active" : ""}
              onClick={() => toggleUnits(false)}
              data-no-drag="true"
            >
              °C
            </button>
            <button
              type="button"
              className={settings.weatherFahrenheit ? "active" : ""}
              onClick={() => toggleUnits(true)}
              data-no-drag="true"
            >
              °F
            </button>
          </div>
          <button
            type="button"
            className={`wx-refresh-btn ${loading ? "spinning" : ""}`}
            onClick={() => fetchWeather(true)}
            disabled={loading}
            aria-label="Refresh weather"
            title="Refresh"
            data-no-drag="true"
          >
            <RefreshCw size={12} strokeWidth={2.2} />
          </button>
        </div>
      </div>

      <div className="wx-grid">
        {/* Left: Hero condition, actionable insight & core metrics */}
        <div className="wx-card wx-current-card">
          <div className="wx-hero-row">
            <SkyIcon sky={sky} day={weather.isDay} className="wx-hero-icon" />
            <span className="wx-hero-temp">{Math.round(weather.temperature)}°</span>
            <div className="wx-hero-meta">
              <span className="wx-hero-cond">{SKY_LABEL[sky]}</span>
              <span className="wx-hero-range">
                {weather.feelsLike != null ? `Feels ${Math.round(weather.feelsLike)}°` : ""}
                {weather.feelsLike != null && weather.high != null ? " · " : ""}
                {weather.high != null && weather.low != null
                  ? `H ${Math.round(weather.high)}° L ${Math.round(weather.low)}°`
                  : ""}
              </span>
            </div>
          </div>

          <div className={`wx-insight ${insight.tone}`}>
            <insight.Icon size={13} strokeWidth={2.2} />
            <span>{insight.text}</span>
          </div>

          <div className="wx-metrics">
            <div className="wx-metric" title={weather.cloudCover != null ? `Cloud cover ${weather.cloudCover}%` : undefined}>
              <span className="wx-metric-label">
                <Droplets size={10} strokeWidth={2.3} />
                Humidity
              </span>
              <span className="wx-metric-val">{weather.humidity != null ? `${weather.humidity}%` : "—"}</span>
            </div>
            <div
              className="wx-metric"
              title={
                weather.windGusts != null
                  ? `Gusts ${Math.round(weather.windGusts)} ${windUnit}${windDir ? ` · ${windDir}` : ""}`
                  : undefined
              }
            >
              <span className="wx-metric-label">
                <Wind size={10} strokeWidth={2.3} />
                Wind
              </span>
              <span className="wx-metric-val">
                {weather.windSpeed != null ? `${Math.round(weather.windSpeed)} ${windDir || windUnit}` : "—"}
              </span>
            </div>
            <div className="wx-metric" title="Current UV index">
              <span className="wx-metric-label">
                <Sun size={10} strokeWidth={2.3} />
                UV
              </span>
              <span className="wx-metric-val">
                {weather.uvIndex != null ? `${Math.round(weather.uvIndex)} ${uvCategory(weather.uvIndex)}` : "—"}
              </span>
            </div>
            {weather.aqi != null ? (
              <div
                className="wx-metric"
                title={weather.pm25 != null ? `PM2.5 ${weather.pm25.toFixed(1)} µg/m³` : "US Air Quality Index"}
              >
                <span className="wx-metric-label">
                  <Sparkles size={10} strokeWidth={2.3} />
                  AQI
                </span>
                <span className="wx-metric-val">
                  {weather.aqi} {aqiCategory(weather.aqi)}
                </span>
              </div>
            ) : (
              <div className="wx-metric" title={sunriseClock && sunsetClock ? `Sunrise ${sunriseClock} · Sunset ${sunsetClock}` : undefined}>
                <span className="wx-metric-label">
                  <Sunset size={10} strokeWidth={2.3} />
                  Sunset
                </span>
                <span className="wx-metric-val">{sunsetClock ?? "—"}</span>
              </div>
            )}
          </div>
        </div>

        {/* Right: Hourly progression + 4-day temperature range outlook */}
        <div className="wx-right-col">
          <div className="wx-card wx-hourly-card">
            {hourlySlots.map((h, i) => {
              const slotTemp = i === 0 ? weather.temperature : h.temperature;
              const slotCode = i === 0 ? weather.code : h.code;
              const slotDay = i === 0 ? weather.isDay : h.isDay;
              return (
                <div key={h.time} className="wx-hour-slot">
                  <span className="wx-hour-time">{i === 0 ? "Now" : formatHourShort(h.time)}</span>
                  <SkyIcon sky={skyFor(slotCode)} day={slotDay} className="wx-hour-icon" />
                  <span className="wx-hour-temp">{Math.round(slotTemp)}°</span>
                  <span className={`wx-hour-rain ${(h.precipProb ?? 0) >= 20 ? "on" : ""}`}>
                    {(h.precipProb ?? 0) >= 20 ? `${h.precipProb}%` : "\u00a0"}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="wx-card wx-daily-card">
            {weather.daily.slice(0, 4).map((d, i) => {
              const span = weekRange.max - weekRange.min;
              const leftPct = ((d.low - weekRange.min) / span) * 100;
              const widthPct = Math.max(12, ((d.high - d.low) / span) * 100);
              return (
                <div key={d.date} className="wx-day-row">
                  <span className="wx-day-name">{formatDayLabel(d.date, i)}</span>
                  <SkyIcon sky={skyFor(d.code)} day={true} className="wx-day-icon" />
                  <span className="wx-day-rain">
                    {(d.precipProbMax ?? 0) >= 25 ? `${d.precipProbMax}%` : ""}
                  </span>
                  <span className="wx-day-low">{Math.round(d.low)}°</span>
                  <div className="wx-day-bar-track">
                    <div
                      className="wx-day-bar-fill"
                      style={{ left: `${leftPct}%`, width: `${Math.min(100 - leftPct, widthPct)}%` }}
                    />
                  </div>
                  <span className="wx-day-high">{Math.round(d.high)}°</span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};

export default WeatherView;
