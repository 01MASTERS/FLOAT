//! The score of one team's match, from ESPN's public scoreboard. Opt-in.
//! Only the sport is asked for; which team you follow never leaves the PC.
//!
//! shortcut: the feed is ESPN's own and undocumented, so it can change without
//! notice; move to a licensed feed if scores have to be dependable.

use serde::Serialize;
use serde_json::Value;
use std::time::Duration;

#[derive(Clone, Serialize, PartialEq, Debug)]
pub struct Team {
    name: String,
    short: String,
    score: String,
    winner: bool,
}

#[derive(Clone, Serialize, PartialEq, Debug)]
pub struct Match {
    id: String,
    league: String,
    /// "pre", "in" or "post".
    state: String,
    /// "Stumps", "45'", "FT", "India won by 5 wickets"...
    summary: String,
    /// Unix ms.
    start: i64,
    url: Option<String>,
    teams: Vec<Team>,
}

fn text(v: &Value, key: &str) -> String {
    v[key].as_str().unwrap_or_default().trim().to_string()
}

fn read_match(league: &Value, event: &Value) -> Option<Match> {
    let teams: Vec<Team> = event["competitors"]
        .as_array()?
        .iter()
        .map(|c| Team { name: text(c, "displayName"), short: text(c, "abbreviation"), score: text(c, "score"), winner: c["winner"] == true })
        .collect();
    let start = chrono::DateTime::parse_from_rfc3339(event["date"].as_str()?).ok()?.timestamp_millis();
    Some(Match {
        id: text(event, "id"),
        league: text(league, "name"),
        state: text(event, "status"),
        summary: text(event, "summary"),
        start,
        url: event["link"].as_str().filter(|u| u.starts_with("https://")).map(Into::into),
        teams: Some(teams).filter(|t| t.len() == 2)?,
    })
}

/// The match to show for `team`: on now, else the last result, else the next.
fn pick(feed: &Value, team: &str) -> Option<Match> {
    let wanted = team.trim().to_lowercase();
    if wanted.is_empty() {
        return None;
    }
    let mut found: Vec<(bool, Match)> = Vec::new();
    for league in feed["sports"].as_array()?.iter().filter_map(|s| s["leagues"].as_array()).flatten() {
        for event in league["events"].as_array().into_iter().flatten() {
            let Some(m) = read_match(league, event) else { continue };
            // "India" is India, before India A or India Women.
            let exact = m.teams.iter().any(|t| t.name.to_lowercase() == wanted || t.short.to_lowercase() == wanted);
            if exact || m.teams.iter().any(|t| t.name.to_lowercase().contains(&wanted)) {
                found.push((exact, m));
            }
        }
    }
    found.sort_by_key(|(exact, m)| (!exact, ["in", "post", "pre"].iter().position(|s| *s == m.state), m.start));
    found.into_iter().next().map(|(_, m)| m)
}

#[tauri::command]
pub async fn get_score(sport: String, team: String) -> Result<Option<Match>, String> {
    let sport = match sport.as_str() {
        "cricket" => "cricket",
        "soccer" => "soccer",
        _ => return Err("unknown sport".into()),
    };
    tauri::async_runtime::spawn_blocking(move || {
        let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(12))).user_agent("FLOAT").build().into();
        let url = format!("https://site.web.api.espn.com/apis/personalized/v2/scoreboard/header?sport={sport}&lang=en");
        let feed: Value = agent.get(&url).call().map_err(|e| e.to_string())?.body_mut().read_json().map_err(|e| e.to_string())?;
        Ok(pick(&feed, &team))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn picks_the_match_that_matters() {
        let event = |id: &str, status: &str, a: &str, b: &str| {
            json!({ "id": id, "date": "2026-12-28T08:00:00Z", "status": status, "summary": "Live", "link": "https://www.espncricinfo.com/x",
                    "competitors": [{ "displayName": a, "abbreviation": "AAA", "score": "182/4 (18.2 ov)" }, { "displayName": b, "abbreviation": "BBB", "score": "" }] })
        };
        let feed = json!({ "sports": [{ "leagues": [
            { "name": "Tour", "events": [event("next", "pre", "India", "England"), event("a", "in", "India A", "England Lions")] },
            { "name": "Cup", "events": [event("now", "in", "Australia", "India"), event("odd", "in", "One", "Two"), json!({ "id": "broken" })] },
        ] }] });
        assert_eq!(pick(&feed, " india ").unwrap().id, "now", "on now, and India itself");
        assert_eq!(pick(&feed, "lions").unwrap().id, "a", "part of a name does");
        assert_eq!(pick(&feed, "Peru"), None);
        assert_eq!(pick(&feed, ""), None);
    }

    /// Talks to ESPN; run with `cargo test -- --ignored`.
    #[test]
    #[ignore = "network"]
    fn reads_the_live_feed() {
        let found = tauri::async_runtime::block_on(get_score("cricket".into(), "England".into())).expect("feed");
        println!("{found:?}");
    }
}
