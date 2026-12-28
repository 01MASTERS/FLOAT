//! Screen recordings made with Snipping Tool (Print Screen, Win+Shift+R) or
//! OBS Studio: the island shows how long they run and a Stop button, and the
//! video once it is saved. FLOAT records nothing itself.
//!
//! Neither program tells others that it records. Snipping Tool is read from the
//! buttons of its recording bar, OBS from its log, which has a line for every
//! start and stop. Stop presses the program's own button, or the hotkey you gave
//! it in OBS: with its window in the tray, OBS's button can't be reached.
//!
//! shortcut: other recorders aren't followed; add a `find_*` per program if asked.

use serde::Serialize;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};
use tauri::{AppHandle, Emitter, Manager};
use windows::core::ComInterface;
use windows::Win32::Foundation::{BOOL, HWND, LPARAM};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationInvokePattern, TreeScope_Descendants, UIA_AutomationIdPropertyId, UIA_InvokePatternId,
    UIA_NamePropertyId,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{VIRTUAL_KEY, VK_CONTROL, VK_F1, VK_LWIN, VK_MENU, VK_NUMPAD0, VK_R, VK_SHIFT};
use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, GetClassNameW, GetWindowThreadProcessId, IsWindowVisible};

const LOOK_EVERY: Duration = Duration::from_secs(1);
const FOLLOW_EVERY: Duration = Duration::from_millis(500);
/// Snipping Tool sometimes never finishes a video: from here on, say so.
const SAVING_MAX: Duration = Duration::from_secs(20);
/// Less than this holds no picture.
const EMPTY_VIDEO: u64 = 1024;

#[derive(Clone, Copy, PartialEq, Serialize, Debug)]
#[serde(rename_all = "lowercase")]
pub enum By {
    Snip,
    Obs,
}

#[derive(Clone, PartialEq, Serialize, Debug)]
pub struct Recording {
    by: By,
    /// Unix ms. While paused it moves along, so that the time stands still.
    since: u64,
    paused: bool,
}

#[derive(Clone, Serialize, Debug)]
struct Finished {
    by: By,
    /// None when it is still open in the program, unsaved.
    path: Option<String>,
    ms: u64,
    failed: bool,
}

static NOW: Mutex<Option<Recording>> = Mutex::new(None);

// --- Windows and buttons of other programs ------------------------------------------

/// Top-level windows of a program: `exe` in lower case. OBS in the tray has only hidden ones.
fn windows_of(exe: &str, class: Option<&str>, hidden: bool) -> Vec<HWND> {
    struct Search<'a> {
        exe: &'a str,
        class: Option<&'a str>,
        hidden: bool,
        found: Vec<HWND>,
    }
    unsafe extern "system" fn each(hwnd: HWND, search: LPARAM) -> BOOL {
        let search = &mut *(search.0 as *mut Search);
        if !search.hidden && !IsWindowVisible(hwnd).as_bool() {
            return true.into();
        }
        let mut buf = [0u16; 64];
        let len = GetClassNameW(hwnd, &mut buf).max(0) as usize;
        // The class first: asking whose window it is costs more.
        if search.class.is_some_and(|c| !buf[..len].iter().copied().eq(c.encode_utf16())) {
            return true.into();
        }
        let mut pid = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        let path = crate::media::process_path(pid).unwrap_or_default().to_lowercase();
        if path.rsplit('\\').next() == Some(search.exe) {
            search.found.push(hwnd);
        }
        true.into()
    }
    let mut search = Search { exe, class, hidden, found: Vec::new() };
    unsafe {
        let _ = EnumWindows(Some(each), LPARAM(&mut search as *mut _ as isize));
    }
    search.found
}

fn automation() -> windows::core::Result<IUIAutomation> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        CoCreateInstance(&CUIAutomation, None, CLSCTX_ALL)
    }
}

/// Something in another program's window.
struct Part {
    element: IUIAutomationElement,
    /// The same in every language, unlike its name.
    id: String,
    name: String,
}

fn parts(automation: &IUIAutomation, window: HWND) -> Vec<Part> {
    let read = || unsafe {
        let cache = automation.CreateCacheRequest()?;
        cache.AddProperty(UIA_AutomationIdPropertyId)?;
        cache.AddProperty(UIA_NamePropertyId)?;
        let all = automation.ElementFromHandle(window)?.FindAllBuildCache(TreeScope_Descendants, &automation.CreateTrueCondition()?, &cache)?;
        (0..all.Length()?)
            .map(|i| {
                let element = all.GetElement(i)?;
                let (id, name) = (element.CachedAutomationId()?.to_string(), element.CachedName()?.to_string());
                Ok(Part { element, id, name })
            })
            .collect::<windows::core::Result<Vec<_>>>()
    };
    read().unwrap_or_default()
}

fn press(button: &IUIAutomationElement) -> Result<(), String> {
    let pattern = unsafe { button.GetCurrentPattern(UIA_InvokePatternId) }.and_then(|p| p.cast::<IUIAutomationInvokePattern>());
    pattern.and_then(|p| unsafe { p.Invoke() }).map_err(|e| e.message().to_string())
}

// --- Snipping Tool --------------------------------------------------------------------

const SNIP_EXE: &str = "snippingtool.exe";

#[derive(Debug, PartialEq)]
enum Snip {
    Idle,
    /// Seconds on its clock.
    Recording(u64),
    /// Counting down before it starts, or finishing the file.
    Busy,
}

/// "00", ":", "01", ":", "07" -> 67
fn clock_of<S: AsRef<str>>(texts: &[S]) -> Option<u64> {
    let parts: Vec<u64> = texts.iter().filter_map(|t| t.as_ref().trim().parse().ok()).collect();
    match parts[..] {
        [h, m, s] => Some(h * 3600 + m * 60 + s),
        _ => None,
    }
}

/// The bar it shows while it records; its main window has no Stop.
fn snip_bar(automation: &IUIAutomation) -> Option<Vec<Part>> {
    windows_of(SNIP_EXE, Some("XamlWindow"), false).into_iter().map(|w| parts(automation, w)).find(|bar| bar.iter().any(|p| p.id == "StopButton"))
}

fn find_snip(automation: &IUIAutomation) -> Snip {
    match snip_bar(automation) {
        None => Snip::Idle,
        Some(bar) if bar.iter().any(|p| p.id == "DiscardButton") => Snip::Recording(clock_of(&bar.iter().map(|p| &p.name).collect::<Vec<_>>()).unwrap_or(0)),
        Some(_) => Snip::Busy,
    }
}

fn newest(dir: &Path, since: SystemTime) -> Option<(PathBuf, u64)> {
    let files = std::fs::read_dir(dir).ok()?.flatten();
    let mut videos: Vec<_> = files
        .filter(|f| f.path().extension().is_some_and(|e| e.eq_ignore_ascii_case("mp4")))
        .filter_map(|f| f.metadata().ok().and_then(|m| Some((m.modified().ok()?, f.path(), m.len()))))
        .filter(|(at, _, _)| *at >= since)
        .collect();
    videos.sort();
    videos.pop().map(|(_, path, len)| (path, len))
}

// --- OBS ----------------------------------------------------------------------------------

const OBS_EXE: &str = "obs64.exe";

/// OBS's log, read on from where it was left.
#[derive(Default)]
struct ObsLog {
    file: PathBuf,
    read: u64,
    /// The end of a line that wasn't all there yet.
    rest: String,
    /// "08:06:27.188" of the running recording's start.
    started: Option<String>,
    video: Option<String>,
}

impl ObsLog {
    /// A line of the log; true when a recording just ended.
    fn line(&mut self, line: &str) -> bool {
        let Some((time, text)) = line.split_once(": ") else { return false };
        if text.starts_with("==== Recording Start") {
            self.started = Some(time.to_string());
            self.video = None;
        } else if text.starts_with("==== Recording Stop") {
            return self.started.take().is_some();
        } else if text.contains("] Writing ") && text.contains(" file '") {
            // "[mp4 output: 'simple_file_output'] Writing Hybrid MP4/MOV file 'C:/Videos/x.mp4'..."
            self.video = text.split_once(" file '").and_then(|(_, p)| p.rsplit_once('\'')).map(|(p, _)| p.replace('/', "\\"));
        }
        false
    }

    fn feed(&mut self, text: &str) -> bool {
        self.rest.push_str(text);
        let Some(end) = self.rest.rfind('\n') else { return false };
        let whole: String = self.rest.drain(..=end).collect();
        whole.lines().fold(false, |ended, l| self.line(l.trim_end()) || ended)
    }

    /// Read what is new; true when a recording just ended.
    fn follow(&mut self) -> bool {
        // Named by date and time.
        let latest = std::fs::read_dir(obs_dir().join("logs")).ok().and_then(|files| files.flatten().map(|f| f.path()).filter(|p| p.extension().is_some_and(|e| e == "txt")).max());
        let Some(latest) = latest else { return false };
        if latest != self.file {
            *self = ObsLog { file: latest, ..Default::default() };
        }
        let mut new = Vec::new();
        let read = std::fs::File::open(&self.file).and_then(|mut f| {
            // Nothing new costs only this look at its size.
            if f.metadata()?.len() > self.read {
                f.seek(SeekFrom::Start(self.read))?;
                f.read_to_end(&mut new)?;
            }
            Ok(())
        });
        self.read += new.len() as u64;
        read.is_ok() && self.feed(&String::from_utf8_lossy(&new))
    }
}

/// The log has the time of day; it was that time today, or last night.
fn started_at(time: &str, now: chrono::DateTime<chrono::Local>) -> Option<u64> {
    let time = chrono::NaiveTime::parse_from_str(time, "%H:%M:%S%.3f").ok()?;
    let today = now.date_naive().and_time(time).and_local_timezone(chrono::Local).earliest()?;
    let at = if today > now { today - chrono::Duration::days(1) } else { today };
    Some(at.timestamp_millis() as u64)
}

fn obs_dir() -> PathBuf {
    PathBuf::from(std::env::var_os("APPDATA").unwrap_or_default()).join("obs-studio")
}

/// `{"bindings":[{"alt":true,"key":"OBS_KEY_S"}]}` as keys to press.
fn hotkey(binding: &str) -> Option<Vec<VIRTUAL_KEY>> {
    let all: serde_json::Value = serde_json::from_str(binding).ok()?;
    all["bindings"].as_array()?.iter().find_map(|b| {
        let name = b["key"].as_str()?.strip_prefix("OBS_KEY_")?;
        let key = match name.as_bytes() {
            [c] if c.is_ascii_uppercase() || c.is_ascii_digit() => *c as u16,
            [b'F', ..] => name[1..].parse::<u16>().ok().filter(|n| (1..=24).contains(n)).map(|n| VK_F1.0 + n - 1)?,
            [b'N', b'U', b'M', d] if d.is_ascii_digit() => VK_NUMPAD0.0 + (d - b'0') as u16,
            _ => return None,
        };
        let held = [("control", VK_CONTROL), ("alt", VK_MENU), ("shift", VK_SHIFT), ("command", VK_LWIN)];
        Some(held.into_iter().filter(|(m, _)| b[m] == true).map(|(_, k)| k).chain([VIRTUAL_KEY(key)]).collect())
    })
}

fn setting<'a>(ini: &'a str, key: &str) -> Option<&'a str> {
    ini.lines().find_map(|l| l.trim_end().strip_prefix(key)?.strip_prefix('='))
}

/// Your own OBS hotkey for "StartRecording" or "StopRecording".
fn obs_hotkey(action: &str) -> Option<Vec<VIRTUAL_KEY>> {
    let user = std::fs::read_to_string(obs_dir().join("user.ini")).or_else(|_| std::fs::read_to_string(obs_dir().join("global.ini"))).ok()?;
    let profile = obs_dir().join("basic").join("profiles").join(setting(&user, "ProfileDir")?).join("basic.ini");
    hotkey(setting(&std::fs::read_to_string(profile).ok()?, &format!("OBSBasic.{action}"))?)
}

fn press_obs(automation: &IUIAutomation, action: &str) -> Result<(), String> {
    if let Some(button) = obs_button(automation) {
        return press(&button);
    }
    let keys = obs_hotkey(action).ok_or("Open OBS's window, or give this a hotkey in OBS's settings")?;
    crate::paste::press_keys(&keys);
    Ok(())
}

/// The Start/Stop Recording button in OBS's window; None while that is in the tray.
fn obs_button(automation: &IUIAutomation) -> Option<IUIAutomationElement> {
    // Qt puts the whole path of names in the id; the last one is the button's own.
    let mut all = windows_of(OBS_EXE, None, true).into_iter().flat_map(|w| parts(automation, w));
    all.find(|p| p.id.ends_with("recordButton")).map(|p| p.element)
}

// --- Following them ----------------------------------------------------------------------------

fn set(app: &AppHandle, next: Option<Recording>) {
    let Ok(mut now) = NOW.lock() else { return };
    // Its clock is read in whole seconds: small steps are no news.
    let same = match (&*now, &next) {
        (None, None) => true,
        (Some(a), Some(b)) => a.by == b.by && a.paused == b.paused && !b.paused && a.since.abs_diff(b.since) < 1500,
        _ => false,
    };
    if !same {
        *now = next.clone();
        let _ = app.emit("recording-changed", next);
    }
}

fn finished(app: &AppHandle, by: By, path: Option<String>, ms: u64, failed: bool) {
    // So the island may open it.
    path.iter().for_each(|p| crate::downloads::remember(p));
    let _ = app.emit("recording-finished", Finished { by, path, ms, failed });
}

/// A Snipping Tool recording being saved: since when, how long it is, and when it began.
struct Saving {
    since: Instant,
    ms: u64,
    began: SystemTime,
    seen: bool,
}

fn run(app: AppHandle) {
    let automation = match automation() {
        Ok(a) => a,
        Err(e) => return crate::elog!("[RECORDING] can't look at other programs: {e}"),
    };
    let snip_temp = PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap_or_default()).join(r"Packages\Microsoft.ScreenSketch_8wekyb3d8bbwe\TempState\Recordings");
    let snip_saved = app.path().video_dir().unwrap_or_default().join("Screen Recordings");
    let mut obs = ObsLog::default();
    // What ended before FLOAT started is no news.
    obs.follow();
    let mut obs_alive_at: Option<Instant> = None;
    // Seconds on Snipping Tool's clock, and since when it shows them.
    let mut clock: Option<(u64, Instant)> = None;
    let mut saving: Option<Saving> = None;

    loop {
        let busy = NOW.lock().is_ok_and(|n| n.is_some()) || saving.is_some();
        std::thread::sleep(if busy { FOLLOW_EVERY } else { LOOK_EVERY });
        let now = crate::bridge::now_ms();

        // --- OBS
        let was = obs.started.clone();
        if obs.follow() {
            obs_alive_at = None;
            let ms = was.and_then(|t| started_at(&t, chrono::Local::now())).map_or(0, |at| now.saturating_sub(at));
            set(&app, None);
            finished(&app, By::Obs, obs.video.take(), ms, false);
        } else if let Some(started) = &obs.started {
            // Closed or crashed in the middle, its log never says Stop.
            if obs_alive_at.is_none_or(|at| at.elapsed() > Duration::from_secs(5)) {
                if crate::origin::holder_of(&obs.file).is_none() {
                    obs.started = None;
                    set(&app, None);
                    continue;
                }
                obs_alive_at = Some(Instant::now());
            }
            if let Some(since) = started_at(started, chrono::Local::now()) {
                set(&app, Some(Recording { by: By::Obs, since, paused: false }));
                continue;
            }
        }

        // --- Snipping Tool
        match find_snip(&automation) {
            Snip::Recording(seconds) => {
                saving = None;
                let shown = clock.filter(|(s, _)| *s == seconds).map_or_else(Instant::now, |(_, at)| at);
                clock = Some((seconds, shown));
                // The same second for two: it is paused.
                let paused = shown.elapsed() > Duration::from_secs(2);
                set(&app, Some(Recording { by: By::Snip, since: now.saturating_sub(seconds * 1000), paused }));
            }
            state => {
                if let Some((seconds, _)) = clock.take() {
                    set(&app, None);
                    let length = Duration::from_secs(seconds);
                    saving = Some(Saving { since: Instant::now(), ms: seconds * 1000, began: SystemTime::now() - length - Duration::from_secs(5), seen: false });
                }
                let Some(s) = saving.as_mut() else { continue };
                s.seen |= state == Snip::Busy;
                let saved = newest(&snip_saved, s.began).filter(|(_, len)| *len > EMPTY_VIDEO);
                if let Some((path, _)) = saved.filter(|_| state == Snip::Idle) {
                    finished(&app, By::Snip, Some(path.to_string_lossy().into_owned()), s.ms, false);
                    saving = None;
                } else if (state == Snip::Idle && s.since.elapsed() > Duration::from_secs(3)) || s.since.elapsed() > SAVING_MAX {
                    // Without automatic saving the video waits in its window.
                    let unsaved = newest(&snip_temp, s.began).is_some_and(|(_, len)| len > EMPTY_VIDEO);
                    // Thrown away on purpose, there was nothing to save.
                    if s.seen || unsaved {
                        finished(&app, By::Snip, None, s.ms, !unsaved);
                    }
                    saving = None;
                }
            }
        }
    }
}

pub fn init(app: &tauri::App) {
    let app = app.handle().clone();
    let _ = std::thread::Builder::new().name("recording".into()).spawn(move || run(app));
}

#[tauri::command]
pub fn get_recording() -> Option<Recording> {
    NOW.lock().ok()?.clone()
}

/// Start one where you are used to: OBS if it is open, else Snipping Tool, which asks for the area first.
#[tauri::command]
pub async fn start_recording() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| {
        if !windows_of(OBS_EXE, None, true).is_empty() {
            return press_obs(&automation().map_err(|e| e.message().to_string())?, "StartRecording");
        }
        crate::paste::press_keys(&[VK_LWIN, VK_SHIFT, VK_R]);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Press the program's own Stop.
#[tauri::command]
pub async fn stop_recording() -> Result<(), String> {
    let by = get_recording().map(|r| r.by).ok_or("Nothing is being recorded")?;
    tauri::async_runtime::spawn_blocking(move || {
        let automation = automation().map_err(|e| e.message().to_string())?;
        if by == By::Obs {
            return press_obs(&automation, "StopRecording");
        }
        let stop = snip_bar(&automation).and_then(|bar| bar.into_iter().find(|p| p.id == "StopButton"));
        press(&stop.ok_or("Stop it on Snipping Tool's own bar")?.element)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn reads_snipping_tools_clock() {
        assert_eq!(clock_of(&["00", ":", "01", ":", "07"]), Some(67));
        assert_eq!(clock_of(&["01", ":", "00", ":", "00"]), Some(3600));
        assert_eq!(clock_of(&["Start"]), None);
    }

    #[test]
    fn follows_obs_by_its_log() {
        let mut log = ObsLog::default();
        assert!(!log.feed("08:06:26.939: ---------------------------------\n08:06:27.188: ==== Recording Start ====\n08:06:27.301: [mp4 output: 'simple_file_output'] Writing Hybrid MP4/MOV file 'C:/Users/me/It's mine/a.mp4'...\n08:07:0"));
        assert_eq!(log.started.as_deref(), Some("08:06:27.188"));
        assert_eq!(log.video.as_deref(), Some(r"C:\Users\me\It's mine\a.mp4"));
        assert!(!log.feed("2.794: [mp4 muxer: 'simple_file_output'] Flushing final fragment...\n"), "half a line waits for the rest");
        assert!(log.feed("08:07:02.803: ==== Recording Stop ====\n"));
        assert!(log.started.is_none() && !log.feed("08:07:02.803: ==== Recording Stop ====\n"));
        // Older versions, and other formats.
        log.feed("08:10:43.686: ==== Recording Start ====\n08:10:43.700: [ffmpeg muxer: 'adv_file_output'] Writing file 'D:/v.mkv'...\n");
        assert_eq!(log.video.as_deref(), Some(r"D:\v.mkv"));
        // Started and stopped between two looks is still one that ended.
        assert!(log.feed("08:11:29.834: ==== Recording Stop ====\n"));
    }

    #[test]
    fn reads_obs_hotkeys() {
        let keys = |b: &str| hotkey(b).map(|k| k.iter().map(|v| v.0).collect::<Vec<_>>());
        assert_eq!(keys(r#"{"bindings":[{"alt":true,"key":"OBS_KEY_S"}]}"#), Some(vec![VK_MENU.0, b'S' as u16]));
        assert_eq!(keys(r#"{"bindings":[{"control":true,"shift":true,"key":"OBS_KEY_F9"}]}"#), Some(vec![VK_CONTROL.0, VK_SHIFT.0, VK_F1.0 + 8]));
        assert_eq!(keys(r#"{"bindings":[{"key":"OBS_KEY_MOUSE4"},{"key":"OBS_KEY_NUM5"}]}"#), Some(vec![VK_NUMPAD0.0 + 5]), "the first one it can press");
        assert_eq!((keys(r#"{"bindings":[]}"#), keys("")), (None, None));
        let ini = "[Hotkeys]\r\nOBSBasic.StopRecordingX=no\r\nOBSBasic.StopRecording={\"bindings\":[]}\r\n";
        assert_eq!(setting(ini, "OBSBasic.StopRecording"), Some(r#"{"bindings":[]}"#));
    }

    #[test]
    fn a_recording_can_run_past_midnight() {
        let now = chrono::Local.with_ymd_and_hms(2026, 12, 28, 0, 10, 0).unwrap();
        let at = |t: &str| (now.timestamp_millis() as u64 - started_at(t, now).unwrap()) / 1000;
        assert_eq!(at("00:05:00.000"), 300);
        assert_eq!(at("23:59:30.500"), 629);
        assert!(started_at("Number of memory leaks", now).is_none());
    }
}
