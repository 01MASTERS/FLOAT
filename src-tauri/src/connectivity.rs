//! Wi-Fi and Bluetooth: radio state and toggles, the connected network and
//! connected Bluetooth devices. Polled on its own thread; WinRT calls use
//! blocking `.get()` so nothing non-Send crosses an await.

use serde::Serialize;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use windows::Devices::Bluetooth::{BluetoothConnectionStatus, BluetoothDevice, BluetoothLEDevice};
use windows::Devices::Enumeration::DeviceInformation;
use windows::core::{GUID, HSTRING, PCWSTR};
use windows::Devices::Radios::{Radio, RadioAccessStatus, RadioKind, RadioState};
use windows::Devices::WiFi::{WiFiAccessStatus, WiFiAdapter, WiFiConnectionStatus, WiFiReconnectionKind};
use windows::Networking::Connectivity::{NetworkAuthenticationType, NetworkInformation};
use windows::Security::Credentials::PasswordCredential;
use windows::Win32::Foundation::HANDLE;
use windows::Win32::NetworkManagement::WiFi::{
    dot11_BSS_type_any, dot11_radio_state_off, dot11_radio_state_on, wlan_connection_mode_profile, wlan_intf_opcode_radio_state,
    WlanCloseHandle, WlanConnect, WlanEnumInterfaces, WlanFreeMemory, WlanGetProfileList, WlanOpenHandle, WlanSetInterface,
    WLAN_CONNECTION_PARAMETERS, WLAN_PHY_RADIO_STATE,
};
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

pub fn radios() -> Vec<Radio> {
    let Ok(mut cache) = RADIOS.lock() else { return Vec::new() };
    if cache.as_ref().map_or(true, |(at, _)| at.elapsed() >= RADIOS_FOR) {
        if let Ok(radios) = Radio::GetRadiosAsync().and_then(|op| op.get()) {
            *cache = Some((Instant::now(), radios.into_iter().collect()));
        }
    }
    cache.as_ref().map(|(_, radios)| radios.clone()).unwrap_or_default()
}

fn radio(kind: RadioKind) -> Option<Radio> {
    radios().into_iter().find(|r| r.Kind().ok() == Some(kind))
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
            .filter(|s| !s.is_empty())
            .or_else(|| profile.ProfileName().ok().map(|s| s.to_string()).filter(|s| !s.is_empty()));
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
    let mut quick = crate::quick::read(false);
    loop {
        std::thread::sleep(POLL_EVERY);
        let next_quick = crate::quick::read(false);
        if next_quick != quick {
            let _ = app.emit("quick-changed", next_quick.clone());
            quick = next_quick;
        }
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

pub async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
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
        let target = if on { RadioState::On } else { RadioState::Off };
        let set = radio(kind).ok_or("radio not available".to_string()).and_then(|radio| {
            match radio.SetStateAsync(target).and_then(|op| op.get()) {
                Ok(RadioAccessStatus::Allowed) => Ok(()),
                Ok(_) => Err("Windows did not allow changing this radio".to_string()),
                Err(e) => Err(e.to_string()),
            }
        });
        // Wi-Fi has an older switch as well, which asks no one.
        if let Err(e) = set {
            if kind != RadioKind::WiFi || !wlan(|w| w.set_radio(on)).unwrap_or(false) {
                return Err(e);
            }
        }
        Ok(read_state())
    })
    .await??;
    let _ = app.emit("connectivity-changed", state.clone());
    Ok(state)
}

fn settings_page_uri(page: &str) -> Result<String, String> {
    const PAGES: [&str; 9] =
        ["privacy-location", "network-wifi", "network-mobilehotspot", "nightlight", "bluetooth", "sound", "batterysaver", "notifications", "privacy-notifications"];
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
    /// From Windows' list of known networks; whether it is near isn't known.
    saved: bool,
}

/// Windows' own Wi-Fi service. With location off it still switches the radio,
/// names the saved networks and joins them; only what is near stays secret.
struct Wlan {
    handle: HANDLE,
    interface: GUID,
}

fn wlan<T>(f: impl FnOnce(&Wlan) -> T) -> Option<T> {
    unsafe {
        let (mut version, mut handle) = (0, HANDLE::default());
        if WlanOpenHandle(2, None, &mut version, &mut handle) != 0 {
            return None;
        }
        let mut list = std::ptr::null_mut();
        let found = WlanEnumInterfaces(handle, None, &mut list) == 0 && !list.is_null() && (*list).dwNumberOfItems > 0;
        let result = found.then(|| f(&Wlan { handle, interface: (*list).InterfaceInfo[0].InterfaceGuid }));
        if !list.is_null() {
            WlanFreeMemory(list as _);
        }
        WlanCloseHandle(handle, None);
        result
    }
}

impl Wlan {
    fn set_radio(&self, on: bool) -> bool {
        let state = if on { dot11_radio_state_on } else { dot11_radio_state_off };
        let radio = WLAN_PHY_RADIO_STATE { dwPhyIndex: 0, dot11SoftwareRadioState: state, dot11HardwareRadioState: state };
        unsafe { WlanSetInterface(self.handle, &self.interface, wlan_intf_opcode_radio_state, std::mem::size_of_val(&radio) as u32, &radio as *const _ as _, None) == 0 }
    }

    /// The networks Windows knows, in the order it prefers them.
    fn saved(&self) -> Vec<String> {
        unsafe {
            let mut list = std::ptr::null_mut();
            if WlanGetProfileList(self.handle, &self.interface, None, &mut list) != 0 || list.is_null() {
                return Vec::new();
            }
            let names = std::slice::from_raw_parts((*list).ProfileInfo.as_ptr(), (*list).dwNumberOfItems as usize)
                .iter()
                .map(|p| String::from_utf16_lossy(&p.strProfileName).trim_end_matches('\0').to_string())
                .collect();
            WlanFreeMemory(list as _);
            names
        }
    }

    fn join(&self, profile: &str) -> bool {
        let name = HSTRING::from(profile);
        let how = WLAN_CONNECTION_PARAMETERS {
            wlanConnectionMode: wlan_connection_mode_profile,
            strProfile: PCWSTR(name.as_ptr()),
            dot11BssType: dot11_BSS_type_any,
            ..Default::default()
        };
        unsafe { WlanConnect(self.handle, &self.interface, &how, None) == 0 }
    }
}

const NO_LOCATION: &str = "location-off";

fn saved_networks() -> Vec<WifiNetwork> {
    let here = read_network().0;
    let mut saved: Vec<_> = wlan(|w| w.saved())
        .unwrap_or_default()
        .into_iter()
        .map(|ssid| WifiNetwork { connected: here.as_ref() == Some(&ssid), ssid, signal: 0, secured: true, saved: true })
        .collect();
    // The rest stays in Windows' order.
    saved.sort_by_key(|n| !n.connected);
    saved
}

/// Join a network Windows knows, and wait until it is there.
fn join_saved(ssid: &str) -> Result<ConnectivityState, String> {
    if !wlan(|w| w.join(ssid)).unwrap_or(false) {
        return Err(format!("Windows couldn't start connecting to {ssid}"));
    }
    for _ in 0..30 {
        std::thread::sleep(Duration::from_millis(500));
        if read_network().0.as_deref() == Some(ssid) {
            return Ok(read_state());
        }
    }
    Err(format!("{ssid} doesn't seem to be near"))
}

fn wifi_adapter() -> Result<WiFiAdapter, String> {
    let access = WiFiAdapter::RequestAccessAsync().and_then(|op| op.get()).map_err(|e| e.to_string())?;
    if access != WiFiAccessStatus::Allowed {
        return Err(NO_LOCATION.into());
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
                saved: false,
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
        let adapter = match wifi_adapter() {
            Err(e) if e == NO_LOCATION => return Ok(saved_networks()),
            adapter => adapter?,
        };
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
        let adapter = match wifi_adapter() {
            Err(e) if e == NO_LOCATION => return join_saved(&ssid),
            adapter => adapter?,
        };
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
    /// Windows lets apps connect it (anything with sound). Mice, keyboards and
    /// controllers connect themselves when they wake up.
    connectable: bool,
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
    let filters = bt_audio_filters();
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
            let connectable = filters.iter().any(|f| f.belongs_to(&name, &address));
            devices.push(BluetoothDeviceInfo { name, address, connected, device_type, battery, connectable });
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
        devices.push(BluetoothDeviceInfo { name, address, connected, device_type, battery, connectable: false });
    }
    devices.sort_by(|a, b| b.connected.cmp(&a.connected).then(a.name.cmp(&b.name)));
    devices
}

/// Paired Bluetooth devices, connected ones first, with device type and battery.
#[tauri::command]
pub async fn bluetooth_devices() -> Result<Vec<BluetoothDeviceInfo>, String> {
    blocking(list_paired_bluetooth).await
}

/// The sound driver of a paired device. It is there while the device is
/// disconnected, unlike its entries in the Windows volume list.
struct BtAudioFilter {
    name: String,
    path: HSTRING,
}

impl BtAudioFilter {
    /// The music driver's path holds the device's address; the call driver
    /// only has the name, as "<name> Hands-Free".
    fn belongs_to(&self, name: &str, address: &str) -> bool {
        let mac: String = address.chars().filter(|c| c.is_ascii_hexdigit()).collect();
        (mac.len() == 12 && self.path.to_string().to_uppercase().contains(&mac.to_uppercase()))
            || (!name.is_empty() && self.name.strip_prefix(name).is_some_and(|rest| rest.starts_with(" Hands-Free")))
    }
}

fn bt_audio_filters() -> Vec<BtAudioFilter> {
    /// KSCATEGORY_AUDIO
    const QUERY: &str = "System.Devices.InterfaceClassGuid:=\"{6994AD04-93EF-11D0-A3CC-00A0C9223196}\" AND System.Devices.InterfaceEnabled:=System.StructuredQueryType.Boolean#True";
    let found = DeviceInformation::FindAllAsyncAqsFilter(&HSTRING::from(QUERY)).and_then(|op| op.get());
    found
        .into_iter()
        .flatten()
        .filter_map(|d| Some(BtAudioFilter { name: d.Name().ok()?.to_string(), path: d.Id().ok()? }))
        .filter(|f| f.path.to_string().to_uppercase().starts_with(r"\\?\BTH"))
        .collect()
}

/// Ask a device's sound driver to connect or disconnect: the request behind
/// the Connect button in Windows Settings.
fn request_bt_audio(filter: &BtAudioFilter, connect: bool) -> bool {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::Media::KernelStreaming::{IOCTL_KS_PROPERTY, KSIDENTIFIER, KSIDENTIFIER_0, KSIDENTIFIER_0_0, KSPROPERTY_TYPE_GET};
    use windows::Win32::Storage::FileSystem::{CreateFileW, FILE_FLAGS_AND_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING};
    use windows::Win32::System::IO::DeviceIoControl;

    // KSPROPSETID_BtAudio: ONESHOT_RECONNECT is 0, ONESHOT_DISCONNECT is 1.
    let property = KSIDENTIFIER {
        Anonymous: KSIDENTIFIER_0 {
            Anonymous: KSIDENTIFIER_0_0 {
                Set: windows::core::GUID::from_u128(0x7fa06c40_b8f6_4c7e_8556_e8c33a12e54d),
                Id: if connect { 0 } else { 1 },
                Flags: KSPROPERTY_TYPE_GET,
            },
        },
    };
    const GENERIC_READ_WRITE: u32 = 0xC000_0000;
    unsafe {
        let share = FILE_SHARE_READ | FILE_SHARE_WRITE;
        let Ok(driver) = CreateFileW(&filter.path, GENERIC_READ_WRITE, share, None, OPEN_EXISTING, FILE_FLAGS_AND_ATTRIBUTES(0), None) else {
            return false;
        };
        let mut returned = 0u32;
        let ok = DeviceIoControl(
            driver,
            IOCTL_KS_PROPERTY,
            Some(&property as *const _ as *const _),
            std::mem::size_of::<KSIDENTIFIER>() as u32,
            None,
            0,
            Some(&mut returned),
            None,
        );
        let _ = CloseHandle(driver);
        ok.as_bool()
    }
}

/// Earbuds waking up in their case can take over ten seconds to answer.
const BT_ANSWER_WITHIN: Duration = Duration::from_secs(16);
/// The radio gives up on a silent device after about 5 s, so ask again.
const BT_ASK_AGAIN: Duration = Duration::from_secs(6);

/// Connect or disconnect a paired Bluetooth device, without any Windows UI.
/// Answers once the device really is connected (or didn't respond).
#[tauri::command]
pub async fn bluetooth_set_connected(
    app: AppHandle,
    address: String,
    name: String,
    connect: bool,
) -> Result<Vec<BluetoothDeviceInfo>, String> {
    let devices = blocking(move || -> Result<Vec<BluetoothDeviceInfo>, String> {
        let device = parse_bt_address(&address)
            .and_then(|a| BluetoothDevice::FromBluetoothAddressAsync(a).and_then(|op| op.get()).ok())
            .ok_or_else(|| format!("{name} is no longer paired."))?;
        let filters: Vec<_> = bt_audio_filters().into_iter().filter(|f| f.belongs_to(&name, &address)).collect();
        // Every driver gets the request, so music and calls both connect.
        let ask = || filters.iter().filter(|f| request_bt_audio(f, connect)).count();
        if ask() == 0 {
            return Err(format!("Windows wouldn't start the connection to {name}."));
        }
        let (started, mut asked) = (Instant::now(), Instant::now());
        while started.elapsed() < BT_ANSWER_WITHIN {
            std::thread::sleep(Duration::from_millis(250));
            if device.ConnectionStatus().is_ok_and(|s| (s == BluetoothConnectionStatus::Connected) == connect) {
                return Ok(list_paired_bluetooth());
            }
            if asked.elapsed() >= BT_ASK_AGAIN {
                ask();
                asked = Instant::now();
            }
        }
        Err(if connect {
            format!("{name} didn't answer. Turn it on, bring it close and try again.")
        } else {
            format!("{name} didn't disconnect. Try again.")
        })
    })
    .await??;

    let state = blocking(read_state).await?;
    let _ = app.emit("connectivity-changed", state);
    Ok(devices)
}

#[derive(Clone, Serialize)]
pub struct NearbyDevice {
    id: String,
    name: String,
}

/// Devices in pairing mode nearby. Windows listens for up to half a minute.
#[tauri::command]
pub async fn bluetooth_nearby() -> Result<Vec<NearbyDevice>, String> {
    blocking(|| {
        let classic = BluetoothDevice::GetDeviceSelectorFromPairingState(false).map_err(|e| e.to_string())?;
        let low_energy = BluetoothLEDevice::GetDeviceSelectorFromPairingState(false).map_err(|e| e.to_string())?;
        let either = HSTRING::from(format!("({classic}) OR ({low_energy})"));
        let found = DeviceInformation::FindAllAsyncAqsFilter(&either).and_then(|op| op.get()).map_err(|e| e.to_string())?;
        let mut devices: Vec<NearbyDevice> = Vec::new();
        for d in found {
            let (Ok(id), Ok(name)) = (d.Id(), d.Name()) else { continue };
            let name = name.to_string();
            if !name.trim().is_empty() && devices.iter().all(|known| known.name != name) {
                devices.push(NearbyDevice { id: id.to_string(), name });
            }
        }
        devices.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(devices)
    })
    .await?
}

/// Pair a device found by `bluetooth_nearby`. Windows connects it afterwards.
#[tauri::command]
pub async fn bluetooth_pair(id: String) -> Result<Vec<BluetoothDeviceInfo>, String> {
    use windows::Devices::Enumeration::{DeviceInformationCustomPairing, DevicePairingKinds, DevicePairingRequestedEventArgs, DevicePairingResultStatus};
    blocking(move || {
        let device = DeviceInformation::CreateFromIdAsync(&HSTRING::from(id)).and_then(|op| op.get()).map_err(|e| e.to_string())?;
        let pairing = device.Pairing().and_then(|p| p.Custom()).map_err(|e| e.to_string())?;
        let accept = windows::Foundation::TypedEventHandler::<DeviceInformationCustomPairing, DevicePairingRequestedEventArgs>::new(|_, request| {
            request.as_ref().map_or(Ok(()), |r| r.Accept())
        });
        pairing.PairingRequested(&accept).map_err(|e| e.to_string())?;
        // Only the kind without a code: codes exist to be checked by a person.
        let status = pairing
            .PairAsync(DevicePairingKinds::ConfirmOnly)
            .and_then(|op| op.get())
            .and_then(|r| r.Status())
            .map_err(|e| e.to_string())?;
        match status {
            DevicePairingResultStatus::Paired | DevicePairingResultStatus::AlreadyPaired => Ok(list_paired_bluetooth()),
            DevicePairingResultStatus::RequiredHandlerNotRegistered => Err("needs-code".into()),
            _ => Err("Pairing didn't finish. Put the device in pairing mode and try again.".into()),
        }
    })
    .await?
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

    #[test]
    #[ignore = "reads real hardware"]
    fn lists_saved_networks_without_location() {
        com_init();
        let saved = saved_networks();
        println!("saved: {}, connected first: {:?}", saved.len(), saved.first().map(|n| n.connected));
        assert!(saved.iter().all(|n| n.saved && !n.ssid.is_empty() && !n.ssid.contains('\0')));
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
        let filter = |name: &str, path: &str| BtAudioFilter { name: name.into(), path: path.into() };
        let music = filter("Buds", r"\\?\BTHENUM#{0000110b}#9&21&0&001122AABBCC_C00000000#{6994ad04}\SRC");
        assert!(music.belongs_to("Renamed buds", "00:11:22:AA:BB:CC") && !music.belongs_to("Buds", "00:11:22:AA:BB:CD"));
        let calls = filter("Buds Hands-Free", r"\\?\BTHHFENUM#BthHFPAudio#a&10&0&97#{6994ad04}\Wave");
        assert!(calls.belongs_to("Buds", "00:11:22:AA:BB:CC") && !calls.belongs_to("Bud", "00:11:22:AA:BB:CC"));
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
            println!("{} [{}] connected={} battery={:?} connectable={}", d.name, d.device_type, d.connected, d.battery, d.connectable);
        }
        // With Bluetooth off, Windows doesn't tell them.
        let mut addresses: Vec<_> = devices.iter().map(|d| &d.address).filter(|a| !a.is_empty()).collect();
        let known = addresses.len();
        addresses.sort();
        addresses.dedup();
        assert_eq!(addresses.len(), known);
    }

    /// Asks the radio to connect every disconnected device, so only on request.
    #[test]
    #[ignore = "connects real devices"]
    fn asks_paired_devices_to_connect() {
        com_init();
        let filters = bt_audio_filters();
        for d in list_paired_bluetooth().iter().filter(|d| d.connectable && !d.connected) {
            for f in filters.iter().filter(|f| f.belongs_to(&d.name, &d.address)) {
                println!("{} via {}: {}", d.name, f.name, request_bt_audio(f, true));
            }
        }
        println!("nearby: {:?}", tauri::async_runtime::block_on(bluetooth_nearby()).map(|l| l.len()));
    }

    #[test]
    fn resolves_settings_page_uris() {
        assert_eq!(settings_page_uri("bluetooth").unwrap(), "ms-settings:bluetooth");
        assert!(settings_page_uri("unknown-page").is_err());
    }
}
