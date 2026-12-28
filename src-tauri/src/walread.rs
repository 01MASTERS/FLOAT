//! Rows as they were written to a SQLite database, also those deleted since.
//!
//! In WAL mode SQLite appends every changed page to a "-wal" file and only
//! copies it back later, so a row that lived for a few milliseconds can still
//! be read afterwards. Both formats are fixed: https://sqlite.org/fileformat2.html
//!
//! shortcut: a row too long for its page (some 4,000 bytes) is left out; follow
//! its overflow pages if one is ever needed.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

const HEADER: u64 = 32;
const FRAME_HEADER: usize = 24;
const TABLE_LEAF: u8 = 0x0D;

#[derive(Debug, Clone, PartialEq)]
pub enum Cell {
    Null,
    Int(i64),
    /// Text, blobs, and numbers that aren't whole.
    Bytes(Vec<u8>),
}

impl Cell {
    pub fn int(&self) -> Option<i64> {
        if let Cell::Int(n) = self { Some(*n) } else { None }
    }

    pub fn text(&self) -> Option<&str> {
        if let Cell::Bytes(b) = self { std::str::from_utf8(b).ok() } else { None }
    }
}

pub struct WalReader {
    path: PathBuf,
    /// Changes whenever SQLite starts the file over.
    salts: [u8; 8],
    next: u64,
}

impl WalReader {
    /// Follows the log of `database` from here on.
    pub fn new(database: &Path) -> Self {
        let mut path = database.as_os_str().to_owned();
        path.push("-wal");
        let mut reader = Self { path: path.into(), salts: [0; 8], next: HEADER };
        reader.each_page(|_| {});
        reader
    }

    /// Every row in the table pages written since last time. One row can be in
    /// several, and rows of all tables are.
    pub fn rows(&mut self) -> Vec<Vec<Cell>> {
        let mut rows = Vec::new();
        self.each_page(|page| rows.extend(page_rows(page)));
        rows
    }

    fn each_page(&mut self, mut each: impl FnMut(&[u8])) -> Option<()> {
        let mut file = File::open(&self.path).ok()?;
        let mut header = [0u8; HEADER as usize];
        file.read_exact(&mut header).ok()?;
        let page_size = u32::from_be_bytes(header[8..12].try_into().unwrap()) as usize;
        if !(512..=65536).contains(&page_size) {
            return None;
        }
        if header[16..24] != self.salts {
            self.salts.copy_from_slice(&header[16..24]);
            self.next = HEADER;
        }
        file.seek(SeekFrom::Start(self.next)).ok()?;
        let mut frame = vec![0u8; FRAME_HEADER + page_size];
        // What follows the newest frame is left over from the last round.
        while file.read_exact(&mut frame).is_ok() && frame[8..16] == self.salts {
            self.next += frame.len() as u64;
            each(&frame[FRAME_HEADER..]);
        }
        Some(())
    }
}

fn page_rows(page: &[u8]) -> Vec<Vec<Cell>> {
    if page[0] != TABLE_LEAF {
        return Vec::new();
    }
    let count = u16::from_be_bytes([page[3], page[4]]) as usize;
    (0..count)
        .filter_map(|i| {
            let at = page.get(8 + i * 2..10 + i * 2)?;
            row(page.get(u16::from_be_bytes([at[0], at[1]]) as usize..)?, page.len())
        })
        .collect()
}

fn row(mut cell: &[u8], page_size: usize) -> Option<Vec<Cell>> {
    let length = varint(&mut cell)? as usize;
    let _rowid = varint(&mut cell)?;
    if length > page_size - 35 {
        return None;
    }
    let record = cell.get(..length)?;
    let mut types = record;
    let header = varint(&mut types)? as usize;
    let mut types = record.get(record.len() - types.len()..header)?;
    let mut body = record.get(header..)?;
    let mut cells = Vec::new();
    while !types.is_empty() {
        let kind = varint(&mut types)?;
        let size = match kind {
            0 | 8 | 9 => 0,
            1..=4 => kind as usize,
            5 => 6,
            6 | 7 => 8,
            _ => (kind.checked_sub(12)? / 2) as usize,
        };
        let value = body.get(..size)?;
        body = &body[size..];
        cells.push(match kind {
            0 => Cell::Null,
            8 | 9 => Cell::Int(kind as i64 - 8),
            // Big-endian, with the sign in the first byte.
            1..=6 => Cell::Int(value[1..].iter().fold(value[0] as i8 as i64, |n, b| n << 8 | *b as i64)),
            _ => Cell::Bytes(value.into()),
        });
    }
    Some(cells)
}

/// Seven bits a byte for as long as the top one is set; a ninth byte counts whole.
fn varint(bytes: &mut &[u8]) -> Option<u64> {
    let mut value = 0u64;
    for i in 0..9 {
        let (byte, rest) = bytes.split_first()?;
        *bytes = rest;
        if i == 8 {
            return Some(value << 8 | *byte as u64);
        }
        value = value << 7 | (byte & 0x7F) as u64;
        if byte & 0x80 == 0 {
            break;
        }
    }
    Some(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_rows_that_are_gone_again() {
        let dir = std::env::temp_dir().join(format!("float-wal-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("a.db");
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch("PRAGMA journal_mode = WAL; CREATE TABLE t (n INTEGER PRIMARY KEY, id INTEGER, at INTEGER, word TEXT, data BLOB); INSERT INTO t VALUES (1, 5, 6, 'before', NULL);").unwrap();
        let mut wal = WalReader::new(&path);
        assert!(wal.rows().is_empty(), "only what comes after");

        let long = "é".repeat(700);
        db.execute("INSERT INTO t (id, at, word, data) VALUES (-2, 134114760000000000, ?1, x'00ff')", [&long]).unwrap();
        db.execute("DELETE FROM t WHERE id = -2", []).unwrap();
        let rows = wal.rows();
        let gone = rows.iter().find(|r| r.get(3).and_then(Cell::text) == Some(&long)).expect("the deleted row");
        assert_eq!(gone[..3], [Cell::Null, Cell::Int(-2), Cell::Int(134_114_760_000_000_000)]);
        assert_eq!(gone[4], Cell::Bytes(vec![0, 255]));
        assert!(wal.rows().is_empty(), "each page once");

        // SQLite starts the file over after copying it back.
        db.execute_batch("PRAGMA wal_checkpoint(RESTART); INSERT INTO t (word) VALUES ('after');").unwrap();
        assert!(wal.rows().iter().any(|r| r.get(3).and_then(Cell::text) == Some("after")));
        // Too long for a page: left out, and in nobody's way.
        db.execute("INSERT INTO t (word) VALUES (?1)", ["x".repeat(9000)]).unwrap();
        assert!(wal.rows().iter().all(|r| r.get(3).and_then(Cell::text).is_none_or(|w| w.len() < 9000)));
        drop(db);
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(wal.rows().is_empty());
    }
}
