use tauri::{AppHandle, Emitter, Manager};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use windows::Foundation::TypedEventHandler;
use windows::UI::Notifications::{UserNotificationChangedKind, UserNotificationChangedEventArgs};
use crate::walread::{Cell, WalReader};
use windows::UI::Notifications::Management::{
    UserNotificationListener, UserNotificationListenerAccessStatus,
};

pub struct NotificationState {
    pub active_ids: Arc<Mutex<HashSet<u32>>>,
    /// Those Windows only shows and doesn't keep, such as a tray program's
    /// balloon tips; newest first. FLOAT remembers them until it closes.
    pub kept: Kept,
}

type Kept = Arc<Mutex<Vec<NotificationItem>>>;
const KEPT_MAX: usize = 50;

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct NotificationItem {
    pub id: u32,
    #[serde(rename = "appName")]
    pub app_name: String,
    pub title: String,
    pub body: String,
    pub timestamp: u64,
    /// AppUserModelId of the sender; key for `get_app_icon`.
    #[serde(rename = "appId", skip_serializing_if = "Option::is_none")]
    pub app_id: Option<String>,
    #[serde(rename = "iconUrl", skip_serializing_if = "Option::is_none")]
    pub icon_url: Option<String>,
    #[serde(rename = "launchArgs", skip_serializing_if = "Option::is_none")]
    pub launch_args: Option<String>,
    /// It came with a reply box, as WhatsApp's do.
    #[serde(rename = "canReply", default)]
    pub can_reply: bool,
    /// From a chat site without a reply box: the reply is copied and the chat opened.
    #[serde(rename = "copyReply", default)]
    pub copy_reply: bool,
    /// The one-time code in it, to copy.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

#[derive(Clone, Serialize, Debug)]
pub struct NotificationPresencePayload {
    #[serde(rename = "hasNotification")]
    pub has_notification: bool,
    #[serde(rename = "isNew")]
    pub is_new: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub item: Option<NotificationItem>,
    #[serde(rename = "removedId", skip_serializing_if = "Option::is_none")]
    pub removed_id: Option<u32>,
    #[serde(rename = "initialItems", skip_serializing_if = "Option::is_none")]
    pub initial_items: Option<Vec<NotificationItem>>,
    #[serde(rename = "appName", skip_serializing_if = "Option::is_none")]
    pub app_name: Option<String>,
    #[serde(rename = "iconUrl", skip_serializing_if = "Option::is_none")]
    pub icon_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
}

fn decode_xml_entities(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
}

fn extract_launch_attribute(xml: &str) -> Option<String> {
    // Look for launch="..." or launch='...'
    let key = "launch=\"";
    if let Some(pos) = xml.find(key) {
        let rest = &xml[pos + key.len()..];
        if let Some(end) = rest.find('"') {
            let val = &rest[..end];
            let decoded = decode_xml_entities(val);
            if !decoded.trim().is_empty() {
                return Some(decoded);
            }
        }
    }
    let key_single = "launch='";
    if let Some(pos) = xml.find(key_single) {
        let rest = &xml[pos + key_single.len()..];
        if let Some(end) = rest.find('\'') {
            let val = &rest[..end];
            let decoded = decode_xml_entities(val);
            if !decoded.trim().is_empty() {
                return Some(decoded);
            }
        }
    }
    // Fallback: check arguments="..." inside <action>
    let arg_key = "arguments=\"";
    if let Some(pos) = xml.find(arg_key) {
        let rest = &xml[pos + arg_key.len()..];
        if let Some(end) = rest.find('"') {
            let val = &rest[..end];
            let decoded = decode_xml_entities(val);
            if !decoded.trim().is_empty() {
                return Some(decoded);
            }
        }
    }
    None
}

/// The reply box of a notification: what to tell the app, and the box's name.
#[derive(Debug, Clone, PartialEq)]
pub struct ToastReply {
    arguments: String,
    input: String,
}

/// `<input id="box" type="text"/>` and the `<action hint-inputId="box" arguments="..."/>` beside it.
/// Chrome, Edge and Brave don't link the two: there it is the first button that isn't in the menu.
fn extract_reply(xml: &str) -> Option<ToastReply> {
    let attr = |tag: &str, name: &str| {
        let start = tag.find(&format!(" {name}=\""))? + name.len() + 3;
        let value = &tag[start..];
        Some(decode_xml_entities(&value[..value.find('"')?]))
    };
    let tags = || xml.split('<').map(|t| t.split('>').next().unwrap_or(t));
    let input = tags().find(|t| t.starts_with("input ") && attr(t, "type").as_deref() == Some("text")).and_then(|t| attr(t, "id"))?;
    let mut actions = tags().filter(|t| t.starts_with("action "));
    let action = if input == "userResponse" {
        actions.find(|t| attr(t, "hint-inputId").as_ref() == Some(&input) || attr(t, "placement").is_none())?
    } else {
        actions.find(|t| attr(t, "hint-inputId").as_ref() == Some(&input))?
    };
    Some(ToastReply { arguments: attr(action, "arguments")?, input })
}

/// Sites where a notification is a message to you.
const CHAT_SITES: [&str; 13] = [
    "whatsapp.com", "instagram.com", "messenger.com", "facebook.com", "x.com", "twitter.com", "telegram.org",
    "discord.com", "slack.com", "linkedin.com", "snapchat.com", "reddit.com", "chat.google.com",
];

/// Whether a browser's notification is from one: its launch data holds the
/// site, "0|0|Default|0|https://www.instagram.com/|p#...".
fn from_chat_site(launch: &str) -> bool {
    launch
        .split('|')
        .find_map(|part| part.strip_prefix("https://"))
        .map(|url| url.split(['/', ':']).next().unwrap_or(url))
        .is_some_and(|host| CHAT_SITES.iter().any(|site| host == *site || host.ends_with(&format!(".{site}"))))
}

/// How to answer the notifications seen so far, and as which app. A second
/// message from the same chat takes the first one away, and with it what
/// Windows kept, while you may still be writing to the first.
static REPLIES: Mutex<Vec<(u32, String, String, ToastReply)>> = Mutex::new(Vec::new());

fn remember_reply(id: u32, app_id: &str, app_name: &str, reply: ToastReply) {
    if let Ok(mut known) = REPLIES.lock() {
        known.retain(|k| k.0 != id);
        known.push((id, app_id.into(), app_name.into(), reply));
        if known.len() > 200 {
            known.remove(0);
        }
    }
}

fn urlencoding_decode(s: &str) -> String {
    let mut bytes = Vec::new();
    let mut chars = s.as_bytes().iter();
    while let Some(&b) = chars.next() {
        if b == b'%' {
            if let (Some(&h1), Some(&h2)) = (chars.next(), chars.next()) {
                let hex_str = [h1, h2];
                if let Ok(hex_val) = std::str::from_utf8(&hex_str) {
                    if let Ok(byte) = u8::from_str_radix(hex_val, 16) {
                        bytes.push(byte);
                        continue;
                    }
                }
                bytes.push(b'%');
                bytes.push(h1);
                bytes.push(h2);
            } else {
                bytes.push(b'%');
            }
        } else if b == b'+' {
            bytes.push(b' ');
        } else {
            bytes.push(b);
        }
    }
    String::from_utf8_lossy(&bytes).to_string()
}

fn extract_logo_override(xml: &str) -> Option<String> {
    let mut search_slice = xml;
    while let Some(img_idx) = search_slice.find("<image") {
        let tag_rest = &search_slice[img_idx..];
        let tag_end = match tag_rest.find('>') {
            Some(idx) => idx,
            None => break,
        };
        let tag_content = &tag_rest[..tag_end];

        if tag_content.contains("placement=\"appLogoOverride\"")
            || tag_content.contains("placement='appLogoOverride'")
        {
            for src_attr in &["src=\"", "src='"] {
                if let Some(src_pos) = tag_content.find(src_attr) {
                    let quote_char = if src_attr.ends_with('"') { '"' } else { '\'' };
                    let rest = &tag_content[src_pos + src_attr.len()..];
                    if let Some(end) = rest.find(quote_char) {
                        let src_val = decode_xml_entities(&rest[..end]);
                        if !src_val.trim().is_empty() {
                            return Some(src_val);
                        }
                    }
                }
            }
        }
        search_slice = &tag_rest[tag_end..];
    }
    None
}

fn logo_uri_to_data_url_and_path(uri: &str) -> (Option<String>, Option<String>) {
    let clean = uri.trim();
    if clean.starts_with("data:") || clean.starts_with("http://") || clean.starts_with("https://") {
        return (Some(clean.to_string()), None);
    }

    let file_path = if let Some(stripped) = clean.strip_prefix("file:///") {
        urlencoding_decode(stripped)
    } else if let Some(stripped) = clean.strip_prefix("file://") {
        urlencoding_decode(stripped)
    } else {
        clean.to_string()
    };

    let normalized = file_path.replace('/', "\\");
    let path = std::path::Path::new(&normalized);
    if path.is_file() {
        if let Ok(bytes) = std::fs::read(path) {
            use base64::engine::general_purpose::STANDARD;
            use base64::Engine;
            let b64 = STANDARD.encode(&bytes);
            let lower = normalized.to_lowercase();
            let mime = if lower.ends_with(".png") {
                "image/png"
            } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
                "image/jpeg"
            } else if lower.ends_with(".ico") {
                "image/x-icon"
            } else if lower.ends_with(".svg") {
                "image/svg+xml"
            } else {
                "image/png"
            };
            return (Some(format!("data:{};base64,{}", mime, b64)), Some(normalized));
        }
    }

    (None, Some(normalized))
}

#[derive(Default, Debug)]
pub struct ToastDbMetadata {
    pub launch_args: Option<String>,
    pub icon_url: Option<String>,
    pub logo_file_path: Option<String>,
    pub reply: Option<ToastReply>,
    /// Windows shows it once and doesn't keep it.
    pub passing: bool,
}

fn toast_db_path() -> Option<std::path::PathBuf> {
    Some(std::path::PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join(r"Microsoft\Windows\Notifications\wpndatabase.db"))
}

/// Windows' own record of its notifications.
fn open_toast_db() -> Option<rusqlite::Connection> {
    rusqlite::Connection::open_with_flags(toast_db_path()?, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).ok()
}

/// Sees every notification, also those that are gone again in a moment: a
/// balloon tip is taken out of the record some 20 ms after it went in.
struct ToastWatch {
    db: rusqlite::Connection,
    /// SQLite's count of changes by others: asking for it costs next to nothing.
    version: i64,
    wal: WalReader,
    /// Where these are in a row: Id, HandlerId, Type, Payload, ArrivalTime.
    columns: [usize; 5],
    /// The last few seen: a row is often written more than once.
    seen: Vec<i64>,
}

impl ToastWatch {
    fn new() -> Option<Self> {
        let db = open_toast_db()?;
        let names: Vec<String> = db.prepare("PRAGMA table_info(Notification)").ok()?.query_map([], |r| r.get(1)).ok()?.flatten().collect();
        let at = |name: &str| names.iter().position(|n| n == name);
        let columns = [at("Id")?, at("HandlerId")?, at("Type")?, at("Payload")?, at("ArrivalTime")?];
        Some(Self { version: Self::version(&db)?, wal: WalReader::new(&toast_db_path()?), columns, seen: Vec::new(), db })
    }

    fn version(db: &rusqlite::Connection) -> Option<i64> {
        db.query_row("PRAGMA data_version", [], |r| r.get(0)).ok()
    }

    fn changed(&mut self) -> bool {
        let now = Self::version(&self.db).unwrap_or(self.version);
        std::mem::replace(&mut self.version, now) != now
    }

    /// New ones that Windows shows and then forgets.
    fn passing(&mut self) -> Vec<NotificationItem> {
        let [id, handler, kind, payload, at] = self.columns;
        let mut items = Vec::new();
        for row in self.wal.rows() {
            let (Some(id), Some(handler), Some("toast"), Some(xml), Some(at)) = (
                row.get(id).and_then(Cell::int),
                row.get(handler).and_then(Cell::int),
                row.get(kind).and_then(Cell::text),
                row.get(payload).and_then(Cell::text),
                row.get(at).and_then(Cell::int),
            ) else {
                continue;
            };
            if self.seen.contains(&id) || !is_passing(xml) {
                continue;
            }
            self.seen.push(id);
            let extra = self.seen.len().saturating_sub(KEPT_MAX);
            self.seen.drain(..extra);
            let sender = self.db.query_row(
                "SELECT PrimaryId, (SELECT AssetValue FROM HandlerAssets WHERE HandlerId = ?1 AND AssetKey = 'DisplayName') FROM NotificationHandler WHERE RecordId = ?1",
                [handler],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)),
            );
            if let Ok((sender, name)) = sender {
                items.extend(passing_item(id as u32, at, xml, &sender, name));
            }
        }
        items
    }
}

/// How Windows names a tray icon that shows a balloon tip, before its number.
const TRAY_ICON: &str = "NotifyIconGeneratedAumid_";

fn is_passing(xml: &str) -> bool {
    xml.split('>').next().is_some_and(|toast| toast.contains("bannerOnly=\"true\""))
}

fn passing_item(id: u32, at: i64, xml: &str, sender: &str, name: Option<String>) -> Option<NotificationItem> {
    if !is_passing(xml) {
        return None;
    }
    let program = sender.strip_prefix(TRAY_ICON).and_then(tray_program);
    let app_name = match &program {
        Some(path) => crate::audioout::program_name(path),
        None => name.unwrap_or_else(|| "App".into()),
    };
    let lines: Vec<String> = xml
        .split("<text")
        .skip(1)
        .filter_map(|t| Some(decode_xml_entities(t.split_once('>')?.1.split("</text>").next()?).replace("&#xA;", "\n").replace("&#10;", "\n")))
        .collect();
    let line = |n: usize, max: usize| lines.get(n).map(|l| l.chars().take(max).collect()).unwrap_or_default();
    Some(NotificationItem {
        id,
        app_name,
        title: line(0, 120),
        body: line(1, 240),
        timestamp: (at / 10_000).saturating_sub(11_644_473_600_000) as u64,
        app_id: Some(program.unwrap_or_else(|| sender.into())),
        icon_url: None,
        launch_args: None,
        can_reply: false,
        copy_reply: false,
        code: crate::otp::find(&lines.join("\n")),
    })
}

/// The programs whose balloon tips came by. Only these may be started again
/// by a click on one.
static TRAY_PROGRAMS: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// The program behind a tray icon, by the number Windows gave the icon.
fn tray_program(icon: &str) -> Option<String> {
    use windows::core::HSTRING;
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_SZ};
    use windows::Win32::UI::Shell::{SHGetKnownFolderPath, KF_FLAG_DEFAULT};
    let key = HSTRING::from(format!(r"Control Panel\NotifyIconSettings\{icon}"));
    let mut buf = [0u16; 1024];
    let mut bytes = std::mem::size_of_val(&buf) as u32;
    unsafe {
        RegGetValueW(HKEY_CURRENT_USER, &key, &HSTRING::from("ExecutablePath"), RRF_RT_REG_SZ, None, Some(buf.as_mut_ptr().cast()), Some(&mut bytes)).ok().ok()?;
    }
    let mut path = String::from_utf16_lossy(&buf[..(bytes as usize / 2).saturating_sub(1)]);
    // Program Files and the like are written as "{their id}\...".
    if let Some((folder, rest)) = path.strip_prefix('{').and_then(|p| p.split_once('}')) {
        let folder = unsafe {
            let raw = SHGetKnownFolderPath(&parse_guid(folder)?, KF_FLAG_DEFAULT, None).ok()?;
            let folder = raw.to_string();
            CoTaskMemFree(Some(raw.0 as _));
            folder.ok()?
        };
        path = format!("{folder}{rest}");
    }
    let mut known = TRAY_PROGRAMS.lock().ok()?;
    if !known.contains(&path) {
        known.push(path.clone());
    }
    Some(path)
}

fn get_toast_metadata_from_db(notification_id: u32) -> ToastDbMetadata {
    let mut meta = ToastDbMetadata::default();
    let Some(conn) = open_toast_db() else { return meta };

    let mut stmt = match conn.prepare("SELECT Payload FROM Notification WHERE Id = ?1 LIMIT 1") {
        Ok(s) => s,
        Err(_) => return meta,
    };

    let payload_bytes: Vec<u8> = match stmt.query_row([notification_id], |row| row.get(0)) {
        Ok(b) => b,
        Err(_) => return meta,
    };

    if let Ok(xml_str) = String::from_utf8(payload_bytes) {
        meta.launch_args = extract_launch_attribute(&xml_str);
        meta.reply = extract_reply(&xml_str);
        meta.passing = is_passing(&xml_str);
        if let Some(logo_uri) = extract_logo_override(&xml_str) {
            let (data_url, file_path) = logo_uri_to_data_url_and_path(&logo_uri);
            meta.icon_url = data_url;
            meta.logo_file_path = file_path;
        }
    }

    meta
}

fn parse_guid(s: &str) -> Option<windows::core::GUID> {
    let clean = s.trim().trim_matches(|c| c == '{' || c == '}' || c == '\0').trim();
    let hex_only: String = clean.chars().filter(|c| c.is_ascii_hexdigit()).collect();
    if hex_only.len() == 32 {
        if let Ok(u) = u128::from_str_radix(&hex_only, 16) {
            return Some(windows::core::GUID::from_u128(u));
        }
    }
    None
}

fn extract_clsid_from_manifest(xml: &str) -> Option<windows::core::GUID> {
    let key = "ToastActivatorCLSID=\"";
    if let Some(pos) = xml.find(key) {
        let rest = &xml[pos + key.len()..];
        if let Some(end) = rest.find('"') {
            return parse_guid(&rest[..end]);
        }
    }
    None
}

/// Desktop apps (Chrome, Edge, Slack...) name the class that handles a click on
/// their notifications in their Start menu shortcut.
fn activator_from_shortcut(shortcut: &std::path::Path) -> Option<windows::core::GUID> {
    use windows::core::{GUID, HSTRING};
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
    use windows::Win32::System::Com::StructuredStorage::PropVariantClear;
    use windows::Win32::UI::Shell::PropertiesSystem::{IPropertyStore, SHGetPropertyStoreFromParsingName, GPS_DEFAULT, PROPERTYKEY};
    /// System.AppUserModel.ToastActivatorCLSID
    const KEY: PROPERTYKEY = PROPERTYKEY { fmtid: GUID::from_u128(0x9f4c2855_9f79_4b39_a8d0_e1d42de1d5f3), pid: 26 };
    const VT_CLSID: u16 = 72;
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let store: IPropertyStore = SHGetPropertyStoreFromParsingName(&HSTRING::from(shortcut), None, GPS_DEFAULT).ok()?;
        let mut value = store.GetValue(&KEY).ok()?;
        let inner = &value.Anonymous.Anonymous;
        let id = (inner.vt.0 == VT_CLSID && !inner.Anonymous.puuid.is_null()).then(|| *inner.Anonymous.puuid);
        let _ = PropVariantClear(&mut value);
        id
    }
}

fn resolve_toast_activator_clsid(app_id: &str, app_name: Option<&str>) -> Option<windows::core::GUID> {
    let clean = app_id.trim();
    if clean.is_empty() {
        return None;
    }

    // 1. Fast-path for WhatsApp
    if clean.starts_with("5319275A.WhatsAppDesktop") {
        // WhatsApp Toast Activator CLSID: bebd6a5e-1b14-4a57-a195-c772d28b6d15
        return Some(windows::core::GUID::from_u128(0xbebd6a5e_1b14_4a57_a195_c772d28b6d15));
    }

    // 2. A Store app names it in its manifest. Windows says where that is; the
    // folder of all Store apps can't be listed.
    if clean.contains('!') {
        let folder = windows::ApplicationModel::AppInfo::GetFromAppUserModelId(&windows::core::HSTRING::from(clean))
            .and_then(|info| info.Package())
            .and_then(|package| package.InstalledPath());
        if let Ok(folder) = folder {
            let manifest = std::path::Path::new(&folder.to_string()).join("AppxManifest.xml");
            if let Some(guid) = std::fs::read_to_string(manifest).ok().and_then(|xml| extract_clsid_from_manifest(&xml)) {
                return Some(guid);
            }
        }
    }

    // 3. Check Windows Registry HKCR:\AppUserModelId\<aumid>\ToastActivatorCLSID
    use windows::Win32::System::Registry::{RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CLASSES_ROOT, KEY_READ, REG_SZ};
    unsafe {
        let subkey = format!("AppUserModelId\\{}\0", clean);
        let subkey_wide: Vec<u16> = subkey.encode_utf16().collect();
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(HKEY_CLASSES_ROOT, windows::core::PCWSTR(subkey_wide.as_ptr()), 0, KEY_READ, &mut hkey).is_ok() {
            let val_name: Vec<u16> = "ToastActivatorCLSID\0".encode_utf16().collect();
            let mut buf = [0u16; 64];
            let mut len = (buf.len() * 2) as u32;
            let mut typ = REG_SZ;
            if RegQueryValueExW(hkey, windows::core::PCWSTR(val_name.as_ptr()), None, Some(&mut typ), Some(buf.as_mut_ptr() as *mut _), Some(&mut len)).is_ok() {
                let s = String::from_utf16_lossy(&buf);
                if let Some(guid) = parse_guid(&s) {
                    return Some(guid);
                }
            }
        }
    }

    activator_from_shortcut(&find_start_menu_shortcut(app_name?)?)
}

fn extract_exe_path_from_command(cmd: &str) -> Option<std::path::PathBuf> {
    let clean = cmd.trim();
    if clean.starts_with('"') {
        let rest = &clean[1..];
        if let Some(end) = rest.find('"') {
            let p = std::path::PathBuf::from(&rest[..end]);
            if p.is_file() {
                return Some(p);
            }
        }
    } else if let Some(space_idx) = clean.find(' ') {
        let p = std::path::PathBuf::from(&clean[..space_idx]);
        if p.is_file() {
            return Some(p);
        }
    } else {
        let p = std::path::PathBuf::from(clean);
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

fn resolve_protocol_app(protocol: &str) -> Option<(String, Option<String>)> {
    use windows::Win32::System::Registry::{RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CLASSES_ROOT, KEY_READ, REG_SZ};
    use windows::core::PCWSTR;

    let subkey = format!("{}\\\\shell\\\\open\\\\command\0", protocol);
    let subkey_wide: Vec<u16> = subkey.encode_utf16().collect();
    let mut hkey = HKEY::default();
    unsafe {
        if RegOpenKeyExW(HKEY_CLASSES_ROOT, PCWSTR(subkey_wide.as_ptr()), 0, KEY_READ, &mut hkey).is_ok() {
            let mut buf = [0u16; 512];
            let mut len = (buf.len() * 2) as u32;
            let mut typ = REG_SZ;
            if RegQueryValueExW(hkey, PCWSTR(std::ptr::null()), None, Some(&mut typ), Some(buf.as_mut_ptr() as *mut _), Some(&mut len)).is_ok() {
                let end_idx = (len as usize / 2).saturating_sub(1);
                let cmd = String::from_utf16_lossy(&buf[..end_idx]);
                if let Some(exe_path) = extract_exe_path_from_command(&cmd) {
                    if let Some(stem) = exe_path.file_stem() {
                        let name = stem.to_string_lossy().to_string();
                        if name.eq_ignore_ascii_case("Antigravity IDE") || name.eq_ignore_ascii_case("Antigravity") {
                            return Some(("Antigravity IDE".to_string(), Some("Google.AntigravityIDE".to_string())));
                        }
                        return Some((name.clone(), Some(name)));
                    }
                }
            }
        }
    }
    None
}

fn extract_protocol_scheme(launch_args: &str) -> Option<String> {
    let clean = launch_args.trim();
    if let Some(pos) = clean.find("://") {
        let scheme = &clean[..pos];
        if !scheme.is_empty() && !scheme.contains(' ') && !scheme.contains('/') {
            return Some(scheme.to_lowercase());
        }
    } else if let Some(pos) = clean.find(':') {
        let scheme = &clean[..pos];
        if !scheme.is_empty() && !scheme.contains(' ') && !scheme.contains('/') && !scheme.contains('=') {
            return Some(scheme.to_lowercase());
        }
    }
    None
}

pub fn find_start_menu_shortcut(app_name: &str) -> Option<std::path::PathBuf> {
    let clean = app_name.trim().to_lowercase();
    if clean.is_empty() || clean == "app" {
        return None;
    }

    let mut search_dirs = Vec::new();
    if let Ok(appdata) = std::env::var("APPDATA") {
        search_dirs.push(std::path::PathBuf::from(appdata).join("Microsoft\\Windows\\Start Menu\\Programs"));
    }
    if let Ok(progdata) = std::env::var("ProgramData") {
        search_dirs.push(std::path::PathBuf::from(progdata).join("Microsoft\\Windows\\Start Menu\\Programs"));
    }

    let mut queue = search_dirs;
    while let Some(dir) = queue.pop() {
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    queue.push(path);
                } else if path.is_file() {
                    if let Some(ext) = path.extension() {
                        if ext.to_string_lossy().eq_ignore_ascii_case("lnk") {
                            let file_stem = path.file_stem().unwrap_or_default().to_string_lossy().to_lowercase();
                            if file_stem == clean || file_stem.contains(&clean) || clean.contains(&file_stem) {
                                return Some(path);
                            }
                        }
                    }
                }
            }
        }
    }
    None
}

/// Invokes Windows ShellExecuteW directly without spawning `explorer.exe` (which defaults
/// to opening File Explorer if target resolution fails).
pub fn win32_shell_open(target: &str, params: Option<&str>) -> bool {
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    use windows::core::PCWSTR;

    let target_wide: Vec<u16> = target.encode_utf16().chain(std::iter::once(0)).collect();
    let verb_wide: Vec<u16> = "open".encode_utf16().chain(std::iter::once(0)).collect();
    let params_wide: Option<Vec<u16>> = params.map(|p| p.encode_utf16().chain(std::iter::once(0)).collect());

    unsafe {
        let instance = ShellExecuteW(
            None,
            PCWSTR(verb_wide.as_ptr()),
            PCWSTR(target_wide.as_ptr()),
            params_wide.as_ref().map(|p| PCWSTR(p.as_ptr())).unwrap_or(PCWSTR::null()),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        );
        (instance.0 as usize) > 32
    }
}

/// Resolves a protocol URL's registered handler command line from the Windows Registry
/// (HKCU\\Software\\Classes\\<scheme> or HKCR\\<scheme>).
fn resolve_protocol_command(protocol_url: &str) -> Option<(std::path::PathBuf, Vec<String>)> {
    let scheme = protocol_url.split(':').next()?;
    if scheme.is_empty() || scheme.len() > 32 {
        return None;
    }

    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, HKEY_CLASSES_ROOT,
        KEY_READ,
    };
    use windows::core::PCWSTR;

    let subkeys = [
        format!("Software\\Classes\\{}\\shell\\open\\command", scheme),
        format!("{}\\shell\\open\\command", scheme),
    ];
    let root_keys = [HKEY_CURRENT_USER, HKEY_CLASSES_ROOT];

    for (root, subkey) in root_keys.iter().zip(subkeys.iter()) {
        let subkey_wide: Vec<u16> = subkey.encode_utf16().chain(std::iter::once(0)).collect();
        let mut hkey = HKEY::default();
        unsafe {
            if RegOpenKeyExW(*root, PCWSTR(subkey_wide.as_ptr()), 0, KEY_READ, &mut hkey).is_ok() {
                let mut buf_size = 0u32;
                if RegQueryValueExW(
                    hkey,
                    PCWSTR::null(),
                    None,
                    None,
                    None,
                    Some(&mut buf_size),
                ).is_ok() && buf_size > 0 {
                    let mut data = vec![0u16; (buf_size as usize / 2) + 1];
                    if RegQueryValueExW(
                        hkey,
                        PCWSTR::null(),
                        None,
                        None,
                        Some(data.as_mut_ptr() as *mut u8),
                        Some(&mut buf_size),
                    ).is_ok() {
                        let _ = RegCloseKey(hkey);
                        let cmd_str = String::from_utf16_lossy(&data)
                            .trim_matches('\0')
                            .trim()
                            .to_string();
                        if !cmd_str.is_empty() {
                            return parse_protocol_cmd_str(&cmd_str, protocol_url);
                        }
                    }
                }
                let _ = RegCloseKey(hkey);
            }
        }
    }
    None
}

fn parse_protocol_cmd_str(raw: &str, protocol_url: &str) -> Option<(std::path::PathBuf, Vec<String>)> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }

    let (exe_path, remainder) = if raw.starts_with('"') {
        let end_quote = raw[1..].find('"')?;
        let exe = &raw[1..1 + end_quote];
        let rem = raw[1 + end_quote + 1..].trim();
        (std::path::PathBuf::from(exe), rem)
    } else {
        let parts: Vec<&str> = raw.splitn(2, ' ').collect();
        (std::path::PathBuf::from(parts[0]), parts.get(1).copied().unwrap_or(""))
    };

    let mut tokens = Vec::new();
    if !remainder.is_empty() {
        let mut cur = String::new();
        let mut in_quotes = false;
        for c in remainder.chars() {
            if c == '"' {
                in_quotes = !in_quotes;
            } else if c.is_whitespace() && !in_quotes {
                if !cur.is_empty() {
                    tokens.push(cur.clone());
                    cur.clear();
                }
            } else {
                cur.push(c);
            }
        }
        if !cur.is_empty() {
            tokens.push(cur);
        }
    }

    let mut replaced = false;
    let mut final_args = Vec::new();
    for t in tokens {
        if t == "%1" || t == "%L" {
            final_args.push(protocol_url.to_string());
            replaced = true;
        } else if t.contains("%1") {
            final_args.push(t.replace("%1", protocol_url));
            replaced = true;
        } else {
            final_args.push(t);
        }
    }
    if !replaced {
        final_args.push(protocol_url.to_string());
    }

    Some((exe_path, final_args))
}

fn disambiguate_app_sender(
    raw_app_id: Option<&str>,
    raw_app_name: &str,
    launch_args: Option<&str>,
    logo_file_path: Option<&str>,
    title: &str,
) -> (Option<String>, String) {
    let raw_id_lower = raw_app_id.unwrap_or("").to_lowercase();
    let raw_name_lower = raw_app_name.to_lowercase();
    let title_lower = title.to_lowercase();
    let is_generic_host = raw_id_lower.contains("visualstudiocode")
        || raw_id_lower.starts_with("electron.app.")
        || raw_name_lower == "visual studio code"
        || raw_name_lower == "code"
        || raw_name_lower == "electron"
        || raw_name_lower == "app";

    // Antigravity is Electron/VS Code-based and its Windows toast AUMID can
    // resolve to Visual Studio Code; remap to Antigravity's own Start App ID.
    if raw_id_lower.contains("antigravity")
        || raw_name_lower.contains("antigravity")
        || title_lower.contains("antigravity")
    {
        let clean_name = if raw_name_lower.contains("visual studio code")
            || raw_name_lower == "code"
            || raw_name_lower == "app"
        {
            "Antigravity".to_string()
        } else {
            raw_app_name.to_string()
        };
        return (Some("Google.AntigravityIDE".to_string()), clean_name);
    }

    // 1. Check protocol in launch_args
    if let Some(args) = launch_args {
        if let Some(scheme) = extract_protocol_scheme(args) {
            let ignored = ["http", "https", "mailto", "file", "ftp", "shell", "ms-windows-store", "bing", "edge"];
            if !ignored.contains(&scheme.as_str()) {
                if scheme == "antigravity-ide" || scheme == "antigravity" {
                    return (Some("Google.AntigravityIDE".to_string()), "Antigravity IDE".to_string());
                }
                if let Some((resolved_name, resolved_id)) = resolve_protocol_app(&scheme) {
                    return (resolved_id, resolved_name);
                }
            }
        }
    }

    // 2. Check logo file path if from an upstream/generic host
    if let Some(logo_path) = logo_file_path {
        let logo_lower = logo_path.to_lowercase();
        if logo_lower.contains("antigravity ide") || logo_lower.contains("antigravity") {
            return (Some("Google.AntigravityIDE".to_string()), "Antigravity IDE".to_string());
        }
        if logo_lower.contains("cursor") {
            return (Some("Cursor".to_string()), "Cursor".to_string());
        }
        if logo_lower.contains("windsurf") {
            return (Some("Windsurf".to_string()), "Windsurf".to_string());
        }
        if logo_lower.contains("vscodium") {
            return (Some("VSCodium".to_string()), "VSCodium".to_string());
        }
    }

    // 3. Check title / prefix if from generic host
    if is_generic_host {
        let title_lower = title.to_lowercase();
        if title_lower.starts_with("antigravity") || title_lower.contains("antigravity —") {
            return (Some("Google.AntigravityIDE".to_string()), "Antigravity IDE".to_string());
        }
        if title_lower.starts_with("cursor") || title_lower.contains("cursor —") {
            return (Some("Cursor".to_string()), "Cursor".to_string());
        }
        if title_lower.starts_with("windsurf") || title_lower.contains("windsurf —") {
            return (Some("Windsurf".to_string()), "Windsurf".to_string());
        }
    }

    // Fallback: keep original
    (raw_app_id.map(|s| s.to_string()), raw_app_name.to_string())
}

fn extract_item(n: &windows::UI::Notifications::UserNotification) -> Option<NotificationItem> {
    let id = n.Id().ok()?;
    let app_info = n.AppInfo().ok();
    let raw_app_id = app_info
        .as_ref()
        .and_then(|info| info.AppUserModelId().ok())
        .map(|h| h.to_string())
        .filter(|s| !s.is_empty());
    let raw_app_name = app_info
        .as_ref()
        .and_then(|info| info.DisplayInfo().ok())
        .and_then(|disp| disp.DisplayName().ok())
        .map(|h| h.to_string())
        .unwrap_or_else(|| "App".to_string());

    let mut lines = Vec::new();
    if let Ok(notif) = n.Notification() {
        if let Ok(visual) = notif.Visual() {
            if let Ok(bindings) = visual.Bindings() {
                for binding in bindings {
                    if let Ok(texts) = binding.GetTextElements() {
                        lines = texts.into_iter().map(|t| t.Text().map(|h| h.to_string()).unwrap_or_default()).collect();
                        break;
                    }
                }
            }
        }
    }

    let title = lines.first().cloned().unwrap_or_default();
    let body = lines.get(1).cloned().unwrap_or_default();

    let toast_meta = get_toast_metadata_from_db(id);
    // On its way out already; ToastWatch keeps those.
    if toast_meta.passing || raw_app_id.as_ref().is_some_and(|a| a.starts_with(TRAY_ICON)) {
        return None;
    }
    let launch_args = toast_meta.launch_args;
    let icon_url = toast_meta.icon_url;
    let logo_file_path = toast_meta.logo_file_path.as_deref();
    // Only when the app can be reached: some (Phone Link) take replies from Windows alone.
    let sender = raw_app_id.as_deref().unwrap_or_default();
    let reply = toast_meta.reply.filter(|_| resolve_toast_activator_clsid(sender, Some(&raw_app_name)).is_some());
    let can_reply = reply.is_some();
    if let Some(reply) = reply {
        remember_reply(id, sender, &raw_app_name, reply);
    }
    let copy_reply = !can_reply && launch_args.as_deref().is_some_and(from_chat_site);

    let (app_id, app_name) = disambiguate_app_sender(
        raw_app_id.as_deref(),
        &raw_app_name,
        launch_args.as_deref(),
        logo_file_path,
        &title,
    );

    let timestamp = n.CreationTime()
        .map(|dt| {
            // Windows FileTime to Unix epoch milliseconds: (FileTime / 10,000) - 11,644,473,600,000
            let ms = (dt.UniversalTime / 10_000).saturating_sub(11_644_473_600_000);
            ms as u64
        })
        .unwrap_or_else(|_| {
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0)
        });

    let app_name_trunc: String = app_name.chars().take(80).collect();
    let title_trunc: String = title.chars().take(120).collect();
    let body_trunc: String = body.chars().take(240).collect();

    Some(NotificationItem {
        id,
        app_name: if app_name_trunc.is_empty() { "App".to_string() } else { app_name_trunc },
        title: title_trunc,
        body: body_trunc,
        timestamp,
        app_id,
        icon_url,
        launch_args,
        can_reply: can_reply || copy_reply,
        copy_reply,
        // From every line: mail apps put the message itself in the third.
        code: crate::otp::find(&lines.join("\n")),
    })
}

/// Windows lists them in an order of its own.
fn newest_first(items: &mut [NotificationItem]) {
    items.sort_by_key(|i| std::cmp::Reverse(i.timestamp));
}

fn added_payload(item: Option<NotificationItem>) -> NotificationPresencePayload {
    NotificationPresencePayload {
        has_notification: true,
        is_new: true,
        app_name: item.as_ref().map(|i| i.app_name.clone()),
        icon_url: item.as_ref().and_then(|i| i.icon_url.clone()),
        title: item.as_ref().map(|i| i.title.clone()),
        body: item.as_ref().map(|i| i.body.clone()),
        item,
        removed_id: None,
        initial_items: None,
    }
}

fn removed_payload(id: u32, remaining: usize) -> NotificationPresencePayload {
    NotificationPresencePayload {
        has_notification: remaining > 0,
        is_new: false,
        item: None,
        removed_id: Some(id),
        initial_items: None,
        app_name: None,
        icon_url: None,
        title: None,
        body: None,
    }
}

fn cleared_payload() -> NotificationPresencePayload {
    NotificationPresencePayload {
        has_notification: false,
        is_new: false,
        item: None,
        removed_id: None,
        initial_items: Some(Vec::new()),
        app_name: None,
        icon_url: None,
        title: None,
        body: None,
    }
}

const POLL_INTERVAL: std::time::Duration = std::time::Duration::from_millis(1500);
/// How often to see whether anything changed.
const WATCH_INTERVAL: std::time::Duration = std::time::Duration::from_millis(250);
/// Ask Windows itself now and then as well, should a change go unseen.
const WATCHED_POLL_INTERVAL: std::time::Duration = std::time::Duration::from_secs(10);
const RECONCILE_INTERVAL: std::time::Duration = std::time::Duration::from_millis(2500);
const ACCESS_INTERVAL: std::time::Duration = std::time::Duration::from_secs(5);

async fn sync_with_listener(
    app: &AppHandle,
    listener: &UserNotificationListener,
    active_ids: &Arc<Mutex<HashSet<u32>>>,
    kept: &Kept,
) {
    use windows::UI::Notifications::NotificationKinds;

    let notifs = match listener.GetNotificationsAsync(NotificationKinds::Toast) {
        Ok(op) => match op.await {
            Ok(n) => n,
            Err(_) => return,
        },
        Err(_) => return,
    };

    let kept = kept.lock().map_or(0, |k| k.len());
    let (added, removed, remaining) = {
        let Ok(mut ids) = active_ids.lock() else { return };
        let mut current = HashSet::new();
        let mut added = Vec::new();
        for n in &notifs {
            let Ok(id) = n.Id() else { continue };
            current.insert(id);
            if !ids.contains(&id) {
                if let Some(item) = extract_item(&n) {
                    added.push(item);
                } else {
                    current.remove(&id);
                }
            }
        }
        let removed: Vec<u32> = ids.difference(&current).copied().collect();
        *ids = current;
        (added, removed, ids.len() + kept)
    };
    drop(notifs);

    for id in removed {
        dlog!("[NOTIFICATIONS] (sync) REMOVED id: {}", id);
        let _ = app.emit("notification-presence", removed_payload(id, remaining));
    }
    // Oldest first, so the newest ends up as the visible preview.
    let mut added = added;
    added.sort_by_key(|i| i.timestamp);
    for item in added {
        dlog!("[NOTIFICATIONS] (sync) ADDED {}", item.id);
        let _ = app.emit("notification-presence", added_payload(Some(item)));
    }
}

/// Follow Windows' notifications. Its own events need package identity, so
/// unpackaged and dev builds always live on this; packaged ones (`events`) only
/// need it because Windows can drop Removed events on "Clear all" or
/// sleep/wake, and never sends any for what it doesn't keep.
async fn follow_notifications(app: AppHandle, listener: UserNotificationListener, active_ids: Arc<Mutex<HashSet<u32>>>, kept: Kept, events: bool) {
    let mut watch = ToastWatch::new();
    let interval = if events {
        RECONCILE_INTERVAL
    } else if watch.is_some() {
        WATCHED_POLL_INTERVAL
    } else {
        POLL_INTERVAL
    };
    let mut synced = std::time::Instant::now();
    loop {
        tokio::time::sleep(if watch.is_some() { WATCH_INTERVAL } else { interval }).await;
        let changed = watch.as_mut().is_some_and(|w| w.changed());
        if changed {
            for item in watch.as_mut().map(|w| w.passing()).unwrap_or_default() {
                dlog!("[NOTIFICATIONS] kept {} from {}", item.id, item.app_name);
                if let Ok(mut kept) = kept.lock() {
                    kept.insert(0, item.clone());
                    kept.truncate(KEPT_MAX);
                }
                let _ = app.emit("notification-presence", added_payload(Some(item)));
            }
        }
        let due = synced.elapsed() >= interval && !(events && active_ids.lock().is_ok_and(|ids| ids.is_empty()));
        if due || (changed && !events) {
            synced = std::time::Instant::now();
            sync_with_listener(&app, &listener, &active_ids, &kept).await;
        }
    }
}

pub fn init(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let active_ids = Arc::new(Mutex::new(HashSet::<u32>::new()));
    let kept = Kept::default();
    app.manage(NotificationState { active_ids: active_ids.clone(), kept: kept.clone() });
    let app_handle = app.handle().clone();

    // Spawn listener initialization in a background tokio task
    tauri::async_runtime::spawn(async move {
        if let Err(e) = setup_notification_listener(app_handle, active_ids, kept).await {
            crate::elog!("[NOTIFICATIONS] Initialization error: {:?}", e);
        }
    });

    Ok(())
}

async fn setup_notification_listener(
    app: AppHandle,
    active_ids: Arc<Mutex<HashSet<u32>>>,
    kept: Kept,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    dlog!("[NOTIFICATIONS] Initializing Windows UserNotificationListener...");

    let listener = match UserNotificationListener::Current() {
        Ok(l) => l,
        Err(e) => {
            crate::elog!("[NOTIFICATIONS] UserNotificationListener not supported or unavailable: {:?}", e);
            return Ok(());
        }
    };

    // Check access status
    let current_status = listener.GetAccessStatus().unwrap_or(UserNotificationListenerAccessStatus::Unspecified);
    dlog!("[NOTIFICATIONS] Current access status: {:?}", current_status);

    let access_status = if current_status == UserNotificationListenerAccessStatus::Unspecified {
        dlog!("[NOTIFICATIONS] Requesting access via RequestAccessAsync...");
        match listener.RequestAccessAsync() {
            Ok(op) => match op.await {
                Ok(status) => status,
                Err(e) => {
                    crate::elog!("[NOTIFICATIONS] RequestAccessAsync error: {:?}", e);
                    UserNotificationListenerAccessStatus::Denied
                }
            },
            Err(e) => {
                crate::elog!("[NOTIFICATIONS] Failed to start RequestAccessAsync: {:?}", e);
                UserNotificationListenerAccessStatus::Denied
            }
        }
    } else {
        current_status
    };

    dlog!("[NOTIFICATIONS] Resolved access status: {:?}", access_status);

    // The setup asks for this while FLOAT is running, so wait for the switch.
    if access_status != UserNotificationListenerAccessStatus::Allowed {
        dlog!("[NOTIFICATIONS] Notification access not allowed ({:?}). Waiting for it.", access_status);
        while !notification_access() {
            tokio::time::sleep(ACCESS_INTERVAL).await;
        }
    }

    // Seed initial active notifications on startup
    if let Ok(op) = listener.GetNotificationsAsync(windows::UI::Notifications::NotificationKinds::Toast) {
        if let Ok(notifs) = op.await {
            let mut initial_items = Vec::new();
            if let Ok(mut ids) = active_ids.lock() {
                for n in &notifs {
                    if let Some(item) = extract_item(&n) {
                        ids.insert(item.id);
                        initial_items.push(item);
                    }
                }
                newest_first(&mut initial_items);
                dlog!("[NOTIFICATIONS] Initial active toast count seeded: {}", ids.len());
            }

            let has_notification = !initial_items.is_empty();
            let first_item = initial_items.first().cloned();

            let payload = NotificationPresencePayload {
                has_notification,
                is_new: false,
                item: first_item.clone(),
                removed_id: None,
                initial_items: Some(initial_items),
                app_name: first_item.as_ref().map(|i| i.app_name.clone()),
                icon_url: first_item.as_ref().and_then(|i| i.icon_url.clone()),
                title: first_item.as_ref().map(|i| i.title.clone()),
                body: first_item.as_ref().map(|i| i.body.clone()),
            };
            let _ = app.emit("notification-presence", payload);
        }
    }

    // Register NotificationChanged handler
    let app_clone = app.clone();
    let active_ids_clone = active_ids.clone();
    let kept_clone = kept.clone();
    let listener_clone = listener.clone();

    let handler = TypedEventHandler::<UserNotificationListener, UserNotificationChangedEventArgs>::new(
        move |_sender, args: &Option<UserNotificationChangedEventArgs>| {
            if let Some(event_args) = args {
                if let Ok(change_kind) = event_args.ChangeKind() {
                    let id = event_args.UserNotificationId().unwrap_or(0);
                    match change_kind {
                        UserNotificationChangedKind::Added => {
                            let item = listener_clone
                                .GetNotification(id)
                                .ok()
                                .and_then(|n| extract_item(&n));
                            if let Some(item) = item {
                                dlog!("[NOTIFICATIONS] Windows notification ADDED (id: {})", id);
                                if let Ok(mut ids) = active_ids_clone.lock() {
                                    ids.insert(id);
                                }
                                let _ = app_clone.emit("notification-presence", added_payload(Some(item)));
                            }
                        }
                        UserNotificationChangedKind::Removed => {
                            dlog!("[NOTIFICATIONS] Windows notification REMOVED (id: {})", id);
                            let remaining_count = if let Ok(mut ids) = active_ids_clone.lock() {
                                // Windows lets go of one that is kept here.
                                if !ids.remove(&id) {
                                    return Ok(());
                                }
                                ids.len() + kept_clone.lock().map_or(0, |k| k.len())
                            } else {
                                0
                            };
                            dlog!("[NOTIFICATIONS] Remaining active notifications: {}", remaining_count);
                            let _ = app_clone.emit(
                                "notification-presence",
                                removed_payload(id, remaining_count),
                            );
                        }
                        _ => {}
                    }
                }
            }
            Ok(())
        },
    );

    match listener.NotificationChanged(&handler) {
        Ok(token) => {
            dlog!("[NOTIFICATIONS] NotificationChanged event listener successfully registered (token: {:?})", token);
            tauri::async_runtime::spawn(follow_notifications(app, listener, active_ids, kept, true));
        }
        Err(e) => {
            dlog!(
                "[NOTIFICATIONS] NotificationChanged unavailable ({:?}); falling back to polling",
                e
            );
            tauri::async_runtime::spawn(follow_notifications(app, listener, active_ids, kept, false));
        }
    }

    Ok(())
}

/// Whether Windows lets FLOAT read notifications (Settings > Privacy).
#[tauri::command]
pub fn notification_access() -> bool {
    UserNotificationListener::Current()
        .and_then(|l| l.GetAccessStatus())
        .is_ok_and(|s| s == UserNotificationListenerAccessStatus::Allowed)
}

#[tauri::command]
pub fn remove_notification(
    id: u32,
    state: tauri::State<'_, NotificationState>,
    app: AppHandle,
) -> Result<(), String> {
    dlog!("[NOTIFICATIONS] remove_notification called for id: {}", id);
    if let Ok(listener) = UserNotificationListener::Current() {
        if let Err(e) = listener.RemoveNotification(id) {
            eprintln!("[NOTIFICATIONS] RemoveNotification({}) error: {:?}", id, e);
        }
    }
    if let (Ok(mut ids), Ok(mut kept)) = (state.active_ids.lock(), state.kept.lock()) {
        let before = ids.len() + kept.len();
        ids.remove(&id);
        kept.retain(|i| i.id != id);
        let left = ids.len() + kept.len();
        if left < before {
            let _ = app.emit("notification-presence", removed_payload(id, left));
        }
    }
    Ok(())
}

/// Hand a click or a reply to the class the app registered for its
/// notifications, as Windows does. False if it has none or it didn't answer.
fn activate_toast(app_id: &str, app_name: Option<&str>, arguments: &str, reply: Option<(&str, &str)>) -> bool {
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_LOCAL_SERVER, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Notifications::{INotificationActivationCallback, NOTIFICATION_USER_INPUT_DATA};

    let Some(clsid) = resolve_toast_activator_clsid(app_id, app_name) else { return false };
    let (app_id, arguments) = (HSTRING::from(app_id), HSTRING::from(arguments));
    let reply = reply.map(|(key, text)| (HSTRING::from(key), HSTRING::from(text)));
    let inputs: Vec<_> = reply
        .iter()
        .map(|(key, text)| NOTIFICATION_USER_INPUT_DATA { Key: PCWSTR(key.as_ptr()), Value: PCWSTR(text.as_ptr()) })
        .collect();
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        CoCreateInstance::<_, INotificationActivationCallback>(&clsid, None, CLSCTX_LOCAL_SERVER)
            .and_then(|callback| callback.Activate(PCWSTR(app_id.as_ptr()), PCWSTR(arguments.as_ptr()), &inputs))
            .map_err(|e| crate::elog!("[NOTIFICATIONS] {app_id} didn't take it: {e}"))
            .is_ok()
    }
}

/// Answer a notification that has a reply box. The app sends the message
/// itself, to the chat this notification is about.
#[tauri::command]
pub async fn reply_to_notification(id: u32, app_id: String, app_name: Option<String>, text: String) -> Result<(), String> {
    let text = text.trim().to_string();
    if text.is_empty() {
        return Err("Nothing to send".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let name = app_name.as_deref().unwrap_or("the app");
        let known = REPLIES.lock().ok().and_then(|k| k.iter().find(|k| k.0 == id).cloned());
        let (sender, sender_name, reply) = known
            .or_else(|| Some((id, app_id.trim().to_string(), name.to_string(), get_toast_metadata_from_db(id).reply?)))
            .map(|(_, sender, sender_name, reply)| (sender, sender_name, reply))
            .ok_or("This notification is gone. Open the chat to reply.")?;
        if activate_toast(&sender, Some(&sender_name), &reply.arguments, Some((&reply.input, &text))) {
            Ok(())
        } else {
            Err(format!("Couldn't reach {name}. Your reply was not sent."))
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn open_notification_app(
    app_id: Option<String>,
    app_name: Option<String>,
    launch_args: Option<String>,
) -> Result<(), String> {
    dlog!(
        "[NOTIFICATIONS] open_notification_app: appId={:?}, appName={:?}, launchArgs={:?}",
        app_id,
        app_name,
        launch_args
    );

    let clean_aumid = app_id.as_deref().unwrap_or("").trim();
    let args_str = launch_args.as_deref().unwrap_or("").trim();

    // A balloon tip can't be answered: its program opens itself when started again.
    if TRAY_PROGRAMS.lock().is_ok_and(|known| known.iter().any(|p| p == clean_aumid)) && win32_shell_open(clean_aumid, None) {
        return Ok(());
    }

    // 1. Try COM INotificationActivationCallback if the app registers a ToastActivatorCLSID (e.g. WhatsApp, Slack)
    if !clean_aumid.is_empty() {
        if activate_toast(clean_aumid, app_name.as_deref(), args_str, None) {
            dlog!("[NOTIFICATIONS] Deep-activated app {} with args: {}", clean_aumid, args_str);
            return Ok(());
        }
    }

    // 2. If launch_args is a protocol URI (e.g. antigravity-ide://, whatsapp://, slack://, discord://, spotify:, http://, https://, etc.)
    // (Chrome's own launch data merely has a web address in it.)
    let is_scheme = |s: &str| s.starts_with(|c: char| c.is_ascii_alphabetic()) && s.chars().all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c));
    if extract_protocol_scheme(args_str).is_some_and(|s| s != "shell" && is_scheme(&s)) {
        dlog!("[NOTIFICATIONS] Launching protocol URI: {}", args_str);
        if win32_shell_open(args_str, None) {
            dlog!("[NOTIFICATIONS] Successfully launched protocol URI via ShellExecuteW");
            return Ok(());
        }
        if let Some((exe_path, args)) = resolve_protocol_command(args_str) {
            dlog!("[NOTIFICATIONS] Spawning protocol binary {:?} with args {:?}", exe_path, args);
            if std::process::Command::new(&exe_path).args(&args).spawn().is_ok() {
                return Ok(());
            }
        }
    }

    // 3. Try Start Menu shortcut matching app_name
    if let Some(ref name) = app_name {
        if let Some(shortcut) = find_start_menu_shortcut(name) {
            dlog!("[NOTIFICATIONS] Launching matching Start Menu shortcut: {:?}", shortcut);
            let shortcut_str = shortcut.to_string_lossy();
            let params = if args_str.is_empty() { None } else { Some(args_str) };
            if win32_shell_open(&shortcut_str, params) {
                return Ok(());
            }
        }
    }

    // 4. Try IApplicationActivationManager::ActivateApplication with args
    if !clean_aumid.is_empty() {
        unsafe {
            use windows::Win32::System::Com::{
                CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
            };
            use windows::Win32::UI::Shell::{
                ApplicationActivationManager, IApplicationActivationManager, AO_NONE,
            };
            use windows::core::HSTRING;

            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            if let Ok(manager) =
                CoCreateInstance::<_, IApplicationActivationManager>(&ApplicationActivationManager, None, CLSCTX_INPROC_SERVER)
            {
                let h_aumid = HSTRING::from(clean_aumid);
                let h_args = HSTRING::from(args_str);
                if let Ok(pid) = manager.ActivateApplication(&h_aumid, &h_args, AO_NONE) {
                    dlog!(
                        "[NOTIFICATIONS] Activated app {} (pid {}) with args: {}",
                        clean_aumid,
                        pid,
                        args_str
                    );
                    return Ok(());
                }
            }
        }

        // Fallback: win32_shell_open shell:AppsFolder\<aumid>
        let target = format!("shell:AppsFolder\\{}", clean_aumid);
        if win32_shell_open(&target, None) {
            return Ok(());
        }
    }

    // 5. Fallback: app_name
    if let Some(ref name) = app_name {
        let clean = name.trim();
        if !clean.is_empty() {
            let target = format!("shell:AppsFolder\\{}", clean);
            let _ = win32_shell_open(&target, None);
        }
    }

    Ok(())
}

#[tauri::command]
pub async fn clear_all_notifications(
    state: tauri::State<'_, NotificationState>,
    app: AppHandle,
) -> Result<(), String> {
    dlog!("[NOTIFICATIONS] clear_all_notifications called");
    if let Ok(listener) = UserNotificationListener::Current() {
        let _ = listener.ClearNotifications();
        if let Ok(op) = listener.GetNotificationsAsync(windows::UI::Notifications::NotificationKinds::Toast) {
            if let Ok(notifs) = op.await {
                for n in notifs {
                    if let Ok(id) = n.Id() {
                        let _ = listener.RemoveNotification(id);
                    }
                }
            }
        }

        // Also check wpndatabase.db for any remaining active toasts and remove them
        if let Some(conn) = open_toast_db() {
            if let Ok(mut stmt) = conn.prepare("SELECT Id FROM Notification WHERE Type = 'toast'") {
                if let Ok(rows) = stmt.query_map([], |row| row.get::<_, u32>(0)) {
                    for id in rows.flatten() {
                        let _ = listener.RemoveNotification(id);
                    }
                }
            }
        }
    }
    if let Ok(mut kept) = state.kept.lock() {
        kept.clear();
    }
    if let Ok(mut ids) = state.active_ids.lock() {
        ids.clear();
    }
    let _ = app.emit("notification-presence", cleared_payload());
    Ok(())
}

#[tauri::command]
pub async fn get_active_notifications(
    state: tauri::State<'_, NotificationState>,
    app: AppHandle,
) -> Result<Vec<NotificationItem>, String> {
    let kept = state.kept.lock().map(|k| k.clone()).unwrap_or_default();
    if let Ok(listener) = UserNotificationListener::Current() {
        if let Ok(op) = listener.GetNotificationsAsync(windows::UI::Notifications::NotificationKinds::Toast) {
            if let Ok(notifs) = op.await {
                let mut items = kept;
                let mut current = HashSet::new();
                for n in notifs {
                    if let Some(item) = extract_item(&n) {
                        current.insert(item.id);
                        items.push(item);
                    }
                }
                newest_first(&mut items);
                let became_empty = if let Ok(mut ids) = state.active_ids.lock() {
                    let was_non_empty = !ids.is_empty();
                    *ids = current;
                    was_non_empty && ids.is_empty()
                } else {
                    false
                };
                if became_empty && items.is_empty() {
                    let _ = app.emit("notification-presence", cleared_payload());
                }
                return Ok(items);
            }
        }
    }
    Ok(kept)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_reply_box() {
        // As WhatsApp writes it.
        let xml = r#"<toast launch="type=open&amp;key=msg%3A1"><actions><input id="quickReplyInputBoxId" type="text" placeHolderContent="Type a reply" /><action content="Send" arguments="type=reply&amp;key=msg%3A1%40g.us" activationType="background" hint-inputId="quickReplyInputBoxId" /><action content="Mute" arguments="type=mute" placement="contextMenu" /></actions></toast>"#;
        let reply = extract_reply(xml).unwrap();
        assert_eq!((reply.arguments.as_str(), reply.input.as_str()), ("type=reply&key=msg%3A1%40g.us", "quickReplyInputBoxId"));
        // Buttons only (a snooze list is an input too), or a box nothing sends.
        assert_eq!(extract_reply(r#"<actions><input id="s" type="selection"/><action content="Snooze" hint-inputId="s" arguments="z"/></actions>"#), None);
        assert_eq!(extract_reply(r#"<actions><input id="b" type="text"/><action content="Mute" arguments="m"/></actions>"#), None);
    }

    #[test]
    fn finds_a_browsers_reply_box() {
        let xml = r#"<toast launch="0|0|Default|0|https://chat.example/|p#1"><actions><input id="userResponse" type="text" placeHolderContent="Reply"/><action content="Settings" placement="contextMenu" activationType="foreground" arguments="2|0|x"/><action content="Send" activationType="foreground" arguments="1|0|0|Default|0|https://chat.example/|p#1"/></actions></toast>"#;
        assert_eq!(extract_reply(xml), Some(ToastReply { arguments: "1|0|0|Default|0|https://chat.example/|p#1".into(), input: "userResponse".into() }));
    }

    #[test]
    fn knows_chat_sites() {
        assert!(from_chat_site("0|0|Default|0|https://www.instagram.com/|p#https://www.instagram.com/#1"));
        assert!(from_chat_site("0|1|Profile 1|0|https://web.whatsapp.com/|n"));
        assert!(!from_chat_site("0|0|Default|0|https://news.example/|https://instagram.com/"), "a site that merely mentions one");
        assert!(!from_chat_site("0|0|Default|0|https://notx.com/|n") && !from_chat_site("action=Click&key=1"));
    }

    #[test]
    #[ignore = "reads what is installed here"]
    fn reaches_store_apps_and_browsers() {
        for (id, name) in [("5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App", "WhatsApp"), ("Chrome", "Google Chrome"), ("MSEdge", "Microsoft Edge"), ("Microsoft.OutlookForWindows_8wekyb3d8bbwe!Microsoft.OutlookforWindows", "Outlook"), ("Claude_pzs8sxrjxfjjc!Claude", "Claude"), ("Microsoft.YourPhone_8wekyb3d8bbwe!App", "Phone Link")] {
            println!("{name}: {:?}", resolve_toast_activator_clsid(id, Some(name)));
        }
    }

    #[test]
    fn reads_a_balloon_tip() {
        // As Windows writes one down.
        let xml = r#"<toast bannerOnly="true"><visual><binding template="ToastImageAndText02"><image id="1" src="file:///C:\a.png"/><text id="1">Time for a break</text><text id="2">You&apos;ve been at it for 1 h &amp; 5 min.</text></binding></visual></toast>"#;
        let item = passing_item(7, 134_114_760_000_000_000, xml, "Some.App", Some("Wellbeing".into())).unwrap();
        assert_eq!((item.title.as_str(), item.body.as_str()), ("Time for a break", "You've been at it for 1 h & 5 min."));
        assert_eq!((item.app_name.as_str(), item.timestamp), ("Wellbeing", 1_767_002_400_000));
        let stays = xml.replace(r#" bannerOnly="true""#, "").replace("Time for", r#"bannerOnly="true""#);
        assert!(passing_item(8, 0, &stays, "Some.App", None).is_none(), "Windows keeps this one itself");
        assert_eq!(tray_program("0"), None);
    }

    /// Reads (never activates) what this PC's Chrome registered, if it's here.
    #[test]
    fn finds_who_handles_a_notification_click() {
        let chrome = find_start_menu_shortcut("Google Chrome").and_then(|s| activator_from_shortcut(&s));
        println!("chrome: {chrome:?}");
        assert!(chrome.is_none_or(|id| id != windows::core::GUID::zeroed()));
        // Chrome's launch data has an address in it but isn't one.
        assert_ne!(extract_protocol_scheme("https://a.b/c").as_deref(), extract_protocol_scheme("0|0|Default|0|https://a.b/|x").as_deref());
    }
}
