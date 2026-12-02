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
}

pub struct MediaStateManager {
    pub active_id: Arc<Mutex<Option<String>>>,
    pub selected_id: Arc<Mutex<Option<String>>>,
    pub sessions: Arc<Mutex<HashMap<String, MediaSession>>>,
}

#[cfg(target_os = "windows")]
pub fn init(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let app_handle = app.handle().clone();
    
    let active_id = Arc::new(Mutex::new(None::<String>));
    let selected_id = Arc::new(Mutex::new(None::<String>));
    let sessions = Arc::new(Mutex::new(HashMap::<String, MediaSession>::new()));
    let gsmtc_map = Arc::new(Mutex::new(HashMap::<String, usize>::new()));
    
    app.manage(MediaStateManager {
        active_id: active_id.clone(),
        selected_id: selected_id.clone(),
        sessions: sessions.clone(),
    });
    
    tauri::async_runtime::spawn(async move {
        if let Err(e) = run_media_listener(app_handle, active_id, selected_id, sessions, gsmtc_map).await {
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
    let sessions = state.sessions.lock().await;
    Ok(sessions.get(&session_id).and_then(|s| s.album_art_base64.clone()))
}

#[tauri::command]
pub async fn get_multi_session_state(state: tauri::State<'_, MediaStateManager>) -> Result<MultiSessionState, String> {
    let sessions_map = state.sessions.lock().await;
    let active_id = state.active_id.lock().await.clone();
    let selected_id = state.selected_id.lock().await.clone();

    let sessions_vec: Vec<MediaSession> = sessions_map.values().cloned().collect();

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

    let sessions_map = state.sessions.lock().await;
    let active_id = state.active_id.lock().await.clone();
    let sessions_vec: Vec<MediaSession> = sessions_map.values().cloned().collect();

    let payload = MultiSessionState {
        sessions: sessions_vec,
        active_session_id: active_id,
        selected_session_id: Some(session_id),
    };

    let _ = app.emit("multi-session-changed", payload);
    Ok(())
}

const LIVE_DURATION_THRESHOLD_SECS: f64 = 86_400.0 * 7.0;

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
        let has_media = new_title.is_some() || new_artist.is_some() || new_album.is_some() || session.album_art_base64.is_some();

        if session.title != new_title || session.artist != new_artist || session.album != new_album || session.has_media != has_media {
            session.title = new_title;
            session.artist = new_artist;
            session.album = new_album;
            session.has_media = has_media;
            state_changed = true;
        }
    }

    let next_is_live = session.has_media
        && session.duration.map_or(true, |d| d <= 0.0 || d > LIVE_DURATION_THRESHOLD_SECS);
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
    gsmtc_id_map: Arc<Mutex<HashMap<String, usize>>>,
) -> Result<(), Box<dyn std::error::Error>> {
    use gsmtc::{ManagerEvent, SessionManager, SessionUpdateEvent};

    let mut rx = SessionManager::create().await?;

    let emit_multi_state = {
        let app = app_handle.clone();
        let states_ref = session_states.clone();
        let active_ref = active_session_id.clone();
        let selected_ref = selected_session_id.clone();
        move || {
            let app_c = app.clone();
            let states_c = states_ref.clone();
            let active_c = active_ref.clone();
            let selected_c = selected_ref.clone();
            tokio::spawn(async move {
                let map = states_c.lock().await;
                let active = active_c.lock().await.clone();
                let selected = selected_c.lock().await.clone();
                let sessions: Vec<MediaSession> = map.values().cloned().collect();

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
                    local_session.can_play_pause = true;
                    local_session.can_go_next = true;
                    local_session.can_go_prev = true;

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
                                let next_is_live = local_session.has_media
                                    && local_session.duration.map_or(true, |d| d <= 0.0 || d > LIVE_DURATION_THRESHOLD_SECS);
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

#[tauri::command]
#[cfg(target_os = "windows")]
pub async fn media_play_pause(
    session_id: Option<String>,
    state: tauri::State<'_, MediaStateManager>,
) -> Result<(), String> {
    dlog!("[MEDIA CONTROL] play_pause requested for session {:?}", session_id);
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
) -> Result<(), String> {
    dlog!("[MEDIA CONTROL] next requested for session {:?}", session_id);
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
) -> Result<(), String> {
    dlog!("[MEDIA CONTROL] prev requested for session {:?}", session_id);
    if let Some(sess) = resolve_target_session(session_id.as_deref(), &state).await {
        let _ = sess.TrySkipPreviousAsync().map_err(|e| e.to_string())?.await;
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
        // Missing timeline -> live
        let mut s = MediaSession::default();
        apply_model(&mut s, &sample_model(None));
        assert!(s.has_media);
        assert!(s.is_live);
        assert!(!s.can_seek);

        // Zero duration timeline -> live
        let mut s = MediaSession::default();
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
}
