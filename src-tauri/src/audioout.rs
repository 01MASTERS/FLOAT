//! What the volume flyout of the system tray offers: which device plays sound,
//! its spatial sound, and a volume for each app.
//!
//! Windows has no documented way to change the default device. IPolicyConfig is
//! what its own Sound settings use, unchanged since Windows 7, and what every
//! device switcher relies on.

use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;
use windows::Media::Audio::{SetDefaultSpatialAudioFormatStatus, SpatialAudioDeviceConfiguration, SpatialAudioFormatSubtype};
use windows::Media::Devices::{AudioDeviceRole, MediaDevice};
use windows::core::{interface, ComInterface, Interface, IUnknown, IUnknown_Vtbl, GUID, HRESULT, HSTRING, PCWSTR};
use windows::Win32::Devices::Properties::DEVPKEY_Device_FriendlyName;
use windows::Win32::Foundation::S_OK;
use windows::Win32::Media::Audio::{
    eCommunications, eConsole, eMultimedia, eRender, AudioSessionStateExpired, IAudioSessionControl2, IAudioSessionManager2,
    IMMDeviceEnumerator, ISimpleAudioVolume, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
};
use windows::Win32::System::Com::StructuredStorage::PropVariantClear;
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_ALL, COINIT_MULTITHREADED, STGM_READ};
use windows::Win32::UI::Shell::PropertiesSystem::{PropVariantToStringAlloc, PROPERTYKEY};
use windows::Win32::UI::Shell::{IShellItem2, SHCreateItemFromParsingName};

const POLICY_CONFIG_CLIENT: GUID = GUID::from_u128(0x870af99c_171d_4f9e_af0d_e63df40c2bc9);

/// Only the last method here is called; the others hold its place in the table.
#[interface("f8679f50-850a-41cf-9c72-430f290290c8")]
unsafe trait IPolicyConfig: IUnknown {
    fn get_mix_format(&self) -> HRESULT;
    fn get_device_format(&self) -> HRESULT;
    fn reset_device_format(&self) -> HRESULT;
    fn set_device_format(&self) -> HRESULT;
    fn get_processing_period(&self) -> HRESULT;
    fn set_processing_period(&self) -> HRESULT;
    fn get_share_mode(&self) -> HRESULT;
    fn set_share_mode(&self) -> HRESULT;
    fn get_property_value(&self) -> HRESULT;
    fn set_property_value(&self) -> HRESULT;
    fn set_default_endpoint(&self, device: PCWSTR, role: i32) -> HRESULT;
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioOutput {
    id: String,
    name: String,
    is_default: bool,
}

fn list() -> windows::core::Result<Vec<AudioOutput>> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let id_of = |device: &windows::Win32::Media::Audio::IMMDevice| -> windows::core::Result<String> {
            let raw = device.GetId()?;
            let id = raw.to_string().unwrap_or_default();
            CoTaskMemFree(Some(raw.0 as _));
            Ok(id)
        };
        // Fails when nothing can play sound.
        let current = enumerator.GetDefaultAudioEndpoint(eRender, eConsole).and_then(|d| id_of(&d)).unwrap_or_default();
        let devices = enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;
        let key = PROPERTYKEY { fmtid: DEVPKEY_Device_FriendlyName.fmtid, pid: DEVPKEY_Device_FriendlyName.pid };
        let mut out = Vec::new();
        for i in 0..devices.GetCount()? {
            let device = devices.Item(i)?;
            let id = id_of(&device)?;
            let mut value = device.OpenPropertyStore(STGM_READ)?.GetValue(&key)?;
            let name = PropVariantToStringAlloc(&value).map(|raw| {
                let name = raw.to_string().unwrap_or_default();
                CoTaskMemFree(Some(raw.0 as _));
                name
            });
            let _ = PropVariantClear(&mut value);
            out.push(AudioOutput { is_default: id == current, id, name: name? });
        }
        Ok(out)
    }
}

fn set_default(id: &str) -> windows::core::Result<()> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let client: IUnknown = CoCreateInstance(&POLICY_CONFIG_CLIENT, None, CLSCTX_ALL)?;
        let config: IPolicyConfig = client.cast()?;
        let id = HSTRING::from(id);
        // Calls too, like the tray does.
        for role in [eConsole, eMultimedia, eCommunications] {
            config.set_default_endpoint(PCWSTR(id.as_ptr()), role.0).ok()?;
        }
        Ok(())
    }
}

/// The id of Windows' own sounds in the mixer; every other id is a program's path.
const SYSTEM_SOUNDS: &str = "system";

/// Everything that can make sound on the default device: whose it is, and its volume.
pub fn sessions() -> windows::core::Result<Vec<(String, ISimpleAudioVolume)>> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let manager: IAudioSessionManager2 =
            enumerator.GetDefaultAudioEndpoint(eRender, eConsole)?.Activate(CLSCTX_ALL, None)?;
        let found = manager.GetSessionEnumerator()?;
        let mut out = Vec::new();
        for i in 0..found.GetCount()? {
            // An app may be closing: the others still count.
            let Ok(control) = found.GetSession(i).and_then(|s| s.cast::<IAudioSessionControl2>()) else { continue };
            if control.GetState() == Ok(AudioSessionStateExpired) {
                continue;
            }
            // Through the table: "no" is a success code too, which the wrapper drops.
            let id = if (control.vtable().IsSystemSoundsSession)(control.as_raw()) == S_OK {
                Some(SYSTEM_SOUNDS.to_string())
            } else {
                control.GetProcessId().ok().and_then(crate::media::process_path)
            };
            if let (Some(id), Ok(volume)) = (id, control.cast()) {
                out.push((id, volume));
            }
        }
        Ok(out)
    }
}

#[derive(Serialize)]
pub struct MixerApp {
    id: String,
    name: String,
    /// 0.0 ..= 1.0
    level: f32,
    muted: bool,
}

/// "Google Chrome" for ...\\chrome.exe: the description in the program, or its file name.
pub fn program_name(path: &str) -> String {
    static NAMES: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);
    /// PKEY_FileDescription
    const DESCRIPTION: PROPERTYKEY = PROPERTYKEY { fmtid: GUID::from_u128(0x0cef7d53_fa64_11d1_a203_0000f81fedee), pid: 3 };
    let mut names = NAMES.lock().unwrap();
    let names = names.get_or_insert_with(HashMap::new);
    if let Some(name) = names.get(path) {
        return name.clone();
    }
    let described = unsafe {
        SHCreateItemFromParsingName::<_, _, IShellItem2>(&HSTRING::from(path), None).and_then(|item| item.GetString(&DESCRIPTION)).ok().map(|raw| {
            let name = raw.to_string().unwrap_or_default();
            CoTaskMemFree(Some(raw.0 as _));
            name.trim().to_string()
        })
    };
    let file = path.rsplit('\\').next().unwrap_or(path);
    let name = described.filter(|n| !n.is_empty()).unwrap_or_else(|| file.strip_suffix(".exe").unwrap_or(file).to_string());
    names.insert(path.to_string(), name.clone());
    name
}

/// One entry per app, Windows' own sounds first.
fn mixer() -> windows::core::Result<Vec<MixerApp>> {
    let mut apps: Vec<MixerApp> = Vec::new();
    for (id, volume) in sessions()? {
        if apps.iter().any(|a| a.id == id) {
            continue;
        }
        let (level, muted) = unsafe { (volume.GetMasterVolume()?, volume.GetMute()?.as_bool()) };
        let name = if id == SYSTEM_SOUNDS { "System sounds".into() } else { program_name(&id) };
        apps.push(MixerApp { id, name, level, muted });
    }
    apps.sort_by_key(|a| (a.id != SYSTEM_SOUNDS, a.name.to_lowercase()));
    Ok(apps)
}

fn set_app(id: &str, level: Option<f32>, muted: Option<bool>) -> windows::core::Result<()> {
    // An app can have several streams: all of them follow.
    for (_, volume) in sessions()?.into_iter().filter(|(found, _)| found == id) {
        unsafe {
            if let Some(level) = level {
                volume.SetMasterVolume(level.clamp(0.0, 1.0), std::ptr::null())?;
            }
            if let Some(muted) = muted {
                volume.SetMute(muted, std::ptr::null())?;
            }
        }
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpatialFormat {
    /// "" for off.
    id: String,
    name: &'static str,
    is_active: bool,
}

const NO_FORMAT: &str = "{00000000-0000-0000-0000-000000000000}";

fn spatial_device() -> windows::core::Result<SpatialAudioDeviceConfiguration> {
    SpatialAudioDeviceConfiguration::GetForDeviceId(&MediaDevice::GetDefaultAudioRenderId(AudioDeviceRole::Default)?)
}

/// Off, Windows Sonic (part of Windows), and whichever other format is on.
/// Windows calls Dolby's and DTS's supported even when their apps aren't
/// installed, so offering those would only lead to an error.
fn spatial() -> windows::core::Result<Vec<SpatialFormat>> {
    let device = spatial_device()?;
    if !device.IsSpatialAudioSupported()? {
        return Ok(Vec::new());
    }
    let current = device.DefaultSpatialAudioFormat()?;
    let known = [
        (SpatialAudioFormatSubtype::WindowsSonic(), "Windows Sonic"),
        (SpatialAudioFormatSubtype::DolbyAtmosForHeadphones(), "Dolby Atmos"),
        (SpatialAudioFormatSubtype::DolbyAtmosForSpeakers(), "Dolby Atmos"),
        (SpatialAudioFormatSubtype::DTSHeadphoneX(), "DTS Headphone:X"),
        (SpatialAudioFormatSubtype::DTSXUltra(), "DTS:X Ultra"),
    ];
    let sonic = SpatialAudioFormatSubtype::WindowsSonic()?;
    let mut out: Vec<SpatialFormat> = known
        .into_iter()
        .filter_map(|(id, name)| Some((id.ok()?, name)))
        .filter(|(id, _)| *id == current || (*id == sonic && device.IsSpatialAudioFormatSupported(id).unwrap_or(false)))
        .map(|(id, name)| SpatialFormat { is_active: id == current, id: id.to_string(), name })
        .collect();
    out.insert(0, SpatialFormat { id: String::new(), name: "Off", is_active: !out.iter().any(|f| f.is_active) });
    Ok(out)
}

fn set_spatial(id: &str) -> Result<(), String> {
    let device = spatial_device().map_err(|e| e.message().to_string())?;
    // Windows doesn't document what "off" is called.
    let names = if id.is_empty() { vec![NO_FORMAT, ""] } else { vec![id] };
    for name in names {
        let status = device
            .SetDefaultSpatialAudioFormatAsync(&HSTRING::from(name))
            .and_then(|op| op.get())
            .and_then(|result| result.Status());
        if status == Ok(SetDefaultSpatialAudioFormatStatus::Succeeded) {
            return Ok(());
        }
    }
    Err("Windows didn't allow that. Try More volume settings.".into())
}

/// The volume of each app that can make sound right now.
#[tauri::command]
pub async fn audio_mixer() -> Result<Vec<MixerApp>, String> {
    blocking(mixer).await
}

#[tauri::command]
pub async fn set_app_volume(id: String, level: Option<f32>, muted: Option<bool>) -> Result<(), String> {
    blocking(move || set_app(&id, level, muted)).await
}

#[tauri::command]
pub async fn spatial_formats() -> Result<Vec<SpatialFormat>, String> {
    blocking(spatial).await
}

#[tauri::command]
pub async fn set_spatial_format(id: String) -> Result<Vec<SpatialFormat>, String> {
    tauri::async_runtime::spawn_blocking(move || set_spatial(&id)).await.map_err(|e| e.to_string())??;
    blocking(spatial).await
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> windows::core::Result<T> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?.map_err(|e| e.message().to_string())
}

/// Devices that can play sound right now.
#[tauri::command]
pub async fn audio_outputs() -> Result<Vec<AudioOutput>, String> {
    blocking(list).await
}

/// Play everything through this device from now on; returns the new list.
#[tauri::command]
pub async fn set_audio_output(id: String) -> Result<Vec<AudioOutput>, String> {
    blocking(move || {
        // Only a device from the list: Windows accepts unknown ids without a word.
        if list()?.iter().any(|o| o.id == id) {
            set_default(&id)?;
        }
        list()
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Reads the real mixer; sets one app's volume to what it already is.
    #[test]
    fn reads_the_mixer() {
        let apps = mixer().unwrap();
        for a in &apps {
            println!("{} {:.2} {} {}", a.name, a.level, a.muted, a.id);
        }
        // Nothing may be playing.
        let Some(app) = apps.first() else { return };
        set_app(&app.id, Some(app.level), None).unwrap();
        let after = mixer().unwrap();
        assert!((after.iter().find(|a| a.id == app.id).unwrap().level - app.level).abs() < 0.01);
    }

    /// Reads the real device; sets the format it already has.
    #[test]
    fn keeps_the_spatial_format() {
        let formats = spatial().unwrap();
        println!("{:?}", formats.iter().map(|f| (f.name, f.is_active)).collect::<Vec<_>>());
        if let Some(active) = formats.iter().find(|f| f.is_active && !f.id.is_empty()) {
            set_spatial(&active.id).unwrap();
            assert!(spatial().unwrap().iter().any(|f| f.id == active.id && f.is_active));
        }
    }

    /// Sets the current default again, exercising the undocumented call
    /// without changing anything.
    #[test]
    fn keeps_the_default_output() {
        let default = || list().unwrap().into_iter().find(|o| o.is_default);
        let before = default().expect("a default output");
        assert!(!before.name.is_empty());
        set_default(&before.id).unwrap();
        assert_eq!(default().unwrap().id, before.id);
    }
}
