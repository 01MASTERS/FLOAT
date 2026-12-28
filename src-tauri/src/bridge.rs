//! Unified lightweight localhost bridge (`127.0.0.1:47823`) for:
//! 1. FLOAT Companion Chrome Extension (multi-tab media, live streams, downloads, Gmail)
//! 2. Task and build status pushed by scripts (`POST /api/tasks/sync`);
//!    Antigravity's and Claude Code's own tasks are detected by `agents.rs`
//! 3. Claude Code's permission requests, answered on the island (`asks.rs`)
//!
//! Uses a blocking `std::net::TcpListener` with zero busy polling. The browser
//! vouches for the extension: it stamps every request with the sender's origin,
//! which no web page can fake, and the extension's id is fixed by the key in its
//! manifest. So there is nothing to pair. Scripts, which have no such origin,
//! use the random per-install token in app config (`bridge.json`).
//!
//! shortcut: downloads and mail of one linked browser at a time; key them by
//! `client`, as media tabs are, if people download in two at once.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

pub const BRIDGE_PORT: u16 = 47823;
/// The id Chrome, Edge and Brave derive from the `key` in the manifest.
const EXTENSION_ORIGIN: &str = "chrome-extension://lclihfibdkibbdmafijhhjagjolkpech";
const MAX_REQUEST_BYTES: usize = 512 * 1024;
const EXT_ACTIVE_WINDOW_MS: u64 = 35_000;
const COMES_BACK: Duration = Duration::from_secs(5);
/// Lines of a run's log that are kept.
pub const LOG_KEPT: usize = 40;

#[derive(Clone, Serialize, Deserialize)]
struct BridgeConfig {
    port: u16,
    token: String,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BridgeCommand {
    /// The tab, or for a download action the download.
    pub target: i64,
    pub action: String,
    #[serde(default)]
    pub position: Option<f64>,
    /// The browser the tab is in; None for whichever answers first.
    #[serde(skip)]
    pub client: Option<String>,
}

#[derive(Clone, Serialize, Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExtMediaSession {
    pub tab_id: i64,
    #[serde(default)]
    pub has_media: bool,
    #[serde(default)]
    pub is_playing: bool,
    #[serde(default)]
    pub is_muted: bool,
    #[serde(default)]
    pub is_live: bool,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub platform: Option<String>,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub thumbnail_url: Option<String>,
    #[serde(default)]
    pub page_url: Option<String>,
    #[serde(default)]
    pub position: Option<f64>,
    #[serde(default)]
    pub duration: Option<f64>,
    #[serde(default)]
    pub live_edge: Option<f64>,
    #[serde(default)]
    pub can_seek: bool,
    #[serde(default)]
    pub can_mute: bool,
    #[serde(default)]
    pub can_play_pause: bool,
    #[serde(default)]
    pub can_go_next: bool,
    #[serde(default)]
    pub can_go_prev: bool,
}

#[derive(Clone, Serialize, Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ChromeDownloadItem {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub received: u64,
    #[serde(default)]
    pub total: u64,
    #[serde(default)]
    pub speed_bps: u64,
    #[serde(default)]
    pub eta_sec: Option<u64>,
    #[serde(default)]
    pub state: String,
    /// The browser, as a path. Filled in here, never by the extension.
    #[serde(default)]
    pub app: Option<String>,
}

/// Unread Gmail, as the browser that is signed in to it sees it.
#[derive(Clone, Serialize, Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct MailStatus {
    /// Set once the extension has looked.
    #[serde(default)]
    pub checked: bool,
    #[serde(default)]
    pub signed_in: bool,
    #[serde(default)]
    pub unread_count: u32,
    #[serde(default)]
    pub messages: Vec<MailMessage>,
}

#[derive(Clone, Serialize, Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct MailMessage {
    pub id: String,
    #[serde(default)]
    pub from: String,
    #[serde(default)]
    pub subject: String,
    #[serde(default)]
    pub snippet: String,
    #[serde(default)]
    pub received_ms: u64,
    /// Always built here from `id`: the click opens it in the browser.
    #[serde(default)]
    pub url: String,
    /// The one-time code in it, to copy; found here as well.
    #[serde(default)]
    pub code: Option<String>,
}

/// Gmail's message ids are hex; anything else doesn't get into a link.
fn clean_mail(mut mail: MailStatus) -> MailStatus {
    mail.checked = true;
    mail.messages.retain(|m| !m.id.is_empty() && m.id.len() <= 32 && m.id.chars().all(|c| c.is_ascii_hexdigit()));
    mail.messages.truncate(20);
    for m in &mut mail.messages {
        m.url = format!("https://mail.google.com/mail/u/0/#all/{}", m.id);
        m.code = crate::otp::find(&format!("{}\n{}", m.subject, m.snippet));
    }
    mail
}

#[derive(Clone, Serialize, Deserialize, Debug, Default, PartialEq)]
pub struct TaskStep {
    pub title: String,
    /// "pending" | "in_progress" | "completed" | "skipped" (never ticked off)
    pub status: String,
}

/// One thing an agent did, or said it would.
#[derive(Clone, Serialize, Deserialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LogLine {
    /// Unix ms.
    pub at: u64,
    /// "say" | "run" | "read" | "edit" | "search" | "web" | "agent" | "ask" | "tool"
    pub kind: String,
    pub text: String,
    /// None while it is still going.
    #[serde(default)]
    pub ended_at: Option<u64>,
    #[serde(default)]
    pub failed: bool,
}

#[derive(Clone, Serialize, Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct AntigravityTaskItem {
    pub id: String,
    pub title: String,
    /// "running" | "done" | "failed" | "cancelled"
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub progress: Option<f32>,
    #[serde(default)]
    pub detail: Option<String>,
    /// The agent's own plan, when it keeps one.
    #[serde(default)]
    pub steps: Vec<TaskStep>,
    /// What it has been doing, oldest first.
    #[serde(default)]
    pub log: Vec<LogLine>,
    /// It ended its turn with a question for you.
    #[serde(default)]
    pub question: Option<String>,
    /// When the work began, in Unix ms.
    #[serde(default)]
    pub started_at: Option<u64>,
    /// Tokens read and written since then, without what came from the cache.
    #[serde(default)]
    pub tokens: Option<u64>,
    /// How much the conversation holds by now, in tokens.
    #[serde(default)]
    pub context: Option<u64>,
    #[serde(default)]
    pub updated_at: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeInfo {
    pub running: bool,
    pub extension_connected: bool,
    pub last_seen_ms: u64,
    pub last_task_seen_ms: u64,
    pub active_tab_count: usize,
    /// The app is on this PC, so its tasks are picked up on their own.
    pub antigravity_found: bool,
    pub claude_found: bool,
}

pub struct BridgeState {
    pub token: Mutex<String>,
    pub running: AtomicBool,
    pub last_ext_seen_ms: AtomicU64,
    /// When each linked browser was last heard, by its id.
    clients: Mutex<HashMap<String, u64>>,
    pub last_task_seen_ms: AtomicU64,
    pub active_tab_count: AtomicU64,
    pub commands: (Mutex<VecDeque<BridgeCommand>>, Condvar),
    pub downloads: Mutex<Vec<ChromeDownloadItem>>,
    pub tasks: Mutex<Vec<AntigravityTaskItem>>,
    pub mail: Mutex<MailStatus>,
}

impl Default for BridgeState {
    fn default() -> Self {
        Self {
            token: Mutex::new(String::new()),
            running: AtomicBool::new(false),
            last_ext_seen_ms: AtomicU64::new(0),
            clients: Mutex::default(),
            last_task_seen_ms: AtomicU64::new(0),
            active_tab_count: AtomicU64::new(0),
            commands: (Mutex::new(VecDeque::new()), Condvar::new()),
            downloads: Mutex::new(Vec::new()),
            tasks: Mutex::new(Vec::new()),
            mail: Mutex::default(),
        }
    }
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn generate_token() -> String {
    use sha2::{Digest, Sha256};
    // The system's random source is what makes this a secret; the clock and
    // process id alone could be guessed.
    let mut hasher = Sha256::new();
    hasher.update(now_ms().to_le_bytes());
    hasher.update(std::process::id().to_le_bytes());
    // Mix stack/heap address entropy without adding a `rand` dependency.
    let salt = Box::new(0u64);
    hasher.update((&*salt as *const u64 as usize).to_le_bytes());
    hasher.update(
        std::time::Instant::now()
            .elapsed()
            .as_nanos()
            .to_le_bytes(),
    );
    let mut extra = [0u8; 16];
    #[cfg(target_os = "windows")]
    {
        use windows::Security::Cryptography::CryptographicBuffer;
        if let Ok(buf) = CryptographicBuffer::GenerateRandom(16) {
            let mut arr = windows::core::Array::<u8>::new();
            if CryptographicBuffer::CopyToByteArray(&buf, &mut arr).is_ok() {
                let len = extra.len().min(arr.len());
                extra[..len].copy_from_slice(&arr[..len]);
            }
        }
    }
    hasher.update(extra);
    let digest = hasher.finalize();
    digest[..16].iter().map(|b| format!("{b:02x}")).collect()
}

fn config_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("bridge.json"))
}

fn load_or_create_token(app: &AppHandle) -> String {
    if let Some(path) = config_path(app) {
        if let Ok(text) = std::fs::read_to_string(&path) {
            if let Ok(cfg) = serde_json::from_str::<BridgeConfig>(&text) {
                if cfg.token.len() >= 16 {
                    return cfg.token;
                }
            }
        }
        let token = generate_token();
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Ok(json) = serde_json::to_string_pretty(&BridgeConfig {
            port: BRIDGE_PORT,
            token: token.clone(),
        }) {
            let _ = std::fs::write(&path, json);
        }
        return token;
    }
    generate_token()
}

impl BridgeState {
    fn heard(&self, client: &str) {
        let now = now_ms();
        self.last_ext_seen_ms.store(now, Ordering::Relaxed);
        if let Ok(mut clients) = self.clients.lock() {
            clients.insert(client.into(), now);
        }
    }

    fn heard_since(&self, client: &str, at: u64) -> bool {
        self.clients.lock().is_ok_and(|c| c.get(client).is_some_and(|seen| *seen > at))
    }
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let (ab, bb) = (a.as_bytes(), b.as_bytes());
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn enqueue_command(app: &AppHandle, cmd: BridgeCommand) {
    let state = app.state::<Arc<BridgeState>>();
    let (lock, cv) = &state.commands;
    if let Ok(mut q) = lock.lock() {
        if q.len() > 32 {
            q.pop_front();
        }
        q.push_back(cmd);
        cv.notify_all();
    };
}

/// Take the commands meant for one browser out of the queue.
fn take_for(queue: &mut VecDeque<BridgeCommand>, client: &str) -> Vec<BridgeCommand> {
    let (mine, others) = queue.drain(..).partition(|c| c.client.as_deref().is_none_or(|to| to == client));
    *queue = others;
    Vec::from(mine)
}

fn drain_commands(state: &BridgeState, client: &str) -> Vec<BridgeCommand> {
    let (lock, _) = &state.commands;
    lock.lock().map(|mut q| take_for(&mut q, client)).unwrap_or_default()
}

/// Waits for a command for this browser; also over when it is `gone`.
fn wait_commands(state: &BridgeState, client: &str, timeout: Duration, gone: &AtomicBool) -> Vec<BridgeCommand> {
    let (lock, cv) = &state.commands;
    let Ok(queue) = lock.lock() else {
        return Vec::new();
    };
    let nothing_yet = |q: &mut VecDeque<BridgeCommand>| !gone.load(Ordering::Acquire) && !q.iter().any(|c| c.client.as_deref().is_none_or(|to| to == client));
    match cv.wait_timeout_while(queue, timeout, nothing_yet) {
        Ok((mut q, _)) if !gone.load(Ordering::Acquire) => take_for(&mut q, client),
        _ => Vec::new(),
    }
}

fn write_response(stream: &mut TcpStream, status: &str, body: &str, origin: Option<&str>) {
    let allow_origin = match origin {
        Some(EXTENSION_ORIGIN) => EXTENSION_ORIGIN,
        _ => "null",
    };
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: {allow_origin}\r\nAccess-Control-Allow-Headers: Content-Type, Authorization, X-Float-Token\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

fn read_http_request(stream: &mut TcpStream) -> Option<(String, String, Vec<(String, String)>, Vec<u8>)> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut buf = Vec::with_capacity(4096);
    let mut tmp = [0u8; 4096];
    let header_end;
    loop {
        let n = stream.read(&mut tmp).ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&tmp[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            header_end = pos;
            break;
        }
        if buf.len() > 16 * 1024 {
            return None;
        }
    }
    let header_str = std::str::from_utf8(&buf[..header_end]).ok()?;
    let mut lines = header_str.split("\r\n");
    let req_line = lines.next()?;
    let mut parts = req_line.split_whitespace();
    let method = parts.next()?.to_string();
    let path = parts.next()?.split('?').next().unwrap_or("/").to_string();

    let mut headers = Vec::new();
    let mut content_length = 0usize;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let kl = k.trim().to_ascii_lowercase();
            let vt = v.trim().to_string();
            if kl == "content-length" {
                content_length = vt.parse().unwrap_or(0);
            }
            headers.push((kl, vt));
        }
    }
    if content_length > MAX_REQUEST_BYTES {
        return None;
    }

    let mut body = buf[header_end + 4..].to_vec();
    while body.len() < content_length {
        let n = stream.read(&mut tmp).ok()?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&tmp[..n]);
        if body.len() > MAX_REQUEST_BYTES {
            return None;
        }
    }
    body.truncate(content_length);
    Some((method, path, headers, body))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MediaSyncRequest {
    #[serde(default)]
    client: String,
    #[serde(default)]
    sessions: Vec<ExtMediaSession>,
    /// Titles of previews and of videos you left, which the browser still names to Windows.
    #[serde(default)]
    left: Vec<String>,
}

#[derive(Deserialize, Default)]
struct WaitRequest {
    #[serde(default)]
    client: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DownloadsSyncRequest {
    #[serde(default)]
    downloads: Option<Vec<ChromeDownloadItem>>,
    #[serde(default)]
    completed: Option<ChromeDownloadItem>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TasksSyncRequest {
    #[serde(default)]
    task: Option<AntigravityTaskItem>,
    #[serde(default)]
    tasks: Option<Vec<AntigravityTaskItem>>,
}

fn handle_client(mut stream: TcpStream, app: AppHandle, state: Arc<BridgeState>) {
    let Some((method, path, headers, body)) = read_http_request(&mut stream) else {
        return;
    };
    let origin = headers
        .iter()
        .find(|(k, _)| k == "origin")
        .map(|(_, v)| v.as_str());

    if method == "OPTIONS" {
        write_response(&mut stream, "204 No Content", "", origin);
        return;
    }

    if method == "GET" && path == "/api/health" {
        let body = format!(
            r#"{{"ok":true,"app":"float","version":"{}"}}"#,
            env!("CARGO_PKG_VERSION")
        );
        write_response(&mut stream, "200 OK", &body, origin);
        return;
    }

    // Everything else is for the extension, or for scripts with the token.
    let provided = headers
        .iter()
        .find(|(k, _)| k == "authorization")
        .and_then(|(_, v)| v.strip_prefix("Bearer ").map(str::trim))
        .or_else(|| {
            headers
                .iter()
                .find(|(k, _)| k == "x-float-token")
                .map(|(_, v)| v.trim())
        });
    let expected = state.token.lock().map(|t| t.clone()).unwrap_or_default();
    let has_token = !expected.is_empty() && provided.is_some_and(|p| constant_time_eq(p, &expected));
    if origin != Some(EXTENSION_ORIGIN) && !has_token {
        write_response(&mut stream, "401 Unauthorized", r#"{"error":"unauthorized"}"#, origin);
        return;
    }

    match (method.as_str(), path.as_str()) {
        // The extension's popup, asking whether it is linked.
        ("POST", "/api/ping") => {
            state.last_ext_seen_ms.store(now_ms(), Ordering::Relaxed);
            write_response(&mut stream, "200 OK", r#"{"ok":true}"#, origin);
        }
        ("POST", "/api/media/sync") => {
            let Ok(req) = serde_json::from_slice::<MediaSyncRequest>(&body) else {
                write_response(&mut stream, "400 Bad Request", r#"{"error":"bad json"}"#, origin);
                return;
            };
            state.heard(&req.client);
            state.active_tab_count.store(req.sessions.len() as u64, Ordering::Relaxed);
            let commands = drain_commands(&state, &req.client);
            crate::media::ingest_extension_sessions(&app, req.client, req.sessions, req.left);
            let resp = serde_json::json!({ "ok": true, "commands": commands }).to_string();
            write_response(&mut stream, "200 OK", &resp, origin);
        }
        // POST, because browsers leave the origin out of a plain GET.
        ("POST", "/api/commands/wait") => {
            // Chrome closing drops this connection: that's how its tabs leave
            // the island at once instead of lingering as ghosts.
            let WaitRequest { client } = serde_json::from_slice(&body).unwrap_or_default();
            state.heard(&client);
            let answered = Arc::new(AtomicBool::new(false));
            let gone = Arc::new(AtomicBool::new(false));
            if let Ok(mut peer) = stream.try_clone() {
                let (answered, gone, app, client) = (answered.clone(), gone.clone(), app.clone(), client.clone());
                let _ = peer.set_read_timeout(None);
                let _ = std::thread::Builder::new().name("float-bridge-peer".into()).spawn(move || {
                    let closed = !matches!(peer.read(&mut [0u8; 1]), Ok(n) if n > 0);
                    if closed && !answered.load(Ordering::Acquire) {
                        crate::media::ingest_extension_sessions(&app, client, Vec::new(), Vec::new());
                        // Free the waiting thread, so it can't take a command
                        // meant for the next connection.
                        gone.store(true, Ordering::Release);
                        app.state::<Arc<BridgeState>>().commands.1.notify_all();
                    }
                });
            }
            let commands = wait_commands(&state, &client, Duration::from_secs(20), &gone);
            answered.store(true, Ordering::Release);
            let resp = serde_json::json!({ "commands": commands }).to_string();
            write_response(&mut stream, "200 OK", &resp, origin);
            let _ = stream.shutdown(std::net::Shutdown::Both);
            // It asks again at once. One that doesn't went away in between,
            // when there was no connection to notice it by.
            let answered_at = now_ms();
            std::thread::sleep(COMES_BACK);
            if !state.heard_since(&client, answered_at) {
                crate::media::ingest_extension_sessions(&app, client, Vec::new(), Vec::new());
            }
        }
        ("POST", "/api/downloads/sync") => {
            let Ok(req) = serde_json::from_slice::<DownloadsSyncRequest>(&body) else {
                write_response(&mut stream, "400 Bad Request", r#"{"error":"bad json"}"#, origin);
                return;
            };
            state.last_ext_seen_ms.store(now_ms(), Ordering::Relaxed);
            let browser = crate::origin::peer_of(&stream);
            if let Some(mut list) = req.downloads {
                list.iter_mut().for_each(|d| d.app = browser.clone());
                if let Ok(mut dls) = state.downloads.lock() {
                    *dls = list.clone();
                }
                let _ = app.emit("chrome-downloads-changed", list);
            }
            if let Some(mut done) = req.completed {
                done.app = browser;
                if done.state == "complete" {
                    crate::downloads::remember(&done.path);
                }
                let _ = app.emit("chrome-download-completed", done);
            }
            write_response(&mut stream, "200 OK", r#"{"ok":true}"#, origin);
        }
        ("POST", "/api/mail/sync") => {
            let Ok(mail) = serde_json::from_slice::<MailStatus>(&body) else {
                write_response(&mut stream, "400 Bad Request", r#"{"error":"bad json"}"#, origin);
                return;
            };
            state.last_ext_seen_ms.store(now_ms(), Ordering::Relaxed);
            let mail = clean_mail(mail);
            if let Ok(mut known) = state.mail.lock() {
                *known = mail.clone();
            }
            let _ = app.emit("mail-changed", mail);
            write_response(&mut stream, "200 OK", r#"{"ok":true}"#, origin);
        }
        ("POST", crate::asks::PATH) => {
            let answer = crate::asks::wait_for_answer(&app, &body, &stream);
            write_response(&mut stream, "200 OK", &answer, origin);
            let _ = stream.shutdown(std::net::Shutdown::Both);
        }
        ("POST", "/api/tasks/sync") => {
            let Ok(req) = serde_json::from_slice::<TasksSyncRequest>(&body) else {
                write_response(&mut stream, "400 Bad Request", r#"{"error":"bad json"}"#, origin);
                return;
            };
            state.last_task_seen_ms.store(now_ms(), Ordering::Relaxed);
            if let Some(list) = req.tasks {
                change_tasks(&app, |tasks| replace_script_tasks(tasks, list));
            } else if let Some(single) = req.task {
                upsert_task(&app, single);
            }
            write_response(&mut stream, "200 OK", r#"{"ok":true}"#, origin);
        }
        _ => write_response(&mut stream, "404 Not Found", r#"{"error":"not found"}"#, origin),
    }
}

fn put_task(tasks: &mut Vec<AntigravityTaskItem>, mut task: AntigravityTaskItem) {
    if task.updated_at == 0 {
        task.updated_at = now_ms();
    }
    let known = tasks.iter().position(|t| t.id == task.id);
    // A script only says how far it is: its first word on a run starts the clock.
    if task.started_at.is_none() {
        let going = known.map(|i| &tasks[i]).filter(|t| t.status == "running");
        task.started_at = going.and_then(|t| t.started_at).or(Some(task.updated_at));
    }
    // Agents bring their own log; a script's is what it said along the way.
    if task.log.is_empty() {
        let running = task.status == "running";
        // Started again: that is another run.
        let same_run = known.map(|i| &tasks[i]).filter(|t| t.status == "running" || !running);
        task.log = same_run.map(|t| t.log.clone()).unwrap_or_default();
        let said = task.detail.clone().filter(|d| task.log.last().is_none_or(|l| l.text != *d));
        if said.is_some() || !running {
            if let Some(last) = task.log.last_mut().filter(|l| l.ended_at.is_none()) {
                last.ended_at = Some(task.updated_at);
                last.failed = task.status == "failed";
            }
        }
        if let Some(text) = said {
            let ended_at = (!running).then_some(task.updated_at);
            task.log.push(LogLine { at: task.updated_at, kind: "run".into(), text, ended_at, failed: task.status == "failed" });
        }
        let extra = task.log.len().saturating_sub(LOG_KEPT);
        task.log.drain(..extra);
    }
    match (known, task.status.as_str()) {
        (Some(i), "cancelled") => drop(tasks.remove(i)),
        (Some(i), _) => tasks[i] = task,
        (None, "cancelled") => {}
        (None, _) => tasks.insert(0, task),
    }
    // Running tasks first, and only a dozen in all.
    tasks.sort_by_key(|t| t.status != "running");
    tasks.truncate(12);
}

/// A script replaces its own tasks, not the detected ones. The ones it sends
/// again are updated first, so their clocks keep running.
fn replace_script_tasks(tasks: &mut Vec<AntigravityTaskItem>, list: Vec<AntigravityTaskItem>) {
    let sent: Vec<String> = list.iter().map(|t| t.id.clone()).collect();
    list.into_iter().for_each(|t| put_task(tasks, t));
    tasks.retain(|t| crate::agents::detected(&t.id) || sent.contains(&t.id));
}

fn change_tasks(app: &AppHandle, change: impl FnOnce(&mut Vec<AntigravityTaskItem>)) {
    let Some(state) = app.try_state::<Arc<BridgeState>>() else { return };
    let list = {
        let Ok(mut tasks) = state.tasks.lock() else { return };
        change(&mut tasks);
        tasks.clone()
    };
    let _ = app.emit("antigravity-tasks-changed", list);
}

pub fn upsert_task(app: &AppHandle, task: AntigravityTaskItem) {
    change_tasks(app, |tasks| put_task(tasks, task));
}

pub fn remove_task(app: &AppHandle, id: &str) {
    change_tasks(app, |tasks| tasks.retain(|t| t.id != id));
}

/// Chrome loads an unpacked extension from a folder that has to stay put, and
/// an installed FLOAT has no such folder to point at. So the files travel in
/// the program and are written out on request.
const COMPANION: [(&str, &str); 8] = [
    ("chrome-extension/manifest.json", include_str!("../../chrome-extension/manifest.json")),
    ("chrome-extension/background.js", include_str!("../../chrome-extension/background.js")),
    ("chrome-extension/content.js", include_str!("../../chrome-extension/content.js")),
    ("chrome-extension/youtube.js", include_str!("../../chrome-extension/youtube.js")),
    ("chrome-extension/popup.html", include_str!("../../chrome-extension/popup.html")),
    ("chrome-extension/popup.js", include_str!("../../chrome-extension/popup.js")),
    ("chrome-extension/README.md", include_str!("../../chrome-extension/README.md")),
    ("float-task.ps1", include_str!("../../scripts/float-task.ps1")),
];

fn companion_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().document_dir().map_err(|e| e.to_string())?.join("FLOAT"))
}

fn write_companion(dir: &std::path::Path) -> Result<(), String> {
    std::fs::create_dir_all(dir.join("chrome-extension")).map_err(|e| e.to_string())?;
    for (name, text) in COMPANION {
        std::fs::write(dir.join(name), text).map_err(|e| format!("Couldn't write {name}: {e}"))?;
    }
    Ok(())
}

/// Write the extension and the task script to Documents\FLOAT; returns that
/// folder, and shows it in Explorer when `reveal` is set.
#[tauri::command]
pub fn save_companion_files(app: AppHandle, reveal: bool) -> Result<String, String> {
    let dir = companion_dir(&app)?;
    write_companion(&dir)?;
    if reveal {
        std::process::Command::new("explorer").arg(&dir).spawn().map_err(|e| e.to_string())?;
    }
    Ok(dir.to_string_lossy().into_owned())
}

pub fn init(app: &mut tauri::App) {
    let handle = app.handle().clone();
    // An update brings a newer extension; the browser loads it when it restarts.
    if let Ok(dir) = companion_dir(&handle) {
        let is_current = |(name, text): &(&str, &str)| std::fs::read_to_string(dir.join(name)).is_ok_and(|t| t == *text);
        if dir.join(COMPANION[0].0).is_file() && !COMPANION.iter().all(is_current) {
            if let Err(e) = write_companion(&dir) {
                crate::elog!("[BRIDGE] couldn't update the extension: {e}");
            }
        }
    }
    let token = load_or_create_token(&handle);
    let state = Arc::new(BridgeState {
        token: Mutex::new(token),
        ..Default::default()
    });
    app.manage(state.clone());

    let listener = match TcpListener::bind(("127.0.0.1", BRIDGE_PORT)) {
        Ok(l) => {
            state.running.store(true, Ordering::Relaxed);
            l
        }
        Err(e) => {
            crate::elog!("[BRIDGE] failed to bind 127.0.0.1:{BRIDGE_PORT}: {e}");
            return;
        }
    };

    let _ = std::thread::Builder::new()
        .name("float-bridge".into())
        .spawn(move || {
            for incoming in listener.incoming() {
                if let Ok(stream) = incoming {
                    let app_c = handle.clone();
                    let state_c = state.clone();
                    let _ = std::thread::Builder::new()
                        .name("float-bridge-req".into())
                        .spawn(move || handle_client(stream, app_c, state_c));
                }
            }
        });
}

/// What scripts and Claude Code's hook show to be let in; None while nothing listens.
pub fn token(app: &AppHandle) -> Option<String> {
    let state = app.try_state::<Arc<BridgeState>>()?;
    let listening = state.running.load(Ordering::Relaxed);
    let token = state.token.lock().ok()?.clone();
    (listening && !token.is_empty()).then_some(token)
}

pub fn extension_recently_active(app: &AppHandle) -> bool {
    let Some(state) = app.try_state::<Arc<BridgeState>>() else {
        return false;
    };
    let seen = state.last_ext_seen_ms.load(Ordering::Relaxed);
    seen > 0 && now_ms().saturating_sub(seen) < EXT_ACTIVE_WINDOW_MS
}

#[tauri::command]
pub fn get_bridge_info(state: tauri::State<'_, Arc<BridgeState>>) -> BridgeInfo {
    let last_seen_ms = state.last_ext_seen_ms.load(Ordering::Relaxed);
    let last_task_seen_ms = state.last_task_seen_ms.load(Ordering::Relaxed);
    let extension_connected = last_seen_ms > 0 && now_ms().saturating_sub(last_seen_ms) < 120_000;
    BridgeInfo {
        running: state.running.load(Ordering::Relaxed),
        extension_connected,
        last_seen_ms,
        last_task_seen_ms,
        active_tab_count: state.active_tab_count.load(Ordering::Relaxed) as usize,
        antigravity_found: crate::agents::antigravity_installed(),
        claude_found: crate::agents::claude_installed(),
    }
}

#[tauri::command]
pub fn get_chrome_downloads(state: tauri::State<'_, Arc<BridgeState>>) -> Vec<ChromeDownloadItem> {
    state.downloads.lock().map(|d| d.clone()).unwrap_or_default()
}

/// Pause, resume or cancel a download in the linked browser.
#[tauri::command]
pub fn control_chrome_download(app: AppHandle, id: String, action: String) -> Result<(), String> {
    let action = match action.as_str() {
        "pause" => "pauseDownload",
        "resume" => "resumeDownload",
        "cancel" => "cancelDownload",
        _ => return Err("unknown download action".into()),
    };
    let target = id.parse().map_err(|_| "unknown download")?;
    enqueue_command(&app, BridgeCommand { target, action: action.into(), position: None, client: None });
    Ok(())
}

#[tauri::command]
pub fn get_mail(state: tauri::State<'_, Arc<BridgeState>>) -> MailStatus {
    state.mail.lock().map(|m| m.clone()).unwrap_or_default()
}

#[tauri::command]
pub fn get_antigravity_tasks(state: tauri::State<'_, Arc<BridgeState>>) -> Vec<AntigravityTaskItem> {
    state.tasks.lock().map(|t| t.clone()).unwrap_or_default()
}

/// A step of a sample run, from Settings › Live Status. It goes the way real
/// ones do, so it sits beside them.
#[tauri::command]
pub fn demo_task(app: AppHandle, task: AntigravityTaskItem) {
    upsert_task(&app, task);
}

#[tauri::command]
pub fn dismiss_antigravity_task(app: AppHandle, id: String) {
    remove_task(&app, &id);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_running_tasks_first_and_drops_cancelled() {
        let task = |id: &str, status: &str| AntigravityTaskItem {
            id: id.into(),
            title: id.into(),
            status: status.into(),
            ..Default::default()
        };
        let mut tasks = Vec::new();
        put_task(&mut tasks, task("build", "running"));
        for i in 0..15 {
            put_task(&mut tasks, task(&format!("old{i}"), "done"));
        }
        assert_eq!(tasks.len(), 12);
        assert_eq!(tasks[0].id, "build", "a running task is never pushed out");
        let began = tasks[0].started_at;
        put_task(&mut tasks, AntigravityTaskItem { updated_at: u64::MAX, ..task("build", "running") });
        assert!(began.is_some() && tasks[0].started_at == began, "an update doesn't restart its clock");
        replace_script_tasks(&mut tasks, vec![AntigravityTaskItem { updated_at: u64::MAX, ..task("build", "running") }]);
        assert!(tasks.len() == 1 && tasks[0].started_at == began, "nor does sending a whole list");
        let says = |detail: &str| AntigravityTaskItem { detail: Some(detail.into()), ..task("build", "running") };
        for detail in ["Compiling", "Compiling", "Linking"] {
            put_task(&mut tasks, says(detail));
        }
        let log: Vec<_> = tasks[0].log.iter().map(|l| (l.text.as_str(), l.ended_at.is_some())).collect();
        assert_eq!(log, [("Compiling", true), ("Linking", false)], "a script's log is what it said");
        put_task(&mut tasks, task("build", "cancelled"));
        assert!(tasks.iter().all(|t| t.id != "build"));
        put_task(&mut tasks, task("never-seen", "cancelled"));
        assert!(tasks.iter().all(|t| t.id != "never-seen"));
    }

    #[test]
    fn a_command_goes_to_the_browser_it_is_for() {
        let command = |action: &str, client: Option<&str>| BridgeCommand { target: 7, action: action.into(), position: None, client: client.map(Into::into) };
        let state = BridgeState::default();
        state.commands.0.lock().unwrap().extend([command("mute", Some("edge")), command("pause", Some("chrome")), command("cancel", None)]);
        let actions = |client: &str| drain_commands(&state, client).into_iter().map(|c| c.action).collect::<Vec<_>>();
        assert_eq!(actions("chrome"), ["pause", "cancel"]);
        let (short, here) = (Duration::from_millis(20), AtomicBool::new(false));
        assert!(wait_commands(&state, "chrome", short, &here).is_empty(), "Edge's stays for Edge");
        assert!(wait_commands(&state, "edge", short, &AtomicBool::new(true)).is_empty(), "nobody there to take it");
        assert_eq!(wait_commands(&state, "edge", short, &here)[0].action, "mute");
    }

    #[test]
    fn extension_id_matches_its_key() {
        use base64::Engine;
        use sha2::{Digest, Sha256};
        let manifest: serde_json::Value = serde_json::from_str(COMPANION[0].1).unwrap();
        let key = base64::engine::general_purpose::STANDARD.decode(manifest["key"].as_str().unwrap()).unwrap();
        let id: String = Sha256::digest(key)[..16].iter().flat_map(|b| [b >> 4, b & 15]).map(|n| (b'a' + n) as char).collect();
        assert_eq!(EXTENSION_ORIGIN, format!("chrome-extension://{id}"));
    }

    #[test]
    fn mail_links_only_hold_message_ids() {
        let message = |id: &str| MailMessage { id: id.into(), url: "https://evil.example".into(), ..Default::default() };
        let mail = clean_mail(MailStatus { messages: vec![message("18c2f0a1"), message("../x"), message("")], ..Default::default() });
        assert_eq!(mail.messages.len(), 1);
        assert_eq!(mail.messages[0].url, "https://mail.google.com/mail/u/0/#all/18c2f0a1");
    }

    #[test]
    fn tokens_are_long_and_unique() {
        let (a, b) = (generate_token(), generate_token());
        assert_eq!(a.len(), 32);
        assert_ne!(a, b);
        assert!(constant_time_eq(&a, &a) && !constant_time_eq(&a, &b) && !constant_time_eq(&a, "x"));
    }
}
