//! Windows' Night light. There is no call for it, only the record Windows keeps
//! of its switch in the registry, which it follows as soon as that changes.
//!
//! shortcut: the record's format is undocumented. Anything unexpected is left
//! alone, and the island opens Windows' own setting instead.

use windows::core::{w, HSTRING};
use windows::Win32::Foundation::ERROR_SUCCESS;
use windows::Win32::System::Registry::{RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_BINARY, RRF_RT_REG_BINARY};

const KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\CloudStore\Store\DefaultAccount\Current\default$windows.data.bluelightreduction.bluelightreductionstate\windows.data.bluelightreduction.bluelightreductionstate";

// Where the record says on or off; "on" also has two bytes more further along.
const STATE: usize = 18;
const ON: u8 = 0x15;
const OFF: u8 = 0x13;
const EXTRA: usize = 23;
const EXTRA_BYTES: [u8; 2] = [0x10, 0x00];
/// When it was changed: Windows ignores a record that isn't newer.
const STAMP: std::ops::Range<usize> = 10..15;

fn is_on(record: &[u8]) -> Option<bool> {
    let known = record.starts_with(&[0x43, 0x42, 0x01, 0x00]) && record.len() > EXTRA + 2 && record[19..23] == [0x43, 0x42, 0x01, 0x00];
    match record.get(STATE).filter(|_| known)? {
        &ON if record[EXTRA..EXTRA + 2] == EXTRA_BYTES => Some(true),
        &OFF => Some(false),
        _ => None,
    }
}

fn switched(record: &[u8], on: bool) -> Option<Vec<u8>> {
    let was = is_on(record)?;
    let mut next = record.to_vec();
    if was == on {
        return Some(next);
    }
    next[STATE] = if on { ON } else { OFF };
    if on {
        next.splice(EXTRA..EXTRA, EXTRA_BYTES);
    } else {
        next.drain(EXTRA..EXTRA + 2);
    }
    // A number of seven-bit pieces: the first that can still grow does.
    let grows = STAMP.clone().find(|&i| next[i] & 0x7f != 0x7f)?;
    next[grows] += 1;
    Some(next)
}

fn read() -> Option<Vec<u8>> {
    let mut data = [0u8; 256];
    let mut size = data.len() as u32;
    let status = unsafe {
        RegGetValueW(HKEY_CURRENT_USER, &HSTRING::from(KEY), w!("Data"), RRF_RT_REG_BINARY, None, Some(data.as_mut_ptr().cast()), Some(&mut size))
    };
    (status == ERROR_SUCCESS).then(|| data[..size as usize].to_vec())
}

/// None when Windows keeps it in a way FLOAT doesn't know.
pub fn state() -> Option<bool> {
    is_on(&read()?)
}

pub fn set(on: bool) -> Result<(), String> {
    let record = read().and_then(|r| switched(&r, on)).ok_or("Night light can only be changed in Windows Settings here")?;
    let status = unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, &HSTRING::from(KEY), w!("Data"), REG_BINARY.0, Some(record.as_ptr().cast()), record.len() as u32) };
    if status == ERROR_SUCCESS {
        Ok(())
    } else {
        Err("Windows didn't let FLOAT change Night light".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const OFF_RECORD: [u8; 41] = [
        0x43, 0x42, 0x01, 0x00, 0x0a, 0x02, 0x01, 0x00, 0x2a, 0x06, 0x97, 0x90, 0xca, 0xd9, 0x06, 0x2a, 0x2b, 0x0e, 0x13, 0x43, 0x42, 0x01, 0x00, 0xd0, 0x0a, 0x02,
        0xc6, 0x14, 0x80, 0xdb, 0xf8, 0xbe, 0xcd, 0xdc, 0xe5, 0xee, 0x01, 0x00, 0x00, 0x00, 0x00,
    ];

    #[test]
    fn switches_the_record_there_and_back() {
        assert_eq!(is_on(&OFF_RECORD), Some(false));
        let on = switched(&OFF_RECORD, true).unwrap();
        assert_eq!((is_on(&on), on.len(), on[10]), (Some(true), 43, 0x98));
        let off = switched(&on, false).unwrap();
        assert_eq!((is_on(&off), off.len(), &off[15..]), (Some(false), 41, &OFF_RECORD[15..]));
        assert_eq!(switched(&OFF_RECORD, false).unwrap(), OFF_RECORD);
    }

    #[test]
    fn leaves_what_it_does_not_know_alone() {
        assert_eq!(is_on(b""), None);
        assert_eq!(switched(&[0u8; 60], true), None);
        let mut full = OFF_RECORD;
        full[10..15].fill(0xff);
        assert_eq!(switched(&full, true), None);
    }

    /// Turns the real Night light on and back for a moment.
    #[test]
    #[ignore = "changes the screen"]
    fn switches_the_real_one() {
        let was = state().expect("known record");
        set(!was).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(1200));
        assert_eq!(state(), Some(!was), "Windows kept it");
        set(was).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert_eq!(state(), Some(was));
    }
}
