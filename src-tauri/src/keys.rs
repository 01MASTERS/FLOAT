//! Caps Lock and the typing language: a word on the island when they change.

use serde::Serialize;
use windows::core::PCWSTR;
use windows::Win32::Globalization::{GetLocaleInfoEx, LCIDToLocaleName, LOCALE_SLOCALIZEDDISPLAYNAME};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, GetKeyboardLayout, VK_CAPITAL};
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

#[derive(Clone, PartialEq, Serialize, Debug)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum KeyNotice {
    Caps { on: bool },
    Language { name: String },
}

/// What was last seen.
#[derive(Clone, Copy, PartialEq)]
pub struct Keys {
    caps: bool,
    /// The window you type in, and its language.
    typing: Option<(isize, u16)>,
}

fn language_name(id: u16) -> Option<String> {
    let mut locale = [0u16; 85];
    let mut name = [0u16; 128];
    unsafe {
        if LCIDToLocaleName(id as u32, Some(&mut locale), 0) == 0 {
            return None;
        }
        let len = GetLocaleInfoEx(PCWSTR(locale.as_ptr()), LOCALE_SLOCALIZEDDISPLAYNAME, Some(&mut name));
        (len > 1).then(|| String::from_utf16_lossy(&name[..len as usize - 1]))
    }
}

impl Keys {
    pub fn read() -> Keys {
        unsafe {
            let window = GetForegroundWindow();
            let layout = GetKeyboardLayout(GetWindowThreadProcessId(window, None)).0 as u32;
            Keys {
                caps: GetKeyState(VK_CAPITAL.0 as i32) & 1 != 0,
                // Consoles report none.
                typing: Some((window.0, layout as u16)).filter(|(w, id)| *w != 0 && *id != 0),
            }
        }
    }

    /// What to say about the step from `self` to `next`. Windows can keep a
    /// language per window, so only a change in the same one was your doing.
    pub fn news(self, next: Keys) -> Option<KeyNotice> {
        if self.caps != next.caps {
            return Some(KeyNotice::Caps { on: next.caps });
        }
        let ((window, was), (same, is)) = (self.typing?, next.typing?);
        (window == same && was != is).then(|| language_name(is)).flatten().map(|name| KeyNotice::Language { name })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_only_what_you_changed() {
        let at = |caps, window, id| Keys { caps, typing: Some((window, id)) };
        const ENGLISH: u16 = 0x0409;
        const HINDI: u16 = 0x0439;
        assert_eq!(at(false, 1, ENGLISH).news(at(false, 1, ENGLISH)), None);
        assert_eq!(at(false, 1, ENGLISH).news(at(true, 1, ENGLISH)), Some(KeyNotice::Caps { on: true }));
        assert_eq!(at(false, 1, ENGLISH).news(at(false, 2, HINDI)), None, "another window");
        assert!(matches!(at(false, 1, ENGLISH).news(at(false, 1, HINDI)), Some(KeyNotice::Language { name }) if !name.is_empty()));
        assert_eq!(at(false, 1, ENGLISH).news(Keys { caps: false, typing: None }), None);
    }
}
