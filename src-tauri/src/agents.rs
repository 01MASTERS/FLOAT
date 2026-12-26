//! Running Antigravity and Claude Code tasks, detected without any setup.
//!
//! Both append every agent step to a transcript: Antigravity under
//! `~/.gemini/antigravity*/brain/<conversation>/`, Claude Code under
//! `~/.claude/projects/<folder>/<session>.jsonl`. Each thread here sleeps on
//! a Windows folder-change notification, so it costs nothing while no agent
//! is working. Only step types, the tool's own short label, the agent's step
//! list and the conversation title are used; nothing leaves the PC.
//!
//! shortcut: the transcript formats are undocumented, so an update of either
//! app can stop detection. `POST /api/tasks/sync` (bridge.rs) keeps working then.

use crate::bridge::{self, AntigravityTaskItem, TaskStep};
use serde_json::Value;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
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
    /// Where a conversation is, from the end of its transcript, newest row first.
    read: fn(&mut dyn Iterator<Item = Value>) -> Option<State>,
    title: fn(&Path, &str) -> Option<String>,
    /// Follow a transcript line that may change the agent's step list.
    plan: fn(&mut Plan, &Value),
    /// Only lines with one of these are worth parsing for that.
    plan_marks: &'static [&'static str],
}

const ANTIGRAVITY: Agent = Agent {
    name: "Antigravity",
    id_prefix: "agy:",
    recent: antigravity_recent,
    read: antigravity_state,
    title: antigravity_title,
    plan: antigravity_plan,
    plan_marks: &["update_steps", "USER_INPUT", "output_tokens"],
};

const CLAUDE: Agent = Agent {
    name: "Claude Code",
    id_prefix: "claude:",
    recent: claude_recent,
    read: claude_state,
    title: claude_title,
    plan: claude_plan,
    plan_marks: &["TodoWrite", "TaskCreate", "TaskUpdate", "update_plan", r#""type":"user""#, "output_tokens"],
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

/// The conversation's own rows, newest first. The first line of a tail and a
/// line still being written don't parse.
fn newest_first<'a>(tail: &'a str, id: &'a str) -> impl Iterator<Item = Value> + 'a {
    tail.lines().rev().filter_map(|l| serde_json::from_str(l).ok()).filter(move |row| is_own(row, id))
}

/// A side question or a fork in the Claude app starts with a copy of the tab
/// it came from. The copied rows still carry that tab's id.
fn is_own(row: &Value, id: &str) -> bool {
    row["sessionId"].as_str().is_none_or(|session| session == id)
}

/// The checklist an agent keeps while it works, rebuilt from the calls that
/// change it. Each transcript is read once; after that only what was added.
#[derive(Default)]
struct Plan {
    read_to: u64,
    /// Claude numbers its tasks in the order it makes them.
    created: u32,
    steps: Vec<(u32, TaskStep)>,
    /// When you asked for what it is doing now, in Unix ms.
    asked_at: Option<u64>,
    /// Tokens since then, and how many the last reply added.
    tokens: u64,
    last_reply: (String, u64),
    context: u64,
}

impl Plan {
    fn follow(&mut self, agent: &Agent, id: &str, transcript: &Path) -> Option<()> {
        let mut file = std::fs::File::open(transcript).ok()?;
        if file.metadata().ok()?.len() < self.read_to {
            *self = Plan::default();
        }
        file.seek(SeekFrom::Start(self.read_to)).ok()?;
        let mut lines = BufReader::new(file);
        let mut line = Vec::new();
        // The last line may still be being written: it is read next time.
        while lines.read_until(b'\n', &mut line).ok()? > 0 && line.ends_with(b"\n") {
            self.read_to += line.len() as u64;
            let text = String::from_utf8_lossy(&line);
            if agent.plan_marks.iter().any(|mark| text.contains(mark)) {
                if let Some(row) = serde_json::from_str(&text).ok().filter(|row| is_own(row, id)) {
                    (agent.plan)(self, &row);
                }
            }
            line.clear();
        }
        Some(())
    }

    /// `items` as an agent writes them, with the step's name under `title`.
    fn replace(&mut self, items: &Value, title: &str) {
        let Some(items) = items.as_array() else { return };
        self.steps = items
            .iter()
            .filter_map(|i| Some((0, TaskStep { title: i[title].as_str()?.trim().into(), status: status_of(&i["status"]).into() })))
            .collect();
    }

    /// You asked for something else: a completed list is history.
    fn new_request(&mut self) {
        if self.steps.iter().all(|(_, s)| s.status == "completed") {
            self.steps.clear();
        }
    }

    fn asked(&mut self, at: &Value) {
        let at = at.as_str().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok());
        self.asked_at = at.map(|t| t.timestamp_millis() as u64);
        self.tokens = 0;
        self.last_reply = Default::default();
    }

    /// A reply's own count of tokens: new ones, and those read from the cache.
    /// One reply can be logged many times over; only its latest count stands.
    fn count(&mut self, reply: &Value, new: u64, cached: u64) {
        let reply = reply.to_string();
        if self.last_reply.0 == reply {
            self.tokens -= self.last_reply.1;
        }
        self.tokens += new;
        self.last_reply = (reply, new);
        self.context = new + cached;
    }

    fn start_next(&mut self) {
        if let Some((_, next)) = self.steps.iter_mut().find(|(_, s)| s.status == "pending") {
            next.status = "in_progress".into();
        }
    }

    fn complete_current(&mut self) {
        for (_, step) in self.steps.iter_mut().filter(|(_, s)| s.status == "in_progress") {
            step.status = "completed".into();
        }
    }

    fn steps(&self) -> Vec<TaskStep> {
        self.steps.iter().map(|(_, s)| s.clone()).collect()
    }

    /// Agents often leave the last step open when they finish.
    fn finished(&mut self) -> Vec<TaskStep> {
        if self.steps.iter().all(|(_, s)| s.status != "pending") {
            self.complete_current();
        }
        self.steps()
    }
}

fn status_of(status: &Value) -> &'static str {
    match status.as_str() {
        Some("completed" | "done") => "completed",
        Some("in_progress") => "in_progress",
        _ => "pending",
    }
}

fn antigravity_plan(plan: &mut Plan, row: &Value) {
    if row["type"] == "USER_INPUT" {
        plan.asked(&row["created_at"]);
        return plan.new_request();
    }
    let n = |key: &str| row[key].as_u64().unwrap_or(0);
    if row["output_tokens"].is_u64() {
        plan.count(&row["step_index"], n("input_tokens") + n("output_tokens"), n("cache_read_tokens"));
    }
    for call in row["tool_calls"].as_array().into_iter().flatten().filter(|c| c["name"] == "update_steps") {
        let steps = &call["args"]["steps"];
        // Arguments are JSON-encoded once more.
        match steps.as_str().and_then(|text| serde_json::from_str(text).ok()) {
            Some(decoded) => plan.replace(&decoded, "title"),
            None => plan.replace(steps, "title"),
        }
    }
    if is_last_word(row) {
        plan.finished();
    }
}

/// A reply without a tool call ends the turn.
fn is_last_word(row: &Value) -> bool {
    row["type"] == "PLANNER_RESPONSE" && row["tool_calls"].as_array().is_none_or(|calls| calls.is_empty())
}

fn is_plan_call(name: &str) -> bool {
    matches!(name, "TodoWrite" | "TaskCreate" | "TaskUpdate" | "TaskList" | "TaskGet") || name.ends_with("__update_plan")
}

fn claude_plan(plan: &mut Plan, row: &Value) {
    if row["isSidechain"] == true {
        return;
    }
    let content = &row["message"]["content"];
    if row["type"] == "user" {
        // A message can start with a picture. The summary of a long chat isn't one of yours.
        if content[0]["type"] != "tool_result" && row["isCompactSummary"] != true {
            plan.new_request();
            // Skills and hooks add text of their own to your message.
            if row["isMeta"] != true && !is_local(content) {
                plan.asked(&row["timestamp"]);
            }
        }
        return;
    }
    // Other rows can hold a copy of the same call, which must not count twice.
    if row["type"] != "assistant" {
        return;
    }
    let usage = &row["message"]["usage"];
    let n = |key: &str| usage[key].as_u64().unwrap_or(0);
    if usage["output_tokens"].is_u64() {
        let new = n("input_tokens") + n("cache_creation_input_tokens") + n("output_tokens");
        plan.count(&row["message"]["id"], new, n("cache_read_input_tokens"));
    }
    for call in content.as_array().into_iter().flatten().filter(|c| c["type"] == "tool_use") {
        let input = &call["input"];
        match call["name"].as_str().unwrap_or_default() {
            "TodoWrite" => plan.replace(&input["todos"], "content"),
            "TaskCreate" => {
                plan.created += 1;
                let title = input["subject"].as_str().unwrap_or("Task").into();
                plan.steps.push((plan.created, TaskStep { title, status: "pending".into() }));
            }
            "TaskUpdate" => {
                let id = input["taskId"].as_str().and_then(|id| id.parse::<u32>().ok());
                if input["status"] == "deleted" {
                    plan.steps.retain(|(known, _)| Some(*known) != id);
                } else if let Some((_, step)) = plan.steps.iter_mut().find(|(known, _)| Some(*known) == id) {
                    if input["status"].is_string() {
                        step.status = status_of(&input["status"]).into();
                    }
                }
            }
            // The Claude app's own list: the whole plan, or just what moved on.
            name if name.ends_with("__update_plan") => {
                if input["items"].is_array() {
                    plan.replace(&input["items"], "content");
                } else if input["advance"] == true {
                    plan.complete_current();
                    plan.start_next();
                } else {
                    let nth = |n: &Value| (n.as_u64().unwrap_or(0) as usize).checked_sub(1);
                    for done in input["done"].as_array().into_iter().flatten().filter_map(nth) {
                        if let Some((_, step)) = plan.steps.get_mut(done) {
                            step.status = "completed".into();
                        }
                    }
                    if let Some((_, step)) = nth(&input["start"]).and_then(|n| plan.steps.get_mut(n)) {
                        step.status = "in_progress".into();
                    }
                }
            }
            _ => {}
        }
    }
    if ends_turn(row) {
        plan.finished();
    }
}

fn ends_turn(row: &Value) -> bool {
    row["type"] == "assistant" && row["message"]["stop_reason"].as_str().is_some_and(|r| r != "tool_use")
}

fn antigravity_state(steps: &mut dyn Iterator<Item = Value>) -> Option<State> {
    let last = steps.next()?;
    let has_tools = |s: &Value| s["tool_calls"].as_array().is_some_and(|t| !t.is_empty());
    if is_last_word(&last) {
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

/// Commands the app runs itself (/config, !dir), and its note of an
/// interruption: they never reach the agent.
fn is_local(content: &Value) -> bool {
    let text = content.as_str().or(content[0]["text"].as_str()).unwrap_or_default();
    ["[Request interrupted", "<command-name>", "<local-command-", "<bash-"].iter().any(|p| text.starts_with(p))
}

fn claude_state(rows: &mut dyn Iterator<Item = Value>) -> Option<State> {
    let mut steps = rows.filter(|s| (s["type"] == "user" || s["type"] == "assistant") && s["isSidechain"] != true);
    let last = steps.next()?;
    if last["type"] == "user" {
        if is_local(&last["message"]["content"]) {
            return Some(State::Stopped);
        }
    } else if ends_turn(&last) {
        return Some(State::Finished);
    }
    let is_result = |s: &Value| s["message"]["content"][0]["type"] == "tool_result";
    let action = std::iter::once(last)
        .chain(steps)
        .take_while(|s| s["type"] == "assistant" || is_result(s))
        .find_map(|s| {
            s["message"]["content"].as_array()?.iter().rev().find(|c| c["type"] == "tool_use" && !is_plan_call(c["name"].as_str().unwrap_or_default())).map(claude_action)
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
    if name == "Bash" || name == "PowerShell" {
        return "Running a command".into();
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
    Running { id: String, action: Option<String>, steps: Vec<TaskStep> },
    Done { id: String, steps: Vec<TaskStep> },
    Gone { id: String },
}

/// What is known of the conversations being followed.
#[derive(Default)]
struct Known {
    /// As last shown: what it was doing, its steps and its tokens.
    shown: HashMap<String, (Option<String>, Vec<TaskStep>, u64)>,
    plans: HashMap<String, Plan>,
}

/// Compare the transcripts on disk with the tasks already shown.
fn scan(agent: &Agent, root: &Path, known: &mut Known) -> Vec<Change> {
    let Known { shown, plans } = known;
    let mut changes = Vec::new();
    let mut alive = Vec::new();
    for (id, path, age) in (agent.recent)(root) {
        let state = read_tail(&path).and_then(|tail| (agent.read)(&mut newest_first(&tail, &id)));
        if state == Some(State::Stopped) {
            continue;
        }
        alive.push(id.clone());
        match state {
            Some(State::Running(action)) => {
                let plan = plans.entry(id.clone()).or_default();
                let _ = plan.follow(agent, &id, &path);
                let now = (action.clone(), plan.steps(), plan.tokens);
                if shown.get(&id) != Some(&now) {
                    let steps = now.1.clone();
                    shown.insert(id.clone(), now);
                    changes.push(Change::Running { id, action, steps });
                }
            }
            Some(State::Finished) if age >= SETTLE && shown.remove(&id).is_some() => {
                let plan = plans.entry(id.clone()).or_default();
                let _ = plan.follow(agent, &id, &path);
                changes.push(Change::Done { id, steps: plan.finished() });
            }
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
    plans.retain(|id, _| alive.contains(id));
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
    let mut known = Known::default();
    loop {
        for change in scan(&agent, &root, &mut known) {
            let asked_at = |id: &str| known.plans.get(id).and_then(|p| p.asked_at);
            // Nothing counted yet isn't worth a zero.
            let counted = |id: &str, of: fn(&Plan) -> u64| known.plans.get(id).map(of).filter(|n| *n > 0);
            let item = |id: &str, status: &str, detail: Option<String>, steps: Vec<TaskStep>| AntigravityTaskItem {
                id: format!("{}{id}", agent.id_prefix),
                title: (agent.title)(&root, id).unwrap_or_else(|| format!("{} task", agent.name)),
                status: status.into(),
                progress: (!steps.is_empty())
                    .then(|| steps.iter().filter(|s| s.status == "completed").count() as f32 / steps.len() as f32),
                // None while it is still thinking: the island has its own words for that.
                detail,
                steps,
                started_at: asked_at(id),
                tokens: counted(id, |p| p.tokens),
                context: counted(id, |p| p.context),
                // It was last seen at work before the wait to be sure.
                updated_at: if status == "done" { bridge::now_ms() - SETTLE.as_millis() as u64 } else { 0 },
            };
            match change {
                Change::Running { id, action, steps } => bridge::upsert_task(&app, item(&id, "running", action, steps)),
                Change::Done { id, steps } => bridge::upsert_task(&app, item(&id, "done", None, steps)),
                Change::Gone { id } => bridge::remove_task(&app, &format!("{}{id}", agent.id_prefix)),
            }
        }
        // Only a running task needs a clock (to notice that it went quiet).
        let timeout = if known.shown.is_empty() { INFINITE } else { SETTLE.as_millis() as u32 };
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
        antigravity_state(&mut newest_first(&lines.join("\n"), "conv-1")).unwrap()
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
        assert_eq!(antigravity_state(&mut newest_first("not json", "conv-1")), None);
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
        let mut known = Known::default();

        // Already finished when FLOAT starts: never announced.
        write(&[USER, FINAL], SETTLE);
        assert!(scan(&ANTIGRAVITY, &brain, &mut known).is_empty());

        write(&[USER, CALL], Duration::ZERO);
        let running = Change::Running { id: id(), action: Some("Running cargo build".into()), steps: vec![] };
        assert_eq!(scan(&ANTIGRAVITY, &brain, &mut known), [running]);
        assert!(scan(&ANTIGRAVITY, &brain, &mut known).is_empty(), "no repeat without a change");

        write(&[USER, CALL, FINAL], Duration::ZERO);
        assert!(scan(&ANTIGRAVITY, &brain, &mut known).is_empty(), "waits for it to settle");
        write(&[USER, CALL, FINAL], SETTLE);
        assert_eq!(scan(&ANTIGRAVITY, &brain, &mut known), [Change::Done { id: id(), steps: vec![] }]);

        // Stopped halfway: removed rather than spinning forever.
        write(&[USER, CALL], Duration::ZERO);
        scan(&ANTIGRAVITY, &brain, &mut known);
        write(&[USER, CALL], QUIET);
        assert_eq!(scan(&ANTIGRAVITY, &brain, &mut known), [Change::Gone { id: id() }]);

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
        let state = |lines: &[&str]| claude_state(&mut newest_first(&lines.join("\n"), "s1")).unwrap();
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
        assert_eq!(claude_state(&mut newest_first(TITLES, "s1")), None);

        let projects = std::env::temp_dir().join(format!("float-claude-{}", std::process::id()));
        std::fs::create_dir_all(projects.join("app")).unwrap();
        let file = projects.join("app").join("s1.jsonl");
        let mut known = Known::default();
        std::fs::write(&file, [ASK, BASH, TITLES].join("\n")).unwrap();
        let running = Change::Running { id: "s1".into(), action: Some("Build the app".into()), steps: vec![] };
        assert_eq!(scan(&CLAUDE, &projects, &mut known), [running]);
        assert_eq!(claude_title(&projects, "s1").as_deref(), Some("Release 3.2"));
        std::fs::write(&file, TITLES).unwrap();
        assert!(scan(&CLAUDE, &projects, &mut known).is_empty(), "unreadable for a moment: unchanged");
        std::fs::write(&file, [ASK, BASH, STOP].join("\n")).unwrap();
        assert_eq!(scan(&CLAUDE, &projects, &mut known), [Change::Gone { id: "s1".into() }]);
        std::fs::remove_dir_all(&projects).unwrap();
    }

    fn plan_after(agent: &Agent, rows: &[Value]) -> Plan {
        let mut plan = Plan::default();
        rows.iter().for_each(|row| (agent.plan)(&mut plan, row));
        plan
    }

    /// "x" completed, ">" in progress, "." pending.
    fn marks(steps: &[TaskStep]) -> String {
        steps.iter().map(|s| match s.status.as_str() { "completed" => 'x', "in_progress" => '>', _ => '.' }).collect()
    }

    #[test]
    fn follows_the_steps_an_agent_plans() {
        use serde_json::json;
        let call = |name: &str, input: Value| json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "name": name, "input": input}]}});
        let ask = || json!({"type": "user", "message": {"content": "next"}});
        let result = || json!({"type": "user", "message": {"content": [{"type": "tool_result"}]}});

        let app = "mcp__ccd_turn__update_plan";
        let step = |c: &str, s: &str| json!({"content": c, "status": s});
        let items = json!({"items": [step("Look", "in_progress"), step("Fix", "pending"), step("Test", "pending")]});
        let mut rows = vec![ask(), call(app, items), result(), call(app, json!({"advance": true}))];
        assert_eq!(marks(&plan_after(&CLAUDE, &rows).steps()), "x>.");
        let mut copy = rows[3].clone();
        copy["type"] = json!("api-request-blob");
        rows.push(copy);
        assert_eq!(marks(&plan_after(&CLAUDE, &rows).steps()), "x>.", "a logged copy of a call isn't another call");
        rows.push(call(app, json!({"done": [2], "start": 3})));
        assert_eq!(marks(&plan_after(&CLAUDE, &rows).steps()), "xx>");
        assert_eq!(marks(&plan_after(&CLAUDE, &rows).finished()), "xxx");
        rows.push(ask());
        assert_eq!(marks(&plan_after(&CLAUDE, &rows).steps()), "xx>", "an open list outlives a new message");
        rows.push(call(app, json!({"advance": true})));
        rows.push(ask());
        assert!(plan_after(&CLAUDE, &rows).steps().is_empty());

        let tasks = [
            call("TaskCreate", json!({"subject": "One"})),
            call("TaskCreate", json!({"subject": "Two"})),
            call("TaskCreate", json!({"subject": "Three"})),
            call("TaskUpdate", json!({"taskId": "1", "status": "completed"})),
            call("TaskUpdate", json!({"taskId": "2", "status": "deleted"})),
            call("TaskUpdate", json!({"taskId": "3", "status": "in_progress"})),
        ];
        assert_eq!(marks(&plan_after(&CLAUDE, &tasks).steps()), "x>");
        let todos = call("TodoWrite", json!({"todos": [step("One", "completed"), step("Two", "pending")]}));
        let mut unfinished = plan_after(&CLAUDE, &[todos]);
        assert_eq!(marks(&unfinished.finished()), "x.");

        let steps = r#"[{"status":"done","title":"Plan"},{"status":"in_progress","title":"Build"}]"#;
        let agy = json!({"type": "PLANNER_RESPONSE", "tool_calls": [{"name": "update_steps", "args": {"steps": steps}}]});
        let plan = plan_after(&ANTIGRAVITY, &[agy]);
        assert_eq!((marks(&plan.steps()).as_str(), plan.steps[1].1.title.as_str()), ("x>", "Build"));
    }

    #[test]
    fn a_copied_transcript_is_not_the_tab_it_came_from() {
        // A "btw" question in the Claude app starts a file with all of the tab's rows in it.
        const ASK: &str = r#"{"type":"user","sessionId":"tab","message":{"content":"build it"}}"#;
        const PLAN: &str = r#"{"type":"assistant","sessionId":"tab","message":{"stop_reason":"tool_use","content":[{"type":"tool_use","name":"TodoWrite","input":{"todos":[{"content":"One","status":"in_progress"}]}}]}}"#;
        const BASH: &str = r#"{"type":"assistant","sessionId":"tab","message":{"stop_reason":"tool_use","content":[{"type":"tool_use","name":"Bash","input":{"description":"Build the app"}}]}}"#;
        const SIDE: &str = r#"{"type":"user","sessionId":"side","message":{"content":"btw, which port?"}}"#;
        let projects = std::env::temp_dir().join(format!("float-copies-{}", std::process::id()));
        std::fs::create_dir_all(projects.join("app")).unwrap();
        let write = |id: &str, rows: &[&str]| std::fs::write(projects.join("app").join(format!("{id}.jsonl")), rows.join("\n") + "\n").unwrap();
        write("tab", &[ASK, PLAN, BASH]);
        write("side", &[ASK, PLAN, BASH]);
        let mut known = Known::default();
        let one = vec![TaskStep { title: "One".into(), status: "in_progress".into() }];
        let running = Change::Running { id: "tab".into(), action: Some("Build the app".into()), steps: one };
        assert_eq!(scan(&CLAUDE, &projects, &mut known), [running], "only the tab itself is at work");
        write("side", &[ASK, PLAN, BASH, SIDE]);
        let asked = Change::Running { id: "side".into(), action: None, steps: vec![] };
        assert_eq!(scan(&CLAUDE, &projects, &mut known), [asked], "the copy only has what was asked in it");
        std::fs::remove_dir_all(&projects).unwrap();
    }

    #[test]
    fn a_finished_list_does_not_come_back() {
        use serde_json::json;
        let ask = json!({"type": "user", "message": {"content": "next"}});
        let list = json!({"type": "assistant", "message": {"stop_reason": "tool_use", "content": [{"type": "tool_use", "name": "TodoWrite", "input": {"todos": [{"content": "One", "status": "completed"}, {"content": "Two", "status": "in_progress"}]}}]}});
        let end = json!({"type": "assistant", "message": {"stop_reason": "end_turn", "content": [{"type": "text", "text": "Done"}]}});
        let read_again = plan_after(&CLAUDE, &[ask.clone(), list.clone(), end, ask.clone()]);
        assert!(read_again.steps().is_empty(), "the last step was left open, but that turn is over");
        assert_eq!(marks(&plan_after(&CLAUDE, &[ask.clone(), list, ask]).steps()), "x>", "still at it");

        let ask = json!({"type": "USER_INPUT"});
        let list = json!({"type": "PLANNER_RESPONSE", "tool_calls": [{"name": "update_steps", "args": {"steps": [{"title": "One", "status": "in_progress"}]}}]});
        let end = json!({"type": "PLANNER_RESPONSE", "content": "Done"});
        assert!(plan_after(&ANTIGRAVITY, &[ask.clone(), list, end, ask]).steps().is_empty());
    }

    #[test]
    fn counts_each_reply_once() {
        use serde_json::json;
        let reply = |id: &str, out: u64| json!({"type": "assistant", "message": {"id": id, "content": [], "usage": {"input_tokens": 4, "cache_creation_input_tokens": 100, "cache_read_input_tokens": 5000, "output_tokens": out}}});
        let ask = json!({"type": "user", "timestamp": "2026-12-26T06:01:01Z", "message": {"content": "next"}});
        // The first reply is logged twice, with more written by the second time.
        let mut rows = vec![ask.clone(), reply("a", 10), reply("a", 50), reply("b", 20)];
        let plan = plan_after(&CLAUDE, &rows);
        assert_eq!((plan.tokens, plan.context), (154 + 124, 5124));
        rows.push(ask);
        let plan = plan_after(&CLAUDE, &rows);
        assert_eq!((plan.tokens, plan.context), (0, 5124), "a new request starts at zero; the conversation doesn't");
        let agy = json!({"type": "PLANNER_RESPONSE", "step_index": 7, "input_tokens": 30, "cache_read_tokens": 900, "output_tokens": 5});
        let plan = plan_after(&ANTIGRAVITY, &[agy.clone(), agy]);
        assert_eq!((plan.tokens, plan.context), (35, 935));
    }

    #[test]
    fn times_a_run_from_your_request() {
        use serde_json::json;
        let user = |text: &str, meta: bool, at: &str| json!({"type": "user", "isMeta": meta, "timestamp": at, "message": {"content": text}});
        let mut rows = vec![user("build it", false, "2026-12-26T06:01:01.567Z"), user("Base directory for this skill", true, "2026-12-26T06:01:08Z")];
        assert_eq!(plan_after(&CLAUDE, &rows).asked_at, Some(1_798_264_861_567));
        rows.push(user("<command-name>/config</command-name>", false, "2026-12-26T06:05:00Z"));
        assert_eq!(plan_after(&CLAUDE, &rows).asked_at, Some(1_798_264_861_567), "a local command isn't a request");
        rows.push(user("and test it", false, "2026-12-26T07:01:01.567Z"));
        assert_eq!(plan_after(&CLAUDE, &rows).asked_at, Some(1_798_268_461_567));
        let mut summary = user("This session is being continued", false, "2026-12-26T07:30:00Z");
        summary["isCompactSummary"] = json!(true);
        rows.push(summary);
        rows.push(json!({"type": "user", "timestamp": "2026-12-26T07:40:00Z", "message": {"content": [{"type": "tool_result"}]}}));
        assert_eq!(plan_after(&CLAUDE, &rows).asked_at, Some(1_798_268_461_567), "neither a summary nor a tool's answer is a request");
        rows.push(json!({"type": "user", "timestamp": "2026-12-26T08:01:01.567Z", "message": {"content": [{"type": "image"}, {"type": "text", "text": "why?"}]}}));
        assert_eq!(plan_after(&CLAUDE, &rows).asked_at, Some(1_798_272_061_567), "a message can start with a picture");
        let agy = json!({"type": "USER_INPUT", "created_at": "2026-12-26T06:01:01Z"});
        assert_eq!(plan_after(&ANTIGRAVITY, &[agy]).asked_at, Some(1_798_264_861_000));
    }

    #[test]
    fn reads_only_what_was_added() {
        use std::io::Write;
        let file = std::env::temp_dir().join(format!("float-plan-{}.jsonl", std::process::id()));
        let row = |steps: &str| format!(r#"{{"type":"assistant","message":{{"content":[{{"type":"tool_use","name":"TodoWrite","input":{{"todos":[{steps}]}}}}]}}}}"#);
        std::fs::write(&file, row(r#"{"content":"One","status":"in_progress"}"#) + "\n").unwrap();
        let mut plan = Plan::default();
        plan.follow(&CLAUDE, "s1", &file).unwrap();
        assert_eq!(marks(&plan.steps()), ">");
        let next = row(r#"{"content":"One","status":"completed"}"#);
        let mut out = std::fs::File::options().append(true).open(&file).unwrap();
        out.write_all(&next.as_bytes()[..40]).unwrap();
        plan.follow(&CLAUDE, "s1", &file).unwrap();
        assert_eq!(marks(&plan.steps()), ">", "a half-written line waits");
        out.write_all(&next.as_bytes()[40..]).unwrap();
        out.write_all(b"\n").unwrap();
        plan.follow(&CLAUDE, "s1", &file).unwrap();
        assert_eq!(marks(&plan.steps()), "x");
        std::fs::remove_file(&file).unwrap();
    }
}
