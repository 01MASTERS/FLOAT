//! Launch at startup.
//!
//! MSIX installs must use the manifest's StartupTask (registry Run keys are
//! virtualized inside the package); unpackaged builds use the HKCU Run key.

use tauri::{AppHandle, Emitter};
use windows::ApplicationModel::{Package, StartupTask, StartupTaskState};
use windows::core::{w, HSTRING, PCWSTR};
use windows::Win32::Foundation::ERROR_SUCCESS;
use windows::Win32::System::Registry::{
    RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_BINARY,
    RRF_RT_REG_SZ,
};

const RUN_KEY: PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
/// Task Manager and Settings › Startup apps leave the Run entry alone and mark it here.
const APPROVED_KEY: PCWSTR =
    w!("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run");
const RUN_VALUE: PCWSTR = w!("FLOAT");
/// Must match the TaskId in the MSIX manifest (scripts/package-msix.ps1).
const STARTUP_TASK_ID: &str = "FLOATStartup";

fn is_packaged() -> bool {
    Package::Current().is_ok()
}

async fn startup_task() -> windows::core::Result<StartupTask> {
    StartupTask::GetAsync(&HSTRING::from(STARTUP_TASK_ID))?.await
}

pub async fn is_enabled() -> bool {
    if is_packaged() {
        match startup_task().await.and_then(|t| t.State()) {
            Ok(state) => state == StartupTaskState::Enabled || state == StartupTaskState::EnabledByPolicy,
            Err(_) => false,
        }
    } else {
        run_entry_on(RUN_VALUE)
    }
}

/// Listed under Run, and not switched off in Windows (an odd first byte).
fn run_entry_on(name: PCWSTR) -> bool {
    let mut mark = [0u8; 12];
    let mut len = mark.len() as u32;
    unsafe {
        let listed = RegGetValueW(HKEY_CURRENT_USER, RUN_KEY, name, RRF_RT_REG_SZ, None, None, None);
        let marked = RegGetValueW(
            HKEY_CURRENT_USER,
            APPROVED_KEY,
            name,
            RRF_RT_REG_BINARY,
            None,
            Some(mark.as_mut_ptr().cast()),
            Some(&mut len),
        );
        listed == ERROR_SUCCESS && !(marked == ERROR_SUCCESS && mark[0] & 1 == 1)
    }
}

fn set_run_entry(name: PCWSTR, enabled: bool) {
    if !enabled {
        unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, RUN_KEY, name) };
        return;
    }
    let Ok(exe) = std::env::current_exe() else { return };
    let command: Vec<u16> =
        format!("\"{}\"", exe.display()).encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            RUN_KEY,
            name,
            REG_SZ.0,
            Some(command.as_ptr().cast()),
            (command.len() * 2) as u32,
        );
        // Switched off in Windows before: without this it would stay off.
        RegDeleteKeyValueW(HKEY_CURRENT_USER, APPROVED_KEY, name);
    }
}

/// Enable or disable launch at startup. Returns the resulting state, which
/// can differ from the request (e.g. the user disabled FLOAT in Task Manager).
pub async fn set_enabled(enabled: bool) -> bool {
    if is_packaged() {
        if let Ok(task) = startup_task().await {
            if enabled {
                if let Ok(op) = task.RequestEnableAsync() {
                    let _ = op.await;
                }
            } else {
                let _ = task.Disable();
            }
        }
    } else {
        set_run_entry(RUN_VALUE, enabled);
    }
    is_enabled().await
}

#[tauri::command]
pub async fn get_autostart() -> bool {
    is_enabled().await
}

#[tauri::command]
pub async fn set_autostart(app: AppHandle, enabled: bool) -> bool {
    let state = set_enabled(enabled).await;
    crate::tray::sync_autostart(&app, state);
    let _ = app.emit("autostart-changed", state);
    state
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::System::Registry::REG_BINARY;

    /// Uses an entry of its own, so FLOAT's stays as it is.
    #[test]
    fn follows_the_switch_in_windows() {
        let name = w!("FLOAT autostart test");
        set_run_entry(name, true);
        assert!(run_entry_on(name));

        let off = [3u8, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8];
        let status = unsafe {
            RegSetKeyValueW(HKEY_CURRENT_USER, APPROVED_KEY, name, REG_BINARY.0, Some(off.as_ptr().cast()), 12)
        };
        assert!(status == ERROR_SUCCESS);
        let off_in_windows = !run_entry_on(name);
        set_run_entry(name, true);
        let on_again = run_entry_on(name);
        set_run_entry(name, false);

        assert!(off_in_windows && on_again && !run_entry_on(name));
    }
}
