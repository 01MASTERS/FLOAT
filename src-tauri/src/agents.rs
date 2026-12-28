//! Running Antigravity and Claude Code tasks, detected without any setup.
//!
//! Both append every agent step to a transcript: Antigravity under
//! `~/.gemini/antigravity*/brain/<conversation>/`, Claude Code under
//! `~/.claude/projects/<folder>/<session>.jsonl`. Each thread here sleeps on
//! a Windows folder-change notification, so it costs nothing while no agent
//! is working. Only the tool calls' own labels, a line of what the agent says,
//! its step list and the conversation title are used; nothing leaves the PC.
//!
//! shortcut: the transcript formats are undocumented, so an update of either
//! app can stop detection. `POST /api/tasks/sync` (bridge.rs) keeps working then.

use crate::bridge::{self, AntigravityTaskItem, LogLine, TaskStep};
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
    /// Conversations with a step in the last `WAIT`: (id, transcript, age).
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
    plan_marks: &["tool_calls", "USER_INPUT", "output_tokens", "GENERIC", "SYSTEM_MESSAGE"],
};

const CLAUDE: Agent = Agent {
    name: "Claude Code",
    id_prefix: "claude:",
    recent: claude_recent,
    read: claude_state,
    title: claude_title,
    plan: claude_plan,
    plan_marks: &["tool_use", r#""type":"user""#, "output_tokens", "<task-notification>"],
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
/// It ended its turn to wait for a build or a test it left running: that can
/// take a while, but a job nobody hears of again isn't waited for all day.
const WAIT: Duration = Duration::from_secs(60 * 60);
/// As much of a line as fits the island.
const LINE_CHARS: usize = 160;
/// Claude Code writes up to 0.8 MB of bookkeeping after a step.
const TAIL_BYTES: u64 = 1024 * 1024;

#[derive(Debug, PartialEq)]
enum State {
    /// With what the agent says it is doing, e.g. "Running cargo build".
    Running(Option<String>),
    Finished,
    /// Cut off by an error, with what it said.
    Failed(String),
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
    /// The checklist of a turn that is over, in case the next one goes on with it.
    shelved: Vec<(u32, TaskStep)>,
    /// What it did since you asked, each with the id of its call.
    log: Vec<(String, LogLine)>,
    /// Counts the changes to the log.
    changes: u64,
    /// Jobs it left running: (id, what it is).
    background: Vec<(String, String)>,
    /// What it asked you as it stopped.
    question: Option<String>,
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
        self.shelved.clear();
    }

    /// A change to the list of a turn that was over: it goes on after all.
    fn unshelve(&mut self) {
        if self.steps.is_empty() {
            self.steps = std::mem::take(&mut self.shelved);
            for (_, step) in self.steps.iter_mut().filter(|(_, s)| s.status == "skipped") {
                step.status = "pending".into();
            }
        }
    }

    fn act(&mut self, id: &str, at: u64, kind: &str, text: String) {
        let text = one_line(&text);
        if text.is_empty() {
            return;
        }
        self.changes += 1;
        self.log.push((id.into(), LogLine { at, kind: kind.into(), text, ended_at: (kind == "say").then_some(at), failed: false }));
        let extra = self.log.len().saturating_sub(bridge::LOG_KEPT);
        self.log.drain(..extra);
    }

    fn acted(&mut self, id: &str, at: u64, failed: bool) {
        if let Some((_, line)) = self.log.iter_mut().find(|(known, l)| known == id && l.ended_at.is_none()) {
            (line.ended_at, line.failed) = (Some(at), failed);
            self.changes += 1;
        }
    }

    /// The call `id` goes on by itself as the job `job`.
    fn left_running(&mut self, id: &str, job: &str) {
        if let Some((known, line)) = self.log.iter_mut().find(|(known, l)| known == id && l.ended_at.is_none()) {
            self.background.push((job.into(), line.text.clone()));
            *known = job.into();
        }
    }

    fn job_over(&mut self, job: &str, at: u64, failed: bool) {
        self.background.retain(|(known, _)| known != job);
        self.acted(job, at, failed);
    }

    /// It has work left and a job that will bring it back to it.
    fn waiting_for(&self) -> Option<&str> {
        let open = self.steps.iter().any(|(_, s)| s.status != "completed" && s.status != "skipped");
        self.background.last().filter(|_| open).map(|(_, what)| what.as_str())
    }

    /// You asked for something else: a completed list is history.
    fn new_request(&mut self) {
        if self.steps.iter().all(|(_, s)| s.status == "completed") {
            self.steps.clear();
        } else if self.steps.iter().any(|(_, s)| s.status == "skipped") {
            self.shelved = std::mem::take(&mut self.steps);
        }
        self.question = None;
    }

    fn asked(&mut self, at: &Value) {
        // A server left running has nothing to do with the next request.
        if self.waiting_for().is_none() {
            self.background.clear();
        }
        self.asked_at = millis(at);
        self.tokens = 0;
        self.last_reply = Default::default();
        self.log.clear();
        self.changes += 1;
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

    /// The turn is over. Agents often leave the last step open when they
    /// finish, or stop ticking halfway; only a job still running or a question
    /// to you means there is more to come.
    fn finished(&mut self) -> Vec<TaskStep> {
        if self.waiting_for().is_some() {
            return self.steps();
        }
        if self.steps.iter().all(|(_, s)| s.status != "pending") {
            self.complete_current();
        }
        if self.question.is_none() {
            for (_, step) in self.steps.iter_mut().filter(|(_, s)| s.status != "completed") {
                step.status = "skipped".into();
            }
        }
        self.steps()
    }

    /// What it said last, and whether that is a question.
    fn last_word(&mut self, text: &str) {
        let last = text.trim_end().lines().last().unwrap_or_default();
        self.question = Some(one_line(last)).filter(|q| q.ends_with('?'));
    }
}

fn millis(at: &Value) -> Option<u64> {
    let at = chrono::DateTime::parse_from_rfc3339(at.as_str()?).ok()?;
    Some(at.timestamp_millis() as u64)
}

/// The first line of a text, without its Markdown.
fn one_line(text: &str) -> String {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or_default();
    let plain = line.trim_start_matches(['#', '>', '-', '*', ' ']).replace("**", "").replace('`', "");
    if plain.chars().count() <= LINE_CHARS {
        return plain;
    }
    plain.chars().take(LINE_CHARS - 1).chain(['…']).collect()
}

/// What stands between two marks in a text.
fn between<'a>(text: &'a str, start: &str, end: &str) -> Option<&'a str> {
    let rest = &text[text.find(start)? + start.len()..];
    Some(&rest[..rest.find(end)?])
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
    let at = millis(&row["created_at"]).unwrap_or(0);
    let content = row["content"].as_str().unwrap_or_default();
    match row["type"].as_str().unwrap_or_default() {
        // Calls are answered in order, and carry no id.
        "GENERIC" => {
            match between(content, "background task with task id: ", "\n") {
                Some(job) => plan.left_running("", job.trim()),
                None => plan.acted("", at, row["status"] == "ERROR"),
            }
        }
        "SYSTEM_MESSAGE" => {
            if let Some(job) = between(content, "Task id \"", "\" finished") {
                plan.job_over(job, at, !content.contains("exited with code 0"));
            }
        }
        "PLANNER_RESPONSE" => {
            // It only goes on once every call has been answered.
            while plan.log.iter().any(|(id, l)| id.is_empty() && l.ended_at.is_none()) {
                plan.acted("", at, false);
            }
            plan.act("", at, "say", content.into());
            for call in row["tool_calls"].as_array().into_iter().flatten() {
                if let Some((kind, text)) = antigravity_action(call) {
                    plan.act("", at, kind, text);
                }
            }
        }
        _ => {}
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
        plan.last_word(content);
        plan.finished();
    }
}

/// A call in Antigravity's own words. Those about its list aren't work.
fn antigravity_action(call: &Value) -> Option<(&'static str, String)> {
    let name = call["name"].as_str()?;
    let kind = match name {
        "update_steps" | "update_focus" | "schedule" => return None,
        "run_command" | "manage_task" => "run",
        "view_file" | "read_file" | "list_dir" => "read",
        "replace_file_content" | "multi_replace_file_content" | "write_to_file" | "write_file" | "edit_file" => "edit",
        "grep_search" | "find_by_name" => "search",
        "search_web" | "read_url_content" | "browser_subagent" => "web",
        "ask_question" => "ask",
        _ => "tool",
    };
    let args = &call["args"];
    // Arguments are JSON-encoded once more, so strings carry quotes.
    let label = args["toolAction"].as_str().or(args["toolSummary"].as_str()).map(|l| l.trim_matches(['"', ' ']).to_string());
    Some((kind, label.filter(|l| !l.is_empty()).unwrap_or_else(|| name.replace('_', " "))))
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
    let at = millis(&row["timestamp"]).unwrap_or(0);
    // A job it left running is over: told between two calls, or as a message of its own.
    let note = [&row["attachment"]["prompt"], content].into_iter().find_map(|t| t.as_str().filter(|t| t.starts_with(JOB_NOTE)));
    if let Some(job) = note.and_then(|n| between(n, "<task-id>", "</task-id>")) {
        let waited = plan.waiting_for().is_some();
        plan.job_over(job, at, !note.is_some_and(|n| n.contains("<status>completed</status>")));
        // It wakes up to go on with your request; after a finished one it is something new.
        if row["type"] == "user" && !waited {
            plan.new_request();
            plan.asked(&row["timestamp"]);
        }
        return;
    }
    if row["type"] == "user" {
        // A message can start with a picture. The summary of a long chat isn't one of yours.
        if content[0]["type"] != "tool_result" && row["isCompactSummary"] != true {
            plan.new_request();
            // Skills and hooks add text of their own to your message.
            if row["isMeta"] != true && !is_local(content) {
                plan.asked(&row["timestamp"]);
            }
        }
        let job = &row["toolUseResult"];
        let job = job["backgroundTaskId"].as_str().or(job["agentId"].as_str().filter(|_| job["isAsync"] == true));
        for result in content.as_array().into_iter().flatten().filter(|c| c["type"] == "tool_result") {
            let id = result["tool_use_id"].as_str().unwrap_or_default();
            match job {
                Some(job) => plan.left_running(id, job),
                None => plan.acted(id, at, result["is_error"] == true),
            }
        }
        return;
    }
    // Other rows can hold a copy of the same call, which must not count twice.
    if row["type"] != "assistant" || row["isApiErrorMessage"] == true {
        return;
    }
    let usage = &row["message"]["usage"];
    let n = |key: &str| usage[key].as_u64().unwrap_or(0);
    if usage["output_tokens"].is_u64() {
        let new = n("input_tokens") + n("cache_creation_input_tokens") + n("output_tokens");
        plan.count(&row["message"]["id"], new, n("cache_read_input_tokens"));
    }
    for text in content.as_array().into_iter().flatten().filter_map(|c| c["text"].as_str()) {
        plan.act("", at, "say", text.into());
        plan.last_word(text);
    }
    for call in content.as_array().into_iter().flatten().filter(|c| c["type"] == "tool_use") {
        let input = &call["input"];
        if let Some((kind, text)) = claude_action(call) {
            plan.act(call["id"].as_str().unwrap_or_default(), at, kind, text);
        }
        match call["name"].as_str().unwrap_or_default() {
            "TodoWrite" => plan.replace(&input["todos"], "content"),
            "TaskStop" | "KillShell" => {
                let job = input["task_id"].as_str().or(input["shell_id"].as_str()).unwrap_or_default();
                plan.job_over(job, at, false);
            }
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
                    continue;
                }
                plan.unshelve();
                if input["advance"] == true {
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
    // The thinking before its last words is a row that says so too.
    if ends_turn(row) && content.as_array().is_some_and(|c| c.iter().any(|c| c["text"].is_string())) {
        plan.finished();
    }
}

/// How Claude Code tells the agent that a job it left running is over.
const JOB_NOTE: &str = "<task-notification>";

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
        .filter(|s| has_tools(s))
        .find_map(|s| s["tool_calls"].as_array()?.iter().find_map(antigravity_action))
        .map(|(_, text)| one_line(&text));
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
    } else if last["isApiErrorMessage"] == true {
        return Some(State::Failed(one_line(last["message"]["content"][0]["text"].as_str().unwrap_or("Stopped by an error"))));
    } else if ends_turn(&last) {
        return Some(State::Finished);
    }
    let is_result = |s: &Value| s["message"]["content"][0]["type"] == "tool_result";
    let action = std::iter::once(last)
        .chain(steps)
        .take_while(|s| s["type"] == "assistant" || is_result(s))
        .find_map(|s| {
            s["message"]["content"].as_array()?.iter().rev().filter(|c| c["type"] == "tool_use").find_map(claude_action)
        });
    Some(State::Running(action.map(|(_, text)| one_line(&text))))
}

/// What a tool call does, in Claude's own words where it gives them. Calls that
/// only keep its list aren't work.
fn claude_action(call: &Value) -> Option<(&'static str, String)> {
    let (name, input) = (call["name"].as_str().unwrap_or("Working"), &call["input"]);
    if is_plan_call(name) {
        return None;
    }
    let said = |key: &str| input[key].as_str().map(str::trim).filter(|t| !t.is_empty());
    let file = || said("file_path").or(said("notebook_path")).and_then(|p| p.rsplit(['/', '\\']).next()).unwrap_or("a file");
    let own = said("description");
    Some(match name {
        "AskUserQuestion" | "ExitPlanMode" => ("ask", "Waiting for you".into()),
        "Bash" | "PowerShell" => ("run", own.map(String::from).or(said("command").map(|c| format!("Running {c}"))).unwrap_or("Running a command".into())),
        "Read" => ("read", format!("Reading {}", file())),
        "Edit" | "MultiEdit" | "NotebookEdit" => ("edit", format!("Editing {}", file())),
        "Write" => ("edit", format!("Writing {}", file())),
        "Grep" | "Glob" => ("search", format!("Searching for {}", said("pattern").unwrap_or("files"))),
        "WebSearch" => ("web", format!("Searching the web for {}", said("query").unwrap_or("something"))),
        "WebFetch" => ("web", format!("Reading {}", said("url").and_then(|u| u.split('/').nth(2)).unwrap_or("a web page"))),
        "Task" | "Agent" => ("agent", format!("Started an agent: {}", own.unwrap_or("helping out"))),
        "Skill" => ("tool", format!("Using the {} skill", said("skill").unwrap_or("right"))),
        "ToolSearch" => ("search", "Looking for a tool".into()),
        "TaskStop" | "KillShell" => ("run", "Stopping a background job".into()),
        _ => {
            // Tools of a connected server are named "mcp__server__tool_name".
            let mut parts = name.trim_start_matches("mcp__").rsplitn(2, "__").map(|p| p.replace('_', " "));
            let tool = parts.next().unwrap_or_default();
            ("tool", own.map(String::from).unwrap_or(match parts.next() {
                Some(server) => format!("Using {server}: {tool}"),
                None => format!("Using {tool}"),
            }))
        }
    })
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
            (age < WAIT).then(|| (dir.file_name().to_string_lossy().into_owned(), path, age))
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
            (age < WAIT).then(|| (path.file_stem().unwrap_or_default().to_string_lossy().into_owned(), path, age))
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
    Failed { id: String, error: String, steps: Vec<TaskStep> },
    Gone { id: String },
}

/// What is known of the conversations being followed.
#[derive(Default)]
struct Known {
    /// As last shown: what it was doing, its steps, its tokens and its log.
    shown: HashMap<String, (Option<String>, Vec<TaskStep>, u64, u64)>,
    plans: HashMap<String, Plan>,
}

/// Compare the transcripts on disk with the tasks already shown.
fn scan(agent: &Agent, root: &Path, known: &mut Known) -> Vec<Change> {
    let Known { shown, plans } = known;
    let mut changes = Vec::new();
    let mut alive = Vec::new();
    for (id, path, age) in (agent.recent)(root) {
        if age >= QUIET && plans.get(&id).is_none_or(|p| p.waiting_for().is_none()) {
            continue;
        }
        let state = read_tail(&path).and_then(|tail| (agent.read)(&mut newest_first(&tail, &id)));
        if state == Some(State::Stopped) {
            continue;
        }
        alive.push(id.clone());
        let plan = plans.entry(id.clone()).or_default();
        let _ = plan.follow(agent, &id, &path);
        // Its turn is over, but a job it left running will bring it back. What it
        // asks you in the meantime comes first.
        let waiting = plan.waiting_for().filter(|_| plan.question.is_none()).map(|job| format!("Waiting for: {job}"));
        let action = match (state, waiting) {
            (Some(State::Running(action)), _) => action,
            (Some(State::Finished), Some(waiting)) if age < WAIT => Some(waiting),
            (Some(State::Finished), _) if age >= SETTLE && shown.remove(&id).is_some() => {
                changes.push(Change::Done { id, steps: plan.finished() });
                continue;
            }
            (Some(State::Failed(error)), _) if age >= SETTLE && shown.remove(&id).is_some() => {
                changes.push(Change::Failed { id, error, steps: plan.steps() });
                continue;
            }
            _ => continue,
        };
        let now = (action.clone(), plan.steps(), plan.tokens, plan.changes);
        if shown.get(&id) != Some(&now) {
            let steps = now.1.clone();
            shown.insert(id.clone(), now);
            changes.push(Change::Running { id, action, steps });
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
                log: known.plans.get(id).map(|p| p.log.iter().map(|(_, l)| l.clone()).collect()).unwrap_or_default(),
                question: known.plans.get(id).and_then(|p| p.question.clone()).filter(|_| status == "done"),
                // None while it is still thinking: the island has its own words for that.
                detail,
                steps,
                started_at: asked_at(id),
                tokens: counted(id, |p| p.tokens),
                context: counted(id, |p| p.context),
                // It was last seen at work before the wait to be sure.
                updated_at: if status == "running" { 0 } else { bridge::now_ms() - SETTLE.as_millis() as u64 },
            };
            match change {
                Change::Running { id, action, steps } => bridge::upsert_task(&app, item(&id, "running", action, steps)),
                Change::Done { id, steps } => bridge::upsert_task(&app, item(&id, "done", None, steps)),
                Change::Failed { id, error, steps } => bridge::upsert_task(&app, item(&id, "failed", Some(error), steps)),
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

pub fn home() -> PathBuf {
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
        assert_eq!(state(&[ASK, BASH, OUTPUT, READ]), doing("Reading main.rs"));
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

    /// "x" completed, ">" in progress, "." pending, "-" never ticked off.
    fn marks(steps: &[TaskStep]) -> String {
        steps.iter().map(|s| match s.status.as_str() { "completed" => 'x', "in_progress" => '>', "skipped" => '-', _ => '.' }).collect()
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
        assert_eq!(marks(&unfinished.finished()), "x-");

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

    /// Rows as Claude Code writes them.
    mod claude {
        use super::*;
        use serde_json::json;
        pub fn ask(text: &str) -> Value {
            json!({"type": "user", "timestamp": "2026-12-27T16:38:43Z", "message": {"content": text}})
        }
        pub fn call(id: &str, name: &str, input: Value) -> Value {
            json!({"type": "assistant", "timestamp": "2026-12-27T16:40:00Z", "message": {"stop_reason": "tool_use", "content": [{"type": "tool_use", "id": id, "name": name, "input": input}]}})
        }
        pub fn plan(marks: &str) -> Value {
            let items: Vec<_> = marks.chars().map(|m| json!({"content": "Step", "status": match m { 'x' => "completed", '>' => "in_progress", _ => "pending" }})).collect();
            call("p", "mcp__ccd_turn__update_plan", json!({"items": items}))
        }
        pub fn result(id: &str, error: bool, job: Option<&str>) -> Value {
            json!({"type": "user", "timestamp": "2026-12-27T16:40:09Z", "toolUseResult": {"backgroundTaskId": job}, "message": {"content": [{"type": "tool_result", "tool_use_id": id, "is_error": error}]}})
        }
        pub fn note(job: &str) -> String {
            format!("<task-notification>\n<task-id>{job}</task-id>\n<status>completed</status>\n</task-notification>")
        }
        pub fn end(text: &str) -> [Value; 2] {
            // The thinking comes in a row of its own that says the turn is over as well.
            [json!([{"type": "thinking"}]), json!([{"type": "text", "text": text}])]
                .map(|content| json!({"type": "assistant", "timestamp": "2026-12-27T17:02:46Z", "message": {"stop_reason": "end_turn", "usage": {"output_tokens": 9}, "content": content}}))
        }
    }

    #[test]
    fn a_turn_that_ends_with_a_job_running_is_not_over() {
        use claude::*;
        use serde_json::json;
        let run = json!({"command": "python m1.py", "description": "Run eight random tests"});
        let mut rows = vec![ask("test the app"), plan("xxxx>..."), call("t1", "Bash", run), result("t1", false, Some("b3c14mmke"))];
        rows.extend(end("Testing is about two thirds done."));
        let mut waiting = plan_after(&CLAUDE, &rows);
        assert_eq!(waiting.waiting_for(), Some("Run eight random tests"));
        assert_eq!(marks(&waiting.finished()), "xxxx>...", "nothing is given up on");
        assert!(waiting.log.iter().any(|(_, l)| l.text == "Run eight random tests" && l.ended_at.is_none()), "it still runs in the log");

        // Its end is told as a message of its own, which isn't yours.
        rows.push(ask(&note("b3c14mmke")));
        let after = plan_after(&CLAUDE, &rows);
        assert_eq!((after.waiting_for(), marks(&after.steps()).as_str()), (None, "xxxx>..."));
        assert_eq!(after.asked_at, plan_after(&CLAUDE, &rows[..1]).asked_at, "the clock runs on");
        assert!(after.log.iter().all(|(_, l)| l.ended_at.is_some()));

        // Or between two calls.
        rows.pop();
        rows.push(json!({"type": "attachment", "attachment": {"type": "queued_command", "prompt": note("b3c14mmke")}}));
        assert_eq!(plan_after(&CLAUDE, &rows).waiting_for(), None);
        // Also with only the last step open: that is what the job is for.
        let mut last = plan_after(&CLAUDE, &[vec![ask("build it"), plan("x>"), call("t", "Bash", json!({"command": "make"})), result("t", false, Some("job"))], end("Building.").to_vec()].concat());
        assert_eq!(marks(&last.finished()), "x>");
        // With every step ticked, what still runs is only a server.
        let done = [ask("start it"), plan("x"), call("t2", "Bash", json!({"command": "npm run dev"})), result("t2", false, Some("srv"))];
        assert_eq!(plan_after(&CLAUDE, &done).waiting_for(), None);
    }

    #[test]
    fn shows_waiting_until_it_asks_or_goes_on() {
        use claude::*;
        use serde_json::json;
        let projects = std::env::temp_dir().join(format!("float-waiting-{}", std::process::id()));
        std::fs::create_dir_all(projects.join("app")).unwrap();
        let file = projects.join("app").join("s1.jsonl");
        let write = |rows: &[Value], age: Duration| {
            std::fs::write(&file, rows.iter().map(|r| r.to_string() + "\n").collect::<String>()).unwrap();
            std::fs::File::options().write(true).open(&file).unwrap().set_modified(std::time::SystemTime::now() - age).unwrap();
        };
        let said = |last: &str| [vec![ask("build it"), plan("x>."), call("t", "Bash", json!({"description": "Build the app"})), result("t", false, Some("job"))], end(last).to_vec()].concat();
        let doing = |changes: Vec<Change>| changes.into_iter().map(|c| match c {
            Change::Running { action, steps, .. } => format!("{} {}", action.unwrap_or_default(), marks(&steps)),
            Change::Done { steps, .. } => format!("done {}", marks(&steps)),
            other => format!("{other:?}"),
        }).collect::<Vec<_>>();

        let mut known = Known::default();
        write(&said("I'll go on when it is built."), Duration::from_secs(60));
        assert_eq!(doing(scan(&CLAUDE, &projects, &mut known)), ["Waiting for: Build the app x>."]);
        // A long build is waited for, where a silent agent would be taken off.
        write(&said("I'll go on when it is built."), QUIET * 2);
        assert!(scan(&CLAUDE, &projects, &mut known).is_empty());
        write(&said("It is building. Shall I publish it after?"), SETTLE);
        assert_eq!(doing(scan(&CLAUDE, &projects, &mut Known { shown: known.shown, ..Default::default() })), ["done x>."]);
        std::fs::remove_dir_all(&projects).unwrap();
    }

    #[test]
    fn a_turn_that_is_over_leaves_nothing_halfway() {
        use claude::*;
        use serde_json::json;
        let turn = |last: &str| [vec![ask("fix it"), plan(">..")], end(last).to_vec()].concat();
        let mut over = plan_after(&CLAUDE, &turn("All fixed."));
        assert_eq!((marks(&over.finished()).as_str(), &over.question), ("---", &None), "it forgot to tick them off");
        let mut asks = plan_after(&CLAUDE, &turn("Both are done.\n\nShould I **push** it?"));
        assert_eq!((marks(&asks.finished()).as_str(), asks.question.as_deref()), (">..", Some("Should I push it?")));

        // The next request starts clean, unless it goes on with that list.
        let mut rows = turn("All fixed.");
        rows.push(ask("go on"));
        assert!(plan_after(&CLAUDE, &rows).steps().is_empty());
        rows.push(call("p", "mcp__ccd_turn__update_plan", json!({"done": [1], "start": 2})));
        assert_eq!(marks(&plan_after(&CLAUDE, &rows).steps()), "x>.");
    }

    #[test]
    fn an_api_error_is_not_done() {
        use claude::*;
        use serde_json::json;
        let error = json!({"type": "assistant", "isApiErrorMessage": true, "message": {"stop_reason": "stop_sequence", "content": [{"type": "text", "text": "API Error: Can't reach the server"}]}});
        assert_eq!(claude_state(&mut [error.clone(), ask("go")].into_iter()), Some(State::Failed("API Error: Can't reach the server".into())));
        assert_eq!(marks(&plan_after(&CLAUDE, &[ask("go"), plan("x>."), error, ask("continue")]).steps()), "x>.", "it can pick up where it was");
    }

    #[test]
    fn logs_what_an_agent_does() {
        use claude::*;
        use serde_json::json;
        let lines = |plan: &Plan| -> Vec<String> {
            plan.log.iter().map(|(_, l)| format!("{} {}{}", l.kind, l.text, if l.failed { " !" } else if l.ended_at.is_none() { " ..." } else { "" })).collect()
        };
        let mut say = end("**Found it.** The rest\nis detail").to_vec();
        say.push(call("a", "Bash", json!({"command": "cargo test\ncargo build"})));
        let rows = [vec![ask("fix it")], say, vec![
            result("a", true, None),
            call("b", "Grep", json!({"pattern": "fn main"})),
            result("b", false, None),
            plan("x"),
            call("c", "mcp__Claude_Browser__preview_start", json!({"url": "http://localhost"})),
        ]].concat();
        assert_eq!(lines(&plan_after(&CLAUDE, &rows)), ["say Found it. The rest", "run Running cargo test !", "search Searching for fn main", "tool Using Claude Browser: preview start ..."]);
        assert!(plan_after(&CLAUDE, &[rows, vec![ask("next")]].concat()).log.is_empty(), "a new request starts a new log");
        assert_eq!(one_line(&"é".repeat(500)).chars().count(), LINE_CHARS);

        let agy = |kind: &str, content: &str, calls: Value| json!({"type": kind, "status": "DONE", "created_at": "2026-11-30T15:33:43Z", "content": content, "tool_calls": calls});
        let test = json!([{"name": "run_command", "args": {"toolAction": "\"Running the tests\""}}, {"name": "update_steps", "args": {"steps": [{"title": "Test", "status": "in_progress"}, {"title": "Ship", "status": "pending"}]}}]);
        let mut rows = vec![agy("USER_INPUT", "test it", json!(null)), agy("PLANNER_RESPONSE", "", test), agy("GENERIC", "Tool is running as a background task with task id: conv/task-45\nTask Description: py", json!(null))];
        rows.push(agy("PLANNER_RESPONSE", "I'll wait for the tests.", json!(null)));
        let mut plan = plan_after(&ANTIGRAVITY, &rows);
        assert_eq!(lines(&plan), ["run Running the tests ...", "say I'll wait for the tests."]);
        assert_eq!(marks(&plan.finished()), ">.");
        assert_eq!(plan.waiting_for(), Some("Running the tests"));
        rows.push(agy("SYSTEM_MESSAGE", "content=Task id \"conv/task-45\" finished with result:\nCommand exited with code 0.", json!(null)));
        let plan = plan_after(&ANTIGRAVITY, &rows);
        assert_eq!((plan.waiting_for(), lines(&plan)[0].as_str()), (None, "run Running the tests"));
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
