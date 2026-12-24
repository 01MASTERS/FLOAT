//! Wi-Fi and Bluetooth: radio state and toggles, the connected network and
//! connected Bluetooth devices. Polled on its own thread; WinRT calls use
//! blocking `.get()` so nothing non-Send crosses an await.

use serde::Serialize;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use windows::Devices::Bluetooth::{BluetoothConnectionStatus, BluetoothDevice, BluetoothLEDevice};
use windows::Devices::Enumeration::DeviceInformation;
use windows::core::HSTRING;
use windows::Devices::Radios::{Radio, RadioAccessStatus, RadioKind, RadioState};
use windows::Devices::WiFi::{WiFiAccessStatus, WiFiAdapter, WiFiConnectionStatus, WiFiReconnectionKind};
use windows::Networking::Connectivity::{NetworkAuthenticationType, NetworkInformation};
use windows::Security::Credentials::PasswordCredential;
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

const POLL_EVERY: Duration = Duration::from_secs(3);

#[derive(Clone, PartialEq, Serialize, Default)]
pub struct WifiState {
    /// The machine has a Wi-Fi radio FLOAT may control.
    available: bool,
    on: bool,
    ssid: Option<String>,
    /// 0..=5 signal bars, when connected over Wi-Fi.
    signal: Option<u8>,
}

#[derive(Clone, PartialEq, Serialize, Default)]
pub struct BluetoothState {
    available: bool,
    on: bool,
    /// Names of connected (classic) Bluetooth devices.
    devices: Vec<String>,
}

#[derive(Clone, PartialEq, Serialize, Default)]
pub struct ConnectivityState {
    wifi: WifiState,
    bluetooth: BluetoothState,
    /// Name of the internet connection when it isn't Wi-Fi (e.g. Ethernet).
    wired: Option<String>,
}

#[derive(Clone, Serialize)]
struct BluetoothDeviceEvent {
    name: String,
    connected: bool,
}

fn com_init() {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
}

/// Listing radios is slow, and they rarely come or go (a USB dongle), so the
/// list is reused for a while; each Radio still reports its live state.
const RADIOS_FOR: Duration = Duration::from_secs(30);
static RADIOS: Mutex<Option<(Instant, Vec<Radio>)>> = Mutex::new(None);

fn radio(kind: RadioKind) -> Option<Radio> {
    let mut cache = RADIOS.lock().ok()?;
    if cache.as_ref().map_or(true, |(at, _)| at.elapsed() >= RADIOS_FOR) {
        let radios = Radio::GetRadiosAsync().ok()?.get().ok()?;
        *cache = Some((Instant::now(), radios.into_iter().collect()));
    }
    let (_, radios) = cache.as_ref()?;
    radios.iter().find(|r| r.Kind().ok() == Some(kind)).cloned()
}

fn radio_on(kind: RadioKind) -> (bool, bool) {
    match radio(kind) {
        Some(r) => (true, r.State().ok() == Some(RadioState::On)),
        None => (false, false),
    }
}

fn read_network() -> (Option<String>, Option<u8>, Option<String>) {
    let Ok(profile) = NetworkInformation::GetInternetConnectionProfile() else {
        return (None, None, None);
    };
    if profile.IsWlanConnectionProfile().unwrap_or(false) {
        let ssid = profile
            .WlanConnectionProfileDetails()
            .and_then(|d| d.GetConnectedSsid())
            .map(|s| s.to_string())
            .ok()
            .filter(|s| !s.is_empty());
        let signal = profile.GetSignalBars().and_then(|b| b.Value()).ok();
        (ssid, signal, None)
    } else {
        let name = profile.ProfileName().map(|s| s.to_string()).ok().filter(|s| !s.is_empty());
        (None, None, name)
    }
}

fn connected_bluetooth_devices() -> Vec<String> {
    let devices = (|| -> windows::core::Result<Vec<String>> {
        let selector = BluetoothDevice::GetDeviceSelectorFromConnectionStatus(BluetoothConnectionStatus::Connected)?;
        let found = DeviceInformation::FindAllAsyncAqsFilter(&selector)?.get()?;
        Ok(found.into_iter().filter_map(|d| d.Name().ok()).map(|n| n.to_string()).collect())
    })();
    let mut devices = devices.unwrap_or_default();
    devices.sort();
    devices
}

fn read_state() -> ConnectivityState {
    let (wifi_available, wifi_on) = radio_on(RadioKind::WiFi);
    let (bt_available, bt_on) = radio_on(RadioKind::Bluetooth);
    let (ssid, signal, wired) = read_network();
    ConnectivityState {
        wifi: WifiState { available: wifi_available, on: wifi_on, ssid, signal },
        bluetooth: BluetoothState {
            available: bt_available,
            on: bt_on,
            devices: if bt_on { connected_bluetooth_devices() } else { Vec::new() },
        },
        wired,
    }
}

fn run(app: AppHandle) {
    com_init();
    // Ask once up front; desktop apps are normally allowed.
    if let Ok(op) = Radio::RequestAccessAsync() {
        let _ = op.get();
    }
    let mut state = read_state();
    loop {
        std::thread::sleep(POLL_EVERY);
        let next = read_state();
        if next == state {
            continue;
        }
        for name in next.bluetooth.devices.iter().filter(|d| !state.bluetooth.devices.contains(d)) {
            let _ = app.emit("bluetooth-device", BluetoothDeviceEvent { name: name.clone(), connected: true });
        }
        for name in state.bluetooth.devices.iter().filter(|d| !next.bluetooth.devices.contains(d)) {
            let _ = app.emit("bluetooth-device", BluetoothDeviceEvent { name: name.clone(), connected: false });
        }
        let _ = app.emit("connectivity-changed", next.clone());
        state = next;
    }
}

pub fn init(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    std::thread::Builder::new()
        .name("connectivity".into())
        .spawn(move || run(handle))?;
    Ok(())
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        com_init();
        f()
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_connectivity() -> Result<ConnectivityState, String> {
    blocking(read_state).await
}

/// Turn the Wi-Fi or Bluetooth radio on or off; returns the new state.
#[tauri::command]
pub async fn set_radio(app: AppHandle, kind: String, on: bool) -> Result<ConnectivityState, String> {
    let state = blocking(move || -> Result<ConnectivityState, String> {
        let kind = match kind.as_str() {
            "wifi" => RadioKind::WiFi,
            "bluetooth" => RadioKind::Bluetooth,
            _ => return Err(format!("unknown radio {kind}")),
        };
        let radio = radio(kind).ok_or("radio not available")?;
        let target = if on { RadioState::On } else { RadioState::Off };
        let status = radio.SetStateAsync(target).and_then(|op| op.get()).map_err(|e| e.to_string())?;
        if status != RadioAccessStatus::Allowed {
            return Err("Windows did not allow changing this radio".into());
        }
        Ok(read_state())
    })
    .await??;
    let _ = app.emit("connectivity-changed", state.clone());
    Ok(state)
}

fn settings_page_uri(page: &str) -> Result<String, String> {
    const PAGES: [&str; 7] =
        ["network-wifi", "bluetooth", "sound", "quiethours", "batterysaver", "notifications", "privacy-notifications"];
    if PAGES.contains(&page) {
        Ok(format!("ms-settings:{page}"))
    } else {
        Err("unknown settings page".into())
    }
}

/// Open a Windows Settings page. Only known pages are allowed.
#[tauri::command]
pub fn open_settings_page(page: String) -> Result<(), String> {
    let uri = settings_page_uri(&page)?;
    std::process::Command::new("explorer")
        .arg(uri)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

// --- Wi-Fi networks ------------------------------------------------------------

#[derive(Clone, Serialize)]
pub struct WifiNetwork {
    ssid: String,
    /// 0..=5
    signal: u8,
    secured: bool,
    connected: bool,
}

fn wifi_adapter() -> Result<WiFiAdapter, String> {
    let access = WiFiAdapter::RequestAccessAsync().and_then(|op| op.get()).map_err(|e| e.to_string())?;
    if access != WiFiAccessStatus::Allowed {
        return Err("Windows has not allowed FLOAT to see Wi-Fi networks (check Location and Wi-Fi privacy settings)".into());
    }
    let adapters = WiFiAdapter::FindAllAdaptersAsync().and_then(|op| op.get()).map_err(|e| e.to_string())?;
    let first = adapters.into_iter().next();
    first.ok_or_else(|| "no Wi-Fi adapter".to_string())
}

fn list_networks(adapter: &WiFiAdapter) -> Vec<WifiNetwork> {
    let connected_ssid = read_network().0;
    let mut best: Vec<WifiNetwork> = Vec::new();
    let Ok(networks) = adapter.NetworkReport().and_then(|r| r.AvailableNetworks()) else {
        return best;
    };
    for network in networks {
        let ssid = network.Ssid().map(|s| s.to_string()).unwrap_or_default();
        if ssid.is_empty() {
            continue; // hidden networks
        }
        let signal = network.SignalBars().unwrap_or(0);
        let secured = network
            .SecuritySettings()
            .and_then(|s| s.NetworkAuthenticationType())
            .map(|t| t != NetworkAuthenticationType::Open80211 && t != NetworkAuthenticationType::None)
            .unwrap_or(true);
        // Access points sharing an SSID collapse into the strongest one.
        match best.iter_mut().find(|n| n.ssid == ssid) {
            Some(existing) => existing.signal = existing.signal.max(signal),
            None => best.push(WifiNetwork {
                connected: connected_ssid.as_deref() == Some(ssid.as_str()),
                ssid,
                signal,
                secured,
            }),
        }
    }
    best.sort_by(|a, b| b.connected.cmp(&a.connected).then(b.signal.cmp(&a.signal)).then(a.ssid.cmp(&b.ssid)));
    best
}

/// Nearby Wi-Fi networks, strongest first. `rescan` asks the adapter to scan
/// first (takes a few seconds); otherwise the last report is returned.
#[tauri::command]
pub async fn wifi_networks(rescan: bool) -> Result<Vec<WifiNetwork>, String> {
    blocking(move || {
        let adapter = wifi_adapter()?;
        if rescan {
            let _ = adapter.ScanAsync().and_then(|op| op.get());
        }
        Ok(list_networks(&adapter))
    })
    .await?
}

/// Join a network. Without a password this works for open networks and ones
/// Windows already has a profile for; otherwise it returns "password-required".
#[tauri::command]
pub async fn wifi_connect(app: AppHandle, ssid: String, password: Option<String>) -> Result<ConnectivityState, String> {
    let state = blocking(move || -> Result<ConnectivityState, String> {
        let adapter = wifi_adapter()?;
        let network = adapter
            .NetworkReport()
            .and_then(|r| r.AvailableNetworks())
            .map_err(|e| e.to_string())?
            .into_iter()
            .filter(|n| n.Ssid().map(|s| s.to_string() == ssid).unwrap_or(false))
            .max_by_key(|n| n.SignalBars().unwrap_or(0))
            .ok_or("network is no longer in range")?;

        let result = match password.filter(|p| !p.is_empty()) {
            Some(password) => {
                let credential = PasswordCredential::new().map_err(|e| e.to_string())?;
                credential.SetPassword(&HSTRING::from(password)).map_err(|e| e.to_string())?;
                adapter.ConnectWithPasswordCredentialAsync(&network, WiFiReconnectionKind::Automatic, &credential)
            }
            None => adapter.ConnectAsync(&network, WiFiReconnectionKind::Automatic),
        }
        .and_then(|op| op.get())
        .map_err(|e| e.to_string())?;

        match result.ConnectionStatus().map_err(|e| e.to_string())? {
            WiFiConnectionStatus::Success => Ok(read_state()),
            WiFiConnectionStatus::Timeout => Err("Timed out connecting".into()),
            WiFiConnectionStatus::AccessRevoked => Err("Access was revoked".into()),
            WiFiConnectionStatus::NetworkNotAvailable => Err("Network is not available".into()),
            WiFiConnectionStatus::UnsupportedAuthenticationProtocol => {
                Err("This security type is not supported here".into())
            }
            // InvalidCredential, or no saved profile for a secured network.
            _ => Err("password-required".into()),
        }
    })
    .await??;
    let _ = app.emit("connectivity-changed", state.clone());
    Ok(state)
}

// --- Bluetooth devices ---------------------------------------------------------

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BluetoothDeviceInfo {
    name: String,
    address: String,
    connected: bool,
    device_type: String,
    battery: Option<u8>,
}

fn format_bt_address(addr: u64) -> String {
    let b = addr.to_be_bytes();
    format!("{:02X}:{:02X}:{:02X}:{:02X}:{:02X}:{:02X}", b[2], b[3], b[4], b[5], b[6], b[7])
}

fn parse_bt_address(addr: &str) -> Option<u64> {
    let hex: String = addr.chars().filter(|c| c.is_ascii_hexdigit()).collect();
    if hex.len() != 12 {
        return None;
    }
    u64::from_str_radix(&hex, 16).ok()
}

fn infer_device_type(name: &str, cod_major: Option<u32>, cod_minor: Option<u32>) -> String {
    let lower = name.to_lowercase();
    if ["headphones", "headset", "earphone", "earbud", "airpod", "buds", "wh-", "wf-", "freebuds", "soundcore"]
        .iter()
        .any(|k| lower.contains(k))
    {
        return "headphones".to_string();
    }
    if ["speaker", "jbl", "bose", "soundbar", "boom", "homepod"].iter().any(|k| lower.contains(k)) {
        return "speaker".to_string();
    }
    if ["keyboard", "keychron", "mx keys"].iter().any(|k| lower.contains(k)) {
        return "keyboard".to_string();
    }
    if ["mouse", "trackpad", "mx master", "logi"].iter().any(|k| lower.contains(k)) {
        return "mouse".to_string();
    }
    if ["xbox", "dualsense", "dualshock", "controller", "gamepad", "joy-con"].iter().any(|k| lower.contains(k)) {
        return "controller".to_string();
    }
    if ["phone", "iphone", "pixel", "galaxy s", "galaxy z", "oneplus"].iter().any(|k| lower.contains(k)) {
        return "phone".to_string();
    }
    match cod_major {
        Some(4) => match cod_minor {
            Some(5) | Some(6) => "speaker".to_string(),
            _ => "headphones".to_string(),
        },
        Some(5) => match cod_minor {
            Some(m) if (m & 0x30) == 0x10 => "keyboard".to_string(),
            Some(m) if (m & 0x30) == 0x20 => "mouse".to_string(),
            _ => "controller".to_string(),
        },
        Some(2) => "phone".to_string(),
        _ => "other".to_string(),
    }
}

fn list_paired_bluetooth() -> Vec<BluetoothDeviceInfo> {
    let battery_levels = crate::btbattery::levels();
    let find_battery = |name: &str| -> Option<u8> {
        let lower = name.trim().to_lowercase();
        battery_levels
            .iter()
            .find(|(n, _)| n.to_lowercase().starts_with(&lower))
            .map(|(_, pct)| *pct)
    };

    let mut devices = Vec::new();
    let found = BluetoothDevice::GetDeviceSelectorFromPairingState(true)
        .and_then(|selector| DeviceInformation::FindAllAsyncAqsFilter(&selector))
        .and_then(|op| op.get());
    if let Ok(found) = found {
        for info in found {
            let name = info.Name().map(|n| n.to_string()).unwrap_or_default();
            if name.is_empty() {
                continue;
            }
            let Ok(id) = info.Id() else { continue };
            let bt = BluetoothDevice::FromIdAsync(&id).and_then(|op| op.get()).ok();
            let (connected, address, cod_major, cod_minor) = match bt {
                Some(ref d) => {
                    let conn = d
                        .ConnectionStatus()
                        .map(|s| s == BluetoothConnectionStatus::Connected)
                        .unwrap_or(false);
                    let addr = d.BluetoothAddress().map(format_bt_address).unwrap_or_default();
                    let cod = d.ClassOfDevice().ok();
                    let major = cod.as_ref().and_then(|c| c.MajorClass().ok()).map(|m| m.0 as u32);
                    let minor = cod.as_ref().and_then(|c| c.MinorClass().ok()).map(|m| m.0 as u32);
                    (conn, addr, major, minor)
                }
                None => (false, String::new(), None, None),
            };
            let device_type = infer_device_type(&name, cod_major, cod_minor);
            let battery = if connected { find_battery(&name) } else { None };
            devices.push(BluetoothDeviceInfo { name, address, connected, device_type, battery });
        }
    }
    // Most newer mice, keyboards and pens are Bluetooth Low Energy, which
    // Windows lists separately. Dual-mode devices keep their classic entry.
    let found = BluetoothLEDevice::GetDeviceSelectorFromPairingState(true)
        .and_then(|selector| DeviceInformation::FindAllAsyncAqsFilter(&selector))
        .and_then(|op| op.get());
    for info in found.into_iter().flatten() {
        let name = info.Name().map(|n| n.to_string()).unwrap_or_default();
        let Some(device) = info.Id().and_then(|id| BluetoothLEDevice::FromIdAsync(&id)).and_then(|op| op.get()).ok() else {
            continue;
        };
        let address = device.BluetoothAddress().map(format_bt_address).unwrap_or_default();
        if name.is_empty() || devices.iter().any(|d: &BluetoothDeviceInfo| d.address == address || d.name == name) {
            continue;
        }
        let connected = device.ConnectionStatus().is_ok_and(|s| s == BluetoothConnectionStatus::Connected);
        let device_type = infer_device_type(&name, None, None);
        let battery = if connected { find_battery(&name) } else { None };
        devices.push(BluetoothDeviceInfo { name, address, connected, device_type, battery });
    }
    devices.sort_by(|a, b| b.connected.cmp(&a.connected).then(a.name.cmp(&b.name)));
    devices
}

/// Paired Bluetooth devices, connected ones first, with device type and battery.
#[tauri::command]
pub async fn bluetooth_devices() -> Result<Vec<BluetoothDeviceInfo>, String> {
    blocking(list_paired_bluetooth).await
}

/// Official ksmedia.h KSPROPSETID_BtAudio ({7FA06C40-B8F6-4C7E-8556-E8C33A12E54D}).
const KSPROPSETID_BT_AUDIO: windows::core::GUID =
    windows::core::GUID::from_u128(0x7fa06c40_b8f6_4c7e_8556_e8c33a12e54d);
const KSPROPERTY_ONESHOT_RECONNECT: u32 = 0;
const KSPROPERTY_ONESHOT_DISCONNECT: u32 = 1;

const A2DP_SINK_GUID: windows::core::GUID =
    windows::core::GUID::from_u128(0x0000110b_0000_1000_8000_00805f9b34fb);
const HANDSFREE_GUID: windows::core::GUID =
    windows::core::GUID::from_u128(0x0000111e_0000_1000_8000_00805f9b34fb);
const HEADSET_GUID: windows::core::GUID =
    windows::core::GUID::from_u128(0x00001108_0000_1000_8000_00805f9b34fb);

/// Send KSPROPERTY_ONESHOT_RECONNECT / DISCONNECT to every Bluetooth audio
/// endpoint matching `name` or `mac_hex`. Returns how many endpoints responded.
fn trigger_bt_audio_ks(name: &str, mac_hex: &str, connect: bool) -> usize {
    use windows::core::{ComInterface, GUID};
    use windows::Win32::Media::Audio::{
        eAll, IDeviceTopology, IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
        DEVICE_STATE_UNPLUGGED,
    };
    use windows::Win32::Media::KernelStreaming::{
        IKsControl, KSIDENTIFIER, KSIDENTIFIER_0, KSIDENTIFIER_0_0, KSPROPERTY_TYPE_GET,
        KSPROPERTY_TYPE_SET,
    };
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL, STGM_READ};
    use windows::Win32::UI::Shell::PropertiesSystem::PROPERTYKEY;

    const FRIENDLY_NAME_KEY: PROPERTYKEY = PROPERTYKEY {
        fmtid: GUID::from_u128(0xa45c254e_df1c_4efd_8020_67d146a850e0),
        pid: 14,
    };

    let name_lower = name.trim().to_lowercase();
    let mac_lower = mac_hex.to_lowercase();
    let prop_id = if connect { KSPROPERTY_ONESHOT_RECONNECT } else { KSPROPERTY_ONESHOT_DISCONNECT };
    let mut fired = 0usize;

    unsafe {
        let Ok(enumerator): windows::core::Result<IMMDeviceEnumerator> =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
        else {
            return 0;
        };
        let Ok(collection) =
            enumerator.EnumAudioEndpoints(eAll, DEVICE_STATE_ACTIVE | DEVICE_STATE_UNPLUGGED)
        else {
            return 0;
        };
        let count = collection.GetCount().unwrap_or(0);
        for idx in 0..count {
            let Ok(device) = collection.Item(idx) else { continue };
            let dev_id = device
                .GetId()
                .ok()
                .map(|p| {
                    let s = p.to_string().unwrap_or_default();
                    windows::Win32::System::Com::CoTaskMemFree(Some(p.0 as *const _));
                    s
                })
                .unwrap_or_default();
            let friendly = device
                .OpenPropertyStore(STGM_READ)
                .ok()
                .and_then(|store| store.GetValue(&FRIENDLY_NAME_KEY).ok())
                .map(|mut pv| {
                    let s = if pv.Anonymous.Anonymous.vt.0 == 31 {
                        pv.Anonymous.Anonymous.Anonymous.pwszVal.to_string().unwrap_or_default()
                    } else {
                        String::new()
                    };
                    let _ = windows::Win32::System::Com::StructuredStorage::PropVariantClear(&mut pv);
                    s
                })
                .unwrap_or_default();

            let matches_name = !name_lower.is_empty() && friendly.to_lowercase().contains(&name_lower);
            let matches_mac = !mac_lower.is_empty() && dev_id.to_lowercase().contains(&mac_lower);
            if !matches_name && !matches_mac {
                continue;
            }

            let Ok(topo) = device.Activate::<IDeviceTopology>(CLSCTX_ALL, None) else { continue };
            let Ok(connector) = topo.GetConnector(0) else { continue };
            let Ok(peer) = connector.GetConnectedTo() else { continue };
            let Ok(part) = peer.cast::<windows::Win32::Media::Audio::IPart>() else { continue };
            let Ok(peer_topo) = part.GetTopologyObject() else { continue };
            let Ok(peer_id_pwstr) = peer_topo.GetDeviceId() else { continue };
            let Ok(ks_device) = enumerator.GetDevice(windows::core::PCWSTR(peer_id_pwstr.0)) else {
                windows::Win32::System::Com::CoTaskMemFree(Some(peer_id_pwstr.0 as *const _));
                continue;
            };
            windows::Win32::System::Com::CoTaskMemFree(Some(peer_id_pwstr.0 as *const _));

            let Ok(ks) = ks_device.Activate::<IKsControl>(CLSCTX_ALL, None) else { continue };
            for flags in [KSPROPERTY_TYPE_GET, KSPROPERTY_TYPE_SET] {
                let prop = KSIDENTIFIER {
                    Anonymous: KSIDENTIFIER_0 {
                        Anonymous: KSIDENTIFIER_0_0 {
                            Set: KSPROPSETID_BT_AUDIO,
                            Id: prop_id,
                            Flags: flags,
                        },
                    },
                };
                let mut bytes_returned = 0u32;
                let res = ks.KsProperty(
                    &prop,
                    std::mem::size_of::<KSIDENTIFIER>() as u32,
                    std::ptr::null_mut(),
                    0,
                    &mut bytes_returned,
                );
                if res.is_ok() {
                    fired += 1;
                    break;
                }
            }
        }
    }
    fired
}

/// Non-destructive fallback for connect: enable installed audio services via Win32 Bluetooth API.
fn enable_bt_audio_services(addr: u64) -> Result<(), String> {
    use windows::Win32::Devices::Bluetooth::{
        BluetoothFindFirstRadio, BluetoothFindRadioClose, BluetoothGetDeviceInfo,
        BluetoothSetServiceState, BLUETOOTH_DEVICE_INFO, BLUETOOTH_FIND_RADIO_PARAMS,
        BLUETOOTH_SERVICE_ENABLE,
    };
    use windows::Win32::Foundation::{CloseHandle, HANDLE};

    unsafe {
        let params = BLUETOOTH_FIND_RADIO_PARAMS {
            dwSize: std::mem::size_of::<BLUETOOTH_FIND_RADIO_PARAMS>() as u32,
        };
        let mut radio = HANDLE::default();
        let find = BluetoothFindFirstRadio(&params, &mut radio)
            .map_err(|_| "No Bluetooth radio found".to_string())?;
        let _ = BluetoothFindRadioClose(find);

        let mut info = BLUETOOTH_DEVICE_INFO {
            dwSize: std::mem::size_of::<BLUETOOTH_DEVICE_INFO>() as u32,
            ..Default::default()
        };
        info.Address.Anonymous.ullLong = addr;
        let get_err = BluetoothGetDeviceInfo(radio, &mut info);
        if get_err != 0 {
            let _ = CloseHandle(radio);
            return Err(format!("Could not locate paired device (error {get_err})"));
        }

        let mut any_ok = false;
        let mut last_err = 0u32;
        for svc in [A2DP_SINK_GUID, HANDSFREE_GUID, HEADSET_GUID] {
            let err = BluetoothSetServiceState(radio, &info, &svc, BLUETOOTH_SERVICE_ENABLE);
            if err == 0 {
                any_ok = true;
            } else {
                last_err = err;
            }
        }
        let _ = CloseHandle(radio);
        if any_ok {
            Ok(())
        } else {
            dlog!("[BLUETOOTH] no audio service to enable (error {last_err})");
            Err("no audio service".into())
        }
    }
}

/// Directly connect or disconnect a paired Bluetooth device natively without
/// launching the Windows Quick Settings flyout.
#[tauri::command]
pub async fn bluetooth_set_connected(
    app: AppHandle,
    address: String,
    name: String,
    connect: bool,
) -> Result<Vec<BluetoothDeviceInfo>, String> {
    let devices = blocking(move || -> Result<Vec<BluetoothDeviceInfo>, String> {
        // Windows only lets programs connect audio devices; mice, keyboards
        // and controllers connect themselves when they wake up.
        let audio_only = || {
            if connect {
                format!("{name} connects by itself: turn it on or press a button on it.")
            } else {
                format!("Windows only allows disconnecting audio devices. Turn {name} off instead.")
            }
        };
        let mac_hex: String = address.chars().filter(|c| c.is_ascii_hexdigit()).collect();
        let fired = trigger_bt_audio_ks(&name, &mac_hex, connect);

        if fired == 0 {
            let addr = parse_bt_address(&address).filter(|_| connect).ok_or_else(audio_only)?;
            enable_bt_audio_services(addr).map_err(|_| audio_only())?;
        }

        // The request only starts the handshake: a device that is off or out
        // of range takes the radio about 5 s to give up on.
        let device = parse_bt_address(&address)
            .and_then(|a| BluetoothDevice::FromBluetoothAddressAsync(a).and_then(|op| op.get()).ok())
            .ok_or_else(|| format!("{name} is no longer paired."))?;
        for _ in 0..20 {
            std::thread::sleep(Duration::from_millis(400));
            if device.ConnectionStatus().is_ok_and(|s| (s == BluetoothConnectionStatus::Connected) == connect) {
                return Ok(list_paired_bluetooth());
            }
        }
        Err(if connect {
            format!("Couldn't connect to {name}. Check that it's on and nearby.")
        } else {
            format!("{name} didn't disconnect. Try again.")
        })
    })
    .await??;

    let state = blocking(read_state).await?;
    let _ = app.emit("connectivity-changed", state);
    Ok(devices)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Reads (never changes) the real radios and network.
    #[test]
    fn reads_connectivity() {
        com_init();
        let state = read_state();
        println!(
            "wifi available={} on={} ssid={:?} signal={:?} | bt available={} on={} devices={:?} | wired={:?}",
            state.wifi.available,
            state.wifi.on,
            state.wifi.ssid,
            state.wifi.signal,
            state.bluetooth.available,
            state.bluetooth.on,
            state.bluetooth.devices,
            state.wired
        );
    }

    /// Lists (never changes) nearby networks.
    #[test]
    fn lists_wifi_networks() {
        com_init();
        match wifi_adapter() {
            Ok(adapter) => {
                let networks = list_networks(&adapter);
                println!(
                    "{} networks; first: {:?}",
                    networks.len(),
                    networks.first().map(|n| (n.signal, n.secured, n.connected))
                );
            }
            Err(e) => println!("wifi unavailable: {e}"),
        }
    }

    #[test]
    fn bluetooth_addresses_and_types() {
        let addr = 0x001122AABBCC;
        assert_eq!(format_bt_address(addr), "00:11:22:AA:BB:CC");
        assert_eq!(parse_bt_address("00:11:22:AA:BB:CC"), Some(addr));
        assert_eq!(parse_bt_address(""), None);
        assert_eq!(infer_device_type("WH-1000XM4", None, None), "headphones");
        assert_eq!(infer_device_type("Unnamed", Some(4), Some(5)), "speaker");
        assert_eq!(infer_device_type("Unnamed", None, None), "other");
    }

    /// Lists this PC's paired devices (read-only).
    #[test]
    fn lists_paired_bluetooth_devices() {
        com_init();
        let devices = list_paired_bluetooth();
        for d in &devices {
            println!("{} [{}] connected={} battery={:?}", d.name, d.device_type, d.connected, d.battery);
        }
        let mut addresses: Vec<_> = devices.iter().map(|d| &d.address).collect();
        addresses.sort();
        addresses.dedup();
        assert_eq!(addresses.len(), devices.len());
    }

    #[test]
    fn resolves_settings_page_uris() {
        assert_eq!(settings_page_uri("bluetooth").unwrap(), "ms-settings:bluetooth");
        assert!(settings_page_uri("unknown-page").is_err());
    }
}
