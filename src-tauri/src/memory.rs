//! The web engine that draws the island uses far more memory than FLOAT
//! itself. While only the pill shows, it is asked to give back what it can
//! spare. The page keeps running: only caches, spare heap and memory nothing
//! is using go.

use std::time::Duration;

use tauri::webview::PlatformWebview;
use tauri::WebviewWindow;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Environment8, ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
};
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::System::Threading::{OpenProcess, SetProcessWorkingSetSize, PROCESS_SET_QUOTA};
use windows_core::{w, Interface};

/// How long the engine gets to clean up before what's left over is handed back.
const CLEAN_UP: Duration = Duration::from_secs(2);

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
