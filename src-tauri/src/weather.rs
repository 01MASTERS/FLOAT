//! Weather, forecast, air quality, auto-location and city search from Open-Meteo
//! (https://open-meteo.com), no API key. Opt-in: the frontend only calls
//! this when Weather is enabled or when the user searches a city.

use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const CACHE_FOR: Duration = Duration::from_secs(15 * 60);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherLocation {
    name: String,
    region: Option<String>,
    country: Option<String>,
    country_code: Option<String>,
    latitude: f64,
    longitude: f64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HourlyWeather {
    time: String,
    temperature: f64,
    code: u32,
    is_day: bool,
    precip_prob: Option<u8>,
    uv_index: Option<f64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyWeather {
    date: String,
    code: u32,
    high: f64,
    low: f64,
    precip_prob_max: Option<u8>,
    uv_index_max: Option<f64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Weather {
    city: String,
    region: Option<String>,
    country: Option<String>,
    latitude: f64,
    longitude: f64,
    timezone: Option<String>,
    utc_offset_seconds: i32,
    /// In the requested unit.
    temperature: f64,
    feels_like: Option<f64>,
    high: Option<f64>,
    low: Option<f64>,
    /// WMO weather interpretation code.
    code: u32,
    is_day: bool,
    humidity: Option<u8>,
    wind_speed: Option<f64>,
    wind_gusts: Option<f64>,
    wind_direction: Option<u16>,
    cloud_cover: Option<u8>,
    uv_index: Option<f64>,
    precip_prob: Option<u8>,
    sunrise: Option<String>,
    sunset: Option<String>,
    aqi: Option<u32>,
    pm25: Option<f64>,
    hourly: Vec<HourlyWeather>,
    daily: Vec<DailyWeather>,
    fetched_at: u64,
}

#[derive(Deserialize)]
struct GeoResponse {
    results: Option<Vec<GeoResult>>,
}

#[derive(Deserialize)]
struct GeoResult {
    name: String,
    admin1: Option<String>,
    country: Option<String>,
    country_code: Option<String>,
    latitude: f64,
    longitude: f64,
}

#[derive(Deserialize)]
struct Forecast {
    timezone: Option<String>,
    utc_offset_seconds: Option<i32>,
    current: Current,
    hourly: Option<Hourly>,
    daily: Option<Daily>,
}

#[derive(Deserialize)]
struct Current {
    temperature_2m: f64,
    apparent_temperature: Option<f64>,
    relative_humidity_2m: Option<f64>,
    weather_code: u32,
    is_day: u8,
    wind_speed_10m: Option<f64>,
    wind_gusts_10m: Option<f64>,
    wind_direction_10m: Option<f64>,
    cloud_cover: Option<f64>,
    uv_index: Option<f64>,
}

#[derive(Deserialize)]
struct Hourly {
    time: Vec<String>,
    temperature_2m: Vec<f64>,
    weather_code: Option<Vec<u32>>,
    is_day: Option<Vec<u8>>,
    precipitation_probability: Option<Vec<Option<u8>>>,
    uv_index: Option<Vec<Option<f64>>>,
}

#[derive(Deserialize)]
struct Daily {
    time: Vec<String>,
    weather_code: Option<Vec<u32>>,
    temperature_2m_max: Vec<f64>,
    temperature_2m_min: Vec<f64>,
    sunrise: Option<Vec<String>>,
    sunset: Option<Vec<String>>,
    uv_index_max: Option<Vec<Option<f64>>>,
    precipitation_probability_max: Option<Vec<Option<u8>>>,
}

#[derive(Deserialize)]
struct AirQualityResponse {
    current: Option<AirQualityCurrent>,
}

#[derive(Deserialize)]
struct AirQualityCurrent {
    us_aqi: Option<f64>,
    pm2_5: Option<f64>,
}

#[derive(Deserialize)]
struct IpApiLocation {
    city: Option<String>,
    #[serde(rename = "regionName")]
    region_name: Option<String>,
    country: Option<String>,
    lat: Option<f64>,
    lon: Option<f64>,
}

#[derive(Deserialize)]
struct FreeIpLocation {
    #[serde(rename = "cityName")]
    city_name: Option<String>,
    #[serde(rename = "regionName")]
    region_name: Option<String>,
    #[serde(rename = "countryName")]
    country_name: Option<String>,
    latitude: Option<f64>,
    longitude: Option<f64>,
}

static CACHE: Mutex<Option<(String, Instant, Weather)>> = Mutex::new(None);

fn agent(timeout_secs: u64) -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(timeout_secs)))
        .user_agent("FLOAT (https://github.com/Sahaj1207/FLOAT)")
        .build()
        .into()
}

fn clean_opt_str(s: Option<String>) -> Option<String> {
    s.map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

fn auto_locate() -> Result<WeatherLocation, String> {
    let http = agent(6);
    // 1. Try ip-api.com
    if let Ok(mut resp) = http.get("http://ip-api.com/json").call() {
        if let Ok(loc) = resp.body_mut().read_json::<IpApiLocation>() {
            if let (Some(c), Some(lat), Some(lon)) = (loc.city, loc.lat, loc.lon) {
                if !c.is_empty() {
                    return Ok(WeatherLocation {
                        name: c,
                        region: clean_opt_str(loc.region_name),
                        country: clean_opt_str(loc.country),
                        country_code: None,
                        latitude: lat,
                        longitude: lon,
                    });
                }
            }
        }
    }

    // 2. Fallback to freeipapi.com
    if let Ok(mut resp) = http.get("https://freeipapi.com/api/json").call() {
        if let Ok(loc) = resp.body_mut().read_json::<FreeIpLocation>() {
            if let (Some(c), Some(lat), Some(lon)) = (loc.city_name, loc.latitude, loc.longitude) {
                if !c.is_empty() {
                    return Ok(WeatherLocation {
                        name: c,
                        region: clean_opt_str(loc.region_name),
                        country: clean_opt_str(loc.country_name),
                        country_code: None,
                        latitude: lat,
                        longitude: lon,
                    });
                }
            }
        }
    }

    Err("Could not auto-detect location".into())
}

fn geocode(query: &str, count: usize) -> Result<Vec<WeatherLocation>, String> {
    let geo: GeoResponse = agent(8)
        .get("https://geocoding-api.open-meteo.com/v1/search")
        .query("name", query)
        .query("count", count.to_string())
        .query("language", "en")
        .call()
        .map_err(|e| e.to_string())?
        .body_mut()
        .read_json()
        .map_err(|e| e.to_string())?;
    Ok(geo
        .results
        .unwrap_or_default()
        .into_iter()
        .map(|r| WeatherLocation {
            name: r.name,
            region: clean_opt_str(r.admin1),
            country: clean_opt_str(r.country),
            country_code: clean_opt_str(r.country_code),
            latitude: r.latitude,
            longitude: r.longitude,
        })
        .collect())
}

fn fetch(
    city: &str,
    fahrenheit: bool,
    coords: Option<(f64, f64)>,
    region_hint: Option<String>,
    country_hint: Option<String>,
) -> Result<Weather, String> {
    let trimmed = city.trim();
    let is_auto = trimmed.is_empty() || trimmed.eq_ignore_ascii_case("auto");

    let place = match coords {
        Some((latitude, longitude)) if !is_auto => WeatherLocation {
            name: trimmed.to_string(),
            region: clean_opt_str(region_hint),
            country: clean_opt_str(country_hint),
            country_code: None,
            latitude,
            longitude,
        },
        _ if is_auto => auto_locate()?,
        _ => geocode(trimmed, 1)?
            .into_iter()
            .next()
            .ok_or_else(|| format!("Couldn't find \"{trimmed}\""))?,
    };

    let forecast: Forecast = agent(8)
        .get("https://api.open-meteo.com/v1/forecast")
        .query("latitude", place.latitude.to_string())
        .query("longitude", place.longitude.to_string())
        .query(
            "current",
            "temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,is_day,wind_speed_10m,wind_gusts_10m,wind_direction_10m,cloud_cover,uv_index",
        )
        .query(
            "hourly",
            "temperature_2m,weather_code,is_day,precipitation_probability,uv_index",
        )
        .query(
            "daily",
            "weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,uv_index_max,precipitation_probability_max",
        )
        .query("forecast_days", "4")
        .query("forecast_hours", "24")
        .query("timezone", "auto")
        .query("temperature_unit", if fahrenheit { "fahrenheit" } else { "celsius" })
        .query("wind_speed_unit", if fahrenheit { "mph" } else { "kmh" })
        .call()
        .map_err(|e| e.to_string())?
        .body_mut()
        .read_json()
        .map_err(|e| e.to_string())?;

    // Best-effort air quality fetch; failure shouldn't break weather.
    let aq: Option<AirQualityCurrent> = agent(4)
        .get("https://air-quality-api.open-meteo.com/v1/air-quality")
        .query("latitude", place.latitude.to_string())
        .query("longitude", place.longitude.to_string())
        .query("current", "us_aqi,pm2_5")
        .call()
        .ok()
        .and_then(|mut r| r.body_mut().read_json::<AirQualityResponse>().ok())
        .and_then(|r| r.current);

    let hourly: Vec<HourlyWeather> = forecast
        .hourly
        .map(|h| {
            let len = h.time.len().min(h.temperature_2m.len());
            (0..len)
                .map(|i| HourlyWeather {
                    time: h.time[i].clone(),
                    temperature: h.temperature_2m[i],
                    code: h.weather_code.as_ref().and_then(|c| c.get(i).copied()).unwrap_or(forecast.current.weather_code),
                    is_day: h.is_day.as_ref().and_then(|d| d.get(i).copied()).unwrap_or(forecast.current.is_day) == 1,
                    precip_prob: h.precipitation_probability.as_ref().and_then(|p| p.get(i).copied().flatten()),
                    uv_index: h.uv_index.as_ref().and_then(|u| u.get(i).copied().flatten()),
                })
                .collect()
        })
        .unwrap_or_default();

    let daily_ref = forecast.daily.as_ref();
    let high = daily_ref.and_then(|d| d.temperature_2m_max.first().copied());
    let low = daily_ref.and_then(|d| d.temperature_2m_min.first().copied());
    let sunrise = daily_ref.and_then(|d| d.sunrise.as_ref().and_then(|v| v.first().cloned()));
    let sunset = daily_ref.and_then(|d| d.sunset.as_ref().and_then(|v| v.first().cloned()));

    let daily: Vec<DailyWeather> = forecast
        .daily
        .map(|d| {
            let len = d.time.len().min(d.temperature_2m_max.len()).min(d.temperature_2m_min.len());
            (0..len)
                .map(|i| DailyWeather {
                    date: d.time[i].clone(),
                    code: d.weather_code.as_ref().and_then(|c| c.get(i).copied()).unwrap_or(0),
                    high: d.temperature_2m_max[i],
                    low: d.temperature_2m_min[i],
                    precip_prob_max: d.precipitation_probability_max.as_ref().and_then(|p| p.get(i).copied().flatten()),
                    uv_index_max: d.uv_index_max.as_ref().and_then(|u| u.get(i).copied().flatten()),
                })
                .collect()
        })
        .unwrap_or_default();

    let current_precip = hourly.first().and_then(|h| h.precip_prob);
    let fetched_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    Ok(Weather {
        city: place.name,
        region: place.region,
        country: place.country,
        latitude: place.latitude,
        longitude: place.longitude,
        timezone: forecast.timezone,
        utc_offset_seconds: forecast.utc_offset_seconds.unwrap_or(0),
        temperature: forecast.current.temperature_2m,
        feels_like: forecast.current.apparent_temperature,
        high,
        low,
        code: forecast.current.weather_code,
        is_day: forecast.current.is_day == 1,
        humidity: forecast.current.relative_humidity_2m.map(|v| v.round().clamp(0.0, 100.0) as u8),
        wind_speed: forecast.current.wind_speed_10m,
        wind_gusts: forecast.current.wind_gusts_10m,
        wind_direction: forecast.current.wind_direction_10m.map(|v| v.round().rem_euclid(360.0) as u16),
        cloud_cover: forecast.current.cloud_cover.map(|v| v.round().clamp(0.0, 100.0) as u8),
        uv_index: forecast.current.uv_index,
        precip_prob: current_precip,
        sunrise,
        sunset,
        aqi: aq.as_ref().and_then(|a| a.us_aqi.map(|v| v.round().max(0.0) as u32)),
        pm25: aq.as_ref().and_then(|a| a.pm2_5),
        hourly,
        daily,
        fetched_at,
    })
}

/// Search matching cities on Open-Meteo for the Weather tab's location picker.
#[tauri::command]
pub async fn search_weather_locations(query: String) -> Result<Vec<WeatherLocation>, String> {
    let trimmed = query.trim().to_string();
    if trimmed.chars().count() < 2 {
        return Ok(Vec::new());
    }
    tauri::async_runtime::spawn_blocking(move || geocode(&trimmed, 6))
        .await
        .map_err(|e| e.to_string())?
}

/// Current conditions and outlook for a city (or auto-located via IP), cached for 15 minutes unless forced.
#[tauri::command]
pub async fn get_weather(
    city: String,
    fahrenheit: bool,
    lat: Option<f64>,
    lon: Option<f64>,
    region: Option<String>,
    country: Option<String>,
    force_refresh: Option<bool>,
) -> Result<Weather, String> {
    let trimmed = city.trim().to_string();
    let query_city = if trimmed.is_empty() && (lat.is_none() || lon.is_none()) {
        "auto".to_string()
    } else {
        trimmed
    };
    let coords = match (lat, lon) {
        (Some(la), Some(lo)) => Some((la, lo)),
        _ => None,
    };
    let key = format!(
        "{}|{:?}|{:?}|{}",
        query_city.to_lowercase(),
        coords.map(|(la, _)| (la * 100.0).round() as i64),
        coords.map(|(_, lo)| (lo * 100.0).round() as i64),
        fahrenheit
    );
    if force_refresh != Some(true) {
        if let Some((k, at, weather)) = CACHE.lock().unwrap().as_ref() {
            if *k == key && at.elapsed() < CACHE_FOR {
                return Ok(weather.clone());
            }
        }
    }
    let weather = tauri::async_runtime::spawn_blocking(move || fetch(&query_city, fahrenheit, coords, region, country))
        .await
        .map_err(|e| e.to_string())??;
    *CACHE.lock().unwrap() = Some((key, Instant::now(), weather.clone()));
    Ok(weather)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "hits open-meteo.com"]
    fn fetches_weather() {
        let w = fetch("London", false, None, None, None).expect("weather");
        println!(
            "{} ({:?}): {:.1} (hi {:?} lo {:?}) code {} day {} hourly={} daily={}",
            w.city,
            w.country,
            w.temperature,
            w.high,
            w.low,
            w.code,
            w.is_day,
            w.hourly.len(),
            w.daily.len()
        );
    }
}
