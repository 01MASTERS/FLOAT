//! Downloads starting and finishing, including files received with Nearby Share (which
//! saves into Downloads), announced as a live activity.
//!
//! Polls the Downloads folder: a new file is reported once its size has
//! stopped changing and it no longer has a partial-download extension.

use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const POLL: Duration = Duration::from_millis(1500);
const PARTIAL: [&str; 6] = ["crdownload", "part", "partial", "download", "tmp", "opdownload"];

/// What browsers name a file they are still downloading. (They use .tmp for
/// a moment too, but so does everything else.)
const DOWNLOADING: [&str; 5] = ["crdownload", "part", "partial", "download", "opdownload"];

static ENABLED: AtomicBool = AtomicBool::new(true);
/// Downloads the browser said it saved somewhere else, so they can be opened.
static REPORTED: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

pub fn alerts_enabled() -> bool {
    ENABLED.load(Ordering::Relaxed)
}

/// The browser finished a download, wherever the user chose to put it.
pub fn remember(path: &str) {
    if let Ok(mut reported) = REPORTED.lock() {
        reported.push(path.into());
        let extra = reported.len().saturating_sub(50);
        reported.drain(..extra);
    }
}

/// The name a download will have, while its file is still a partial one:
/// "" when the browser hasn't said ("Unconfirmed 1234.crdownload").
fn downloading_name(path: &Path) -> Option<String> {
    let ext = path.extension()?.to_string_lossy().to_lowercase();
    let stem = path.file_stem()?.to_string_lossy();
    DOWNLOADING.contains(&ext.as_str()).then(|| if stem.starts_with("Unconfirmed ") { String::new() } else { stem.into_owned() })
}

#[derive(Clone, Serialize)]
pub struct DownloadPayload {
    name: String,
    path: String,
    size: u64,
    /// The browser it came from, as a path.
    app: Option<String>,
}

#[derive(Clone, Serialize)]
struct Started {
    /// "" until the browser says.
    name: String,
    app: Option<String>,
}

fn is_partial(path: &Path) -> bool {
    let name = path.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    name.starts_with('.')
        || name.starts_with('~')
        || name == "desktop.ini"
        || path.extension().map_or(false, |e| PARTIAL.contains(&e.to_string_lossy().to_lowercase().as_str()))
}

fn snapshot(dir: &Path) -> HashMap<PathBuf, u64> {
    let Ok(read) = std::fs::read_dir(dir) else { return HashMap::new() };
    read.flatten()
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            meta.is_file().then(|| (e.path(), meta.len()))
        })
        .collect()
}

pub fn init(app: &tauri::App) {
    let Some(dir) = crate::search::downloads_folder() else { return };
    let app = app.handle().clone();
    std::thread::spawn(move || watch(app, dir));
}

fn watch(app: AppHandle, dir: PathBuf) {
    let mut known: HashSet<PathBuf> = snapshot(&dir).into_keys().collect();
    let with_browser = |p: &PathBuf| (p.clone(), crate::origin::holder_of(p));
    let mut partial: HashMap<PathBuf, Option<String>> =
        known.iter().filter(|p| downloading_name(p).is_some()).map(with_browser).collect();
    // The browser whose partial file went away last: the finished one appears right after.
    let mut ended: Option<(Option<String>, Instant)> = None;
    // New files seen last poll, with their size then.
    let mut pending: HashMap<PathBuf, u64> = HashMap::new();
    loop {
        std::thread::sleep(POLL);
        let now = snapshot(&dir);
        partial.retain(|p, browser| {
            let keep = now.contains_key(p);
            if !keep {
                ended = Some((browser.take(), Instant::now()));
            }
            keep
        });
        for (path, size) in &now {
            if let Some(name) = downloading_name(path).filter(|_| !partial.contains_key(path)) {
                let (path, browser) = with_browser(path);
                partial.insert(path, browser.clone());
                if alerts_enabled() {
                    let _ = app.emit("download-started", Started { name, app: browser });
                }
            }
            if known.contains(path) || is_partial(path) || *size == 0 {
                continue;
            }
            match pending.get(path) {
                Some(prev) if prev == size => {
                    pending.remove(path);
                    known.insert(path.clone());
                    if alerts_enabled() {
                        dlog!("[DOWNLOADS] finished {}", path.display());
                        let _ = app.emit(
                            "download-finished",
                            DownloadPayload {
                                name: path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                                path: path.to_string_lossy().into_owned(),
                                size: *size,
                                app: ended.as_ref().filter(|(_, at)| at.elapsed() < POLL * 3).and_then(|(browser, _)| browser.clone()),
                            },
                        );
                    }
                }
                _ => {
                    pending.insert(path.clone(), *size);
                }
            }
        }
        known.retain(|p| now.contains_key(p));
        pending.retain(|p, _| now.contains_key(p));
    }
}

#[tauri::command]
pub fn set_download_alerts(enabled: bool) {
    ENABLED.store(enabled, Ordering::Relaxed);
}

/// The file a sample download ends with, so Open and Show in folder are real.
#[tauri::command]
pub fn demo_download() -> Result<String, String> {
    let file = crate::search::downloads_folder().ok_or("no Downloads folder")?.join("FLOAT sample download.txt");
    std::fs::write(&file, "FLOAT made this file to show you a finished download. You can delete it.\r\n").map_err(|e| e.to_string())?;
    Ok(file.to_string_lossy().into_owned())
}

/// Open (or reveal) a file, only if it's directly inside Downloads or the
/// browser said it downloaded it.
#[tauri::command]
pub fn open_download(path: String, reveal: bool) -> Result<(), String> {
    let dir = crate::search::downloads_folder().ok_or("no Downloads folder")?;
    let path = PathBuf::from(&path);
    let reported = REPORTED.lock().is_ok_and(|r| r.contains(&path));
    if !(reported || path.parent() == Some(dir.as_path())) || !path.is_file() {
        return Err("not a download".into());
    }
    let mut cmd = std::process::Command::new("explorer");
    if reveal {
        cmd.arg(format!("/select,{}", path.display()));
    } else {
        cmd.arg(&path);
    }
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skips_partial_downloads() {
        assert!(is_partial(Path::new(r"C:\d\movie.mp4.crdownload")));
        assert!(is_partial(Path::new(r"C:\d\x.part")));
        assert!(!is_partial(Path::new(r"C:\d\photo.jpg")));
    }

    #[test]
    fn names_a_download_that_started() {
        let name = |file: &str| downloading_name(Path::new(file));
        assert_eq!(name(r"C:\d\movie.mp4.crdownload").as_deref(), Some("movie.mp4"));
        assert_eq!(name(r"C:\d\Unconfirmed 81.crdownload").as_deref(), Some(""));
        assert_eq!(name(r"C:\d\~report.tmp"), None);
        assert_eq!(name(r"C:\d\photo.jpg"), None);
    }

    #[test]
    fn opens_only_downloads() {
        let file = std::env::temp_dir().join(format!("float-open-{}.txt", std::process::id()));
        std::fs::write(&file, "x").unwrap();
        assert!(open_download(file.to_string_lossy().into_owned(), true).is_err());
        std::fs::remove_file(&file).unwrap();
        // Known to the browser, but gone since.
        remember(&file.to_string_lossy());
        assert!(open_download(file.to_string_lossy().into_owned(), true).is_err());
    }
}
