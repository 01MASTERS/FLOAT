//! Which program something on the island came from, as its path, so its own
//! icon can be shown beside it (`appicon` renders one from a path).

use std::net::TcpStream;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::NetworkManagement::IpHelper::{GetExtendedTcpTable, MIB_TCPROW_OWNER_PID, TCP_TABLE_OWNER_PID_CONNECTIONS};
use windows::Win32::System::RestartManager::{
    RmEndSession, RmGetList, RmRegisterResources, RmStartSession, CCH_RM_SESSION_KEY, RM_PROCESS_INFO,
};

/// The program that has a file open: for a partial download, the browser.
/// Asks Windows' Restart Manager, which installers use to find who is in the way.
pub fn holder_of(file: &Path) -> Option<String> {
    let name: Vec<u16> = file.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut found = [RM_PROCESS_INFO::default(); 8];
    let mut count = found.len() as u32;
    unsafe {
        let mut session = 0;
        let mut key = [0u16; CCH_RM_SESSION_KEY as usize + 1];
        if RmStartSession(&mut session, 0, PWSTR(key.as_mut_ptr())) != 0 {
            return None;
        }
        let (mut needed, mut reasons) = (0, 0);
        let ok = RmRegisterResources(session, Some(&[PCWSTR(name.as_ptr())]), None, None) == 0
            && RmGetList(session, &mut needed, &mut count, Some(found.as_mut_ptr()), &mut reasons) == 0;
        RmEndSession(session);
        if !ok {
            return None;
        }
    }
    found[..count as usize]
        .iter()
        .filter_map(|p| crate::media::process_path(p.Process.dwProcessId))
        // The virus scanner reads along with every download.
        .find(|path| !path.to_lowercase().ends_with("msmpeng.exe"))
}

/// The program on this PC at the other end of a local connection.
pub fn peer_of(stream: &TcpStream) -> Option<String> {
    let port = stream.peer_addr().ok()?.port();
    let ours = stream.local_addr().ok()?.port();
    const AF_INET: u32 = 2;
    // u32s, for the table's alignment. Room to grow between the two calls.
    let mut size = 0u32;
    unsafe { GetExtendedTcpTable(None, &mut size, false, AF_INET, TCP_TABLE_OWNER_PID_CONNECTIONS, 0) };
    let mut table = vec![0u32; size as usize / 4 + 256];
    size = (table.len() * 4) as u32;
    let rows = unsafe {
        if GetExtendedTcpTable(Some(table.as_mut_ptr().cast()), &mut size, false, AF_INET, TCP_TABLE_OWNER_PID_CONNECTIONS, 0) != 0 {
            return None;
        }
        // A count, then that many rows.
        std::slice::from_raw_parts(table.as_ptr().add(1).cast::<MIB_TCPROW_OWNER_PID>(), table[0] as usize)
    };
    // Ports are kept in network order.
    let is = |kept: u32, port: u16| u16::from_be(kept as u16) == port;
    let row = rows.iter().find(|r| is(r.dwLocalPort, port) && is(r.dwRemotePort, ours))?;
    crate::media::process_path(row.dwOwningPid)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn is_us(path: Option<String>) -> bool {
        let us = std::env::current_exe().unwrap();
        path.is_some_and(|p| Path::new(&p).file_name() == us.file_name())
    }

    #[test]
    fn finds_who_has_a_file_open() {
        let file = std::env::temp_dir().join(format!("float-holder-{}.part", std::process::id()));
        let open = std::fs::File::create(&file).unwrap();
        assert!(is_us(holder_of(&file)));
        drop(open);
        std::fs::remove_file(&file).unwrap();
        assert_eq!(holder_of(&file), None);
    }

    #[test]
    fn finds_who_connected() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let _client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        assert!(is_us(peer_of(&listener.accept().unwrap().0)));
    }
}
