//! Claude Code asking "may I?", answered on the island.
//!
//! Opt-in: Settings adds one hook to Claude Code's own settings file, which
//! sends its permission requests here (`POST /api/claude/permission`, with the
//! bridge's token). No answer, FLOAT closed, or anything unexpected means "no
//! opinion", and Claude asks in its own window as always.

use serde::Serialize;
use serde_json::{json, Value};
use std::io::Read;
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Sender};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

pub const PATH: &str = "/api/claude/permission";
/// Claude Code waits this long for the island, in seconds.
const HOOK_TIMEOUT: u64 = 60;
const WAIT: Duration = Duration::from_secs(HOOK_TIMEOUT - 5);
/// More than this can't be read on the island, so it can't be allowed there.
const SHOWN: usize = 4000;

#[derive(Clone, Serialize, PartialEq, Debug)]
pub struct Ask {
    id: String,
    /// "Bash", "Edit"...
    tool: String,
    /// All of what it wants to do: the command, or the file and its change.
    what: String,
    /// There is more than `what` holds.
    cut: bool,
    /// The project's folder.
    folder: String,
}

static ASKS: Mutex<Vec<(Ask, Sender<Option<bool>>)>> = Mutex::new(Vec::new());

/// None for what can't be answered with yes or no.
fn read_ask(id: String, body: &Value) -> Option<Ask> {
    let tool = body["tool_name"].as_str()?.to_string();
    if ["AskUserQuestion", "ExitPlanMode"].contains(&tool.as_str()) {
        return None;
    }
    let input = &body["tool_input"];
    let field = |key: &str| input[key].as_str().map(str::to_string);
    let lines = |mark: &str, text: Option<String>| text.map(|t| t.lines().map(|l| format!("\n{mark} {l}")).collect::<String>()).unwrap_or_default();
    let what = match tool.as_str() {
        "Bash" | "PowerShell" => field("command"),
        "Edit" => field("file_path").map(|f| f + &lines("-", field("old_string")) + &lines("+", field("new_string"))),
        "Write" => field("file_path").map(|f| f + &lines("+", field("content"))),
        "WebFetch" => field("url"),
        "WebSearch" => field("query"),
        _ => None,
    }
    .unwrap_or_else(|| input.to_string());
    let cwd = body["cwd"].as_str().unwrap_or_default();
    Some(Ask {
        id,
        cut: what.chars().count() > SHOWN,
        what: what.chars().take(SHOWN).collect(),
        tool,
        folder: Path::new(cwd).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
    })
}

fn decision(allow: bool) -> String {
    let decision = if allow { json!({ "behavior": "allow" }) } else { json!({ "behavior": "deny", "message": "The user said no on the island." }) };
    json!({ "hookSpecificOutput": { "hookEventName": "PermissionRequest", "decision": decision } }).to_string()
}

fn changed(app: &AppHandle) {
    let _ = app.emit("claude-asks-changed", get_claude_asks());
}

/// Show the request and wait. The answer for Claude Code, or "" for none.
pub fn wait_for_answer(app: &AppHandle, body: &[u8], stream: &TcpStream) -> String {
    // Nobody could see it, so Claude mustn't wait for it.
    if !crate::backdrop::island_visible() {
        return String::new();
    }
    let id = crate::bridge::now_ms().to_string() + &format!("-{:?}", std::thread::current().id());
    let Some(ask) = serde_json::from_slice(body).ok().and_then(|b| read_ask(id.clone(), &b)) else {
        return String::new();
    };
    let (answer, answered) = channel();
    // Answered in Claude's window instead: it hangs up.
    if let Ok(mut peer) = stream.try_clone() {
        let hung_up = answer.clone();
        let _ = peer.set_read_timeout(None);
        let _ = std::thread::Builder::new().name("claude-ask-peer".into()).spawn(move || {
            if !matches!(peer.read(&mut [0u8; 1]), Ok(n) if n > 0) {
                let _ = hung_up.send(None);
            }
        });
    }
    if let Ok(mut asks) = ASKS.lock() {
        asks.push((ask, answer));
    }
    changed(app);
    let allow = answered.recv_timeout(WAIT).ok().flatten();
    if let Ok(mut asks) = ASKS.lock() {
        asks.retain(|(a, _)| a.id != id);
    }
    changed(app);
    allow.map(decision).unwrap_or_default()
}

#[tauri::command]
pub fn get_claude_asks() -> Vec<Ask> {
    ASKS.lock().map(|asks| asks.iter().map(|(a, _)| a.clone()).collect()).unwrap_or_default()
}

/// `allow` None: "I'll answer in Claude".
#[tauri::command]
pub fn answer_claude_ask(id: String, allow: Option<bool>) {
    if let Ok(asks) = ASKS.lock() {
        if let Some((ask, answer)) = asks.iter().find(|(a, _)| a.id == id) {
            // Never a yes to something the island couldn't show in full.
            let _ = answer.send(allow.filter(|yes| !(*yes && ask.cut)));
        }
    }
}

// --- The hook in Claude Code's settings --------------------------------------------

fn settings_file() -> PathBuf {
    let dir = std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from);
    dir.unwrap_or_else(|| crate::agents::home().join(".claude")).join("settings.json")
}

fn url() -> String {
    format!("http://127.0.0.1:{}{PATH}", crate::bridge::BRIDGE_PORT)
}

fn has_hook(settings: &Value) -> bool {
    let groups = settings["hooks"]["PermissionRequest"].as_array();
    groups.into_iter().flatten().filter_map(|g| g["hooks"].as_array()).flatten().any(|h| h["url"] == url().as_str())
}

/// The settings with FLOAT's hook added or taken out, and nothing else touched.
fn with_hook(text: &str, token: Option<&str>) -> Result<String, String> {
    const ODD: &str = "Claude Code's settings file isn't what FLOAT expected, so it was left alone";
    let mut settings: Value = if text.trim().is_empty() { json!({}) } else { serde_json::from_str(text).map_err(|_| ODD)? };
    let root = settings.as_object_mut().ok_or(ODD)?;
    let hooks = root.entry("hooks").or_insert_with(|| json!({})).as_object_mut().ok_or(ODD)?;
    let groups = hooks.entry("PermissionRequest").or_insert_with(|| json!([])).as_array_mut().ok_or(ODD)?;
    for group in groups.iter_mut() {
        if let Some(list) = group["hooks"].as_array_mut() {
            list.retain(|h| h["url"] != url().as_str());
        }
    }
    groups.retain(|g| g["hooks"].as_array().is_none_or(|l| !l.is_empty()));
    if let Some(token) = token {
        groups.push(json!({ "hooks": [{ "type": "http", "url": url(), "timeout": HOOK_TIMEOUT, "headers": { "Authorization": format!("Bearer {token}") } }] }));
    }
    if groups.is_empty() {
        hooks.shift_remove("PermissionRequest");
    }
    if hooks.is_empty() {
        root.shift_remove("hooks");
    }
    serde_json::to_string_pretty(&settings).map(|t| t + "\n").map_err(|e| e.to_string())
}

fn read_settings(file: &Path) -> Result<String, String> {
    match std::fs::read_to_string(file) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        read => read.map_err(|e| e.to_string()),
    }
}

fn change_file(file: &Path, token: Option<&str>) -> Result<(), String> {
    let old = read_settings(file)?;
    let new = with_hook(&old, token)?;
    if !old.is_empty() {
        std::fs::write(file.with_extension("json.before-float"), &old).map_err(|e| e.to_string())?;
    }
    let tmp = file.with_extension("json.float-tmp");
    std::fs::write(&tmp, new).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, file).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_claude_hook() -> bool {
    read_settings(&settings_file()).ok().and_then(|t| serde_json::from_str(&t).ok()).is_some_and(|s| has_hook(&s))
}

/// Switched in Settings only. Keeps a copy of the file as it was.
#[tauri::command]
pub fn set_claude_hook(app: AppHandle, on: bool) -> Result<bool, String> {
    let token = crate::bridge::token(&app).filter(|_| on);
    if on && token.is_none() {
        return Err("FLOAT's local link isn't running. Restart FLOAT and try again".into());
    }
    change_file(&settings_file(), token.as_deref())?;
    Ok(on)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_claude_wants() {
        let ask = |tool: &str, input: Value| read_ask("1".into(), &json!({ "tool_name": tool, "tool_input": input, "cwd": "C:\\code\\shop" }));
        let run = ask("Bash", json!({ "command": "npm test", "description": "Run tests" })).unwrap();
        assert_eq!((run.what.as_str(), run.folder.as_str(), run.cut), ("npm test", "shop", false));
        assert_eq!(ask("Edit", json!({ "file_path": "a.ts", "old_string": "x\ny", "new_string": "z" })).unwrap().what, "a.ts\n- x\n- y\n+ z");
        assert_eq!(ask("mcp__db__drop", json!({ "table": "users" })).unwrap().what, r#"{"table":"users"}"#);
        assert!(ask("Bash", json!({ "command": "x".repeat(SHOWN + 1) })).unwrap().cut);
        assert_eq!(ask("AskUserQuestion", json!({})), None, "not a yes or no");
    }

    #[test]
    fn a_long_request_is_never_allowed_unseen() {
        let (tx, rx) = channel();
        let ask = Ask { id: "cut".into(), tool: "Bash".into(), what: String::new(), cut: true, folder: String::new() };
        ASKS.lock().unwrap().push((ask, tx));
        answer_claude_ask("cut".into(), Some(true));
        answer_claude_ask("cut".into(), Some(false));
        assert_eq!((rx.recv().unwrap(), rx.recv().unwrap()), (None, Some(false)));
        ASKS.lock().unwrap().retain(|(a, _)| a.id != "cut");
    }

    #[test]
    fn the_hook_comes_and_goes_without_a_trace() {
        let theirs = r#"{"model":"opus","hooks":{"Stop":[{"hooks":[{"type":"command","command":"beep"}]}],"PermissionRequest":[{"matcher":"Bash","hooks":[{"type":"command","command":"mine"}]}]},"env":{"A":"1"}}"#;
        let on = with_hook(theirs, Some("secret")).unwrap();
        assert!(has_hook(&serde_json::from_str(&on).unwrap()) && on.contains("Bearer secret"));
        assert_eq!(with_hook(&on, Some("secret")).unwrap(), on, "twice is once");
        let off: Value = serde_json::from_str(&with_hook(&on, None).unwrap()).unwrap();
        assert_eq!(off.to_string(), serde_json::from_str::<Value>(theirs).unwrap().to_string(), "same content, same order");
        assert_eq!(with_hook(&with_hook("", Some("t")).unwrap(), None).unwrap(), "{}\n");
        assert!(with_hook("{ not json", Some("t")).is_err() && with_hook(r#"{"hooks":[]}"#, Some("t")).is_err());
    }

    #[test]
    fn keeps_a_copy_of_the_file() {
        let dir = std::env::temp_dir().join(format!("float-hook-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("settings.json");
        std::fs::write(&file, r#"{"model":"opus"}"#).unwrap();
        change_file(&file, Some("t")).unwrap();
        assert!(std::fs::read_to_string(&file).unwrap().contains(PATH));
        assert_eq!(std::fs::read_to_string(dir.join("settings.json.before-float")).unwrap(), r#"{"model":"opus"}"#);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn answers_in_claudes_words() {
        let yes: Value = serde_json::from_str(&decision(true)).unwrap();
        assert_eq!(yes["hookSpecificOutput"]["decision"]["behavior"], "allow");
        let no: Value = serde_json::from_str(&decision(false)).unwrap();
        assert_eq!(no["hookSpecificOutput"]["hookEventName"], "PermissionRequest");
        assert!(no["hookSpecificOutput"]["decision"]["message"].is_string());
    }
}
