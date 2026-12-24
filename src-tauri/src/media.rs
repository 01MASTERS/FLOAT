use tauri::{AppHandle, Emitter, Manager};
use serde::Serialize;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use std::sync::Arc;
use tokio::sync::Mutex;
use std::collections::HashMap;

#[derive(Clone, Serialize, Default, Debug, PartialEq)]
pub struct MediaSession {
    pub id: String,
    #[serde(rename = "hasMedia")]
    pub has_media: bool,
    #[serde(rename = "isPlaying")]
    pub is_playing: bool,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub source: Option<String>,
    /// Base64 album art. Kept out of state broadcasts because it is large;
    /// the frontend fetches it via `get_album_art` when `art_key` changes.
    #[serde(skip)]
    pub album_art_base64: Option<String>,
    /// Content hash of the current album art, or None when there is none.
    #[serde(rename = "artKey")]
    pub art_key: Option<String>,
    pub position: Option<f64>,
    pub duration: Option<f64>,
    #[serde(rename = "canPlayPause")]
    pub can_play_pause: bool,
    #[serde(rename = "canGoNext")]
    pub can_go_next: bool,
    #[serde(rename = "canGoPrev")]
    pub can_go_prev: bool,
    #[serde(rename = "canSeek")]
    pub can_seek: bool,
    #[serde(rename = "isLive")]
    pub is_live: bool,
    #[serde(rename = "isMuted")]
    pub is_muted: Option<bool>,
    #[serde(rename = "thumbnailUrl")]
    pub thumbnail_url: Option<String>,
    #[serde(rename = "pageUrl")]
    pub page_url: Option<String>,
    pub platform: Option<String>,
    pub origin: String,
    #[serde(rename = "tabId")]
    pub tab_id: Option<i64>,
    #[serde(rename = "canMute")]
    pub can_mute: bool,
    #[serde(rename = "liveEdge")]
    pub live_edge: Option<f64>,
    #[serde(skip)]
    pub timeline_start_ticks: i64,
    #[serde(rename = "lastUpdated")]
    pub last_updated: u64,
}

#[derive(Clone, Serialize, Debug)]
pub struct MultiSessionState {
    pub sessions: Vec<MediaSession>,
    #[serde(rename = "activeSessionId")]
    pub active_session_id: Option<String>,
    #[serde(rename = "selectedSessionId")]
    pub selected_session_id: Option<String>,
}

#[derive(Clone, Serialize, Debug)]
pub struct SessionPositionPayload {
    pub id: String,
    pub position: Option<f64>,
    pub duration: Option<f64>,
    #[serde(rename = "isLive")]
    pub is_live: bool,
    #[serde(rename = "liveEdge", skip_serializing_if = "Option::is_none")]
    pub live_edge: Option<f64>,
}

pub struct MediaStateManager {
    pub active_id: Arc<Mutex<Option<String>>>,
    pub selected_id: Arc<Mutex<Option<String>>>,
    pub sessions: Arc<Mutex<HashMap<String, MediaSession>>>,
    pub ext_sessions: Arc<Mutex<HashMap<String, MediaSession>>>,
}

fn norm_title(s: &Option<String>) -> String {
    s.as_deref().unwrap_or("").trim().to_lowercase()
}

/// A web browser, by its AppUserModelId (Firefox's is that number).
fn is_browser_source(source: &Option<String>) -> bool {
    let source = source.as_deref().unwrap_or("").to_lowercase();
    ["chrome", "msedge", "brave", "vivaldi", "opera", "firefox", "308046b0af4a39cb"].iter().any(|b| source.contains(b))
}

/// Web artwork by URL. FLOAT downloads it instead of the island linking to
/// it: Instagram refuses to be embedded, and the accent colour can only be
/// read from an image the island owns.
static WEB_ART: std::sync::Mutex<Vec<(String, Option<Arc<str>>)>> = std::sync::Mutex::new(Vec::new());
const WEB_ART_KEPT: usize = 12;
const WEB_ART_MAX_BYTES: u64 = 3 * 1024 * 1024;

fn web_art(url: &str) -> Option<Arc<str>> {
    let cache = WEB_ART.lock().ok()?;
    cache.iter().find(|(u, _)| u == url).and_then(|(_, art)| art.clone())
}

/// Download artwork not seen before; true when there is something new to show.
fn fetch_web_art(url: &str) -> bool {
    {
        let Ok(mut cache) = WEB_ART.lock() else { return false };
        if cache.iter().any(|(u, _)| u == url) {
            return false;
        }
        // Remembered before the download, so a bad URL is tried only once.
        if cache.len() >= WEB_ART_KEPT {
            cache.remove(0);
        }
        cache.push((url.to_string(), None));
    }
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(std::time::Duration::from_secs(8)))
        .build()
        .into();
    let Ok(mut response) = agent.get(url).call() else { return false };
    if response.body().mime_type().is_none_or(|m| !m.starts_with("image/")) {
        return false;
    }
    let Ok(bytes) = response.body_mut().with_config().limit(WEB_ART_MAX_BYTES).read_to_vec() else { return false };
    let art: Arc<str> = STANDARD.encode(&bytes).into();
    let Ok(mut cache) = WEB_ART.lock() else { return false };
    match cache.iter_mut().find(|(u, _)| u == url) {
        Some(entry) => entry.1 = Some(art),
        None => return false,
    }
    true
}

/// Merge GSMTC + extension sessions with smart Chrome deduplication and
/// deterministic ordering so the source switcher never flickers or jumps.
fn merge_sessions(
    gsmtc: &HashMap<String, MediaSession>,
    ext: &HashMap<String, MediaSession>,
    ext_active: bool,
) -> Vec<MediaSession> {
    let ext_list: Vec<MediaSession> = if ext_active {
        ext.values().cloned().collect()
    } else {
        Vec::new()
    };

    let ext_titles: Vec<String> = ext_list.iter().map(|s| norm_title(&s.title)).collect();
    let has_ext_media = ext_list.iter().any(|s| s.has_media);

    let mut merged: Vec<MediaSession> = Vec::with_capacity(gsmtc.len() + ext_list.len());
    merged.extend(ext_list);

    for sess in gsmtc.values() {
        if has_ext_media && is_browser_source(&sess.source) {
            let t = norm_title(&sess.title);
            // Suppress duplicate browser GSMTC entries when the extension already
            // reports that tab (or when GSMTC holds an empty placeholder).
            if t.is_empty() || ext_titles.iter().any(|et| !et.is_empty() && (et == &t || et.contains(&t) || t.contains(et))) {
                continue;
            }
        }
        if !sess.has_media && has_ext_media {
            continue;
        }
        merged.push(sess.clone());
    }

    merged.sort_by(|a, b| {
        b.has_media
            .cmp(&a.has_media)
            .then_with(|| b.is_playing.cmp(&a.is_playing))
            .then_with(|| (b.origin == "extension").cmp(&(a.origin == "extension")))
            .then_with(|| a.id.cmp(&b.id))
    });
    merged
}

async fn emit_merged_state(app: &AppHandle, state: &MediaStateManager) {
    let ext_active = crate::bridge::extension_recently_active(app);
    let gsmtc = state.sessions.lock().await;
    let ext = state.ext_sessions.lock().await;
    let sessions = merge_sessions(&gsmtc, &ext, ext_active);
    drop(gsmtc);
    drop(ext);

    let active_id = state.active_id.lock().await.clone();
    let selected_id = state.selected_id.lock().await.clone();
    let payload = MultiSessionState {
        sessions,
        active_session_id: active_id,
        selected_session_id: selected_id,
    };
    let _ = app.emit("multi-session-changed", payload);
}

/// Called by the loopback bridge when the Chrome companion extension posts tab snapshots.
pub fn ingest_extension_sessions(app: &AppHandle, incoming: Vec<crate::bridge::ExtMediaSession>) {
    let Some(state) = app.try_state::<MediaStateManager>() else {
        return;
    };
    let state_sessions = state.ext_sessions.clone();
    let active_id = state.active_id.clone();
    let selected_id = state.selected_id.clone();
    let gsmtc_sessions = state.sessions.clone();
    let app_c = app.clone();

    tauri::async_runtime::spawn(async move {
        let now_secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();

        let mut next_map = HashMap::new();
        let mut pos_updates = Vec::new();
        for item in incoming {
            if !item.has_media {
                continue;
            }
            let id = format!("ext:tab_{}", item.tab_id);
            let title = if item.title.trim().is_empty() { None } else { Some(item.title.clone()) };
            let artist = if item.artist.trim().is_empty() { None } else { Some(item.artist.clone()) };
            let dur = if item.is_live { Some(0.0) } else { item.duration };
            // https only: the page chose this address.
            let thumbnail_url = item.thumbnail_url.filter(|u| u.starts_with("https://"));
            let art_key = thumbnail_url
                .as_deref()
                .filter(|u| web_art(u).is_some())
                .map(|u| art_hash(u.as_bytes()));
            let sess = MediaSession {
                id: id.clone(),
                has_media: true,
                is_playing: item.is_playing,
                title,
                artist,
                album: None,
                source: item.source.clone().or_else(|| Some("Chrome".to_string())),
                album_art_base64: None,
                art_key,
                position: item.position,
                duration: dur,
                can_play_pause: item.can_play_pause,
                can_go_next: item.can_go_next,
                can_go_prev: item.can_go_prev,
                can_seek: item.can_seek,
                is_live: item.is_live,
                is_muted: Some(item.is_muted),
                thumbnail_url,
                page_url: item.page_url.filter(|u| u.starts_with("https://") || u.starts_with("http://")),
                platform: item.platform.or_else(|| Some("web".to_string())),
                origin: "extension".to_string(),
                tab_id: Some(item.tab_id),
                can_mute: item.can_mute,
                live_edge: item.live_edge,
                timeline_start_ticks: 0,
                last_updated: now_secs,
            };
            pos_updates.push(SessionPositionPayload {
                id: id.clone(),
                position: sess.position,
                duration: sess.duration,
                is_live: sess.is_live,
                live_edge: sess.live_edge,
            });
            next_map.insert(id, sess);
        }

        let mut meta_changed = false;
        {
            let mut ext = state_sessions.lock().await;
            if ext.len() != next_map.len() {
                meta_changed = true;
            } else {
                for (k, next_s) in &next_map {
                    match ext.get(k) {
                        None => {
                            meta_changed = true;
                            break;
                        }
                        Some(old_s) => {
                            if old_s.is_playing != next_s.is_playing
                                || old_s.is_muted != next_s.is_muted
                                || old_s.is_live != next_s.is_live
                                || old_s.title != next_s.title
                                || old_s.artist != next_s.artist
                                || old_s.thumbnail_url != next_s.thumbnail_url
                                || old_s.art_key != next_s.art_key
                                || old_s.can_seek != next_s.can_seek
                                || old_s.duration != next_s.duration
                            {
                                meta_changed = true;
                                break;
                            }
                        }
                    }
                }
            }
            *ext = next_map.clone();
        }

        for (id, url) in next_map.iter().filter(|(_, s)| s.art_key.is_none()).filter_map(|(id, s)| Some((id.clone(), s.thumbnail_url.clone()?))) {
            let app = app_c.clone();
            tauri::async_runtime::spawn(async move {
                let key = art_hash(url.as_bytes());
                let wanted = url.clone();
                if !tauri::async_runtime::spawn_blocking(move || fetch_web_art(&url)).await.unwrap_or(false) {
                    return;
                }
                let Some(state) = app.try_state::<MediaStateManager>() else { return };
                {
                    let mut ext = state.ext_sessions.lock().await;
                    match ext.get_mut(&id) {
                        // The tab may have moved on to another video meanwhile.
                        Some(s) if s.thumbnail_url.as_ref() == Some(&wanted) => s.art_key = Some(key),
                        _ => return,
                    }
                }
                emit_merged_state(&app, &state).await;
            });
        }

        if meta_changed {
            // Ensure selected_id points at a living session.
            let gsmtc = gsmtc_sessions.lock().await;
            let merged = merge_sessions(&gsmtc, &next_map, true);
            drop(gsmtc);

            let mut sel = selected_id.lock().await;
            if sel.as_ref().is_none_or(|id| !merged.iter().any(|s| &s.id == id)) {
                *sel = merged.first().map(|s| s.id.clone());
            }
            let act = active_id.lock().await.clone();
            let payload = MultiSessionState {
                sessions: merged,
                active_session_id: act,
                selected_session_id: sel.clone(),
            };
            let _ = app_c.emit("multi-session-changed", payload);
        } else {
            for upd in pos_updates {
                let _ = app_c.emit("session-position-changed", upd);
            }
        }
    });
}

#[cfg(target_os = "windows")]
pub fn init(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let app_handle = app.handle().clone();
    
    let active_id = Arc::new(Mutex::new(None::<String>));
    let selected_id = Arc::new(Mutex::new(None::<String>));
    let sessions = Arc::new(Mutex::new(HashMap::<String, MediaSession>::new()));
    let ext_sessions = Arc::new(Mutex::new(HashMap::<String, MediaSession>::new()));
    let gsmtc_map = Arc::new(Mutex::new(HashMap::<String, usize>::new()));
    
    app.manage(MediaStateManager {
        active_id: active_id.clone(),
        selected_id: selected_id.clone(),
        sessions: sessions.clone(),
        ext_sessions: ext_sessions.clone(),
    });
    
    tauri::async_runtime::spawn(async move {
        if let Err(e) = run_media_listener(app_handle, active_id, selected_id, sessions, ext_sessions, gsmtc_map).await {
            crate::elog!("[MEDIA ERROR] Listener crashed: {}", e);
        }
    });

    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn init(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    app.manage(MediaStateManager {
        active_id: Arc::new(Mutex::new(None::<String>)),
        selected_id: Arc::new(Mutex::new(None::<String>)),
        sessions: Arc::new(Mutex::new(HashMap::<String, MediaSession>::new())),
        ext_sessions: Arc::new(Mutex::new(HashMap::<String, MediaSession>::new())),
    });
    Ok(())
}

fn art_hash(data: &[u8]) -> String {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    data.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

/// Return the album art for a session as base64, if it has any.
#[tauri::command]
pub async fn get_album_art(
    session_id: String,
    state: tauri::State<'_, MediaStateManager>,
) -> Result<Option<String>, String> {
    if let Some(s) = state.ext_sessions.lock().await.get(&session_id) {
        return Ok(s.thumbnail_url.as_deref().and_then(web_art).map(|art| art.to_string()));
    }
    let sessions = state.sessions.lock().await;
    Ok(sessions.get(&session_id).and_then(|s| s.album_art_base64.clone()))
}

#[tauri::command]
pub async fn get_multi_session_state(
    app: AppHandle,
    state: tauri::State<'_, MediaStateManager>,
) -> Result<MultiSessionState, String> {
    let ext_active = crate::bridge::extension_recently_active(&app);
    let sessions_map = state.sessions.lock().await;
    let ext_map = state.ext_sessions.lock().await;
    let active_id = state.active_id.lock().await.clone();
    let selected_id = state.selected_id.lock().await.clone();

    let sessions_vec = merge_sessions(&sessions_map, &ext_map, ext_active);

    Ok(MultiSessionState {
        sessions: sessions_vec,
        active_session_id: active_id,
        selected_session_id: selected_id,
    })
}

#[tauri::command]
pub async fn select_media_session(
    session_id: String,
    state: tauri::State<'_, MediaStateManager>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    {
        let mut selected = state.selected_id.lock().await;
        *selected = Some(session_id.clone());
    }
    emit_merged_state(&app, &state).await;
    Ok(())
}

const LIVE_DURATION_THRESHOLD_SECS: f64 = 86_400.0 * 7.0;

/// Browsers report a stream without an end. Desktop players that leave the
/// length out just don't say, so for them it means nothing.
fn looks_live(session: &MediaSession) -> bool {
    let endless = session.duration.is_none_or(|d| d <= 0.0 || d > LIVE_DURATION_THRESHOLD_SECS);
    session.has_media && endless && is_browser_source(&session.source)
}

#[cfg(target_os = "windows")]
fn apply_model(session: &mut MediaSession, model: &gsmtc::SessionModel) -> (bool, bool) {
    let mut state_changed = false;
    let mut position_changed = false;

    session.can_play_pause = true;
    session.can_go_next = true;
    session.can_go_prev = true;

    if let Some(playback) = &model.playback {
        let new_playing = playback.status == gsmtc::PlaybackStatus::Playing;
        if session.is_playing != new_playing {
            session.is_playing = new_playing;
            state_changed = true;
        }
    }

    if let Some(timeline) = &model.timeline {
        let start_ticks = timeline.start;
        let dur_ticks = (timeline.end - start_ticks).max(0);
        let pos_ticks = (timeline.position - start_ticks).max(0);
        let dur_secs = dur_ticks as f64 / 10_000_000.0;
        let mut pos_secs = pos_ticks as f64 / 10_000_000.0;
        let is_live_tl = dur_secs <= 0.0 || dur_secs > LIVE_DURATION_THRESHOLD_SECS;

        if session.is_playing && timeline.last_updated_at_ms > 0 {
            let now_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            let elapsed_ms = (now_ms - timeline.last_updated_at_ms).max(0);
            let rate = model.playback.as_ref().map(|p| p.rate).unwrap_or(1.0).max(0.0);
            if is_live_tl {
                if pos_secs > 0.0 {
                    pos_secs += (elapsed_ms as f64 / 1000.0) * rate;
                }
            } else {
                pos_secs = (pos_secs + (elapsed_ms as f64 / 1000.0) * rate).clamp(0.0, dur_secs);
            }
        }

        let new_pos = Some(pos_secs);
        let new_dur = if is_live_tl { Some(0.0) } else { Some(dur_secs) };
        let new_can_seek = (!is_live_tl && dur_secs > 0.0) || (is_live_tl && pos_secs > 0.0);
        session.timeline_start_ticks = start_ticks;

        if session.position != new_pos || session.duration != new_dur || session.can_seek != new_can_seek {
            session.position = new_pos;
            session.duration = new_dur;
            session.can_seek = new_can_seek;
            position_changed = true;
        }
    } else if session.duration.is_some() || session.can_seek {
        session.position = None;
        session.duration = None;
        session.can_seek = false;
        session.timeline_start_ticks = 0;
        position_changed = true;
    }

    if let Some(media) = &model.media {
        let new_title = if media.title.trim().is_empty() { None } else { Some(media.title.clone()) };
        let new_artist = if media.artist.trim().is_empty() { None } else { Some(media.artist.clone()) };
        let new_album = media.album.as_ref().and_then(|a| if a.title.trim().is_empty() { None } else { Some(a.title.clone()) });
        // Players often leave their last track behind after stopping.
        let ended = model.playback.as_ref().is_some_and(|p| matches!(p.status, gsmtc::PlaybackStatus::Stopped | gsmtc::PlaybackStatus::Closed));
        let has_media = !ended && (new_title.is_some() || new_artist.is_some() || new_album.is_some() || session.album_art_base64.is_some());

        if session.title != new_title || session.artist != new_artist || session.album != new_album || session.has_media != has_media {
            session.title = new_title;
            session.artist = new_artist;
            session.album = new_album;
            session.has_media = has_media;
            state_changed = true;
        }
    }

    let next_is_live = looks_live(session);
    if session.is_live != next_is_live {
        session.is_live = next_is_live;
        state_changed = true;
    }

    (state_changed, position_changed)
}

#[cfg(target_os = "windows")]
async fn run_media_listener(
    app_handle: AppHandle,
    active_session_id: Arc<Mutex<Option<String>>>,
    selected_session_id: Arc<Mutex<Option<String>>>,
    session_states: Arc<Mutex<HashMap<String, MediaSession>>>,
    ext_session_states: Arc<Mutex<HashMap<String, MediaSession>>>,
    gsmtc_id_map: Arc<Mutex<HashMap<String, usize>>>,
) -> Result<(), Box<dyn std::error::Error>> {
    use gsmtc::{ManagerEvent, SessionManager, SessionUpdateEvent};

    let mut rx = SessionManager::create().await?;

    let emit_multi_state = {
        let app = app_handle.clone();
        let states_ref = session_states.clone();
        let ext_ref = ext_session_states.clone();
        let active_ref = active_session_id.clone();
        let selected_ref = selected_session_id.clone();
        move || {
            let app_c = app.clone();
            let states_c = states_ref.clone();
            let ext_c = ext_ref.clone();
            let active_c = active_ref.clone();
            let selected_c = selected_ref.clone();
            tokio::spawn(async move {
                let ext_active = crate::bridge::extension_recently_active(&app_c);
                let map = states_c.lock().await;
                let ext = ext_c.lock().await;
                let sessions = merge_sessions(&map, &ext, ext_active);
                drop(map);
                drop(ext);
                let active = active_c.lock().await.clone();
                let selected = selected_c.lock().await.clone();

                let payload = MultiSessionState {
                    sessions,
                    active_session_id: active,
                    selected_session_id: selected,
                };
                let _ = app_c.emit("multi-session-changed", payload);
            });
        }
    };

    while let Some(event) = rx.recv().await {
        match event {
            ManagerEvent::CurrentSessionChanged { session_id } => {
                let gsmtc_map = gsmtc_id_map.lock().await;
                let mut found_str_id = None;
                if let Some(num_id) = session_id {
                    for (str_id, &n_id) in gsmtc_map.iter() {
                        if n_id == num_id {
                            found_str_id = Some(str_id.clone());
                            break;
                        }
                    }
                }
                
                {
                    let mut active_lock = active_session_id.lock().await;
                    *active_lock = found_str_id.clone();
                }

                {
                    let mut selected_lock = selected_session_id.lock().await;
                    if selected_lock.is_none() || (found_str_id.is_some() && selected_lock.is_none()) {
                        *selected_lock = found_str_id.clone();
                    }
                }

                emit_multi_state();
            }
            ManagerEvent::SessionCreated { mut rx, session_id, source } => {
                let str_id = format!("{}_{}", source, session_id);
                {
                    let mut g_map = gsmtc_id_map.lock().await;
                    g_map.insert(str_id.clone(), session_id);
                }

                let source_name = source.clone();
                let states_ref = session_states.clone();
                let str_id_clone = str_id.clone();
                let app = app_handle.clone();
                let emit_fn = emit_multi_state.clone();

                tauri::async_runtime::spawn(async move {
                    let mut local_session = MediaSession::default();
                    local_session.id = str_id_clone.clone();
                    local_session.source = Some(source_name.clone());
                    local_session.origin = "gsmtc".to_string();
                    local_session.platform = Some(
                        if source_name.to_lowercase().contains("spotify") {
                            "spotify"
                        } else if source_name.to_lowercase().contains("chrome") || source_name.to_lowercase().contains("edge") {
                            "web"
                        } else {
                            "native"
                        }
                        .to_string(),
                    );
                    local_session.can_play_pause = true;
                    local_session.can_go_next = true;
                    local_session.can_go_prev = true;
                    local_session.can_mute = true;

                    // Immediately register initial session placeholder so it exists in multi-session state
                    {
                        let mut states = states_ref.lock().await;
                        states.insert(str_id_clone.clone(), local_session.clone());
                    }
                    emit_fn();

                    while let Some(update) = rx.recv().await {
                        let (state_changed, position_changed) = match update {
                            SessionUpdateEvent::Model(model) => {
                                apply_model(&mut local_session, &model)
                            }
                            SessionUpdateEvent::Media(model, image_opt) => {
                                let (sc, pc) = apply_model(&mut local_session, &model);
                                let mut art_changed = false;
                                if let Some(image) = image_opt {
                                    let new_key = Some(art_hash(&image.data));
                                    if local_session.art_key != new_key {
                                        local_session.album_art_base64 = Some(STANDARD.encode(&image.data));
                                        local_session.art_key = new_key;
                                        local_session.has_media = true;
                                        art_changed = true;
                                    }
                                } else if local_session.art_key.is_some() {
                                    local_session.album_art_base64 = None;
                                    local_session.art_key = None;
                                    art_changed = true;
                                }
                                let next_is_live = looks_live(&local_session);
                                let live_changed = local_session.is_live != next_is_live;
                                local_session.is_live = next_is_live;
                                (sc || art_changed || live_changed, pc)
                            }
                        };

                        if state_changed || position_changed {
                            local_session.last_updated = std::time::SystemTime::now()
                                .duration_since(std::time::UNIX_EPOCH)
                                .unwrap_or_default()
                                .as_secs();

                            {
                                let mut states = states_ref.lock().await;
                                states.insert(str_id_clone.clone(), local_session.clone());
                            }

                            if state_changed {
                                emit_fn();
                            }

                            if position_changed {
                                let _ = app.emit(
                                    "session-position-changed",
                                    SessionPositionPayload {
                                        id: str_id_clone.clone(),
                                        position: local_session.position,
                                        duration: local_session.duration,
                                        is_live: local_session.is_live,
                                        live_edge: None,
                                    },
                                );
                            }
                        }
                    }
                });
            }
            ManagerEvent::SessionRemoved { session_id } => {
                let mut target_str_id = None;
                {
                    let mut g_map = gsmtc_id_map.lock().await;
                    g_map.retain(|k, v| {
                        if *v == session_id {
                            target_str_id = Some(k.clone());
                            false
                        } else {
                            true
                        }
                    });
                }

                if let Some(s_id) = target_str_id {
                    let mut states = session_states.lock().await;
                    states.remove(&s_id);

                    let mut active_lock = active_session_id.lock().await;
                    if *active_lock == Some(s_id.clone()) {
                        *active_lock = states.keys().next().cloned();
                    }

                    let mut selected_lock = selected_session_id.lock().await;
                    if *selected_lock == Some(s_id.clone()) {
                        *selected_lock = active_lock.clone();
                    }

                    emit_multi_state();
                }
            }
        }
    }
    Ok(())
}

/// Find the live GSMTC session that corresponds to one of our session ids.
///
/// win-gsmtc ids are a monotonically increasing counter, not indices into
/// `GetSessions()`, so we match on the source AppUserModelId instead. When an
/// app exposes several sessions under the same AUMID (e.g. browser tabs), the
/// track title breaks the tie.
#[cfg(target_os = "windows")]
async fn resolve_target_session(
    target_id: Option<&str>,
    state: &MediaStateManager,
) -> Option<windows::Media::Control::GlobalSystemMediaTransportControlsSession> {
    use windows::Media::Control::GlobalSystemMediaTransportControlsSessionManager;

    let selected_id = state.selected_id.lock().await.clone();
    let tid = target_id.map(|s| s.to_string()).or(selected_id);
    let (source, title) = match &tid {
        Some(id) => {
            let sessions = state.sessions.lock().await;
            match sessions.get(id) {
                Some(s) => (s.source.clone(), s.title.clone()),
                None => (None, None),
            }
        }
        None => (None, None),
    };

    let manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync().ok()?.await.ok()?;

    if let Some(source) = source {
        // Collect in a block so the (non-Send) session view is dropped
        // before we await below.
        let candidates: Vec<_> = {
            let sessions = manager.GetSessions().ok()?;
            (0..sessions.Size().unwrap_or(0))
                .filter_map(|i| sessions.GetAt(i).ok())
                .filter(|sess| {
                    sess.SourceAppUserModelId()
                        .map(|aumid| aumid.to_string() == source)
                        .unwrap_or(false)
                })
                .collect()
        };

        if candidates.len() > 1 {
            if let Some(title) = &title {
                for sess in &candidates {
                    let props = match sess.TryGetMediaPropertiesAsync() {
                        Ok(op) => op.await.ok(),
                        Err(_) => None,
                    };
                    let matches = props
                        .and_then(|p| p.Title().ok())
                        .map(|t| t.to_string() == *title)
                        .unwrap_or(false);
                    if matches {
                        return Some(sess.clone());
                    }
                }
            }
        }
        if let Some(first) = candidates.into_iter().next() {
            return Some(first);
        }
    }

    // Fall back to whatever Windows considers the current session.
    if let Ok(current) = manager.GetCurrentSession() {
        return Some(current);
    }
    manager.GetSessions().ok()?.GetAt(0).ok()
}

#[cfg(target_os = "windows")]
async fn resolve_ext_tab_id(target_id: Option<&str>, state: &MediaStateManager) -> Option<i64> {
    let tid = match target_id {
        Some(id) => id.to_string(),
        None => state.selected_id.lock().await.clone()?,
    };
    let ext = state.ext_sessions.lock().await;
    ext.get(&tid).and_then(|s| s.tab_id)
}

/// Whether the program at `exe` belongs to the app that owns a media session.
/// `source` is its AppUserModelId: "Spotify.exe", "Chrome", "MSEdge",
/// "com.squirrel.Discord.Discord", or for Store apps "Package_hash!App".
fn owns_source(source: &str, exe: &str) -> bool {
    let (source, exe) = (source.to_lowercase(), exe.to_lowercase());
    if let Some((family, _)) = source.split_once('!') {
        let package = family.split('_').next().unwrap_or(family);
        return exe.contains(&format!("\\{package}_"));
    }
    let file = exe.rsplit('\\').next().unwrap_or(&exe);
    let stem = file.strip_suffix(".exe").unwrap_or(file);
    // Firefox registers itself with a hash instead of a name.
    source.split(['.', '\\', '/']).any(|part| part == stem) || (stem == "firefox" && source == "308046b0af4a39cb")
}

#[cfg(target_os = "windows")]
fn toggle_native_app_mute(source: Option<&str>) -> Option<bool> {
    use windows::Win32::Media::Audio::{
        eMultimedia, eRender, IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator,
        ISimpleAudioVolume, MMDeviceEnumerator,
    };
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED};
    use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows::Win32::Foundation::CloseHandle;
    use windows::core::ComInterface;

    let source = source.filter(|s| !s.is_empty())?;
    let mut result = None;
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
        let device = enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia).ok()?;
        let mgr: IAudioSessionManager2 = device.Activate(CLSCTX_ALL, None).ok()?;
        let sessions = mgr.GetSessionEnumerator().ok()?;
        let count = sessions.GetCount().ok()?;
        for i in 0..count {
            let Ok(ctrl) = sessions.GetSession(i) else { continue };
            let Ok(ctrl2) = ctrl.cast::<IAudioSessionControl2>() else { continue };
            let Ok(pid) = ctrl2.GetProcessId() else { continue };
            if pid == 0 {
                continue;
            }
            let Ok(proc_h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { continue };
            let mut buf = [0u16; 512];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(proc_h, PROCESS_NAME_WIN32, windows::core::PWSTR(buf.as_mut_ptr()), &mut len).as_bool();
            let _ = CloseHandle(proc_h);
            if !ok {
                continue;
            }
            if owns_source(source, &String::from_utf16_lossy(&buf[..len as usize])) {
                let Ok(vol) = ctrl.cast::<ISimpleAudioVolume>() else { continue };
                // An app can have several streams: they all follow the first.
                let next = match result {
                    Some(next) => next,
                    None => !vol.GetMute().ok()?.as_bool(),
                };
                if vol.SetMute(next, std::ptr::null()).is_ok() {
                    result = Some(next);
                }
            }
        }
    }
    result
}

#[tauri::command]
#[cfg(target_os = "windows")]
pub async fn media_play_pause(
    session_id: Option<String>,
    state: tauri::State<'_, MediaStateManager>,
    app: AppHandle,
) -> Result<(), String> {
    dlog!("[MEDIA CONTROL] play_pause requested for session {:?}", session_id);
    if let Some(tab_id) = resolve_ext_tab_id(session_id.as_deref(), &state).await {
        crate::bridge::enqueue_command(&app, crate::bridge::BridgeCommand { target: tab_id, action: "playPause".into(), position: None });
        return Ok(());
    }
    if let Some(sess) = resolve_target_session(session_id.as_deref(), &state).await {
        let _ = sess.TryTogglePlayPauseAsync().map_err(|e| e.to_string())?.await;
    }
    Ok(())
}

#[tauri::command]
#[cfg(target_os = "windows")]
pub async fn media_next(
    session_id: Option<String>,
    state: tauri::State<'_, MediaStateManager>,
    app: AppHandle,
) -> Result<(), String> {
    dlog!("[MEDIA CONTROL] next requested for session {:?}", session_id);
    if let Some(tab_id) = resolve_ext_tab_id(session_id.as_deref(), &state).await {
        crate::bridge::enqueue_command(&app, crate::bridge::BridgeCommand { target: tab_id, action: "next".into(), position: None });
        return Ok(());
    }
    if let Some(sess) = resolve_target_session(session_id.as_deref(), &state).await {
        let _ = sess.TrySkipNextAsync().map_err(|e| e.to_string())?.await;
    }
    Ok(())
}

#[tauri::command]
#[cfg(target_os = "windows")]
pub async fn media_prev(
    session_id: Option<String>,
    state: tauri::State<'_, MediaStateManager>,
    app: AppHandle,
) -> Result<(), String> {
    dlog!("[MEDIA CONTROL] prev requested for session {:?}", session_id);
    if let Some(tab_id) = resolve_ext_tab_id(session_id.as_deref(), &state).await {
        crate::bridge::enqueue_command(&app, crate::bridge::BridgeCommand { target: tab_id, action: "prev".into(), position: None });
        return Ok(());
    }
    if let Some(sess) = resolve_target_session(session_id.as_deref(), &state).await {
        let _ = sess.TrySkipPreviousAsync().map_err(|e| e.to_string())?.await;
    }
    Ok(())
}

#[tauri::command]
#[cfg(target_os = "windows")]
pub async fn media_toggle_mute(
    session_id: Option<String>,
    state: tauri::State<'_, MediaStateManager>,
    app: AppHandle,
) -> Result<Option<bool>, String> {
    if let Some(tab_id) = resolve_ext_tab_id(session_id.as_deref(), &state).await {
        crate::bridge::enqueue_command(&app, crate::bridge::BridgeCommand { target: tab_id, action: "toggleMute".into(), position: None });
        let tid = match session_id {
            Some(id) => Some(id),
            None => state.selected_id.lock().await.clone(),
        };
        if let Some(id) = tid {
            let mut ext = state.ext_sessions.lock().await;
            if let Some(s) = ext.get_mut(&id) {
                let next = !s.is_muted.unwrap_or(false);
                s.is_muted = Some(next);
                drop(ext);
                emit_merged_state(&app, &state).await;
                return Ok(Some(next));
            }
        }
        return Ok(None);
    }

    let tid = match session_id {
        Some(id) => Some(id),
        None => state.selected_id.lock().await.clone(),
    };
    let source = match &tid {
        Some(id) => state.sessions.lock().await.get(id).and_then(|s| s.source.clone()),
        None => None,
    };
    let muted = tauri::async_runtime::spawn_blocking(move || toggle_native_app_mute(source.as_deref()))
        .await
        .ok()
        .flatten();
    if let (Some(id), Some(m)) = (tid, muted) {
        let mut sessions = state.sessions.lock().await;
        if let Some(s) = sessions.get_mut(&id) {
            s.is_muted = Some(m);
        }
        drop(sessions);
        emit_merged_state(&app, &state).await;
    }
    Ok(muted)
}

#[tauri::command]
#[cfg(target_os = "windows")]
pub async fn media_focus_source(
    session_id: Option<String>,
    state: tauri::State<'_, MediaStateManager>,
    app: AppHandle,
) -> Result<(), String> {
    if let Some(tab_id) = resolve_ext_tab_id(session_id.as_deref(), &state).await {
        crate::bridge::enqueue_command(&app, crate::bridge::BridgeCommand { target: tab_id, action: "focusTab".into(), position: None });
    }
    Ok(())
}

#[tauri::command]
#[cfg(target_os = "windows")]
pub async fn media_seek(
    session_id: Option<String>,
    position: f64,
    state: tauri::State<'_, MediaStateManager>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    let clamped_pos = position.max(0.0);
    dlog!("[MEDIA SEEK] seek requested to {:.2}s for session {:?}", clamped_pos, session_id);
    if let Some(tab_id) = resolve_ext_tab_id(session_id.as_deref(), &state).await {
        crate::bridge::enqueue_command(
            &app,
            crate::bridge::BridgeCommand {
                target: tab_id,
                action: "seek".into(),
                position: Some(clamped_pos),
            },
        );
        return Ok(());
    }
    if let Some(sess) = resolve_target_session(session_id.as_deref(), &state).await {
        let start_ticks = sess
            .GetTimelineProperties()
            .ok()
            .and_then(|t| t.StartTime().ok())
            .map(|s| s.Duration)
            .unwrap_or(0);
        let target_ticks = start_ticks + (clamped_pos * 10_000_000.0) as i64;
        let res = sess.TryChangePlaybackPositionAsync(target_ticks);
        match res {
            Ok(op) => match op.await {
                Ok(success) => {
                    dlog!("[MEDIA SEEK] TryChangePlaybackPositionAsync result = Ok({})", success);
                    if success {
                        let resolved_id = match session_id {
                            Some(id) => Some(id),
                            None => state.selected_id.lock().await.clone(),
                        };
                        if let Some(id) = resolved_id {
                            let mut sessions = state.sessions.lock().await;
                            if let Some(s) = sessions.get_mut(&id) {
                                s.position = Some(clamped_pos);
                                let _ = app.emit(
                                    "session-position-changed",
                                    SessionPositionPayload {
                                        id,
                                        position: s.position,
                                        duration: s.duration,
                                        is_live: s.is_live,
                                        live_edge: None,
                                    },
                                );
                            }
                        }
                    }
                }
                Err(e) => dlog!("[MEDIA SEEK ERROR] TryChangePlaybackPositionAsync await error = {}", e),
            },
            Err(e) => dlog!("[MEDIA SEEK ERROR] TryChangePlaybackPositionAsync call error = {}", e),
        }
    }
    Ok(())
}

#[tauri::command]
#[cfg(not(target_os = "windows"))]
pub async fn media_play_pause(_session_id: Option<String>) -> Result<(), String> { Ok(()) }

#[tauri::command]
#[cfg(not(target_os = "windows"))]
pub async fn media_next(_session_id: Option<String>) -> Result<(), String> { Ok(()) }

#[tauri::command]
#[cfg(not(target_os = "windows"))]
pub async fn media_prev(_session_id: Option<String>) -> Result<(), String> { Ok(()) }

#[tauri::command]
#[cfg(not(target_os = "windows"))]
pub async fn media_seek(_session_id: Option<String>, _position: f64) -> Result<(), String> { Ok(()) }

#[tauri::command]
#[cfg(not(target_os = "windows"))]
pub async fn media_toggle_mute(_session_id: Option<String>) -> Result<Option<bool>, String> { Ok(None) }

#[tauri::command]
#[cfg(not(target_os = "windows"))]
pub async fn media_focus_source(_session_id: Option<String>) -> Result<(), String> { Ok(()) }

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;
    use gsmtc::{AutoRepeatMode, MediaModel, PlaybackModel, PlaybackStatus, PlaybackType, SessionModel, TimelineModel};

    fn sample_model(timeline: Option<TimelineModel>) -> SessionModel {
        SessionModel {
            playback: Some(PlaybackModel {
                status: PlaybackStatus::Paused,
                r#type: PlaybackType::Video,
                rate: 1.0,
                shuffle: false,
                auto_repeat: AutoRepeatMode::None,
            }),
            timeline,
            media: Some(MediaModel {
                title: "Stream".into(),
                subtitle: String::new(),
                artist: "Channel".into(),
                album: None,
                track_number: None,
                genres: vec![],
                playback_type: PlaybackType::Video,
            }),
            source: "chrome.exe".into(),
        }
    }

    #[test]
    fn detects_live_streams_and_normalizes_seekable_timelines() {
        let browser = || MediaSession { source: Some("Chrome".into()), ..Default::default() };

        // A desktop player that doesn't report a length isn't live
        let mut s = MediaSession { source: Some("vlc.exe".into()), ..Default::default() };
        apply_model(&mut s, &sample_model(None));
        assert!(s.has_media && !s.is_live);

        // Stopped: only its name is left.
        let mut stopped = sample_model(None);
        stopped.playback.as_mut().unwrap().status = PlaybackStatus::Stopped;
        apply_model(&mut s, &stopped);
        assert!(!s.has_media);

        // Missing timeline -> live
        let mut s = browser();
        apply_model(&mut s, &sample_model(None));
        assert!(s.has_media);
        assert!(s.is_live);
        assert!(!s.can_seek);

        // Zero duration timeline -> live
        let mut s = browser();
        apply_model(
            &mut s,
            &sample_model(Some(TimelineModel {
                start: 0,
                end: 0,
                position: 0,
                last_updated_at_ms: 0,
            })),
        );
        assert!(s.is_live);
        assert!(!s.can_seek);
        assert_eq!(s.duration, Some(0.0));

        // Finite timeline with non-zero start -> seekable, normalized
        let mut s = MediaSession::default();
        apply_model(
            &mut s,
            &sample_model(Some(TimelineModel {
                start: 100 * 10_000_000,
                end: 280 * 10_000_000,
                position: 145 * 10_000_000,
                last_updated_at_ms: 0,
            })),
        );
        assert!(!s.is_live);
        assert!(s.can_seek);
        assert_eq!(s.timeline_start_ticks, 100 * 10_000_000);
        assert_eq!(s.duration, Some(180.0));
        assert_eq!(s.position, Some(45.0));
    }

    #[test]
    fn matches_a_media_source_to_its_program() {
        let edge = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe";
        let zune = r"C:\Program Files\WindowsApps\Microsoft.ZuneMusic_11.2_x64__8wekyb3d8bbwe\Microsoft.Media.Player.exe";
        assert!(owns_source("Spotify.exe", r"C:\Users\a\AppData\Roaming\Spotify\Spotify.exe"));
        assert!(owns_source("Chrome", r"C:\Program Files\Google\Chrome\Application\chrome.exe"));
        assert!(owns_source("MSEdge", edge));
        assert!(owns_source("com.squirrel.Discord.Discord", r"C:\x\app-1\Discord.exe"));
        assert!(owns_source("308046B0AF4A39CB", r"C:\Program Files\Mozilla Firefox\firefox.exe"));
        assert!(owns_source("Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic", zune));
        // Muting Media Player must not mute Edge, though both say "Microsoft".
        assert!(!owns_source("Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic", edge));
    }

    #[test]
    fn merges_and_deduplicates_extension_chrome_sessions() {
        let mut gsmtc = HashMap::new();
        let mut ext = HashMap::new();

        gsmtc.insert(
            "chrome_1".into(),
            MediaSession {
                id: "chrome_1".into(),
                has_media: true,
                is_playing: true,
                title: Some("Lo-Fi Stream".into()),
                source: Some("chrome.exe".into()),
                origin: "gsmtc".into(),
                ..Default::default()
            },
        );
        gsmtc.insert(
            "spotify_2".into(),
            MediaSession {
                id: "spotify_2".into(),
                has_media: true,
                is_playing: false,
                title: Some("Night Drive".into()),
                source: Some("Spotify.exe".into()),
                origin: "gsmtc".into(),
                ..Default::default()
            },
        );
        ext.insert(
            "ext:tab_7".into(),
            MediaSession {
                id: "ext:tab_7".into(),
                has_media: true,
                is_playing: true,
                title: Some("Lo-Fi Stream".into()),
                source: Some("YouTube".into()),
                platform: Some("youtube".into()),
                origin: "extension".into(),
                is_live: true,
                tab_id: Some(7),
                ..Default::default()
            },
        );

        let merged = merge_sessions(&gsmtc, &ext, true);
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].id, "ext:tab_7");
        assert!(merged[0].is_live);
        assert_eq!(merged[1].id, "spotify_2");

        // When extension is inactive, GSMTC Chrome session stays intact.
        let fallback = merge_sessions(&gsmtc, &ext, false);
        assert_eq!(fallback.len(), 2);
        assert!(fallback.iter().any(|s| s.id == "chrome_1"));
    }
}
