//! USB drives and memory cards: announced when they arrive and when they go,
//! with their free space, to open or eject. Polled by `sysmon.rs`.

use serde::Serialize;
use std::os::windows::process::CommandExt;
use windows::core::HSTRING;
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::Storage::FileSystem::{
    BusTypeMmc, BusTypeSd, BusTypeUsb, CreateFileW, GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives, GetVolumeInformationW,
    FILE_FLAGS_AND_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
};
use windows::Win32::System::Ioctl::{
    PropertyStandardQuery, StorageDeviceProperty, IOCTL_STORAGE_QUERY_PROPERTY, STORAGE_DEVICE_DESCRIPTOR, STORAGE_PROPERTY_QUERY,
};
use windows::Win32::System::IO::DeviceIoControl;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const DRIVE_REMOVABLE: u32 = 2;
const DRIVE_FIXED: u32 = 3;

#[derive(Clone, PartialEq, Serialize, Debug)]
pub struct Drive {
    /// "E:"
    letter: String,
    name: String,
    free: u64,
    total: u64,
}

#[derive(Clone, Serialize)]
pub struct DriveNews {
    present: bool,
    #[serde(flatten)]
    drive: Drive,
}

/// Google Drive, a mounted image and the like pose as disks; only the bus tells.
fn on_usb(letter: &str) -> bool {
    unsafe {
        // No access rights asked for: enough for this question, without being an admin.
        let Ok(volume) = CreateFileW(
            &HSTRING::from(format!(r"\\.\{letter}")),
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            None,
            OPEN_EXISTING,
            FILE_FLAGS_AND_ATTRIBUTES(0),
            None,
        ) else {
            return false;
        };
        let query = STORAGE_PROPERTY_QUERY { PropertyId: StorageDeviceProperty, QueryType: PropertyStandardQuery, ..Default::default() };
        let mut answer = STORAGE_DEVICE_DESCRIPTOR::default();
        let mut len = 0u32;
        let ok = DeviceIoControl(
            volume,
            IOCTL_STORAGE_QUERY_PROPERTY,
            Some(&query as *const _ as *const _),
            std::mem::size_of_val(&query) as u32,
            Some(&mut answer as *mut _ as *mut _),
            std::mem::size_of_val(&answer) as u32,
            Some(&mut len),
            None,
        )
        .as_bool();
        CloseHandle(volume);
        ok && [BusTypeUsb, BusTypeSd, BusTypeMmc].contains(&answer.BusType)
    }
}

/// None for anything but a USB drive or a card that is ready to be read.
fn look(letter: &str) -> Option<Drive> {
    let root = HSTRING::from(format!("{letter}\\"));
    let mut label = [0u16; 64];
    let (mut free, mut total) = (0u64, 0u64);
    unsafe {
        if ![DRIVE_REMOVABLE, DRIVE_FIXED].contains(&GetDriveTypeW(&root)) || !on_usb(letter) {
            return None;
        }
        // An empty card reader has a letter but no volume.
        if !GetVolumeInformationW(&root, Some(&mut label), None, None, None, None).as_bool()
            || !GetDiskFreeSpaceExW(&root, Some(&mut free), Some(&mut total), None).as_bool()
        {
            return None;
        }
    }
    let len = label.iter().position(|&c| c == 0).unwrap_or(label.len());
    let name = Some(String::from_utf16_lossy(&label[..len])).filter(|n| !n.trim().is_empty()).unwrap_or_else(|| "USB drive".into());
    Some(Drive { letter: letter.into(), name, free, total })
}

/// The drives that are in, and what changed since the last look.
#[derive(Default)]
pub struct Drives {
    letters: u32,
    /// Letters without a volume yet, and how many more looks they get.
    waiting: Vec<(String, u8)>,
    known: Vec<Drive>,
}

impl Drives {
    /// What is already in when FLOAT starts is no news.
    pub fn new() -> Drives {
        let mut drives = Drives::default();
        drives.news();
        drives
    }

    pub fn news(&mut self) -> Vec<DriveNews> {
        let letters = unsafe { GetLogicalDrives() };
        if letters == self.letters && self.waiting.is_empty() {
            return Vec::new();
        }
        let has = |mask: u32, i: u32| mask & (1 << i) != 0;
        let name = |i: u32| format!("{}:", (b'A' + i as u8) as char);
        let (gone, stay) = std::mem::take(&mut self.known).into_iter().partition::<Vec<_>, _>(|d| !(0..26).any(|i| has(letters, i) && name(i) == d.letter));
        self.known = stay;
        let mut news: Vec<_> = gone.into_iter().map(|drive| DriveNews { present: false, drive }).collect();
        // Windows gives a drive its letter a moment before it can be read.
        self.waiting.extend((0..26).filter(|&i| has(letters, i) && !has(self.letters, i)).map(|i| (name(i), 5)));
        self.letters = letters;
        for (letter, looks) in std::mem::take(&mut self.waiting) {
            if let Some(drive) = look(&letter) {
                self.known.push(drive.clone());
                news.push(DriveNews { present: true, drive });
            } else if looks > 1 {
                self.waiting.push((letter, looks - 1));
            }
        }
        news
    }
}

/// "E:", and nothing else: it goes into a command line.
fn check(letter: &str) -> Result<&str, String> {
    let b = letter.as_bytes();
    if b.len() == 2 && b[0].is_ascii_uppercase() && b[1] == b':' {
        Ok(letter)
    } else {
        Err("not a drive".into())
    }
}

#[tauri::command]
pub fn open_drive(letter: String) -> Result<(), String> {
    crate::explorer::show(std::path::Path::new(&format!("{}\\", check(&letter)?)), false)
}

/// Eject as Explorer does. Windows itself says so when a program still uses
/// the drive; when it worked, the drive goes away and `Drives` tells.
#[tauri::command]
pub fn eject_drive(letter: String) -> Result<(), String> {
    let script = format!("(New-Object -ComObject Shell.Application).Namespace(17).ParseName('{}').InvokeVerb('Eject'); Start-Sleep 10", check(&letter)?);
    std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_drive_letters_reach_the_command_line() {
        assert_eq!(check("E:"), Ok("E:"));
        for bad in ["e:", "E", "E:\\", "'); calc; ('", ""] {
            assert!(check(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_drive_that_goes_is_told_once() {
        let stick = Drive { letter: "Z:".into(), name: "STICK".into(), free: 1, total: 2 };
        let mut drives = Drives::new();
        // The system drive isn't on USB, and neither is a build server's.
        drives.known.push(stick);
        drives.letters |= 1 << 25;
        let news = drives.news();
        assert!(news.len() == 1 && !news[0].present && news[0].drive.name == "STICK");
        assert!(drives.news().is_empty());
    }
}
