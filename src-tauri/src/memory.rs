//! The web engine that draws the island uses far more memory than FLOAT
//! itself. While only the pill shows, it is asked to give back what it can
//! spare. The page keeps running: only caches, spare heap and memory nothing
//! is using go.

use std::collections::VecDeque;
use std::sync::{mpsc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tauri::webview::PlatformWebview;
use tauri::{App, AppHandle, Manager, WebviewWindow};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Environment8, ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
};
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX};
use windows::Win32::System::Threading::{OpenProcess, SetProcessWorkingSetSize, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA};
use windows_core::{w, Interface};

/// How long the engine gets to clean up before what's left over is handed back.
const CLEAN_UP: Duration = Duration::from_secs(2);
const SAMPLE_EVERY: Duration = Duration::from_secs(30);
/// A day of samples.
const SAMPLES_MAX: usize = 24 * 60 * 2;
/// How long to wait for the engine to name its processes.
const ANSWER: Duration = Duration::from_secs(2);

unsafe fn apply(webview: &PlatformWebview, low: bool) -> windows_core::Result<()> {
    let page = webview.controller().CoreWebView2()?;
    let level = if low { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL };
    // Older engines have no such level: they carry on as before.
    page.cast::<ICoreWebView2_19>()?.SetMemoryUsageTargetLevel(level)?;
    if low {
        // The level only reaches the page; this also clears the graphics process.
        page.CallDevToolsProtocolMethod(w!("Memory.simulatePressureNotification"), w!(r#"{"level":"critical"}"#), None)?;
        let processes = engine_processes(webview)?;
        std::thread::spawn(move || {
            std::thread::sleep(CLEAN_UP);
            processes.into_iter().for_each(|id| unsafe { hand_back_unused(id) });
        });
    }
    Ok(())
}

/// FLOAT's own engine processes, not those of other apps.
unsafe fn engine_processes(webview: &PlatformWebview) -> windows_core::Result<Vec<u32>> {
    let infos = webview.environment().cast::<ICoreWebView2Environment8>()?.GetProcessInfos()?;
    let mut count = 0;
    infos.Count(&mut count)?;
    (0..count)
        .map(|i| {
            let mut id = 0;
            infos.GetValueAtIndex(i)?.ProcessId(&mut id)?;
            Ok(id as u32)
        })
        .collect()
}

/// Windows keeps freed memory assigned to a process until it runs short. Ask
/// for it now; whatever is still needed comes straight back when touched.
unsafe fn hand_back_unused(process: u32) {
    if let Ok(handle) = OpenProcess(PROCESS_SET_QUOTA, false, process) {
        SetProcessWorkingSetSize(handle, usize::MAX, usize::MAX);
        CloseHandle(handle);
    }
}

#[tauri::command]
pub fn set_low_memory(window: WebviewWindow, low: bool) {
    let _ = window.with_webview(move |webview| {
        if let Err(e) = unsafe { apply(&webview, low) } {
            crate::elog!("[MEMORY] {e}");
        }
    });
}

/// PROCESS_MEMORY_COUNTERS_EX2, which this version of the bindings lacks.
#[repr(C)]
#[derive(Default)]
struct CountersEx2 {
    ex: PROCESS_MEMORY_COUNTERS_EX,
    private_working_set: usize,
    shared_commit: u64,
}

/// What Task Manager shows for a process: the memory in use that is its alone.
unsafe fn private_bytes(process: u32) -> u64 {
    let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process) else { return 0 };
    let mut counters = CountersEx2::default();
    let read = |counters: &mut CountersEx2, size: usize| {
        GetProcessMemoryInfo(handle, (counters as *mut CountersEx2).cast::<PROCESS_MEMORY_COUNTERS>(), size as u32).as_bool()
    };
    let bytes = if read(&mut counters, std::mem::size_of::<CountersEx2>()) {
        counters.private_working_set
    } else if read(&mut counters, std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>()) {
        // Windows 10 before late 2023 doesn't tell; it is never more than either of these.
        counters.ex.PrivateUsage.min(counters.ex.WorkingSetSize)
    } else {
        0
    };
    CloseHandle(handle);
    bytes as u64
}

/// FLOAT and its engine together. Not for the main thread, which has to answer.
fn measure(app: &AppHandle) -> Option<u64> {
    let (tx, rx) = mpsc::channel();
    app.get_webview_window("main")?
        .with_webview(move |webview| {
            let _ = tx.send(unsafe { engine_processes(&webview) });
        })
        .ok()?;
    let engine = rx.recv_timeout(ANSWER).ok()?.ok()?;
    Some(engine.into_iter().chain([std::process::id()]).map(|id| unsafe { private_bytes(id) }).sum())
}

/// (Unix ms, bytes), oldest first.
static SAMPLES: Mutex<VecDeque<(u64, u64)>> = Mutex::new(VecDeque::new());

pub fn init(app: &App) {
    let app = app.handle().clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(SAMPLE_EVERY);
        if let Some(bytes) = measure(&app) {
            let mut samples = SAMPLES.lock().unwrap();
            if samples.len() == SAMPLES_MAX {
                samples.pop_front();
            }
            samples.push_back((crate::bridge::now_ms(), bytes));
        }
    });
}

#[derive(Serialize)]
pub struct MemoryUse {
    samples: Vec<(u64, u64)>,
    now: u64,
}

#[tauri::command]
pub async fn memory_use(app: AppHandle) -> Result<MemoryUse, String> {
    let now = measure(&app).ok_or("the web engine didn't answer")?;
    Ok(MemoryUse { samples: SAMPLES.lock().unwrap().iter().copied().collect(), now })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_a_process_uses() {
        let before = unsafe { private_bytes(std::process::id()) };
        let block = std::hint::black_box(vec![1u8; 64 << 20]);
        let after = unsafe { private_bytes(std::process::id()) };
        println!("{} -> {} MB", before >> 20, after >> 20);
        assert!(before > 0 && after - before >= 60 << 20, "{} bytes more for {}", after - before, block.len());
        assert_eq!(unsafe { private_bytes(0) }, 0, "one that can't be opened");
    }
}
