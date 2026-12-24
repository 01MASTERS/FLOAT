//! Lightweight Gmail unread inbox sync using Google OAuth 2.0 PKCE Desktop flow
//! (`gmail.readonly`). Zero secrets embedded, zero external servers. Refresh
//! tokens are encrypted at rest with Windows DPAPI (`CryptProtectData`).

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

const SCOPE: &str = "https://www.googleapis.com/auth/gmail.readonly";
const SYNC_EVERY: Duration = Duration::from_secs(60);
/// How long the browser sign-in may take before FLOAT stops waiting for it.
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(5 * 60);

#[derive(Clone, Serialize, Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GmailMessage {
    pub id: String,
    pub thread_id: String,
    pub subject: String,
    pub from: String,
    pub snippet: String,
    pub date: String,
    pub url: String,
    pub internal_date_ms: u64,
}

#[derive(Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GmailStatus {
    pub configured: bool,
    pub connected: bool,
    pub client_id: String,
    pub email: Option<String>,
    pub unread_count: usize,
    pub last_sync_ms: u64,
    pub error: Option<String>,
    pub messages: Vec<GmailMessage>,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PersistedGmail {
    client_id: String,
    #[serde(default)]
    client_secret: Option<String>,
    #[serde(default)]
    email: Option<String>,
    #[serde(default)]
    encrypted_refresh_token: Option<String>,
}

#[derive(Default)]
pub struct GmailState {
    config_path: Mutex<Option<PathBuf>>,
    client_id: Mutex<String>,
    client_secret: Mutex<Option<String>>,
    email: Mutex<Option<String>>,
    refresh_token: Mutex<Option<String>>,
    access_token: Mutex<Option<(String, u64)>>,
    messages: Mutex<Vec<GmailMessage>>,
    last_sync_ms: Mutex<u64>,
    error: Mutex<Option<String>>,
    auth_in_progress: Mutex<bool>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Secrets for the sign-in. No fallback: a guessable one would be worse than
/// a sign-in that fails.
fn random_bytes(len: u32) -> Result<Vec<u8>, String> {
    use windows::Security::Cryptography::CryptographicBuffer;
    let mut bytes = windows::core::Array::<u8>::new();
    CryptographicBuffer::GenerateRandom(len)
        .and_then(|buf| CryptographicBuffer::CopyToByteArray(&buf, &mut bytes))
        .map_err(|e| format!("Windows couldn't create a sign-in secret: {e}"))?;
    Ok(bytes.to_vec())
}

#[cfg(target_os = "windows")]
fn dpapi_protect(plain: &[u8]) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::HLOCAL;
    use windows::Win32::Security::Cryptography::{CryptProtectData, CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN};
    use windows::Win32::System::Memory::LocalFree;

    unsafe {
        let input = CRYPT_INTEGER_BLOB {
            cbData: plain.len() as u32,
            pbData: plain.as_ptr() as *mut u8,
        };
        let mut output = CRYPT_INTEGER_BLOB::default();
        if !CryptProtectData(
            &input,
            None,
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
        .as_bool()
        {
            return Err("Windows DPAPI encryption failed".into());
        }
        let slice = std::slice::from_raw_parts(output.pbData, output.cbData as usize);
        let encrypted = slice.to_vec();
        let _ = LocalFree(HLOCAL(output.pbData as isize));
        Ok(encrypted)
    }
}

#[cfg(target_os = "windows")]
fn dpapi_unprotect(cipher: &[u8]) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::HLOCAL;
    use windows::Win32::Security::Cryptography::{CryptUnprotectData, CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN};
    use windows::Win32::System::Memory::LocalFree;

    unsafe {
        let input = CRYPT_INTEGER_BLOB {
            cbData: cipher.len() as u32,
            pbData: cipher.as_ptr() as *mut u8,
        };
        let mut output = CRYPT_INTEGER_BLOB::default();
        if !CryptUnprotectData(
            &input,
            None,
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
        .as_bool()
        {
            return Err("Windows DPAPI decryption failed".into());
        }
        let slice = std::slice::from_raw_parts(output.pbData, output.cbData as usize);
        let plain = slice.to_vec();
        let _ = LocalFree(HLOCAL(output.pbData as isize));
        Ok(plain)
    }
}

#[cfg(not(target_os = "windows"))]
fn dpapi_protect(plain: &[u8]) -> Result<Vec<u8>, String> {
    Ok(plain.to_vec())
}

#[cfg(not(target_os = "windows"))]
fn dpapi_unprotect(cipher: &[u8]) -> Result<Vec<u8>, String> {
    Ok(cipher.to_vec())
}

fn save_persisted(state: &GmailState) {
    let Some(path) = state.config_path.lock().ok().and_then(|p| p.clone()) else {
        return;
    };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let client_id = state.client_id.lock().map(|c| c.clone()).unwrap_or_default();
    let client_secret = state.client_secret.lock().ok().and_then(|s| s.clone());
    let email = state.email.lock().ok().and_then(|e| e.clone());
    let encrypted_refresh_token = state
        .refresh_token
        .lock()
        .ok()
        .and_then(|t| t.clone())
        .and_then(|tok| dpapi_protect(tok.as_bytes()).ok())
        .map(|bytes| STANDARD.encode(bytes));
    let persisted = PersistedGmail {
        client_id,
        client_secret,
        email,
        encrypted_refresh_token,
    };
    if let Ok(json) = serde_json::to_string_pretty(&persisted) {
        let _ = std::fs::write(path, json);
    }
}

fn snapshot_status(state: &GmailState) -> GmailStatus {
    let client_id = state.client_id.lock().map(|c| c.clone()).unwrap_or_default();
    let has_token = state.refresh_token.lock().map(|t| t.is_some()).unwrap_or(false);
    let messages = state.messages.lock().map(|m| m.clone()).unwrap_or_default();
    GmailStatus {
        configured: !client_id.is_empty(),
        connected: has_token,
        client_id,
        email: state.email.lock().ok().and_then(|e| e.clone()),
        unread_count: messages.len(),
        last_sync_ms: state.last_sync_ms.lock().map(|v| *v).unwrap_or(0),
        error: state.error.lock().ok().and_then(|e| e.clone()),
        messages,
    }
}

fn http_agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(10)))
        .build()
        .into()
}

fn url_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn query_param(query: &str, key: &str) -> Option<String> {
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == key {
                return Some(url_decode(v));
            }
        }
    }
    None
}

fn url_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(if bytes[i] == b'+' { b' ' } else { bytes[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    expires_in: u64,
}

#[derive(Deserialize)]
struct MessageListResponse {
    #[serde(default)]
    messages: Vec<MessageRef>,
}

#[derive(Deserialize)]
struct MessageRef {
    id: String,
}

#[derive(Deserialize)]
struct MessageDetail {
    id: String,
    #[serde(rename = "threadId")]
    thread_id: String,
    #[serde(default)]
    snippet: String,
    #[serde(rename = "internalDate", default)]
    internal_date: String,
    #[serde(default)]
    payload: Option<MessagePayload>,
}

#[derive(Deserialize)]
struct MessagePayload {
    #[serde(default)]
    headers: Vec<MessageHeader>,
}

#[derive(Deserialize)]
struct MessageHeader {
    name: String,
    value: String,
}

#[derive(Deserialize)]
struct ProfileResponse {
    #[serde(rename = "emailAddress")]
    email_address: String,
}

fn refresh_access_token(state: &GmailState) -> Result<String, String> {
    if let Some((tok, exp)) = state.access_token.lock().ok().and_then(|t| t.clone()) {
        if now_ms() + 60_000 < exp {
            return Ok(tok);
        }
    }
    let client_id = state.client_id.lock().map(|c| c.clone()).unwrap_or_default();
    let client_secret = state.client_secret.lock().ok().and_then(|s| s.clone());
    let refresh = state
        .refresh_token
        .lock()
        .ok()
        .and_then(|t| t.clone())
        .ok_or_else(|| "Gmail is not connected".to_string())?;
    let mut params = vec![
        ("client_id", client_id),
        ("refresh_token", refresh),
        ("grant_type", "refresh_token".to_string()),
    ];
    if let Some(secret) = client_secret.filter(|s| !s.trim().is_empty()) {
        params.push(("client_secret", secret));
    }
    let form = params
        .into_iter()
        .map(|(k, v)| format!("{}={}", url_encode(k), url_encode(&v)))
        .collect::<Vec<_>>()
        .join("&");

    let mut resp = http_agent()
        .post("https://oauth2.googleapis.com/token")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .send(form)
        .map_err(|e| format!("Token refresh failed: {e}"))?;
    let tok: TokenResponse = resp.body_mut().read_json().map_err(|e| e.to_string())?;
    let expires_at = now_ms() + tok.expires_in.max(300) * 1000;
    if let Ok(mut guard) = state.access_token.lock() {
        *guard = Some((tok.access_token.clone(), expires_at));
    }
    Ok(tok.access_token)
}

fn clean_sender(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some((name, _)) = trimmed.split_once('<') {
        let cleaned = name.trim().trim_matches('"').trim();
        if !cleaned.is_empty() {
            return cleaned.to_string();
        }
    }
    trimmed.to_string()
}

/// The thread in Gmail, in the account it belongs to: a browser signed in to
/// several accounts would otherwise look for it in the first one.
fn thread_url(email: Option<&str>, thread_id: &str) -> String {
    match email {
        Some(email) => format!("https://mail.google.com/mail/?authuser={}#inbox/{thread_id}", url_encode(email)),
        None => format!("https://mail.google.com/mail/u/0/#inbox/{thread_id}"),
    }
}

/// Wait for Google to send the browser back with a code. Browsers also open
/// idle connections and ask for a favicon, so anything else is skipped.
fn wait_for_code(listener: &TcpListener, oauth_state: &str, timeout: Duration) -> Result<String, String> {
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let started = std::time::Instant::now();
    while started.elapsed() < timeout {
        let Ok((mut stream, _)) = listener.accept() else {
            std::thread::sleep(Duration::from_millis(200));
            continue;
        };
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
        let mut buf = [0u8; 4096];
        let n = stream.read(&mut buf).unwrap_or(0);
        let request = String::from_utf8_lossy(&buf[..n]);
        let path = request.split_whitespace().nth(1).unwrap_or("");
        let query = path.split_once('?').map_or("", |(_, q)| q);
        // Only an answer carrying this sign-in's own state counts.
        let ours = query_param(query, "state").as_deref() == Some(oauth_state);
        let answer = match (query_param(query, "code"), query_param(query, "error")) {
            (Some(code), _) if ours => Some(Ok(code)),
            (_, Some(error)) if ours => Some(Err(format!("Google sign-in was cancelled ({error})."))),
            _ => None,
        };
        let (status, title, text) = match &answer {
            Some(Ok(_)) => ("200 OK", "FLOAT is connected to Gmail", "You can close this tab."),
            Some(Err(_)) => ("200 OK", "Sign-in cancelled", "Close this tab and try again from FLOAT's Setup Guide."),
            None => ("404 Not Found", "Nothing here", ""),
        };
        let html = format!("<html><body style='font-family:system-ui;background:#111;color:#fff;padding:40px;text-align:center'><h2>{title}</h2><p>{text}</p></body></html>");
        let _ = stream.write_all(
            format!("HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{html}", html.len()).as_bytes(),
        );
        if let Some(answer) = answer {
            return answer;
        }
    }
    Err("The sign-in wasn't finished in the browser. Try again.".into())
}

fn sync_now(app: &AppHandle, state: &GmailState) -> Result<GmailStatus, String> {
    let has_token = state.refresh_token.lock().map(|t| t.is_some()).unwrap_or(false);
    if !has_token {
        return Ok(snapshot_status(state));
    }
    let access = match refresh_access_token(state) {
        Ok(t) => t,
        Err(e) => {
            if let Ok(mut err) = state.error.lock() {
                *err = Some(e.clone());
            }
            let status = snapshot_status(state);
            let _ = app.emit("gmail-updated", status.clone());
            return Err(e);
        }
    };

    let agent = http_agent();
    let bearer = format!("Bearer {access}");

    // Ensure profile email is cached.
    if state.email.lock().ok().and_then(|e| e.clone()).is_none() {
        if let Ok(mut r) = agent
            .get("https://gmail.googleapis.com/gmail/v1/users/me/profile")
            .header("Authorization", &bearer)
            .call()
        {
            if let Ok(prof) = r.body_mut().read_json::<ProfileResponse>() {
                if let Ok(mut e) = state.email.lock() {
                    *e = Some(prof.email_address);
                }
                save_persisted(state);
            }
        }
    }

    let list_resp: MessageListResponse = agent
        .get("https://gmail.googleapis.com/gmail/v1/users/me/messages?q=is%3Aunread+in%3Ainbox&maxResults=8")
        .header("Authorization", &bearer)
        .call()
        .map_err(|e| {
            let msg = format!("Gmail sync failed: {e}");
            if let Ok(mut err) = state.error.lock() {
                *err = Some(msg.clone());
            }
            // An access token Google no longer accepts must not be reused.
            if matches!(e, ureq::Error::StatusCode(401)) {
                if let Ok(mut a) = state.access_token.lock() {
                    *a = None;
                }
            }
            msg
        })?
        .body_mut()
        .read_json()
        .map_err(|e| e.to_string())?;

    let email = state.email.lock().ok().and_then(|e| e.clone());
    let known = state.messages.lock().map(|m| m.clone()).unwrap_or_default();
    let mut messages = Vec::new();
    for mref in list_resp.messages.into_iter().take(8) {
        // A message never changes, so only new ones are downloaded.
        if let Some(message) = known.iter().find(|m| m.id == mref.id) {
            messages.push(message.clone());
            continue;
        }
        let url = format!(
            "https://gmail.googleapis.com/gmail/v1/users/me/messages/{}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date",
            url_encode(&mref.id)
        );
        let Ok(mut r) = agent.get(&url).header("Authorization", &bearer).call() else {
            continue;
        };
        let Ok(detail) = r.body_mut().read_json::<MessageDetail>() else {
            continue;
        };
        let mut subject = "(No subject)".to_string();
        let mut from = "Unknown".to_string();
        let mut date = String::new();
        if let Some(payload) = detail.payload {
            for h in payload.headers {
                match h.name.to_ascii_lowercase().as_str() {
                    "subject" if !h.value.trim().is_empty() => subject = h.value.trim().to_string(),
                    "from" if !h.value.trim().is_empty() => from = clean_sender(&h.value),
                    "date" => date = h.value.trim().to_string(),
                    _ => {}
                }
            }
        }
        let url = thread_url(email.as_deref(), &detail.thread_id);
        messages.push(GmailMessage {
            id: detail.id,
            thread_id: detail.thread_id,
            subject,
            from,
            snippet: detail.snippet,
            date,
            url,
            internal_date_ms: detail.internal_date.parse().unwrap_or(0),
        });
    }

    if let Ok(mut m) = state.messages.lock() {
        *m = messages;
    }
    if let Ok(mut t) = state.last_sync_ms.lock() {
        *t = now_ms();
    }
    if let Ok(mut e) = state.error.lock() {
        *e = None;
    }
    let status = snapshot_status(state);
    let _ = app.emit("gmail-updated", status.clone());
    Ok(status)
}

pub fn init(app: &mut tauri::App) {
    let handle = app.handle().clone();
    let state = Arc::new(GmailState::default());
    if let Ok(dir) = handle.path().app_config_dir() {
        let path = dir.join("gmail.json");
        if let Ok(text) = std::fs::read_to_string(&path) {
            if let Ok(p) = serde_json::from_str::<PersistedGmail>(&text) {
                if let Ok(mut c) = state.client_id.lock() {
                    *c = p.client_id;
                }
                if let Ok(mut s) = state.client_secret.lock() {
                    *s = p.client_secret;
                }
                if let Ok(mut e) = state.email.lock() {
                    *e = p.email;
                }
                if let Some(enc_b64) = p.encrypted_refresh_token {
                    if let Ok(cipher) = STANDARD.decode(enc_b64) {
                        if let Ok(plain) = dpapi_unprotect(&cipher) {
                            if let Ok(tok) = String::from_utf8(plain) {
                                if let Ok(mut t) = state.refresh_token.lock() {
                                    *t = Some(tok);
                                }
                            }
                        }
                    }
                }
            }
        }
        if let Ok(mut cp) = state.config_path.lock() {
            *cp = Some(path);
        }
    }
    app.manage(state.clone());

    let _ = std::thread::Builder::new().name("gmail-sync".into()).spawn(move || {
        std::thread::sleep(Duration::from_secs(4));
        loop {
            let connected = state.refresh_token.lock().map(|t| t.is_some()).unwrap_or(false);
            if connected {
                let _ = sync_now(&handle, &state);
            }
            std::thread::sleep(SYNC_EVERY);
        }
    });
}

#[tauri::command]
pub fn gmail_get_status(state: tauri::State<'_, Arc<GmailState>>) -> GmailStatus {
    snapshot_status(&state)
}

#[tauri::command]
pub async fn gmail_refresh(
    app: AppHandle,
    state: tauri::State<'_, Arc<GmailState>>,
) -> Result<GmailStatus, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || sync_now(&app, &st))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn gmail_disconnect(app: AppHandle, state: tauri::State<'_, Arc<GmailState>>) -> GmailStatus {
    if let Ok(mut t) = state.refresh_token.lock() {
        *t = None;
    }
    if let Ok(mut a) = state.access_token.lock() {
        *a = None;
    }
    if let Ok(mut e) = state.email.lock() {
        *e = None;
    }
    if let Ok(mut m) = state.messages.lock() {
        m.clear();
    }
    if let Ok(mut err) = state.error.lock() {
        *err = None;
    }
    save_persisted(&state);
    let status = snapshot_status(&state);
    let _ = app.emit("gmail-updated", status.clone());
    status
}

#[tauri::command]
pub async fn gmail_start_auth(
    app: AppHandle,
    client_id: String,
    client_secret: Option<String>,
    state: tauri::State<'_, Arc<GmailState>>,
) -> Result<GmailStatus, String> {
    let client_id = client_id.trim().to_string();
    if client_id.is_empty() {
        return Err("Enter your Google OAuth Desktop Client ID first.".into());
    }
    {
        let mut busy = state.auth_in_progress.lock().map_err(|_| "lock")?;
        if *busy {
            return Err("Sign-in is already in progress in your browser.".into());
        }
        *busy = true;
    }
    let st = state.inner().clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .map_err(|e| format!("Could not start local callback: {e}"))?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let redirect_uri = format!("http://127.0.0.1:{port}");
        let verifier = URL_SAFE_NO_PAD.encode(random_bytes(32)?);
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        let oauth_state = URL_SAFE_NO_PAD.encode(random_bytes(16)?);

        let auth_url = format!(
            "https://accounts.google.com/o/oauth2/v2/auth?client_id={}&redirect_uri={}&response_type=code&scope={}&access_type=offline&prompt=consent&code_challenge={}&code_challenge_method=S256&state={}",
            url_encode(&client_id),
            url_encode(&redirect_uri),
            url_encode(SCOPE),
            url_encode(&challenge),
            url_encode(&oauth_state),
        );

        #[cfg(target_os = "windows")]
        let _ = std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", &auth_url])
            .spawn();

        let code = wait_for_code(&listener, &oauth_state, SIGN_IN_TIMEOUT)?;

        let mut params = vec![
            ("client_id", client_id.clone()),
            ("code", code),
            ("code_verifier", verifier),
            ("redirect_uri", redirect_uri),
            ("grant_type", "authorization_code".to_string()),
        ];
        let trimmed_secret = client_secret.as_deref().map(str::trim).filter(|s| !s.is_empty());
        if let Some(secret) = trimmed_secret {
            params.push(("client_secret", secret.to_string()));
        }
        let form = params
            .into_iter()
            .map(|(k, v)| format!("{}={}", url_encode(k), url_encode(&v)))
            .collect::<Vec<_>>()
            .join("&");

        let mut tok_resp = http_agent()
            .post("https://oauth2.googleapis.com/token")
            .header("Content-Type", "application/x-www-form-urlencoded")
            .send(form)
            .map_err(|e| format!("Token exchange failed: {e}"))?;
        let tok: TokenResponse = tok_resp.body_mut().read_json().map_err(|e| e.to_string())?;
        let refresh = tok
            .refresh_token
            .ok_or_else(|| "Google did not return a refresh token. Re-run consent.".to_string())?;

        if let Ok(mut c) = st.client_id.lock() {
            *c = client_id;
        }
        if let Ok(mut s) = st.client_secret.lock() {
            *s = trimmed_secret.map(|v| v.to_string());
        }
        if let Ok(mut r) = st.refresh_token.lock() {
            *r = Some(refresh);
        }
        if let Ok(mut a) = st.access_token.lock() {
            *a = Some((tok.access_token, now_ms() + tok.expires_in.max(300) * 1000));
        }
        save_persisted(&st);
        sync_now(&app, &st)
    })
    .await;

    if let Ok(mut busy) = state.auth_in_progress.lock() {
        *busy = false;
    }
    res.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpStream;

    #[test]
    fn sign_in_ignores_strays_and_times_out() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let ask = move |path: &str| {
            let mut s = TcpStream::connect(addr).unwrap();
            write!(s, "GET {path} HTTP/1.1\r\nHost: x\r\n\r\n").unwrap();
            let mut reply = String::new();
            let _ = s.read_to_string(&mut reply);
            reply
        };
        let browser = std::thread::spawn(move || {
            drop(TcpStream::connect(addr)); // an idle connection
            assert!(ask("/favicon.ico").starts_with("HTTP/1.1 404"));
            assert!(ask("/?state=forged&code=evil").starts_with("HTTP/1.1 404"));
            assert!(ask("/?state=s1&code=4%2Fabc").contains("connected to Gmail"));
        });
        assert_eq!(wait_for_code(&listener, "s1", Duration::from_secs(10)), Ok("4/abc".into()));
        browser.join().unwrap();
        assert!(wait_for_code(&listener, "s1", Duration::from_millis(300)).is_err());
    }

    #[test]
    fn protects_the_token_and_links_to_the_right_account() {
        let secret = b"1//refresh-token";
        let sealed = dpapi_protect(secret).unwrap();
        assert!(!sealed.windows(secret.len()).any(|w| w == secret));
        assert_eq!(dpapi_unprotect(&sealed).unwrap(), secret);
        assert_eq!(random_bytes(32).unwrap().len(), 32);
        assert_eq!(thread_url(Some("a+b@x.com"), "18f"), "https://mail.google.com/mail/?authuser=a%2Bb%40x.com#inbox/18f");
        assert_eq!(clean_sender("\"Ann B\" <ann@x.com>"), "Ann B");
        assert_eq!(clean_sender("<ann@x.com>"), "<ann@x.com>");
    }
}
