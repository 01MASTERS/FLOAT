//! Quick controls beside Wi-Fi and Bluetooth: the mobile hotspot, airplane
//! mode, Night light and staying awake. `connectivity.rs` polls the state along with its own.

use crate::connectivity::{blocking, radios};
use serde::Serialize;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use windows::core::{w, HSTRING, PWSTR};
use windows::Devices::Radios::{RadioKind, RadioState};
use windows::Networking::Connectivity::NetworkInformation;
use windows::Networking::NetworkOperators::{
    NetworkOperatorTetheringManager, TetheringCapability, TetheringOperationStatus, TetheringOperationalState,
};
use windows::Win32::Foundation::{ERROR_SUCCESS, HANDLE};
use windows::Win32::System::Power::{
    PowerClearRequest, PowerCreateRequest, PowerRequestDisplayRequired, PowerRequestSystemRequired, PowerSetRequest,
};
use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
use windows::Win32::System::SystemServices::POWER_REQUEST_CONTEXT_VERSION;
use windows::Win32::System::Threading::{POWER_REQUEST_CONTEXT_SIMPLE_STRING, REASON_CONTEXT, REASON_CONTEXT_0};

#[derive(Clone, PartialEq, Serialize, Default, Debug)]
pub struct Hotspot {
    on: bool,
    /// The network's name, as phones see it.
    name: String,
    /// Devices using it right now.
    clients: u32,
}

#[derive(Clone, PartialEq, Serialize, Default, Debug)]
pub struct QuickState {
    /// None when this PC can't share a connection, or has none to share.
    hotspot: Option<Hotspot>,
    /// Every radio is off.
    airplane: bool,
    dark: bool,
    /// None when FLOAT can't tell.
    night: Option<bool>,
    awake: bool,
}

// --- Hotspot -------------------------------------------------------------------

fn tethering() -> windows::core::Result<Option<NetworkOperatorTetheringManager>> {
    let profile = NetworkInformation::GetInternetConnectionProfile()?;
    if NetworkOperatorTetheringManager::GetTetheringCapabilityFromConnectionProfile(&profile)? != TetheringCapability::Enabled {
        return Ok(None);
    }
    NetworkOperatorTetheringManager::CreateFromConnectionProfile(&profile).map(Some)
}

fn read_hotspot() -> Option<Hotspot> {
    let manager = tethering().ok()??;
    let on = manager.TetheringOperationalState().ok()? == TetheringOperationalState::On;
    let name = manager.GetCurrentAccessPointConfiguration().and_then(|c| c.Ssid()).map(|s| s.to_string()).unwrap_or_default();
    Some(Hotspot { on, name, clients: if on { manager.ClientCount().unwrap_or(0) } else { 0 } })
}

/// Asking wakes a Windows service, so while the hotspot is off it is asked rarely.
const HOTSPOT_OFF_EVERY: Duration = Duration::from_secs(20);
static HOTSPOT: Mutex<Option<(Instant, Option<Hotspot>)>> = Mutex::new(None);

fn hotspot(fresh: bool) -> Option<Hotspot> {
    let mut known = HOTSPOT.lock().ok()?;
    if let Some((at, state)) = known.as_ref().filter(|_| !fresh) {
        if !state.as_ref().is_some_and(|h| h.on) && at.elapsed() < HOTSPOT_OFF_EVERY {
            return state.clone();
        }
    }
    let state = read_hotspot();
    *known = Some((Instant::now(), state.clone()));
    state
}

fn set_hotspot(on: bool) -> Result<(), String> {
    let manager = tethering().ok().flatten().ok_or("There is no internet connection to share")?;
    let op = if on { manager.StartTetheringAsync() } else { manager.StopTetheringAsync() };
    let result = op.and_then(|op| op.get()).map_err(|e| e.message().to_string())?;
    match result.Status() {
        Ok(TetheringOperationStatus::Success) => Ok(()),
        Ok(TetheringOperationStatus::WiFiDeviceOff) => Err("Turn on Wi-Fi first".into()),
        _ => Err(result
            .AdditionalErrorMessage()
            .map(|m| m.to_string())
            .ok()
            .filter(|m| !m.is_empty())
            .unwrap_or_else(|| "Windows couldn't change the hotspot".into())),
    }
}

/// Copy the hotspot's password, for the phone that wants to join. No clipboard history keeps it.
#[tauri::command]
pub async fn copy_hotspot_password() -> Result<(), String> {
    let password = blocking(|| {
        let manager = tethering().ok().flatten()?;
        manager.GetCurrentAccessPointConfiguration().and_then(|c| c.Passphrase()).ok().map(|p| p.to_string())
    })
    .await?;
    crate::clipboard::copy_code(password.ok_or("The hotspot has no password to copy")?)
}

// --- Airplane mode ---------------------------------------------------------------

/// What was on when airplane mode was switched on, to bring back.
static WAS_ON: Mutex<Vec<RadioKind>> = Mutex::new(Vec::new());

/// Windows has no call for its own airplane switch, so this turns the radios
/// themselves off and on; Windows shows airplane mode once all are off.
fn set_airplane(on: bool) -> Result<(), String> {
    let mut was_on = WAS_ON.lock().map_err(|e| e.to_string())?;
    let radios = radios();
    if on {
        *was_on = radios.iter().filter(|r| r.State().ok() == Some(RadioState::On)).filter_map(|r| r.Kind().ok()).collect();
    }
    let target = if on { RadioState::Off } else { RadioState::On };
    for radio in &radios {
        // Without a memory of it (it was on before FLOAT started) all of them come back.
        if on || was_on.is_empty() || radio.Kind().is_ok_and(|k| was_on.contains(&k)) {
            radio.SetStateAsync(target).and_then(|op| op.get()).map_err(|e| e.message().to_string())?;
        }
    }
    if !on {
        was_on.clear();
    }
    Ok(())
}

fn airplane() -> bool {
    let radios = radios();
    !radios.is_empty() && radios.iter().all(|r| r.State().ok() != Some(RadioState::On))
}

// --- Stay awake ------------------------------------------------------------------

/// The open request that keeps the screen on, as a plain integer.
static AWAKE: Mutex<Option<isize>> = Mutex::new(None);

fn set_awake(on: bool) -> Result<(), String> {
    let mut request = AWAKE.lock().map_err(|e| e.to_string())?;
    let kinds = [PowerRequestDisplayRequired, PowerRequestSystemRequired];
    unsafe {
        if on && request.is_none() {
            // Named, so `powercfg /requests` says who keeps the PC up.
            let reason = REASON_CONTEXT {
                Version: POWER_REQUEST_CONTEXT_VERSION,
                Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING,
                Reason: REASON_CONTEXT_0 { SimpleReasonString: PWSTR(w!("Stay awake is on in FLOAT").as_ptr() as *mut _) },
            };
            let handle = PowerCreateRequest(&reason).map_err(|e| e.message().to_string())?;
            for kind in kinds {
                PowerSetRequest(handle, kind);
            }
            *request = Some(handle.0);
        } else if let Some(handle) = request.filter(|_| !on) {
            for kind in kinds {
                PowerClearRequest(HANDLE(handle), kind);
            }
            windows::Win32::Foundation::CloseHandle(HANDLE(handle));
            *request = None;
        }
    }
    Ok(())
}

// --- State -----------------------------------------------------------------------

fn dark() -> bool {
    let (mut light, mut size) = (1u32, 4u32);
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            &HSTRING::from(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"),
            w!("AppsUseLightTheme"),
            RRF_RT_REG_DWORD,
            None,
            Some(&mut light as *mut u32 as *mut _),
            Some(&mut size),
        )
    };
    status == ERROR_SUCCESS && light == 0
}

pub fn read(fresh: bool) -> QuickState {
    QuickState { hotspot: hotspot(fresh), airplane: airplane(), dark: dark(), night: crate::nightlight::state(), awake: AWAKE.lock().is_ok_and(|r| r.is_some()) }
}

#[tauri::command]
pub async fn get_quick() -> Result<QuickState, String> {
    blocking(|| read(true)).await
}

/// Flip one of them; returns the new state, or why Windows wouldn't.
#[tauri::command]
pub async fn set_quick(app: AppHandle, name: String, on: bool) -> Result<QuickState, String> {
    if name == "dark" {
        crate::syscmd::system_command(if on { "dark" } else { "light" }.into()).await?;
    }
    let state = blocking(move || {
        match name.as_str() {
            "hotspot" => set_hotspot(on),
            "airplane" => set_airplane(on),
            "awake" => set_awake(on),
            "night" => crate::nightlight::set(on),
            "dark" => Ok(()),
            _ => Err("unknown control".into()),
        }
        .map(|()| read(true))
    })
    .await??;
    let _ = app.emit("quick-changed", state.clone());
    Ok(state)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stays_awake_until_told_otherwise() {
        let awake = || AWAKE.lock().unwrap().is_some();
        set_awake(true).unwrap();
        set_awake(true).unwrap();
        assert!(awake());
        set_awake(false).unwrap();
        assert!(!awake());
    }

    /// Reads (never changes) this PC's hotspot, radios and theme.
    #[test]
    #[ignore = "reads real hardware"]
    fn reads_quick_state() {
        let state = read(true);
        println!("hotspot={:?} airplane={} dark={}", state.hotspot.map(|h| (h.on, h.clients, h.name.len())), state.airplane, state.dark);
    }
}
