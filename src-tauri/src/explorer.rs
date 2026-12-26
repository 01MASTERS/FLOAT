//! Opening files, and showing them in their folder.

use std::ffi::OsString;
use std::os::windows::process::CommandExt;
use std::path::Path;

/// Explorer reads its command line its own way: the quotes go around the path
/// alone. Around the whole argument, which is where Rust puts them for a path
/// with a space, it gives up and opens Documents.
fn arguments(path: &Path, reveal: bool) -> OsString {
    let mut out = OsString::from(if reveal { "/select,\"" } else { "\"" });
    out.push(path);
    out.push("\"");
    out
}

/// Open a file or folder with its own app, or (`reveal`) select it in its folder.
pub fn show(path: &Path, reveal: bool) -> Result<(), String> {
    std::process::Command::new("explorer").raw_arg(arguments(path, reveal)).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_only_the_path() {
        let path = Path::new(r"C:\My files\a, b.txt");
        assert_eq!(arguments(path, true), r#"/select,"C:\My files\a, b.txt""#);
        assert_eq!(arguments(path, false), r#""C:\My files\a, b.txt""#);
    }
}
