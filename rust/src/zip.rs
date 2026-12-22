// SPDX-License-Identifier: Apache-2.0
//! `zip.ts`: the ZIP writer and reader for OEF packages (SPEC.md §2.1, §12).
//!
//! The writer produces the restricted ZIP OEF requires: stored or deflated
//! entries, UTF-8 names (general purpose bit 11), no data descriptors, no
//! extra fields, no ZIP64, deterministic bytes. The reader works from the
//! central directory, accepts only stored and deflated entries, and refuses
//! encryption, ZIP64, multi-disk archives, unsafe or duplicate names,
//! overlapping entries and implausible sizes before it decompresses anything.

use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use crate::deflate::{crc32, deflate_raw};
use crate::errors::{OefError, Result};
use crate::inflate::inflate_raw;
use crate::json::number_to_string;
use crate::utf8::utf8_decode;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ZipCompression {
    Store,
    Deflate,
}

const SIG_LOCAL: u32 = 0x0403_4b50;
const SIG_CENTRAL: u32 = 0x0201_4b50;
const SIG_EOCD: u32 = 0x0605_4b50;
const SIG_ZIP64_LOCATOR: u32 = 0x0706_4b50;

const FLAG_ENCRYPTED: u32 = 0x0001;
const FLAG_STRONG_ENCRYPTION: u32 = 0x0040;
const FLAG_UTF8: u16 = 0x0800;
const FLAG_MASKED_HEADERS: u32 = 0x2000;

const MAX_U16: u64 = 0xffff;
const MAX_U32: u64 = 0xffff_ffff;

// ── Names ────────────────────────────────────────────────────────────

/// Why `name` is not a safe OEF entry name (SPEC.md §2.1), or `None` when it
/// is. Names use `/`, must not start with `/`, and must not contain a `.` or
/// `..` segment, a backslash or a NUL. A trailing `/` marks a directory.
pub fn zip_name_problem(name: &str) -> Option<String> {
    if name.is_empty() {
        return Some(String::from("is empty"));
    }
    if name.starts_with('/') {
        return Some(String::from("starts with \"/\""));
    }
    if name.contains('\\') {
        return Some(String::from("contains a backslash"));
    }
    if name.contains('\0') {
        return Some(String::from("contains a NUL character"));
    }
    let trimmed = name.strip_suffix('/').unwrap_or(name);
    for segment in trimmed.split('/') {
        if segment == "." || segment == ".." {
            return Some(format!("contains a \"{}\" segment", segment));
        }
    }
    None
}

// ── DOS date and time ────────────────────────────────────────────────

/// DOS date and time words.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DosDateTime {
    pub date: u16,
    pub time: u16,
}

/// 1980-01-01 00:00:00, the earliest DOS timestamp.
pub const DOS_EPOCH: DosDateTime = DosDateTime { date: (1 << 5) | 1, time: 0 };

/// DOS date and time words for a time in milliseconds since 1970-01-01 UTC
/// (what `Date.getTime()` gives), from its UTC fields; `None` (the
/// TypeScript's `undefined`) is the DOS epoch. Dates before 1980 become the
/// DOS epoch; dates after 2107 are clamped to the last DOS second. A time
/// that is not a date (NaN, or beyond what a JavaScript `Date` holds) is a
/// `ZipError`, with the message the TypeScript gives that number.
pub fn dos_date_time(when: Option<f64>) -> Result<DosDateTime> {
    let ms = match when {
        None => return Ok(DOS_EPOCH),
        Some(ms) => ms,
    };
    // `new Date(ms)`: out of range is an invalid date, a fraction is dropped.
    if !(ms.is_finite() && ms >= -8.64e15 && ms <= 8.64e15) {
        return Err(OefError::zip(format!("Invalid ZIP modification date: {}", number_to_string(ms))));
    }
    let ms = ms as i64;
    let days = ms.div_euclid(86_400_000);
    let in_day = ms.rem_euclid(86_400_000);
    // Days since 1970-01-01 to a proleptic Gregorian date.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z.rem_euclid(146_097);
    let year_of_era = (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let mp = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    if year < 1980 {
        return Ok(DOS_EPOCH);
    }
    if year > 2107 {
        return Ok(DosDateTime { date: (127 << 9) | (12 << 5) | 31, time: (23 << 11) | (59 << 5) | 29 });
    }
    let hours = in_day / 3_600_000;
    let minutes = in_day / 60_000 % 60;
    let seconds = in_day / 1000 % 60;
    Ok(DosDateTime {
        date: (((year - 1980) << 9) | (month << 5) | day) as u16,
        time: ((hours << 11) | (minutes << 5) | (seconds >> 1)) as u16,
    })
}

// ── Writer ───────────────────────────────────────────────────────────

#[derive(Clone, Copy, Debug)]
pub struct ZipWriteEntry<'a> {
    /// Entry name: `/`-separated, safe (see `zip_name_problem`).
    pub name: &'a str,
    pub data: &'a [u8],
    /// Overrides `ZipWriteOptions::compression` for this entry.
    pub compression: Option<ZipCompression>,
}

#[derive(Clone, Copy, Debug)]
pub struct ZipWriteOptions {
    /// Default method for entries that do not choose one. Default `Deflate`.
    pub compression: ZipCompression,
    /// Modification time written on every entry, in milliseconds since
    /// 1970-01-01 UTC. Default (`None`) 1980-01-01 00:00, the DOS epoch.
    pub modified: Option<f64>,
    /// Store a `Deflate` entry instead when deflating does not make it
    /// smaller. Default true.
    pub store_if_larger: bool,
    /// DEFLATE level for deflated entries (`deflate_raw`). Default (`None`) 9.
    pub level: Option<f64>,
}

impl Default for ZipWriteOptions {
    fn default() -> Self {
        ZipWriteOptions { compression: ZipCompression::Deflate, modified: None, store_if_larger: true, level: None }
    }
}

struct PreparedEntry<'a> {
    name: &'a [u8],
    method: u16,
    crc: u32,
    size: usize,
    deflated: Option<Vec<u8>>,
    data: &'a [u8],
    is_directory: bool,
    offset: u64,
}

impl<'a> PreparedEntry<'a> {
    fn payload(&self) -> &[u8] {
        match &self.deflated {
            Some(deflated) => deflated,
            None => self.data,
        }
    }
}

/// `name.slice(0, 40)`: the first 40 UTF-16 code units. (A surrogate pair cut
/// in half by the slice is left out whole.)
fn first_units(name: &str, units: usize) -> &str {
    let mut seen = 0;
    for (at, c) in name.char_indices() {
        seen += c.len_utf16();
        if seen > units {
            return &name[..at];
        }
    }
    name
}

fn put16(out: &mut Vec<u8>, v: u16) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn put32(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes());
}

/// Write a ZIP archive. Entries are written in the order given; the same
/// input always gives the same bytes.
pub fn write_zip(entries: &[ZipWriteEntry<'_>], options: &ZipWriteOptions) -> Result<Vec<u8>> {
    if entries.len() as u64 >= MAX_U16 {
        return Err(OefError::zip(format!("Too many entries ({}); OEF archives hold at most 65534 (SPEC.md §2.1)", entries.len())));
    }
    let DosDateTime { date, time } = dos_date_time(options.modified)?;
    let mut seen: BTreeMap<&str, ()> = BTreeMap::new();
    let mut prepared: Vec<PreparedEntry<'_>> = Vec::with_capacity(entries.len());
    let mut offset: u64 = 0;

    for entry in entries {
        if let Some(problem) = zip_name_problem(entry.name) {
            return Err(OefError::zip(format!("Entry name \"{}\" {}", entry.name, problem)));
        }
        if seen.insert(entry.name, ()).is_some() {
            return Err(OefError::zip(format!("Duplicate entry name \"{}\"", entry.name)));
        }
        let is_directory = entry.name.ends_with('/');
        if is_directory && !entry.data.is_empty() {
            return Err(OefError::zip(format!("Directory entry \"{}\" has data", entry.name)));
        }

        let name = entry.name.as_bytes();
        if name.len() as u64 > MAX_U16 {
            return Err(OefError::zip(format!("Entry name \"{}…\" is too long", first_units(entry.name, 40))));
        }
        let size = entry.data.len();
        let mut method = 0;
        let mut deflated = None;
        if entry.compression.unwrap_or(options.compression) == ZipCompression::Deflate && size > 0 {
            let packed = deflate_raw(entry.data, options.level)?;
            if !options.store_if_larger || packed.len() < size {
                method = 8;
                deflated = Some(packed);
            }
        }
        let payload_len = deflated.as_ref().map_or(size, Vec::len) as u64;
        if size as u64 >= MAX_U32 || payload_len >= MAX_U32 {
            return Err(OefError::zip(format!("Entry \"{}\" is too large for a ZIP without ZIP64", entry.name)));
        }
        prepared.push(PreparedEntry { name, method, crc: crc32(entry.data), size, deflated, data: entry.data, is_directory, offset });
        offset += 30 + name.len() as u64 + payload_len;
        if offset >= MAX_U32 {
            return Err(OefError::zip("Archive is too large for a ZIP without ZIP64"));
        }
    }

    let cd_offset = offset;
    let cd_size: u64 = prepared.iter().map(|p| 46 + p.name.len() as u64).sum();
    if cd_offset + cd_size + 22 >= MAX_U32 {
        return Err(OefError::zip("Archive is too large for a ZIP without ZIP64"));
    }

    let mut out: Vec<u8> = Vec::with_capacity((cd_offset + cd_size + 22) as usize);
    for p in &prepared {
        let version_needed = if p.method == 8 || p.is_directory { 20 } else { 10 };
        put32(&mut out, SIG_LOCAL);
        put16(&mut out, version_needed);
        put16(&mut out, FLAG_UTF8);
        put16(&mut out, p.method);
        put16(&mut out, time);
        put16(&mut out, date);
        put32(&mut out, p.crc);
        put32(&mut out, p.payload().len() as u32);
        put32(&mut out, p.size as u32);
        put16(&mut out, p.name.len() as u16);
        put16(&mut out, 0);
        out.extend_from_slice(p.name);
        out.extend_from_slice(p.payload());
    }

    for p in &prepared {
        let version_needed = if p.method == 8 || p.is_directory { 20 } else { 10 };
        put32(&mut out, SIG_CENTRAL);
        put16(&mut out, (3 << 8) | 20); // made by: Unix, 2.0 (so the mode bits below apply)
        put16(&mut out, version_needed);
        put16(&mut out, FLAG_UTF8);
        put16(&mut out, p.method);
        put16(&mut out, time);
        put16(&mut out, date);
        put32(&mut out, p.crc);
        put32(&mut out, p.payload().len() as u32);
        put32(&mut out, p.size as u32);
        put16(&mut out, p.name.len() as u16);
        put16(&mut out, 0); // extra
        put16(&mut out, 0); // comment
        put16(&mut out, 0); // disk
        put16(&mut out, 0); // internal attributes
        let mode: u32 = if p.is_directory { 0o40755 } else { 0o100644 };
        put32(&mut out, (mode << 16) | if p.is_directory { 0x10 } else { 0 });
        put32(&mut out, p.offset as u32);
        out.extend_from_slice(p.name);
    }

    put32(&mut out, SIG_EOCD);
    put16(&mut out, 0);
    put16(&mut out, 0);
    put16(&mut out, prepared.len() as u16);
    put16(&mut out, prepared.len() as u16);
    put32(&mut out, cd_size as u32);
    put32(&mut out, cd_offset as u32);
    put16(&mut out, 0);
    Ok(out)
}

// ── Reader ───────────────────────────────────────────────────────────

const MIB: f64 = 1024.0 * 1024.0;

/// The reader's limits. They are numbers as JavaScript has them: a limit may
/// be `f64::INFINITY`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ZipReadOptions {
    /// Largest uncompressed entry accepted. Default 256 MiB.
    pub max_entry_size: f64,
    /// Largest total uncompressed size accepted. Default 1 GiB.
    pub max_total_size: f64,
    /// Largest uncompressed:compressed ratio accepted for large entries. Default 1000.
    pub max_compression_ratio: f64,
    /// Entries at or below this uncompressed size skip the ratio check. Default 1 MiB.
    pub ratio_check_threshold: f64,
    /// Most entries accepted. Default 65534: a count of 65535 is the ZIP64 marker (SPEC.md §2.1).
    pub max_entries: f64,
}

pub const DEFAULT_ZIP_LIMITS: ZipReadOptions = ZipReadOptions {
    max_entry_size: 256.0 * MIB,
    max_total_size: 1024.0 * MIB,
    max_compression_ratio: 1000.0,
    ratio_check_threshold: MIB,
    max_entries: 65534.0,
};

impl Default for ZipReadOptions {
    fn default() -> Self {
        DEFAULT_ZIP_LIMITS
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ZipEntryInfo {
    pub name: String,
    /// 0 (stored) or 8 (deflated).
    pub method: u16,
    /// General purpose bit flag.
    pub flags: u16,
    pub crc32: u32,
    pub compressed_size: u32,
    /// Uncompressed size, from the central directory.
    pub size: u32,
    pub is_directory: bool,
    /// Offset of the local file header.
    pub local_header_offset: u32,
    /// Length of the local header's extra field.
    pub local_extra_length: u16,
    /// Offset of the entry's data.
    pub data_offset: u64,
}

/// A ZIP archive, validated on construction. Entries are listed in central
/// directory order; `read` decompresses one and checks its size and CRC-32.
pub struct ZipReader<'a> {
    pub entries: Vec<ZipEntryInfo>,
    bytes: &'a [u8],
    by_name: BTreeMap<String, usize>,
}

impl<'a> ZipReader<'a> {
    pub fn new(bytes: &'a [u8], limits: &ZipReadOptions) -> Result<Self> {
        let entries = parse_archive(bytes, limits)?;
        let by_name = entries.iter().enumerate().map(|(i, e)| (e.name.clone(), i)).collect();
        Ok(ZipReader { entries, bytes, by_name })
    }

    pub fn has(&self, name: &str) -> bool {
        self.by_name.contains_key(name)
    }

    pub fn get(&self, name: &str) -> Option<&ZipEntryInfo> {
        self.by_name.get(name).and_then(|&i| self.entries.get(i))
    }

    /// The uncompressed bytes of the entry called `name`. A `ZipError` when
    /// it is missing or corrupt.
    pub fn read_name(&self, name: &str) -> Result<Vec<u8>> {
        match self.get(name) {
            Some(entry) => self.read(entry),
            None => Err(OefError::zip(format!("No entry named \"{}\"", name))),
        }
    }

    /// The entry's uncompressed bytes. A `ZipError` when it is corrupt.
    pub fn read(&self, entry: &ZipEntryInfo) -> Result<Vec<u8>> {
        read_entry(self.bytes, entry)
    }
}

/// `ZipReader.read` for an entry of the archive `bytes`.
pub fn read_entry(bytes: &[u8], entry: &ZipEntryInfo) -> Result<Vec<u8>> {
    if entry.is_directory {
        return Ok(Vec::new());
    }
    let start = usize::try_from(entry.data_offset).unwrap_or(usize::MAX).min(bytes.len());
    let end = start.saturating_add(entry.compressed_size as usize).min(bytes.len());
    let raw = &bytes[start..end];
    let data = if entry.method == 0 {
        raw.to_vec()
    } else {
        let data = inflate_raw(raw, f64::from(entry.size), entry.size as usize)
            .map_err(|e| OefError::zip(format!("Entry \"{}\" could not be decompressed: {}", entry.name, e.message)))?;
        if data.len() as u64 != u64::from(entry.size) {
            return Err(OefError::zip(format!("Entry \"{}\" decompressed to {} bytes, but the central directory says {}", entry.name, data.len(), entry.size)));
        }
        data
    };
    let crc = crc32(&data);
    if crc != entry.crc32 {
        return Err(OefError::zip(format!("Entry \"{}\" failed its CRC-32 check (expected 0x{:08x}, got 0x{:08x})", entry.name, entry.crc32, crc)));
    }
    Ok(data)
}

/// Every file entry (directories skipped) with its data, in central directory order.
pub fn read_zip(bytes: &[u8], limits: &ZipReadOptions) -> Result<Vec<(String, Vec<u8>)>> {
    let zip = ZipReader::new(bytes, limits)?;
    let mut out = Vec::new();
    for entry in zip.entries.iter().filter(|e| !e.is_directory) {
        out.push((entry.name.clone(), zip.read(entry)?));
    }
    Ok(out)
}

/// A `DataView` read past the end. The checks before each read rule it out;
/// this is what the TypeScript would throw if one did not.
fn out_of_bounds() -> OefError {
    OefError::range("Offset is outside the bounds of the DataView")
}

fn u16_at(bytes: &[u8], at: u64) -> Result<u32> {
    let at = usize::try_from(at).map_err(|_| out_of_bounds())?;
    match bytes.get(at..at.saturating_add(2)) {
        Some(b) => Ok(u32::from(u16::from_le_bytes([b[0], b[1]]))),
        None => Err(out_of_bounds()),
    }
}

fn u32_at(bytes: &[u8], at: u64) -> Result<u32> {
    let at = usize::try_from(at).map_err(|_| out_of_bounds())?;
    match bytes.get(at..at.saturating_add(4)) {
        Some(b) => Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]])),
        None => Err(out_of_bounds()),
    }
}

/// `bytes.subarray(start, end)`: clamped to the array.
fn subarray(bytes: &[u8], start: u64, end: u64) -> &[u8] {
    let len = bytes.len() as u64;
    let start = start.min(len) as usize;
    let end = end.min(len) as usize;
    if start <= end {
        &bytes[start..end]
    } else {
        &[]
    }
}

fn parse_archive(bytes: &[u8], limits: &ZipReadOptions) -> Result<Vec<ZipEntryInfo>> {
    let len = bytes.len() as u64;
    if len < 22 {
        return Err(OefError::zip("Not a ZIP archive: too short"));
    }

    // End of central directory: the record whose comment runs exactly to the end.
    let mut eocd: Option<u64> = None;
    let lowest = (len - 22).saturating_sub(MAX_U16);
    let mut i = len - 22;
    loop {
        if u32_at(bytes, i)? == SIG_EOCD && i + 22 + u64::from(u16_at(bytes, i + 20)?) == len {
            eocd = Some(i);
            break;
        }
        if i == lowest {
            break;
        }
        i -= 1;
    }
    let eocd = eocd.ok_or_else(|| OefError::zip("Not a ZIP archive, or truncated: end of central directory not found"))?;

    if eocd >= 20 && u32_at(bytes, eocd - 20)? == SIG_ZIP64_LOCATOR {
        return Err(OefError::zip("ZIP64 archives are not allowed in OEF 0.1"));
    }
    let disk_number = u16_at(bytes, eocd + 4)?;
    let cd_disk = u16_at(bytes, eocd + 6)?;
    let entries_on_disk = u64::from(u16_at(bytes, eocd + 8)?);
    let total_entries = u64::from(u16_at(bytes, eocd + 10)?);
    let cd_size = u64::from(u32_at(bytes, eocd + 12)?);
    let cd_offset = u64::from(u32_at(bytes, eocd + 16)?);
    if total_entries == MAX_U16 || entries_on_disk == MAX_U16 || cd_size == MAX_U32 || cd_offset == MAX_U32 {
        return Err(OefError::zip("ZIP64 archives are not allowed in OEF 0.1"));
    }
    if disk_number != 0 || cd_disk != 0 || entries_on_disk != total_entries {
        return Err(OefError::zip("Multi-disk (spanned or split) archives are not allowed"));
    }
    if total_entries as f64 > limits.max_entries {
        return Err(OefError::zip(format!("Archive has {} entries, more than the limit of {}", total_entries, number_to_string(limits.max_entries))));
    }
    if cd_offset + cd_size > eocd {
        return Err(OefError::zip("Central directory lies outside the archive (truncated?)"));
    }

    let mut entries: Vec<ZipEntryInfo> = Vec::new();
    let mut names: BTreeMap<String, ()> = BTreeMap::new();
    let mut total = 0.0f64;
    let mut pos = cd_offset;
    let cd_end = cd_offset + cd_size;

    for _ in 0..total_entries {
        if pos + 46 > cd_end {
            return Err(OefError::zip("Central directory is truncated"));
        }
        if u32_at(bytes, pos)? != SIG_CENTRAL {
            return Err(OefError::zip(format!("Bad central directory signature at offset {}", pos)));
        }
        let flags = u16_at(bytes, pos + 8)?;
        let method = u16_at(bytes, pos + 10)?;
        let crc = u32_at(bytes, pos + 16)?;
        let compressed_size = u64::from(u32_at(bytes, pos + 20)?);
        let size = u64::from(u32_at(bytes, pos + 24)?);
        let name_len = u64::from(u16_at(bytes, pos + 28)?);
        let extra_len = u64::from(u16_at(bytes, pos + 30)?);
        let comment_len = u64::from(u16_at(bytes, pos + 32)?);
        let disk_start = u16_at(bytes, pos + 34)?;
        let local_offset = u64::from(u32_at(bytes, pos + 42)?);
        let record_end = pos + 46 + name_len + extra_len + comment_len;
        if record_end > cd_end {
            return Err(OefError::zip("Central directory is truncated"));
        }

        let name_bytes = subarray(bytes, pos + 46, pos + 46 + name_len);
        let name = utf8_decode(name_bytes, true).map_err(|_| OefError::zip(format!("Entry name at offset {} is not valid UTF-8", pos)))?;
        let label = format!("Entry \"{}\"", name);

        if flags & (FLAG_ENCRYPTED | FLAG_STRONG_ENCRYPTION | FLAG_MASKED_HEADERS) != 0 {
            return Err(OefError::zip(format!("{} is encrypted; OEF packages must not be encrypted", label)));
        }
        if method != 0 && method != 8 {
            return Err(OefError::zip(format!("{} uses compression method {}; only stored (0) and deflate (8) are allowed", label, method)));
        }
        if disk_start != 0 {
            return Err(OefError::zip("Multi-disk (spanned or split) archives are not allowed"));
        }
        if compressed_size == MAX_U32 || size == MAX_U32 || local_offset == MAX_U32 {
            return Err(OefError::zip(format!("{} needs ZIP64, which is not allowed in OEF 0.1", label)));
        }
        check_extra_field(bytes, pos + 46 + name_len, extra_len, &label)?;

        if let Some(problem) = zip_name_problem(&name) {
            return Err(OefError::zip(format!("{} has an unsafe name: it {}", label, problem)));
        }
        if names.insert(name.clone(), ()).is_some() {
            return Err(OefError::zip(format!("Duplicate entry name \"{}\"", name)));
        }

        let is_directory = name.ends_with('/');
        if method == 0 && compressed_size != size {
            return Err(OefError::zip(format!("{} is stored but its compressed and uncompressed sizes differ", label)));
        }
        if size as f64 > limits.max_entry_size {
            return Err(OefError::zip(format!("{} is {} bytes uncompressed, more than the limit of {}", label, size, number_to_string(limits.max_entry_size))));
        }
        total += size as f64;
        if total > limits.max_total_size {
            return Err(OefError::zip(format!("Archive is more than {} bytes uncompressed", number_to_string(limits.max_total_size))));
        }
        if size as f64 > limits.ratio_check_threshold && size as f64 > compressed_size.max(1) as f64 * limits.max_compression_ratio {
            return Err(OefError::zip(format!("{} has an implausible compression ratio ({} bytes from {}); refusing a possible zip bomb", label, size, compressed_size)));
        }

        // Local header: must exist, agree with the central directory, and hold the data in bounds.
        if local_offset + 30 > cd_offset {
            return Err(OefError::zip(format!("{} local header lies outside the archive (truncated?)", label)));
        }
        if u32_at(bytes, local_offset)? != SIG_LOCAL {
            return Err(OefError::zip(format!("{} has a bad local header signature", label)));
        }
        let local_flags = u16_at(bytes, local_offset + 6)?;
        let local_method = u16_at(bytes, local_offset + 8)?;
        let local_name_len = u64::from(u16_at(bytes, local_offset + 26)?);
        let local_extra_len = u64::from(u16_at(bytes, local_offset + 28)?);
        if local_flags & (FLAG_ENCRYPTED | FLAG_STRONG_ENCRYPTION) != 0 {
            return Err(OefError::zip(format!("{} is encrypted; OEF packages must not be encrypted", label)));
        }
        if local_method != method {
            return Err(OefError::zip(format!("{}: local header and central directory disagree on the method", label)));
        }
        if local_name_len != name_len || subarray(bytes, local_offset + 30, local_offset + 30 + local_name_len) != name_bytes {
            return Err(OefError::zip(format!("{}: local header and central directory disagree on the name", label)));
        }
        let data_offset = local_offset + 30 + local_name_len + local_extra_len;
        if data_offset + compressed_size > cd_offset {
            return Err(OefError::zip(format!("{} data runs past the end of the archive (truncated?)", label)));
        }
        if local_extra_len > 0 {
            check_extra_field(bytes, local_offset + 30 + local_name_len, local_extra_len, &label)?;
        }

        entries.push(ZipEntryInfo {
            name,
            method: method as u16,
            flags: flags as u16,
            crc32: crc,
            compressed_size: compressed_size as u32,
            size: size as u32,
            is_directory,
            local_header_offset: local_offset as u32,
            local_extra_length: local_extra_len as u16,
            data_offset,
        });
        pos = record_end;
    }

    // Entries must not share bytes (overlapping entries are a zip bomb technique).
    let mut by_offset: Vec<&ZipEntryInfo> = entries.iter().collect();
    by_offset.sort_by_key(|e| e.local_header_offset);
    for pair in by_offset.windows(2) {
        let (prev, cur) = (pair[0], pair[1]);
        if prev.data_offset + u64::from(prev.compressed_size) > u64::from(cur.local_header_offset) {
            return Err(OefError::zip(format!("Entries \"{}\" and \"{}\" overlap", prev.name, cur.name)));
        }
    }
    Ok(entries)
}

/// Refuse ZIP64 and strong-encryption extra fields.
fn check_extra_field(bytes: &[u8], start: u64, length: u64, label: &str) -> Result<()> {
    let mut p = start;
    let end = start + length;
    while p + 4 <= end {
        let id = u16_at(bytes, p)?;
        let size = u64::from(u16_at(bytes, p + 2)?);
        if id == 0x0001 {
            return Err(OefError::zip(format!("{} has a ZIP64 extra field; ZIP64 is not allowed in OEF 0.1", label)));
        }
        if id == 0x0017 {
            return Err(OefError::zip(format!("{} has a strong encryption header; OEF packages must not be encrypted", label)));
        }
        p += 4 + size;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dos_dates() {
        assert_eq!(dos_date_time(None).unwrap(), DOS_EPOCH);
        // 2024-02-29T13:45:59Z
        let d = dos_date_time(Some(1_709_214_359_000.0)).unwrap();
        assert_eq!(d.date, ((2024 - 1980) << 9) | (2 << 5) | 29);
        assert_eq!(d.time, (13 << 11) | (45 << 5) | 29);
        assert_eq!(dos_date_time(Some(0.0)).unwrap(), DOS_EPOCH);
        assert_eq!(dos_date_time(Some(4_354_819_200_000.0)).unwrap().date, (127 << 9) | (12 << 5) | 31);
        assert!(dos_date_time(Some(f64::NAN)).is_err());
    }

    #[test]
    fn writes_and_reads_back() {
        let big = alloc::vec![7u8; 5000];
        let entries = [
            ZipWriteEntry { name: "mimetype", data: b"application/vnd.oef.design+zip", compression: Some(ZipCompression::Store) },
            ZipWriteEntry { name: "a/b.bin", data: &big, compression: None },
            ZipWriteEntry { name: "dir/", data: b"", compression: None },
            ZipWriteEntry { name: "tiny", data: b"x", compression: None },
        ];
        let bytes = write_zip(&entries, &ZipWriteOptions::default()).unwrap();
        let zip = ZipReader::new(&bytes, &DEFAULT_ZIP_LIMITS).unwrap();
        assert_eq!(zip.entries.len(), 4);
        assert_eq!(zip.get("a/b.bin").unwrap().method, 8);
        assert_eq!(zip.get("tiny").unwrap().method, 0);
        assert_eq!(zip.read_name("a/b.bin").unwrap(), big);
        assert_eq!(read_zip(&bytes, &DEFAULT_ZIP_LIMITS).unwrap().len(), 3);
        assert_eq!(zip.read_name("nope").unwrap_err().message, "No entry named \"nope\"");
        assert_eq!(zip_name_problem("a/../b").unwrap(), "contains a \"..\" segment");
        assert_eq!(zip_name_problem("a/./"), Some(String::from("contains a \".\" segment")));
        assert_eq!(zip_name_problem("a//b/"), None);
    }
}
