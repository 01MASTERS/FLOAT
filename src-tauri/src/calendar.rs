//! Upcoming events from a private ICS (iCalendar) link, which Google
//! Calendar, Outlook and iCloud all provide. Opt-in: nothing is fetched
//! until the user pastes a link in Settings.
//!
//! Recurrence is expanded with the `rrule` crate, which also parses the
//! DTSTART line (UTC, TZID or floating), so one-off events are fed through it
//! too as a single-occurrence rule.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use chrono::{DateTime, Datelike, Duration as ChronoDuration, Local, NaiveDate, NaiveDateTime, TimeZone, Utc};
use rrule::{RRuleSet, Tz};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const CACHE_FOR: Duration = Duration::from_secs(10 * 60);
/// Always return at least this many upcoming events (even past 30 days).
const MIN_EVENTS: usize = 2;
/// Safety cap for the 30-day agenda so all realistic events are included.
const MAX_EVENTS: usize = 500;
/// Primary lookahead window.
const HORIZON_DAYS: i64 = 30;
/// Extended lookahead used only when fewer than MIN_EVENTS fall within HORIZON_DAYS.
const FALLBACK_HORIZON_DAYS: i64 = 365 * 5;
/// Per-event occurrence cap inside the 30-day window.
const MAX_OCCURRENCES_PER_EVENT: u16 = 200;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarFeedPayload {
    pub id: String,
    pub label: String,
    pub url: String,
    pub enabled: bool,
    pub color: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarEvent {
    pub title: String,
    /// Unix milliseconds.
    pub start: i64,
    pub end: i64,
    pub all_day: bool,
    pub location: Option<String>,
    /// Teams / Zoom / Meet / Webex link found in the event, for a Join button.
    pub join_url: Option<String>,
    /// Direct Google Calendar link for this event (or its day view fallback).
    pub event_url: Option<String>,
    pub kind: String, // "meeting" | "birthday" | "task" | "all_day"
    pub feed_color: Option<String>,
    pub feed_label: Option<String>,
}

#[derive(Default)]
struct RawEvent {
    uid: Option<String>,
    recurrence_id: Option<String>,
    summary: String,
    location: Option<String>,
    description: String,
    /// Some calendars (Google) put the meeting link in its own property.
    conference: Option<String>,
    dtstart: Option<String>, // full line, e.g. "DTSTART;TZID=Europe/Paris:20260101T090000"
    dtend_value: Option<String>,
    duration_prop: Option<String>,
    due_value: Option<String>,
    rrule: Vec<String>, // RRULE / EXDATE / RDATE lines
    cancelled: bool,
    is_override: bool, // RECURRENCE-ID: a moved instance of a recurring event
    is_task: bool,
}

#[derive(Clone)]
struct CacheEntry {
    fetched_at: Instant,
    events: Vec<RawParsed>,
}

static CACHE: Mutex<Option<HashMap<String, CacheEntry>>> = Mutex::new(None);

/// An event with its recurrence set ready to query.
#[derive(Clone)]
struct RawParsed {
    uid: Option<String>,
    recurrence_id: Option<String>,
    calendar_id: Option<String>,
    is_google_feed: bool,
    is_recurring: bool,
    title: String,
    location: Option<String>,
    join_url: Option<String>,
    set: RRuleSet,
    duration: ChronoDuration,
    all_day: bool,
    kind: String,
    feed_color: Option<String>,
    feed_label: Option<String>,
}

/// RFC 5545 line unfolding: a line starting with space/tab continues the previous one.
fn unfold(ics: &str) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    for raw in ics.lines() {
        if let Some(rest) = raw.strip_prefix(' ').or_else(|| raw.strip_prefix('\t')) {
            if let Some(last) = lines.last_mut() {
                last.push_str(rest);
                continue;
            }
        }
        lines.push(raw.trim_end_matches('\r').to_string());
    }
    lines
}

fn unescape(text: &str) -> String {
    text.replace("\\n", " ")
        .replace("\\N", " ")
        .replace("\\,", ",")
        .replace("\\;", ";")
        .replace("\\\\", "\\")
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((h << 4) | l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn is_google_calendar_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.contains("calendar.google.com/calendar/ical/")
        || lower.contains("www.google.com/calendar/ical/")
}

fn extract_google_calendar_id(url: &str) -> Option<String> {
    let marker = "/calendar/ical/";
    let idx = url.to_ascii_lowercase().find(marker)?;
    let rest = &url[idx + marker.len()..];
    let encoded_id = rest.split('/').next()?.trim();
    if encoded_id.is_empty() {
        return None;
    }
    Some(percent_decode(encoded_id))
}

/// True only when a property header has the exact parameter `VALUE=DATE`
/// (and NOT `VALUE=DATE-TIME`).
fn is_value_date_param(header: &str) -> bool {
    header
        .split(';')
        .skip(1)
        .any(|p| p.trim().eq_ignore_ascii_case("VALUE=DATE"))
}

/// Value digits of a date or date-time ("20260101", "20260101T0900[Z]" or "20260101T090000[Z]") as a naive time.
fn naive(value: &str) -> Option<(NaiveDateTime, bool)> {
    let v = value.trim().trim_end_matches('Z').trim_end_matches('z');
    if let Ok(dt) = NaiveDateTime::parse_from_str(v, "%Y%m%dT%H%M%S") {
        return Some((dt, false));
    }
    if let Ok(dt) = NaiveDateTime::parse_from_str(v, "%Y%m%dT%H%M") {
        return Some((dt, false));
    }
    NaiveDate::parse_from_str(v, "%Y%m%d")
        .ok()
        .map(|d| (d.and_hms_opt(0, 0, 0).unwrap(), true))
}

/// Parse a subset of RFC 5545 DURATION values (e.g. `P1D`, `PT45M`, `PT1H30M`, `P2W`).
fn parse_ics_duration(raw: &str) -> Option<ChronoDuration> {
    let s = raw.trim().to_ascii_uppercase();
    let rest = s.strip_prefix('P')?;
    if rest.is_empty() {
        return None;
    }
    let (date_part, time_part) = match rest.split_once('T') {
        Some((d, t)) => (d, t),
        None => (rest, ""),
    };

    let parse_unit = |part: &str, units: &[(char, i64)]| -> Option<i64> {
        let mut total = 0i64;
        let mut num = String::new();
        for ch in part.chars() {
            if ch.is_ascii_digit() {
                num.push(ch);
            } else {
                let n: i64 = num.parse().ok()?;
                num.clear();
                let mult = units.iter().find(|(u, _)| *u == ch)?.1;
                total = total.checked_add(n.checked_mul(mult)?)?;
            }
        }
        if !num.is_empty() {
            return None;
        }
        Some(total)
    };

    let date_secs = parse_unit(date_part, &[('W', 7 * 86_400), ('D', 86_400)])?;
    let time_secs = parse_unit(time_part, &[('H', 3_600), ('M', 60), ('S', 1)])?;
    let total = date_secs.checked_add(time_secs)?;
    if total > 0 {
        Some(ChronoDuration::seconds(total))
    } else {
        None
    }
}

/// Common Windows timezone IDs seen in Outlook/Exchange invites to IANA names.
fn map_windows_tzid(line: &str) -> Option<String> {
    let (header, value) = line.split_once(':')?;
    let mut parts: Vec<String> = Vec::new();
    let mut changed = false;
    for param in header.split(';') {
        if let Some(tz) = param.strip_prefix("TZID=").or_else(|| param.strip_prefix("tzid=")) {
            let unquoted = tz.trim_matches('"');
            let iana = match unquoted {
                "India Standard Time" => Some("Asia/Kolkata"),
                "UTC" | "Coordinated Universal Time" | "Greenwich Standard Time" => Some("UTC"),
                "GMT Standard Time" => Some("Europe/London"),
                "W. Europe Standard Time" | "Central Europe Standard Time" | "Romance Standard Time" => {
                    Some("Europe/Paris")
                }
                "Eastern Standard Time" | "US Eastern Standard Time" => Some("America/New_York"),
                "Central Standard Time" => Some("America/Chicago"),
                "Mountain Standard Time" => Some("America/Denver"),
                "Pacific Standard Time" => Some("America/Los_Angeles"),
                "Singapore Standard Time" => Some("Asia/Singapore"),
                "Tokyo Standard Time" => Some("Asia/Tokyo"),
                "AUS Eastern Standard Time" => Some("Australia/Sydney"),
                _ => None,
            };
            if let Some(mapped) = iana {
                parts.push(format!("TZID={mapped}"));
                changed = true;
                continue;
            }
        }
        parts.push(param.to_string());
    }
    if changed {
        Some(format!("{}:{}", parts.join(";"), value))
    } else {
        None
    }
}

/// Normalize UNTIL= in an RRULE line without replacing unrelated substrings.
fn normalize_rrule_line(line: &str, force_utc_until: bool, strip_until_z: bool) -> String {
    let Some((header, value)) = line.split_once(':') else {
        return line.to_string();
    };
    let parts: Vec<String> = value
        .split(';')
        .map(|part| {
            if part.len() >= 6 && part[..6].eq_ignore_ascii_case("UNTIL=") {
                let val = part[6..].trim();
                let upper = val.to_ascii_uppercase();
                if upper.len() == 8 && upper.chars().all(|c| c.is_ascii_digit()) {
                    if force_utc_until {
                        return format!("UNTIL={upper}T235959Z");
                    }
                    return format!("UNTIL={upper}T235959");
                }
                if upper.len() == 15 && upper.as_bytes().get(8) == Some(&b'T') {
                    if force_utc_until {
                        return format!("UNTIL={upper}Z");
                    }
                    return format!("UNTIL={upper}");
                }
                if upper.len() == 16 && upper.ends_with('Z') && strip_until_z {
                    return format!("UNTIL={}", &upper[..15]);
                }
            }
            part.to_string()
        })
        .collect();
    format!("{header}:{}", parts.join(";"))
}

/// Normalize EXDATE / RDATE lines so their format matches DTSTART (all-day UTC midnight or floating/UTC).
fn normalize_date_list_line(line: &str, all_day: bool, use_utc_z: bool) -> String {
    let Some((header, value)) = line.split_once(':') else {
        return line.to_string();
    };
    let prop_name = header.split(';').next().unwrap_or(header).to_ascii_uppercase();
    let header_is_date = is_value_date_param(header);

    if all_day || header_is_date {
        let dates: Vec<String> = value
            .split(',')
            .filter_map(|raw| {
                let cleaned = raw.trim().trim_end_matches('Z').trim_end_matches('z');
                if cleaned.len() >= 8 && cleaned[..8].chars().all(|c| c.is_ascii_digit()) {
                    let suffix = if use_utc_z { "T000000Z" } else { "T000000" };
                    Some(format!("{}{}", &cleaned[..8], suffix))
                } else {
                    None
                }
            })
            .collect();
        if !dates.is_empty() {
            return format!("{prop_name}:{}", dates.join(","));
        }
    }

    if !header.contains(';') {
        return line.to_string();
    }

    // For timed EXDATE/RDATE when falling back to UTC/floating DTSTART, drop TZID if rewriting.
    let vals: Vec<String> = value
        .split(',')
        .filter_map(|raw| {
            let (dt, _) = naive(raw)?;
            let suffix = if use_utc_z { "Z" } else { "" };
            Some(format!("{}{}", dt.format("%Y%m%dT%H%M%S"), suffix))
        })
        .collect();
    if vals.is_empty() {
        line.to_string()
    } else {
        format!("{prop_name}:{}", vals.join(","))
    }
}

fn build_rrule_set(
    dtstart_line: &str,
    start_value: &str,
    start_naive: NaiveDateTime,
    all_day: bool,
    rrule_lines: &[String],
    has_rule: bool,
) -> Option<RRuleSet> {
    let try_parse = |start_line: &str, rules: &[String]| -> Option<RRuleSet> {
        let body = if rules.is_empty() {
            format!("{start_line}\nRRULE:FREQ=DAILY;COUNT=1")
        } else {
            format!("{start_line}\n{}", rules.join("\n"))
        };
        body.parse::<RRuleSet>().ok()
    };

    let format_rules = |include_exdate: bool, force_utc_until: bool, strip_until_z: bool, rewrite_dates: bool, use_utc_z: bool| -> Vec<String> {
        if !has_rule {
            return vec!["RRULE:FREQ=DAILY;COUNT=1".to_string()];
        }
        rrule_lines
            .iter()
            .filter_map(|line| {
                let prop = line.split(&[':', ';'][..]).next().unwrap_or("").to_ascii_uppercase();
                if prop == "EXDATE" && !include_exdate {
                    return None;
                }
                if prop == "RRULE" {
                    Some(normalize_rrule_line(line, force_utc_until, strip_until_z))
                } else if (prop == "EXDATE" || prop == "RDATE") && rewrite_dates {
                    Some(normalize_date_list_line(line, all_day, use_utc_z))
                } else {
                    Some(line.clone())
                }
            })
            .collect()
    };

    if all_day || !start_value.contains('T') {
        let date_only = start_naive.format("%Y%m%d").to_string();
        let start_utc = format!("DTSTART:{date_only}T000000Z");
        let start_float = format!("DTSTART:{date_only}T000000");

        return try_parse(&start_utc, &format_rules(true, true, false, true, true))
            .or_else(|| try_parse(&start_utc, &format_rules(false, true, false, true, true)))
            .or_else(|| try_parse(&start_float, &format_rules(true, false, true, true, false)))
            .or_else(|| try_parse(&start_float, &format_rules(false, false, true, true, false)));
    }

    let mapped_dtstart = map_windows_tzid(dtstart_line);
    let primary_dtstart = mapped_dtstart.as_deref().unwrap_or(dtstart_line);
    let is_utc = start_value.trim().ends_with('Z') || start_value.trim().ends_with('z');
    let start_utc_clean = format!("DTSTART:{}Z", start_naive.format("%Y%m%dT%H%M%S"));
    let start_float_clean = format!("DTSTART:{}", start_naive.format("%Y%m%dT%H%M%S"));

    try_parse(primary_dtstart, &format_rules(true, is_utc, !is_utc, false, is_utc))
        .or_else(|| try_parse(primary_dtstart, &format_rules(true, is_utc, !is_utc, true, is_utc)))
        .or_else(|| try_parse(primary_dtstart, &format_rules(false, is_utc, !is_utc, true, is_utc)))
        .or_else(|| try_parse(&start_utc_clean, &format_rules(true, true, false, true, true)))
        .or_else(|| try_parse(&start_utc_clean, &format_rules(false, true, false, true, true)))
        .or_else(|| try_parse(&start_float_clean, &format_rules(true, false, true, true, false)))
        .or_else(|| try_parse(&start_float_clean, &format_rules(false, false, true, true, false)))
}

fn parse_events(
    ics: &str,
    feed_label: Option<&str>,
    feed_color: Option<&str>,
    feed_url: Option<&str>,
) -> Vec<RawParsed> {
    let is_google_feed = feed_url.map(is_google_calendar_url).unwrap_or(false);
    let calendar_id = feed_url.and_then(extract_google_calendar_id);

    let mut events = Vec::new();
    let mut current: Option<RawEvent> = None;
    for line in unfold(ics) {
        if line.eq_ignore_ascii_case("BEGIN:VEVENT") {
            current = Some(RawEvent {
                is_task: false,
                ..RawEvent::default()
            });
            continue;
        }
        if line.eq_ignore_ascii_case("BEGIN:VTODO") {
            current = Some(RawEvent {
                is_task: true,
                ..RawEvent::default()
            });
            continue;
        }
        if line.eq_ignore_ascii_case("END:VEVENT") || line.eq_ignore_ascii_case("END:VTODO") {
            if let Some(event) = current.take() {
                if let Some(parsed) = finish(
                    event,
                    feed_label,
                    feed_color,
                    calendar_id.as_deref(),
                    is_google_feed,
                ) {
                    events.push(parsed);
                }
            }
            continue;
        }
        let Some(event) = current.as_mut() else { continue };
        let Some((name, value)) = line.split_once(':') else { continue };
        let key = name.split(';').next().unwrap_or(name).to_ascii_uppercase();
        match key.as_str() {
            "UID" => {
                let v = unescape(value).trim().to_string();
                if !v.is_empty() {
                    event.uid = Some(v);
                }
            }
            "SUMMARY" => event.summary = unescape(value),
            "LOCATION" => event.location = Some(unescape(value)).filter(|l| !l.trim().is_empty()),
            "DESCRIPTION" => event.description = unescape(value),
            "URL" | "X-GOOGLE-CONFERENCE" | "CONFERENCE" => event.conference = Some(value.to_string()),
            "DTSTART" => event.dtstart = Some(line.clone()),
            "DTEND" => event.dtend_value = Some(value.to_string()),
            "DURATION" => event.duration_prop = Some(value.to_string()),
            "DUE" => {
                event.due_value = Some(value.to_string());
                if event.dtstart.is_none() {
                    let rest = &line[name.split(';').next().unwrap_or("").len()..];
                    event.dtstart = Some(format!("DTSTART{rest}"));
                }
            }
            "RRULE" | "EXDATE" | "RDATE" => event.rrule.push(line.clone()),
            "STATUS" => {
                let status = value.trim().to_ascii_uppercase();
                if status == "CANCELLED" || status == "COMPLETED" {
                    event.cancelled = true;
                }
            }
            "RECURRENCE-ID" => {
                event.is_override = true;
                event.recurrence_id = Some(value.trim().to_string());
            }
            _ => {}
        }
    }
    events
}

fn finish(
    mut event: RawEvent,
    feed_label: Option<&str>,
    feed_color: Option<&str>,
    calendar_id: Option<&str>,
    is_google_feed: bool,
) -> Option<RawParsed> {
    if event.cancelled {
        return None;
    }
    if event.dtend_value.is_none() {
        event.dtend_value = event.due_value.clone();
    }
    let dtstart = event.dtstart?;
    let (dtstart_header, start_value) = dtstart.split_once(':')?;
    let (start_naive, mut all_day) = naive(start_value)?;
    if is_value_date_param(dtstart_header) {
        all_day = true;
    }

    let duration = event
        .dtend_value
        .as_deref()
        .and_then(naive)
        .map(|(end, _)| end - start_naive)
        .filter(|d| *d > ChronoDuration::zero())
        .or_else(|| event.duration_prop.as_deref().and_then(parse_ics_duration))
        .unwrap_or_else(|| {
            if all_day {
                ChronoDuration::days(1)
            } else {
                ChronoDuration::hours(1)
            }
        });

    // Overrides and one-off events are a single occurrence; keep RDATE-only events too.
    let has_rule = !event.is_override
        && event.rrule.iter().any(|l| {
            let prop = l.split(&[':', ';'][..]).next().unwrap_or("");
            prop.eq_ignore_ascii_case("RRULE") || prop.eq_ignore_ascii_case("RDATE")
        });

    let Some(set) = build_rrule_set(&dtstart, start_value, start_naive, all_day, &event.rrule, has_rule) else {
        eprintln!(
            "[CALENDAR] Skipped unparseable event (all_day={all_day}, start={start_value}, summary_len={})",
            event.summary.len()
        );
        return None;
    };

    let is_birthday = {
        let summary_lower = event.summary.to_lowercase();
        let feed_is_birthday = feed_label
            .map(|l| l.to_lowercase().contains("birthday"))
            .unwrap_or(false);
        let has_yearly = event
            .rrule
            .iter()
            .any(|r| r.to_ascii_uppercase().contains("FREQ=YEARLY"));
        let summary_has_birthday =
            summary_lower.contains("birthday") || summary_lower.contains("'s birthday");
        feed_is_birthday || summary_has_birthday || (has_yearly && all_day)
    };

    let kind = if event.is_task {
        "task".to_string()
    } else if is_birthday {
        "birthday".to_string()
    } else if all_day {
        "all_day".to_string()
    } else {
        "meeting".to_string()
    };

    let join_url = [
        event.conference.as_deref(),
        event.location.as_deref(),
        Some(event.description.as_str()),
    ]
    .into_iter()
    .flatten()
    .find_map(meeting_link);

    Some(RawParsed {
        uid: event.uid,
        recurrence_id: event.recurrence_id,
        calendar_id: calendar_id.map(String::from),
        is_google_feed,
        is_recurring: has_rule,
        title: if event.summary.trim().is_empty() {
            if event.is_task {
                "Task".into()
            } else {
                "Busy".into()
            }
        } else {
            event.summary
        },
        location: event.location,
        join_url,
        set,
        duration,
        all_day,
        kind,
        feed_color: feed_color.map(String::from),
        feed_label: feed_label.map(String::from),
    })
}

/// Build a direct Google Calendar URL (`event?eid=...`) when possible,
/// otherwise fall back to Google Calendar's day view for that event's date.
fn build_event_url(
    parsed: &RawParsed,
    occ_start_utc: DateTime<Utc>,
    local_date: NaiveDate,
) -> Option<String> {
    if parsed.is_google_feed {
        if let (Some(uid), Some(cal_id)) = (parsed.uid.as_deref(), parsed.calendar_id.as_deref()) {
            let uid_len = uid.len();
            let suffix = "@google.com";
            if uid_len > suffix.len() && uid[uid_len - suffix.len()..].eq_ignore_ascii_case(suffix) {
                let master_id = &uid[..uid_len - suffix.len()];
                let instance_id = if let Some(ref rid) = parsed.recurrence_id {
                    if let Some((rid_dt, rid_all_day)) = naive(rid) {
                        if rid_all_day || parsed.all_day {
                            format!("{}_{}", master_id, rid_dt.format("%Y%m%d"))
                        } else {
                            format!("{}_{}Z", master_id, rid_dt.format("%Y%m%dT%H%M%S"))
                        }
                    } else {
                        master_id.to_string()
                    }
                } else if parsed.is_recurring {
                    if parsed.all_day {
                        format!("{}_{}", master_id, occ_start_utc.format("%Y%m%d"))
                    } else {
                        format!("{}_{}", master_id, occ_start_utc.format("%Y%m%dT%H%M%SZ"))
                    }
                } else {
                    master_id.to_string()
                };
                let eid = URL_SAFE_NO_PAD.encode(format!("{instance_id} {cal_id}"));
                return Some(format!("https://calendar.google.com/calendar/event?eid={eid}"));
            }
        }
    }
    Some(format!(
        "https://calendar.google.com/calendar/r/day/{}/{}/{}",
        local_date.year(),
        local_date.month(),
        local_date.day()
    ))
}

/// Hosts of online-meeting links worth a Join button.
const MEETING_HOSTS: [&str; 6] = [
    "teams.microsoft.com",
    "teams.live.com",
    "zoom.us",
    "meet.google.com",
    "webex.com",
    "whereby.com",
];

/// The first online-meeting https link in `text`, if any.
fn meeting_link(text: &str) -> Option<String> {
    text.split(|c: char| c.is_whitespace() || "<>\"'()[]".contains(c))
        .filter(|w| w.starts_with("https://"))
        .map(|w| w.trim_end_matches(|c: char| ".,;".contains(c)))
        .find(|w| {
            let host = w["https://".len()..]
                .split('/')
                .next()
                .unwrap_or("")
                .to_ascii_lowercase();
            MEETING_HOSTS
                .iter()
                .any(|h| host == *h || host.ends_with(&format!(".{h}")))
        })
        .map(str::to_string)
}

fn to_calendar_event(event: &RawParsed, start: DateTime<Tz>, now_ms: i64) -> Option<CalendarEvent> {
    let occ_utc = start.with_timezone(&Utc);
    let (start_ms, end_ms, local_date) = if event.all_day {
        let y = start.year();
        let m = start.month();
        let d = start.day();
        let date = NaiveDate::from_ymd_opt(y, m, d).unwrap_or_else(|| occ_utc.date_naive());
        let local_start = Local
            .with_ymd_and_hms(y, m, d, 0, 0, 0)
            .single()
            .map(|dt| dt.timestamp_millis())
            .unwrap_or_else(|| occ_utc.timestamp_millis());
        let duration_days = event.duration.num_days().max(1);
        let local_end = Local
            .with_ymd_and_hms(y, m, d, 23, 59, 59)
            .single()
            .map(|dt| dt.timestamp_millis() + (duration_days - 1) * 86_400_000)
            .unwrap_or_else(|| (occ_utc + event.duration).timestamp_millis());
        (local_start, local_end, date)
    } else {
        let end = occ_utc + event.duration;
        let ms = occ_utc.timestamp_millis();
        let date = occ_utc.with_timezone(&Local).date_naive();
        (ms, end.timestamp_millis(), date)
    };

    if end_ms <= now_ms {
        return None;
    }

    let event_url = build_event_url(event, occ_utc, local_date);

    Some(CalendarEvent {
        title: event.title.clone(),
        start: start_ms,
        end: end_ms,
        all_day: event.all_day,
        location: event.location.clone(),
        join_url: event.join_url.clone(),
        event_url,
        kind: event.kind.clone(),
        feed_color: event.feed_color.clone(),
        feed_label: event.feed_label.clone(),
    })
}

fn upcoming(events: &[RawParsed], now: DateTime<Utc>) -> Vec<CalendarEvent> {
    let horizon_30d = now + ChronoDuration::days(HORIZON_DAYS);
    let horizon_30d_tz = horizon_30d.with_timezone(&Tz::UTC);
    let now_ms = now.timestamp_millis();
    let mut out = Vec::new();
    let mut seen: HashSet<(Option<String>, String, i64)> = HashSet::new();

    // Pass 1: all upcoming/ongoing events within the next 30 days.
    for event in events {
        let lookback_days = event.duration.num_days().clamp(1, 31);
        let from = (now - ChronoDuration::days(lookback_days)).with_timezone(&Tz::UTC);
        let occurrences = event
            .set
            .clone()
            .after(from)
            .before(horizon_30d_tz)
            .all(MAX_OCCURRENCES_PER_EVENT);

        for start in occurrences.dates {
            if let Some(cal_ev) = to_calendar_event(event, start, now_ms) {
                let key = (event.uid.clone(), cal_ev.title.clone(), cal_ev.start);
                if seen.insert(key) {
                    out.push(cal_ev);
                }
            }
        }
    }

    out.sort_by_key(|e| e.start);

    // Pass 2: if fewer than MIN_EVENTS exist inside 30 days, look further ahead
    // so the calendar section always shows at least the next 2 events.
    if out.len() < MIN_EVENTS {
        let far_horizon = (now + ChronoDuration::days(FALLBACK_HORIZON_DAYS)).with_timezone(&Tz::UTC);
        let mut beyond = Vec::new();
        for event in events {
            let occurrences = event
                .set
                .clone()
                .after(horizon_30d_tz)
                .before(far_horizon)
                .all(MIN_EVENTS as u16);

            for start in occurrences.dates {
                if let Some(cal_ev) = to_calendar_event(event, start, now_ms) {
                    let key = (event.uid.clone(), cal_ev.title.clone(), cal_ev.start);
                    if seen.insert(key) {
                        beyond.push(cal_ev);
                    }
                }
            }
        }
        beyond.sort_by_key(|e| e.start);
        let needed = MIN_EVENTS - out.len();
        out.extend(beyond.into_iter().take(needed));
        out.sort_by_key(|e| e.start);
    }

    out.truncate(MAX_EVENTS);
    out
}

/// The birthdays script (docs/google-birthdays.gs) answers with a web page when it isn't set up right.
const SCRIPT_HELP: &str = "The birthdays script didn't answer. Check that Google Calendar API is added under Services, that access is Anyone, and that the link ends in /exec";

/// A readable reason a calendar link failed.
fn explain(url: &str, e: ureq::Error) -> String {
    match e {
        ureq::Error::StatusCode(_) if url.contains("script.google.com") => SCRIPT_HELP.into(),
        // Google's "public address" only works for calendars shared publicly.
        ureq::Error::StatusCode(404) if url.contains("calendar.google.com") && url.contains("/public/") => {
            "This is the calendar's public address, and the calendar isn't public. In Google Calendar, copy \"Secret address in iCal format\" instead".into()
        }
        ureq::Error::StatusCode(401 | 403 | 404) => {
            "The calendar server didn't accept this link. Copy the private (secret) iCal address again".into()
        }
        ureq::Error::StatusCode(code) => format!("The calendar server answered with an error ({code})"),
        other => format!("Couldn't reach the calendar: {other}"),
    }
}

fn fetch(url: &str) -> Result<String, String> {
    // Calendar apps hand out webcal:// links; they are plain HTTPS.
    let url = url.trim().replacen("webcal://", "https://", 1);
    if !url.starts_with("https://") {
        return Err("The calendar link must start with https:// or webcal://".into());
    }
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(10)))
        .user_agent("FLOAT (https://github.com/01MASTERS/FLOAT)")
        .build()
        .into();
    let body = agent
        .get(&url)
        .call()
        .map_err(|e| explain(&url, e))?
        .body_mut()
        .with_config()
        .limit(8 * 1024 * 1024)
        .read_to_string()
        .map_err(|e| e.to_string())?;
    if !body.contains("BEGIN:VCALENDAR") {
        let script = url.contains("script.google.com");
        return Err(if script { SCRIPT_HELP } else { "That link didn't return a calendar" }.into());
    }
    Ok(body)
}

/// The upcoming events from one or more ICS links (re-downloaded every 10 minutes).
#[tauri::command]
pub async fn get_calendar_events(
    feeds: Vec<CalendarFeedPayload>,
    force: Option<bool>,
) -> Result<Vec<CalendarEvent>, String> {
    let bypass_cache = force.unwrap_or(false);
    let active_feeds: Vec<CalendarFeedPayload> = feeds
        .into_iter()
        .filter(|feed| feed.enabled && !feed.url.trim().is_empty())
        .collect();

    if active_feeds.is_empty() {
        return Ok(Vec::new());
    }

    let mut all_parsed_events: Vec<RawParsed> = Vec::new();
    let mut feeds_to_fetch: Vec<CalendarFeedPayload> = Vec::new();
    let mut failed: Option<String> = None;

    if !bypass_cache {
        let mut cache_guard = CACHE.lock().unwrap();
        let cache_map = cache_guard.get_or_insert_with(HashMap::new);
        for feed in &active_feeds {
            let clean_url = feed.url.trim().replacen("webcal://", "https://", 1);
            if let Some(entry) = cache_map.get(&clean_url) {
                if entry.fetched_at.elapsed() < CACHE_FOR {
                    all_parsed_events.extend(entry.events.clone());
                    continue;
                }
            }
            feeds_to_fetch.push(feed.clone());
        }
    } else {
        feeds_to_fetch = active_feeds.clone();
    }

    if !feeds_to_fetch.is_empty() {
        let mut tasks = Vec::new();
        for feed in feeds_to_fetch {
            let feed_label = feed.label.clone();
            let feed_color = feed.color.clone();
            let feed_url = feed.url.clone();
            tasks.push(tauri::async_runtime::spawn_blocking(move || {
                let res = fetch(&feed_url);
                (feed_url, feed_label, feed_color, res)
            }));
        }

        let mut fetched_results = Vec::new();
        for task in tasks {
            if let Ok(res) = task.await {
                fetched_results.push(res);
            }
        }

        let mut cache_guard = CACHE.lock().unwrap();
        let cache_map = cache_guard.get_or_insert_with(HashMap::new);

        for (feed_url, feed_label, feed_color, res) in fetched_results {
            let clean_url = feed_url.trim().replacen("webcal://", "https://", 1);
            match res {
                Ok(ics) => {
                    let parsed = parse_events(
                        &ics,
                        Some(&feed_label),
                        feed_color.as_deref(),
                        Some(&clean_url),
                    );
                    cache_map.insert(
                        clean_url,
                        CacheEntry {
                            fetched_at: Instant::now(),
                            events: parsed.clone(),
                        },
                    );
                    all_parsed_events.extend(parsed);
                }
                Err(err) => {
                    eprintln!("[CALENDAR] Error fetching feed '{}': {}", feed_label, err);
                    if let Some(entry) = cache_map.get(&clean_url) {
                        all_parsed_events.extend(entry.events.clone());
                    } else {
                        failed.get_or_insert(err);
                    }
                }
            }
        }
    }

    // One broken link mustn't hide the other calendars; with nothing to show, say why.
    if let Some(err) = failed.filter(|_| all_parsed_events.is_empty()) {
        return Err(err);
    }
    Ok(upcoming(&all_parsed_events, Utc::now()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    const ICS: &str = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:Standup\r\nDTSTART:20260105T090000Z\r\nDTEND:20260105T091500Z\r\nRRULE:FREQ=WEEKLY;BYDAY=MO,WE\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:Lunch with\r\n  Sam\\, downtown\r\nDTSTART;TZID=Europe/Paris:20260107T123000\r\nDTEND;TZID=Europe/Paris:20260107T133000\r\nLOCATION:Cafe\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:Old\r\nDTSTART:20200101T090000Z\r\nDTEND:20200101T100000Z\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:Holiday\r\nDTSTART;VALUE=DATE:20260108\r\nDTEND;VALUE=DATE:20260109\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:Gone\r\nSTATUS:CANCELLED\r\nDTSTART:20260107T100000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";

    #[test]
    fn finds_upcoming_events() {
        let events = parse_events(ICS, None, None, None);
        // Tuesday 6 Jan 2026, 12:00 UTC.
        let now = Utc.with_ymd_and_hms(2026, 1, 6, 12, 0, 0).unwrap();
        let next = upcoming(&events, now);
        let first_three_titles: Vec<&str> = next.iter().take(3).map(|e| e.title.as_str()).collect();
        assert_eq!(first_three_titles, vec!["Standup", "Lunch with Sam, downtown", "Holiday"]);
        // Verify capacity is not capped at 3
        assert!(next.len() > 3);
        // Wednesday's standup at 09:00 UTC, 15 minutes long.
        assert_eq!(
            next[0].start,
            Utc.with_ymd_and_hms(2026, 1, 7, 9, 0, 0).unwrap().timestamp_millis()
        );
        assert_eq!(next[0].end - next[0].start, 15 * 60 * 1000);
        assert_eq!(next[0].kind, "meeting");
        // 12:30 in Paris is 11:30 UTC in winter.
        assert_eq!(
            next[1].start,
            Utc.with_ymd_and_hms(2026, 1, 7, 11, 30, 0).unwrap().timestamp_millis()
        );
        assert_eq!(next[1].location.as_deref(), Some("Cafe"));
        assert_eq!(next[1].kind, "meeting");
        assert!(next[2].all_day);
        assert_eq!(next[2].kind, "all_day");
    }

    #[test]
    fn includes_an_event_in_progress() {
        let events = parse_events(ICS, None, None, None);
        let now = Utc.with_ymd_and_hms(2026, 1, 7, 9, 5, 0).unwrap();
        assert_eq!(upcoming(&events, now)[0].title, "Standup");
    }

    #[test]
    fn finds_meeting_links() {
        let teams = "Join: https://teams.microsoft.com/l/meetup-join/19%3a/0?context=x\\nMore";
        assert!(meeting_link(teams).unwrap().starts_with("https://teams.microsoft.com/l/meetup-join/"));
        assert_eq!(meeting_link("https://us02web.zoom.us/j/123.").as_deref(), Some("https://us02web.zoom.us/j/123"));
        assert_eq!(meeting_link("see https://example.com/zoom.us"), None);
        assert_eq!(meeting_link("Room 4"), None);
    }

    #[test]
    fn explains_a_public_google_link() {
        let public = "https://calendar.google.com/calendar/ical/me%40gmail.com/public/basic.ics";
        assert!(explain(public, ureq::Error::StatusCode(404)).contains("Secret address in iCal format"));
        assert!(explain("https://outlook.office365.com/x.ics", ureq::Error::StatusCode(404)).contains("private"));
        assert!(explain("https://script.google.com/macros/s/x/exec", ureq::Error::StatusCode(404)).contains("Anyone"));
    }

    /// Debug against a real calendar: FLOAT_CAL_FILE = path holding the link.
    #[test]
    #[ignore]
    fn real_calendar_times() {
        let url = std::fs::read_to_string(std::env::var("FLOAT_CAL_FILE").unwrap()).unwrap();
        let ics = fetch(&url).expect("fetch");
        let now = Utc::now();
        println!("now {}", now.with_timezone(&chrono::Local));
        for e in upcoming(&parse_events(&ics, None, None, Some(&url)), now) {
            let start = DateTime::from_timestamp_millis(e.start).unwrap().with_timezone(&chrono::Local);
            let end = DateTime::from_timestamp_millis(e.end).unwrap().with_timezone(&chrono::Local);
            println!("event title_len={} all_day={} start={} end={}", e.title.len(), e.all_day, start, end);
        }
        for line in ics
            .lines()
            .filter(|l| l.starts_with("DTSTART") || l.starts_with("DTEND") || l.starts_with("RRULE"))
            .take(12)
        {
            println!("raw {}", line);
        }
    }

    #[test]
    fn handles_all_day_and_annual_birthdays() {
        const BDAY_ICS: &str = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:Sarah's Birthday\r\nDTSTART;VALUE=DATE:19950110\r\nRRULE:FREQ=YEARLY\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        let events = parse_events(BDAY_ICS, Some("Birthdays"), Some("#ec4899"), None);
        let now = Utc.with_ymd_and_hms(2026, 1, 6, 12, 0, 0).unwrap();
        let next = upcoming(&events, now);
        // Minimum-2-events rule expands past 30 days to include next year's occurrence.
        assert_eq!(next.len(), 2);
        assert_eq!(next[0].title, "Sarah's Birthday");
        assert_eq!(next[0].kind, "birthday");
        assert_eq!(next[0].feed_color.as_deref(), Some("#ec4899"));
        assert_eq!(next[0].feed_label.as_deref(), Some("Birthdays"));
        assert!(next[0].all_day);
        assert!(next[1].start > next[0].start);
    }

    #[test]
    fn handles_google_tasks_and_completed_status() {
        const TASK_ICS: &str = "BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nSUMMARY:Finish report\r\nDUE;VALUE=DATE:20260112\r\nSTATUS:NEEDS-ACTION\r\nEND:VTODO\r\nBEGIN:VTODO\r\nSUMMARY:Completed task\r\nDUE;VALUE=DATE:20260111\r\nSTATUS:COMPLETED\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        let events = parse_events(TASK_ICS, Some("Tasks"), Some("#3b82f6"), None);
        let now = Utc.with_ymd_and_hms(2026, 1, 6, 12, 0, 0).unwrap();
        let next = upcoming(&events, now);
        assert_eq!(next.len(), 1);
        assert_eq!(next[0].title, "Finish report");
        assert_eq!(next[0].kind, "task");
        assert_eq!(next[0].feed_label.as_deref(), Some("Tasks"));
    }

    #[test]
    fn shows_at_least_two_events_beyond_30_days() {
        const SPARSE_ICS: &str = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:ev1@google.com\r\nSUMMARY:Soon\r\nDTSTART:20260120T100000Z\r\nDTEND:20260120T110000Z\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:bday@google.com\r\nSUMMARY:Maya's Birthday\r\nDTSTART;VALUE=DATE:19980315\r\nRRULE:FREQ=YEARLY\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:ev3@google.com\r\nSUMMARY:Later Trip\r\nDTSTART;VALUE=DATE:20260501\r\nDTEND;VALUE=DATE:20260503\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        let events = parse_events(SPARSE_ICS, None, None, None);
        let now = Utc.with_ymd_and_hms(2026, 1, 6, 12, 0, 0).unwrap();
        let next = upcoming(&events, now);
        let titles: Vec<&str> = next.iter().map(|e| e.title.as_str()).collect();
        assert_eq!(titles, vec!["Soon", "Maya's Birthday"]);
        assert_eq!(next[1].kind, "birthday");

        // When 0 events are inside 30 days, still returns the next 2 events.
        let earlier = Utc.with_ymd_and_hms(2025, 11, 1, 12, 0, 0).unwrap();
        let next_two = upcoming(&events, earlier);
        assert_eq!(next_two.len(), 2);
        assert_eq!(next_two[0].title, "Soon");
        assert_eq!(next_two[1].title, "Maya's Birthday");
    }

    #[test]
    fn keeps_all_events_within_30_days_over_fifty() {
        let mut ics = String::from("BEGIN:VCALENDAR\r\n");
        for i in 0..65 {
            let day = 1 + (i % 28);
            let hour = 8 + (i / 28);
            ics.push_str(&format!(
                "BEGIN:VEVENT\r\nUID:e{i}@google.com\r\nSUMMARY:Event {i}\r\nDTSTART:202602{day:02}T{hour:02}0000Z\r\nDTEND:202602{day:02}T{hour:02}3000Z\r\nEND:VEVENT\r\n"
            ));
        }
        ics.push_str("END:VCALENDAR\r\n");
        let events = parse_events(&ics, None, None, None);
        let now = Utc.with_ymd_and_hms(2026, 2, 1, 0, 0, 0).unwrap();
        assert_eq!(upcoming(&events, now).len(), 65);
    }

    #[test]
    fn parses_birthdays_with_exdate_until_duration_rdate_and_value_date_time() {
        const TRICKY_ICS: &str = concat!(
            "BEGIN:VCALENDAR\r\n",
            // Annual birthday with EXDATE;VALUE=DATE and UNTIL date-only
            "BEGIN:VEVENT\r\nSUMMARY:Alex's Birthday\r\nDTSTART;VALUE=DATE:19920115\r\nRRULE:FREQ=YEARLY;UNTIL=20300115\r\nEXDATE;VALUE=DATE:20200115\r\nEND:VEVENT\r\n",
            // VALUE=DATE-TIME must stay timed, not all-day
            "BEGIN:VEVENT\r\nSUMMARY:Timed Call\r\nDTSTART;VALUE=DATE-TIME:20260110T143000Z\r\nDURATION:PT45M\r\nEND:VEVENT\r\n",
            // Windows TZID + UNTIL without Z
            "BEGIN:VEVENT\r\nSUMMARY:IST Sync\r\nDTSTART;TZID=India Standard Time:20260110T100000\r\nDTEND;TZID=India Standard Time:20260110T103000\r\nRRULE:FREQ=WEEKLY;UNTIL=20260131T235959\r\nEND:VEVENT\r\n",
            // RDATE-only event (no RRULE)
            "BEGIN:VEVENT\r\nSUMMARY:Extra Session\r\nDTSTART:20250101T120000Z\r\nDTEND:20250101T130000Z\r\nRDATE:20260112T120000Z\r\nEND:VEVENT\r\n",
            // Leap-day birthday using BYMONTH=2;BYMONTHDAY=-1
            "BEGIN:VEVENT\r\nSUMMARY:Leap Birthday\r\nDTSTART;VALUE=DATE:20000229\r\nRRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1\r\nEND:VEVENT\r\n",
            "END:VCALENDAR\r\n"
        );
        let events = parse_events(TRICKY_ICS, Some("Personal"), None, None);
        let now = Utc.with_ymd_and_hms(2026, 1, 6, 0, 0, 0).unwrap();
        let next = upcoming(&events, now);
        assert!(next.iter().any(|e| e.title == "Alex's Birthday" && e.all_day && e.kind == "birthday"));
        let timed = next.iter().find(|e| e.title == "Timed Call").expect("timed call");
        assert!(!timed.all_day);
        assert_eq!(timed.end - timed.start, 45 * 60 * 1000);
        assert!(next.iter().any(|e| e.title == "IST Sync" && !e.all_day));
        assert!(next.iter().any(|e| e.title == "Extra Session" && !e.all_day));

        // Leap-day birthday resolves in non-leap year 2026 (Feb 28)
        let feb_now = Utc.with_ymd_and_hms(2026, 2, 10, 0, 0, 0).unwrap();
        let feb_next = upcoming(&events, feb_now);
        assert!(feb_next.iter().any(|e| e.title == "Leap Birthday" && e.kind == "birthday"));
    }

    #[test]
    fn builds_google_calendar_event_urls() {
        let feed_url = "https://calendar.google.com/calendar/ical/me%40gmail.com/private-secret/basic.ics";
        const G_ICS: &str = concat!(
            "BEGIN:VCALENDAR\r\n",
            "BEGIN:VEVENT\r\nUID:abc123@google.com\r\nSUMMARY:One Off\r\nDTSTART:20260110T090000Z\r\nDTEND:20260110T100000Z\r\nEND:VEVENT\r\n",
            "BEGIN:VEVENT\r\nUID:bday99@google.com\r\nSUMMARY:Sam's Birthday\r\nDTSTART;VALUE=DATE:19990112\r\nRRULE:FREQ=YEARLY\r\nEND:VEVENT\r\n",
            "BEGIN:VEVENT\r\nUID:external-uuid\r\nSUMMARY:External Invite\r\nDTSTART:20260114T150000Z\r\nDTEND:20260114T160000Z\r\nEND:VEVENT\r\n",
            "END:VCALENDAR\r\n"
        );
        let events = parse_events(G_ICS, None, None, Some(feed_url));
        let now = Utc.with_ymd_and_hms(2026, 1, 6, 0, 0, 0).unwrap();
        let next = upcoming(&events, now);

        let one_off = next.iter().find(|e| e.title == "One Off").unwrap();
        assert_eq!(
            one_off.event_url.as_deref().unwrap(),
            format!(
                "https://calendar.google.com/calendar/event?eid={}",
                URL_SAFE_NO_PAD.encode("abc123 me@gmail.com")
            )
        );

        let bday = next.iter().find(|e| e.title == "Sam's Birthday").unwrap();
        assert_eq!(
            bday.event_url.as_deref().unwrap(),
            format!(
                "https://calendar.google.com/calendar/event?eid={}",
                URL_SAFE_NO_PAD.encode("bday99_20260112 me@gmail.com")
            )
        );

        let ext = next.iter().find(|e| e.title == "External Invite").unwrap();
        assert!(ext.event_url.as_deref().unwrap().starts_with("https://calendar.google.com/calendar/r/day/2026/1/14"));
    }

    /// What docs/google-birthdays.gs answers with.
    #[test]
    fn reads_the_birthdays_link() {
        const BIRTHDAYS: &str = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:FLOAT Birthdays\r\nBEGIN:VEVENT\r\nUID:x_20270102\r\nSUMMARY:Sam\\, Jr\r\nDTSTART;VALUE=DATE:20270102\r\nDTEND;VALUE=DATE:20270103\r\nEND:VEVENT\r\nEND:VCALENDAR";
        let events = parse_events(BIRTHDAYS, Some("Birthdays"), None, Some("https://script.google.com/macros/s/x/exec"));
        let next = upcoming(&events, Utc.with_ymd_and_hms(2026, 12, 28, 12, 0, 0).unwrap());
        assert_eq!(next.len(), 1);
        assert_eq!((next[0].title.as_str(), next[0].kind.as_str(), next[0].all_day), ("Sam, Jr", "birthday", true));
    }

    #[test]
    fn a_link_that_fails_says_so() {
        let feed = CalendarFeedPayload { id: "birthdays".into(), label: "Birthdays".into(), url: "http://example.com".into(), enabled: true, color: None };
        let result = tauri::async_runtime::block_on(get_calendar_events(vec![feed], None));
        assert!(result.unwrap_err().contains("https://"));
    }
}
