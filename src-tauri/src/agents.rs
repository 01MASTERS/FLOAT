//! Running Antigravity and Claude Code tasks, detected without any setup.
//!
//! Both append every agent step to a transcript: Antigravity under
//! `~/.gemini/antigravity*/brain/<conversation>/`, Claude Code under
//! `~/.claude/projects/<folder>/<session>.jsonl`. Each thread here sleeps on
//! a Windows folder-change notification, so it costs nothing while no agent
//! is working. Only step types, the tool's own short label and the
//! conversation title are used; nothing leaves the PC.
//!
//! shortcut: the transcript formats are undocumented, so an update of either
//! app can stop detection. `POST /api/tasks/sync` (bridge.rs) keeps working then.

use crate::bridge::{self, AntigravityTaskItem};
use serde_json::Value;
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::AppHandle;
use windows::core::PCWSTR;
use windows::Win32::Foundation::{HANDLE, WAIT_OBJECT_0};
use windows::Win32::Storage::FileSystem::{
    FindFirstChangeNotificationW, FindNextChangeNotification, FILE_NOTIFY_CHANGE_DIR_NAME,
    FILE_NOTIFY_CHANGE_FILE_NAME, FILE_NOTIFY_CHANGE_LAST_WRITE,
};
use windows::Win32::System::Threading::{WaitForSingleObject, INFINITE};

/// How one app keeps its transcripts.
struct Agent {
    name: &'static str,
    id_prefix: &'static str,
    /// Conversations with a step in the last `QUIET`: (id, transcript, age).
    recent: fn(&Path) -> Vec<(String, PathBuf, Duration)>,
    /// Where a conversation is, from the end of its transcript.
    read: fn(&str) -> Option<State>,
    title: fn(&Path, &str) -> Option<String>,
}

const ANTIGRAVITY: Agent = Agent {
    name: "Antigravity",
    id_prefix: "agy:",
    recent: antigravity_recent,
    read: antigravity_state,
    title: antigravity_title,
};

const CLAUDE: Agent = Agent {
    name: "Claude Code",
    id_prefix: "claude:",
    recent: claude_recent,
    read: claude_state,
    title: claude_title,
};

/// Whether a task was found here, rather than sent by a script.
pub fn detected(task_id: &str) -> bool {
    [ANTIGRAVITY, CLAUDE].iter().any(|a| task_id.starts_with(a.id_prefix))
}

/// A finished-looking turn must stay quiet this long: agents often pause
/// between a message and the next step.
const SETTLE: Duration = Duration::from_secs(5);
/// No step for this long means the agent was stopped or is waiting for you
/// (99.9% of real gaps between steps are under 9 minutes).
const QUIET: Duration = Duration::from_secs(10 * 60);
/// Claude Code writes up to 0.8 MB of bookkeeping after a step.
const TAIL_BYTES: u64 = 1024 * 1024;

#[derive(Debug, PartialEq)]
enum State {
    /// With what the agent says it is doing, e.g. "Running cargo build".
    Running(Option<String>),
    Finished,
    /// Interrupted, or nothing was asked of the agent.
    Stopped,
}

/// The transcript's lines, newest first. The first line of a tail and a line
/// still being written don't parse.
fn newest_first(tail: &str) -> impl Iterator<Item = Value> + '_ {
    tail.lines().rev().filter_map(|l| serde_json::from_str(l).ok())
}

fn antigravity_state(tail: &str) -> Option<State> {
    let mut steps = newest_first(tail);
    let last = steps.next()?;
    let has_tools = |s: &Value| s["tool_calls"].as_array().is_some_and(|t| !t.is_empty());
    if last["type"] == "PLANNER_RESPONSE" && !has_tools(&last) {
        return Some(State::Finished);
    }
    let action = std::iter::once(last)
        .chain(steps)
        .take_while(|s| s["type"] != "USER_INPUT")
        .find(|s| has_tools(s))
        .and_then(|s| {
            let args = &s["tool_calls"][0]["args"];
            let label = args["toolAction"].as_str().or(args["toolSummary"].as_str())?;
            // Arguments are JSON-encoded once more, so strings carry quotes.
            Some(label.trim_matches(|c| c == '"' || c == ' ').to_string()).filter(|l| !l.is_empty())
        });
    Some(State::Running(action))
}

fn claude_state(tail: &str) -> Option<State> {
    let mut steps = newest_first(tail)
        .filter(|s| (s["type"] == "user" || s["type"] == "assistant") && s["isSidechain"] != true);
    let last = steps.next()?;
    if last["type"] == "user" {
        let content = &last["message"]["content"];
        let text = content.as_str().or(content[0]["text"].as_str()).unwrap_or_default();
        // Commands the app runs itself (/config, !dir) never reach the agent.
        if ["[Request interrupted", "<command-name>", "<local-command-", "<bash-"].iter().any(|p| text.starts_with(p)) {
            return Some(State::Stopped);
        }
    } else if last["message"]["stop_reason"].as_str().is_some_and(|r| r != "tool_use") {
        return Some(State::Finished);
    }
    let is_result = |s: &Value| s["message"]["content"][0]["type"] == "tool_result";
    let action = std::iter::once(last)
        .chain(steps)
        .take_while(|s| s["type"] == "assistant" || is_result(s))
        .find_map(|s| {
            s["message"]["content"].as_array()?.iter().rev().find(|c| c["type"] == "tool_use").map(claude_action)
        });
    Some(State::Running(action))
}

/// What a tool call does, in Claude's own words where it gives them.
fn claude_action(call: &Value) -> String {
    let (name, input) = (call["name"].as_str().unwrap_or("Working"), &call["input"]);
    if name == "AskUserQuestion" || name == "ExitPlanMode" {
        return "Waiting for you".into();
    }
    if let Some(text) = input["description"].as_str().filter(|t| !t.trim().is_empty()) {
        return text.trim().into();
    }
    // Tools of a connected server are named "mcp__server__tool_name".
    let name = name.rsplit("__").next().unwrap_or(name).replace('_', " ");
    match input["file_path"].as_str().and_then(|p| p.rsplit(['/', '\\']).next()) {
        Some(file) => format!("{name} {file}"),
        None => name,
    }
}

fn read_tail(path: &Path) -> Option<String> {
    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    file.seek(SeekFrom::Start(len.saturating_sub(TAIL_BYTES))).ok()?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

fn antigravity_recent(brain: &Path) -> Vec<(String, PathBuf, Duration)> {
    let Ok(dirs) = std::fs::read_dir(brain) else { return Vec::new() };
    dirs.flatten()
        .filter_map(|dir| {
            let path = dir.path().join(".system_generated").join("logs").join("transcript.jsonl");
            let age = std::fs::metadata(&path).ok()?.modified().ok()?.elapsed().unwrap_or_default();
            (age < QUIET).then(|| (dir.file_name().to_string_lossy().into_owned(), path, age))
        })
        .collect()
}

fn claude_recent(projects: &Path) -> Vec<(String, PathBuf, Duration)> {
    let Ok(dirs) = std::fs::read_dir(projects) else { return Vec::new() };
    dirs.flatten()
        .filter_map(|dir| std::fs::read_dir(dir.path()).ok())
        .flat_map(|files| files.flatten())
        .filter_map(|file| {
            let path = file.path();
            if path.extension()? != "jsonl" {
                return None;
            }
            let age = std::fs::metadata(&path).ok()?.modified().ok()?.elapsed().unwrap_or_default();
            (age < QUIET).then(|| (path.file_stem().unwrap_or_default().to_string_lossy().into_owned(), path, age))
        })
        .collect()
}

/// The name you gave the session, or else the one Claude did.
fn claude_title(projects: &Path, id: &str) -> Option<String> {
    let (_, path, _) = claude_recent(projects).into_iter().find(|(found, ..)| found == id)?;
    let tail = read_tail(&path)?;
    ["customTitle", "aiTitle"].iter().find_map(|key| {
        let line = tail.lines().rev().filter(|l| l.contains(key)).find_map(|l| {
            serde_json::from_str::<Value>(l).ok()?[key].as_str().map(str::to_string)
        });
        line.filter(|t| !t.trim().is_empty())
    })
}

/// The title Antigravity shows for a conversation.
fn antigravity_title(brain: &Path, id: &str) -> Option<String> {
    let db = brain.parent()?.join("conversation_summaries.db");
    let db = rusqlite::Connection::open_with_flags(db, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    db.busy_timeout(Duration::from_millis(500)).ok()?;
    db.query_row("SELECT title FROM conversation_summaries WHERE conversation_id = ?1", [id], |r| {
        r.get::<_, String>(0)
    })
    .ok()
    .filter(|t| !t.trim().is_empty())
}

#[derive(Debug, PartialEq)]
enum Change {
    Running { id: String, action: Option<String> },
    Done { id: String },
    Gone { id: String },
}

/// Compare the transcripts on disk with the tasks already shown.
fn scan(agent: &Agent, root: &Path, shown: &mut HashMap<String, Option<String>>) -> Vec<Change> {
    let mut changes = Vec::new();
    let mut alive = Vec::new();
    for (id, path, age) in (agent.recent)(root) {
        let state = read_tail(&path).as_deref().and_then(agent.read);
        if state == Some(State::Stopped) {
            continue;
        }
        alive.push(id.clone());
        match state {
            Some(State::Running(action)) if shown.get(&id) != Some(&action) => {
                shown.insert(id.clone(), action.clone());
                changes.push(Change::Running { id, action });
            }
            Some(State::Finished) if age >= SETTLE && shown.remove(&id).is_some() => changes.push(Change::Done { id }),
            _ => {}
        }
    }
    shown.retain(|id, _| {
        let keep = alive.contains(id);
        if !keep {
            changes.push(Change::Gone { id: id.clone() });
        }
        keep
    });
    changes
}

fn watch(app: AppHandle, agent: Agent, root: PathBuf) {
    let wide: Vec<u16> = root.as_os_str().encode_wide().chain(Some(0)).collect();
    let filter = FILE_NOTIFY_CHANGE_LAST_WRITE | FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_DIR_NAME;
    let handle = match unsafe { FindFirstChangeNotificationW(PCWSTR(wide.as_ptr()), true, filter) } {
        Ok(h) => h,
        Err(e) => {
            crate::elog!("[AGENTS] can't watch {}: {e}", root.display());
            return;
        }
    };
    let mut shown: HashMap<String, Option<String>> = HashMap::new();
    loop {
        for change in scan(&agent, &root, &mut shown) {
            let item = |id: &str, status: &str, detail: Option<String>| AntigravityTaskItem {
                id: format!("{}{id}", agent.id_prefix),
                title: (agent.title)(&root, id).unwrap_or_else(|| format!("{} task", agent.name)),
                status: status.into(),
                progress: None,
                detail: detail.or(Some(agent.name.into())),
                updated_at: 0,
            };
            match change {
                Change::Running { id, action } => bridge::upsert_task(&app, item(&id, "running", action)),
                Change::Done { id } => bridge::upsert_task(&app, item(&id, "done", None)),
                Change::Gone { id } => bridge::remove_task(&app, &format!("{}{id}", agent.id_prefix)),
            }
        }
        // Only a running task needs a clock (to notice that it went quiet).
        let timeout = if shown.is_empty() { INFINITE } else { SETTLE.as_millis() as u32 };
        let woke = unsafe { WaitForSingleObject(HANDLE(handle.0), timeout) } == WAIT_OBJECT_0;
        if woke {
            // Steps come in bursts: let one finish, then look once.
            std::thread::sleep(Duration::from_secs(1));
            if !unsafe { FindNextChangeNotification(handle) }.as_bool() {
                return;
            }
        }
    }
}

fn home() -> PathBuf {
    std::env::var_os("USERPROFILE").map(PathBuf::from).unwrap_or_default()
}

fn antigravity_roots() -> Vec<PathBuf> {
    ["antigravity", "antigravity-ide", "antigravity-cli"]
        .iter()
        .map(|name| home().join(".gemini").join(name).join("brain"))
        .filter(|dir| dir.is_dir())
        .collect()
}

fn claude_root() -> Option<PathBuf> {
    Some(home().join(".claude").join("projects")).filter(|dir| dir.is_dir())
}

pub fn antigravity_installed() -> bool {
    !antigravity_roots().is_empty()
}

pub fn claude_installed() -> bool {
    claude_root().is_some()
}

pub fn init(app: &tauri::App) {
    let roots = antigravity_roots().into_iter().map(|r| (ANTIGRAVITY, r)).chain(claude_root().map(|r| (CLAUDE, r)));
    for (agent, root) in roots {
        let app = app.handle().clone();
        let _ = std::thread::Builder::new().name("agents".into()).spawn(move || watch(app, agent, root));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const USER: &str = r#"{"type":"USER_INPUT","status":"DONE","content":"build it"}"#;
    const CALL: &str = r#"{"type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"run_command","args":{"toolAction":"\"Running cargo build\""}}]}"#;
    const RESULT: &str = r#"{"type":"GENERIC","status":"RUNNING"}"#;
    const FINAL: &str = r#"{"type":"PLANNER_RESPONSE","status":"DONE","content":"All done"}"#;

    fn turn(lines: &[&str]) -> State {
        antigravity_state(&lines.join("\n")).unwrap()
    }

    #[test]
    fn reads_where_a_turn_is() {
        assert_eq!(turn(&[USER]), State::Running(None));
        let building = State::Running(Some("Running cargo build".into()));
        assert_eq!(turn(&[USER, CALL]), building);
        assert_eq!(turn(&[USER, CALL, RESULT]), building);
        assert_eq!(turn(&[USER, CALL, RESULT, FINAL]), State::Finished);
        // A new question doesn't inherit the last turn's action.
        assert_eq!(turn(&[CALL, FINAL, USER]), State::Running(None));
        // Cut-off first line, half-written last line.
        assert_eq!(turn(&[r#"ls":[]}"#, USER, CALL, r#"{"type":"GEN"#]), building);
        assert_eq!(antigravity_state("not json"), None);
    }

    #[test]
    fn follows_a_task_from_start_to_finish() {
        let brain = std::env::temp_dir().join(format!("float-agy-{}", std::process::id()));
        let logs = brain.join("conv-1").join(".system_generated").join("logs");
        std::fs::create_dir_all(&logs).unwrap();
        let file = logs.join("transcript.jsonl");
        let write = |lines: &[&str], age: Duration| {
            std::fs::write(&file, lines.join("\n")).unwrap();
            let f = std::fs::File::options().write(true).open(&file).unwrap();
            f.set_modified(std::time::SystemTime::now() - age).unwrap();
        };
        let id = || "conv-1".to_string();
        let mut shown = HashMap::new();

        // Already finished when FLOAT starts: never announced.
        write(&[USER, FINAL], SETTLE);
        assert!(scan(&ANTIGRAVITY, &brain, &mut shown).is_empty());

        write(&[USER, CALL], Duration::ZERO);
        let running = Change::Running { id: id(), action: Some("Running cargo build".into()) };
        assert_eq!(scan(&ANTIGRAVITY, &brain, &mut shown), [running]);
        assert!(scan(&ANTIGRAVITY, &brain, &mut shown).is_empty(), "no repeat without a change");

        write(&[USER, CALL, FINAL], Duration::ZERO);
        assert!(scan(&ANTIGRAVITY, &brain, &mut shown).is_empty(), "waits for it to settle");
        write(&[USER, CALL, FINAL], SETTLE);
        assert_eq!(scan(&ANTIGRAVITY, &brain, &mut shown), [Change::Done { id: id() }]);

        // Stopped halfway: removed rather than spinning forever.
        write(&[USER, CALL], Duration::ZERO);
        scan(&ANTIGRAVITY, &brain, &mut shown);
        write(&[USER, CALL], QUIET);
        assert_eq!(scan(&ANTIGRAVITY, &brain, &mut shown), [Change::Gone { id: id() }]);

        std::fs::remove_dir_all(&brain).unwrap();
    }

    #[test]
    fn follows_a_claude_session() {
        const ASK: &str = r#"{"type":"user","message":{"content":"build it"}}"#;
        const BASH: &str = r#"{"type":"assistant","message":{"stop_reason":"tool_use","content":[{"type":"tool_use","name":"Bash","input":{"command":"cargo build","description":"Build the app"}}]}}"#;
        const READ: &str = r#"{"type":"assistant","message":{"stop_reason":"tool_use","content":[{"type":"tool_use","name":"Read","input":{"file_path":"C:\\a\\main.rs"}}]}}"#;
        const QUESTION: &str = r#"{"type":"assistant","message":{"stop_reason":"tool_use","content":[{"type":"tool_use","name":"AskUserQuestion","input":{}}]}}"#;
        const OUTPUT: &str = r#"{"type":"user","message":{"content":[{"type":"tool_result","content":"ok"}]}}"#;
        const ANSWER: &str = r#"{"type":"assistant","message":{"stop_reason":"end_turn","content":[{"type":"text","text":"Done"}]}}"#;
        const STOP: &str = r#"{"type":"user","message":{"content":[{"type":"text","text":"[Request interrupted by user]"}]}}"#;
        const LOCAL: &str = r#"{"type":"user","message":{"content":"<command-name>/config</command-name>"}}"#;
        const HELPER: &str = r#"{"type":"assistant","isSidechain":true,"message":{"stop_reason":"end_turn","content":[]}}"#;
        const TITLES: &str = r#"{"type":"custom-title","customTitle":"Release 3.2"}
{"type":"ai-title","aiTitle":"Build the app"}"#;
        let state = |lines: &[&str]| claude_state(&lines.join("\n")).unwrap();
        let doing = |what: &str| State::Running(Some(what.into()));

        assert_eq!(state(&[ASK]), State::Running(None));
        assert_eq!(state(&[ASK, BASH, OUTPUT, TITLES]), doing("Build the app"));
        assert_eq!(state(&[ASK, BASH, OUTPUT, READ]), doing("Read main.rs"));
        assert_eq!(state(&[ASK, QUESTION]), doing("Waiting for you"));
        assert_eq!(state(&[ASK, BASH, HELPER]), doing("Build the app"), "a subagent's end isn't the session's");
        assert_eq!(state(&[ASK, BASH, OUTPUT, ANSWER, TITLES]), State::Finished);
        assert_eq!(state(&[ASK, BASH, ANSWER, ASK]), State::Running(None));
        assert_eq!(state(&[ASK, BASH, STOP]), State::Stopped);
        assert_eq!(state(&[ASK, ANSWER, LOCAL]), State::Stopped);
        assert_eq!(claude_state(TITLES), None);

        let projects = std::env::temp_dir().join(format!("float-claude-{}", std::process::id()));
        std::fs::create_dir_all(projects.join("app")).unwrap();
        let file = projects.join("app").join("s1.jsonl");
        let mut shown = HashMap::new();
        std::fs::write(&file, [ASK, BASH, TITLES].join("\n")).unwrap();
        let running = Change::Running { id: "s1".into(), action: Some("Build the app".into()) };
        assert_eq!(scan(&CLAUDE, &projects, &mut shown), [running]);
        assert_eq!(claude_title(&projects, "s1").as_deref(), Some("Release 3.2"));
        std::fs::write(&file, TITLES).unwrap();
        assert!(scan(&CLAUDE, &projects, &mut shown).is_empty(), "unreadable for a moment: unchanged");
        std::fs::write(&file, [ASK, BASH, STOP].join("\n")).unwrap();
        assert_eq!(scan(&CLAUDE, &projects, &mut shown), [Change::Gone { id: "s1".into() }]);
        std::fs::remove_dir_all(&projects).unwrap();
    }
}
