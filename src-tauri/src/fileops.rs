//! Files being copied, moved, deleted, extracted or compressed, read from the
//! progress windows Explorer, 7-Zip and WinRAR already show.
//!
//! Looking for such a window is a cheap walk over the top-level windows once a
//! second. Only while one is open is it read, twice a second.
//!
//! shortcut: other archivers aren't followed, nor copies made without a
//! progress window (robocopy, scripts); add a window rule per app if asked.

use serde::Serialize;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use windows::Win32::Foundation::{BOOL, HWND, LPARAM, WPARAM};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, TreeScope_Descendants, UIA_AutomationIdPropertyId, UIA_NamePropertyId,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClassNameW, GetDlgItem, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible, SendMessageTimeoutW, SMTO_ABORTIFHUNG, WM_GETTEXT,
};

const LOOK_EVERY: Duration = Duration::from_secs(1);
const READ_EVERY: Duration = Duration::from_millis(500);

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct FileOp {
    id: String,
    /// "copy" | "move" | "delete" | "extract" | "compress" | "other"
    kind: &'static str,
    /// "Copying 12 items from Downloads to Desktop"
    title: String,
    percent: Option<u8>,
    /// "About 25 seconds", in Windows' words.
    left: Option<String>,
    /// The program doing it, as a path.
    app: String,
}

/// Windows writes these in its own language; elsewhere than in English only
/// the icon is less specific.
fn kind_of(title: &str) -> &'static str {
    match title.split_whitespace().next().unwrap_or_default().to_lowercase().as_str() {
        "copying" => "copy",
        "moving" => "move",
        "deleting" | "recycling" => "delete",
        "extracting" | "unpacking" => "extract",
        "compressing" | "adding" | "creating" | "updating" | "archiving" => "compress",
        _ => "other",
    }
}

/// "19% complete" -> (19, " complete")
fn percent(text: &str) -> Option<(u8, &str)> {
    let at = text.find('%')?;
    let digits = text[..at].trim_end();
    let start = digits.rfind(|c: char| !c.is_ascii_digit()).map_or(0, |i| i + digits[i..].chars().next().unwrap().len_utf8());
    let value = digits[start..].parse::<u8>().ok().filter(|p| *p <= 100)?;
    Some((value, &text[at + 1..]))
}

/// One operation in Explorer's window: "Copying 6,000 items from a to b - 19% complete".
fn explorer_op(id: String, name: &str, left: Option<String>) -> FileOp {
    let (title, state) = name.rsplit_once(" - ").unwrap_or((name, ""));
    let mut title = title.trim().to_string();
    // Explorer calls unpacking a zip "copying" from it.
    if let Some(rest) = title.strip_prefix("Copying ").filter(|t| t.split(" to ").next().is_some_and(|from| from.ends_with(".zip"))) {
        title = format!("Extracting {rest}");
    }
    FileOp { id, kind: kind_of(&title), percent: percent(state).map(|p| p.0), title, left, app: String::new() }
}

/// 7-Zip's title: "2% Compressing C:\Users\me\out.7z".
fn seven_zip_op(id: String, title: &str) -> FileOp {
    let (percent, rest) = percent(title).map_or((None, title), |(p, rest)| (Some(p), rest));
    let rest = rest.trim();
    let title = match rest.split_once(' ') {
        Some((verb, path)) => format!("{verb} {}", path.rsplit(['\\', '/']).next().unwrap_or(path)),
        None => rest.to_string(),
    };
    FileOp { id, kind: kind_of(&title), title, percent, left: None, app: String::new() }
}

fn window_text(hwnd: HWND) -> String {
    let mut buf = [0u16; 400];
    let len = unsafe { GetWindowTextW(hwnd, &mut buf) };
    String::from_utf16_lossy(&buf[..len.max(0) as usize])
}

/// Text of a control in another program's dialog.
fn control_text(dialog: HWND, id: i32) -> String {
    let mut buf = [0u16; 32];
    let mut len = 0usize;
    unsafe {
        let control = GetDlgItem(dialog, id);
        if control.0 != 0 {
            let (size, to) = (WPARAM(buf.len()), LPARAM(buf.as_mut_ptr() as isize));
            SendMessageTimeoutW(control, WM_GETTEXT, size, to, SMTO_ABORTIFHUNG, 200, Some(&mut len));
        }
    }
    String::from_utf16_lossy(&buf[..len.min(buf.len())])
}

fn owner(hwnd: HWND) -> String {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    crate::media::process_path(pid).unwrap_or_default()
}

enum Source {
    Explorer(HWND),
    SevenZip(HWND),
    WinRar(HWND),
}

fn progress_windows() -> Vec<Source> {
    unsafe extern "system" fn each(hwnd: HWND, found: LPARAM) -> BOOL {
        let found = &mut *(found.0 as *mut Vec<Source>);
        let mut buf = [0u16; 32];
        let len = GetClassNameW(hwnd, &mut buf).max(0) as usize;
        let class = &buf[..len];
        let is = |name: &str| class.iter().copied().eq(name.encode_utf16());
        if is("OperationStatusWindow") {
            if IsWindowVisible(hwnd).as_bool() {
                found.push(Source::Explorer(hwnd));
            }
        // Every dialog has this class, so ask whose it is.
        } else if is("#32770") && IsWindowVisible(hwnd).as_bool() {
            match owner(hwnd).to_lowercase().rsplit('\\').next() {
                Some("7zg.exe" | "nanazipg.exe") => found.push(Source::SevenZip(hwnd)),
                Some("winrar.exe") => found.push(Source::WinRar(hwnd)),
                _ => {}
            }
        }
        true.into()
    }
    let mut found = Vec::new();
    unsafe {
        let _ = EnumWindows(Some(each), LPARAM(&mut found as *mut _ as isize));
    }
    found
}

/// Explorer puts all its running operations in one window, a tile each.
fn read_explorer(automation: &IUIAutomation, hwnd: HWND) -> windows::core::Result<Vec<FileOp>> {
    unsafe {
        // Everything in one call: asking element by element is slow.
        let cache = automation.CreateCacheRequest()?;
        cache.AddProperty(UIA_NamePropertyId)?;
        cache.AddProperty(UIA_AutomationIdPropertyId)?;
        let all = automation.ElementFromHandle(hwnd)?.FindAllBuildCache(
            TreeScope_Descendants,
            &automation.CreateTrueCondition()?,
            &cache,
        )?;
        let mut ops: Vec<FileOp> = Vec::new();
        for i in 0..all.Length()? {
            let element = all.GetElement(i)?;
            let id = element.CachedAutomationId()?.to_string();
            if id.starts_with("eltTile") {
                ops.push(explorer_op(format!("{}:{id}", hwnd.0), &element.CachedName()?.to_string(), None));
            } else if id == "eltTimeRemaining" {
                // "Calculating..." says nothing yet.
                let left = element.CachedName()?.to_string();
                if let Some(op) = ops.last_mut().filter(|_| left.contains(|c: char| c.is_ascii_digit())) {
                    op.left = Some(left);
                }
            }
        }
        Ok(ops)
    }
}

fn read(automation: &IUIAutomation) -> Vec<FileOp> {
    let mut ops = Vec::new();
    for source in progress_windows() {
        let first = ops.len();
        let (Source::Explorer(window) | Source::SevenZip(window) | Source::WinRar(window)) = source;
        match source {
            Source::Explorer(hwnd) => ops.extend(read_explorer(automation, hwnd).unwrap_or_default()),
            Source::SevenZip(hwnd) => {
                let title = window_text(hwnd);
                // Its other dialogs (options, errors) have no such verb.
                let op = seven_zip_op(hwnd.0.to_string(), &title);
                if op.kind != "other" {
                    ops.push(op);
                }
            }
            Source::WinRar(hwnd) => {
                let title = window_text(hwnd);
                let kind = kind_of(&title);
                // 152 is the whole job's percentage.
                if kind != "other" {
                    let percent = percent(&control_text(hwnd, 152)).map(|p| p.0);
                    ops.push(FileOp { id: hwnd.0.to_string(), kind, title, percent, left: None, app: String::new() });
                }
            }
        }
        let app = owner(window);
        ops[first..].iter_mut().for_each(|op| op.app = app.clone());
    }
    ops
}

fn run(app: AppHandle) {
    let automation: IUIAutomation = unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        match CoCreateInstance(&CUIAutomation, None, CLSCTX_ALL) {
            Ok(a) => a,
            Err(e) => {
                crate::elog!("[FILES] can't read progress windows: {e}");
                return;
            }
        }
    };
    let mut shown: Vec<FileOp> = Vec::new();
    loop {
        std::thread::sleep(if shown.is_empty() { LOOK_EVERY } else { READ_EVERY });
        let now = if crate::downloads::alerts_enabled() { read(&automation) } else { Vec::new() };
        if now != shown {
            let _ = app.emit("file-ops-changed", &now);
            shown = now;
        }
    }
}

pub fn init(app: &tauri::App) {
    let app = app.handle().clone();
    let _ = std::thread::Builder::new().name("fileops".into()).spawn(move || run(app));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_explorer_operations() {
        let op = |name: &str| explorer_op("1".into(), name, None);
        let copy = op("Copying 6,000 items from cp-src to cp - 19% complete");
        assert_eq!((copy.kind, copy.percent), ("copy", Some(19)));
        assert_eq!(copy.title, "Copying 6,000 items from cp-src to cp");
        let unzip = op("Copying 1 item from small.zip to out - 5% complete");
        assert_eq!((unzip.kind, unzip.title.as_str()), ("extract", "Extracting 1 item from small.zip to out"));
        assert_eq!(op("Copying 2 items from a to b.zip - 5% complete").kind, "copy");
        assert_eq!(op("Moving 3 items from a - b to c - Paused").percent, None);
        assert_eq!(op("Kopieren von 3 Elementen - 7 % abgeschlossen").percent, Some(7));
    }

    #[test]
    fn reads_archiver_titles() {
        let op = seven_zip_op("1".into(), r"2% Compressing C:\Users\me ... pad\out.7z");
        assert_eq!((op.kind, op.percent, op.title.as_str()), ("compress", Some(2), "Compressing out.7z"));
        assert_eq!(seven_zip_op("1".into(), " Extracting").percent, None);
        assert_eq!(seven_zip_op("1".into(), "7-Zip").kind, "other");
        assert_eq!(percent("100%").unwrap().0, 100);
        assert!(percent("no number %").is_none() && percent("").is_none());
    }
}
