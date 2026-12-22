// SPDX-License-Identifier: Apache-2.0
//! `deflate.ts`: a raw DEFLATE compressor (RFC 1951) and CRC-32.
//!
//! LZ77 with hash chains over the full 32 KiB window and lazy matching (the
//! parameters of zlib's levels), then Huffman coding in blocks of up to
//! `BLOCK_SYMBOLS` symbols. Each block is written as whichever of stored,
//! fixed-Huffman or dynamic-Huffman (RFC 1951 §3.2.7, length-limited
//! canonical codes) is smallest. The output is a pure function of the input
//! and the level, and is the TypeScript's output byte for byte: every choice
//! below (tie-breaks, block boundaries, the order symbols are sorted in) is
//! the TypeScript's.

use alloc::format;
use alloc::vec;
use alloc::vec::Vec;

use crate::errors::{OefError, Result};
use crate::json::number_to_string;

// ── CRC-32 ───────────────────────────────────────────────────────────

const CRC_TABLE: [u32; 256] = {
    let mut table = [0u32; 256];
    let mut n = 0;
    while n < 256 {
        let mut c = n as u32;
        let mut k = 0;
        while k < 8 {
            c = if c & 1 != 0 { 0xedb8_8320 ^ (c >> 1) } else { c >> 1 };
            k += 1;
        }
        table[n] = c;
        n += 1;
    }
    table
};

/// Below this many bytes the CRC goes a byte at a time; from it on, eight at
/// a time with tables built for the call (a few microseconds, and 7 KB that
/// the module does not have to carry).
const CRC_SLICING_MIN: usize = 4096;

/// CRC-32 (IEEE 802.3, the ZIP / zlib / PNG polynomial). The TypeScript's
/// `start` and `end` are a slice here.
pub fn crc32(data: &[u8]) -> u32 {
    let c = if data.len() < CRC_SLICING_MIN { crc32_bytes(0xffff_ffff, data) } else { crc32_slicing(0xffff_ffff, data) };
    c ^ 0xffff_ffff
}

fn crc32_bytes(mut c: u32, data: &[u8]) -> u32 {
    for &byte in data {
        c = CRC_TABLE[((c ^ u32::from(byte)) & 0xff) as usize] ^ (c >> 8);
    }
    c
}

/// Slicing-by-8: `t[k][n]` is the CRC register after byte n and k zero
/// bytes, so eight table lookups advance the register by eight bytes; the
/// same value as the bytewise loop.
fn crc32_slicing(mut c: u32, data: &[u8]) -> u32 {
    let mut t = [[0u32; 256]; 8];
    t[0] = CRC_TABLE;
    for n in 0..256 {
        let mut v = CRC_TABLE[n];
        for row in t.iter_mut().skip(1) {
            v = CRC_TABLE[(v & 0xff) as usize] ^ (v >> 8);
            row[n] = v;
        }
    }
    let mut words = data.chunks_exact(8);
    for w in &mut words {
        let lo = c ^ u32::from_le_bytes([w[0], w[1], w[2], w[3]]);
        let hi = u32::from_le_bytes([w[4], w[5], w[6], w[7]]);
        c = t[7][(lo & 0xff) as usize]
            ^ t[6][((lo >> 8) & 0xff) as usize]
            ^ t[5][((lo >> 16) & 0xff) as usize]
            ^ t[4][(lo >> 24) as usize]
            ^ t[3][(hi & 0xff) as usize]
            ^ t[2][((hi >> 8) & 0xff) as usize]
            ^ t[1][((hi >> 16) & 0xff) as usize]
            ^ t[0][(hi >> 24) as usize];
    }
    crc32_bytes(c, words.remainder())
}

// ── Options ──────────────────────────────────────────────────────────

/// The level `deflate_raw` uses when none is given.
pub const DEFAULT_DEFLATE_LEVEL: f64 = 9.0;

struct LevelConfig {
    /// Search a quarter as long once the previous match is at least this long.
    good: usize,
    /// Do not look for a longer match once the previous one is at least this long.
    lazy: usize,
    /// Stop searching once a match is at least this long.
    nice: usize,
    /// Hash chain links followed per search.
    chain: u32,
}

// zlib's configuration_table (deflate.c), levels 1-9. Every level uses lazy matching here.
const LEVELS: [LevelConfig; 10] = [
    LevelConfig { good: 0, lazy: 0, nice: 0, chain: 0 },
    LevelConfig { good: 4, lazy: 4, nice: 8, chain: 4 },
    LevelConfig { good: 4, lazy: 5, nice: 16, chain: 8 },
    LevelConfig { good: 4, lazy: 6, nice: 32, chain: 32 },
    LevelConfig { good: 4, lazy: 4, nice: 16, chain: 16 },
    LevelConfig { good: 8, lazy: 16, nice: 32, chain: 32 },
    LevelConfig { good: 8, lazy: 16, nice: 128, chain: 128 },
    LevelConfig { good: 8, lazy: 32, nice: 128, chain: 256 },
    LevelConfig { good: 32, lazy: 128, nice: 258, chain: 1024 },
    LevelConfig { good: 32, lazy: 258, nice: 258, chain: 4096 },
];

// ── Constants and tables (RFC 1951 §3.2.5) ───────────────────────────

const MIN_MATCH: usize = 3;
const MAX_MATCH: usize = 258;
const WINDOW: usize = 32768;
const WINDOW_MASK: usize = WINDOW - 1;
const HASH_BITS: u32 = 15;
const HASH_MASK: usize = (1 << HASH_BITS) - 1;
/// A 3-byte match this far back costs more than three literals (zlib's TOO_FAR).
const TOO_FAR: usize = 4096;
/// Symbols per block: zlib's literal buffer at memLevel 8, less one.
const BLOCK_SYMBOLS: usize = 16383;
const MAX_STORED: usize = 65535;

const LIT_CODES: usize = 286;
const DIST_CODES: usize = 30;
const CL_CODES: usize = 19;
const MAX_BITS: usize = 15;
const MAX_CL_BITS: usize = 7;
const END_OF_BLOCK: usize = 256;

const LEN_BASE: [u16; 29] = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA: [u8; 29] = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE: [u16; 30] = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA: [u8; 30] = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER: [usize; 19] = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

struct Tables {
    /// Match length (3..258) → literal/length symbol (257..285).
    length_symbol: [u16; MAX_MATCH + 1],
    /// Match length → its extra bits value.
    length_extra_value: [u16; MAX_MATCH + 1],
    /// Match length → number of extra bits.
    length_extra_bits: [u8; MAX_MATCH + 1],
    /// Distance (1..32768) → distance symbol (0..29).
    dist_symbol: Vec<u8>,
    fixed_lit_lengths: [u8; 288],
    fixed_lit_codes: [u16; 288],
    fixed_dist_lengths: [u8; DIST_CODES],
    fixed_dist_codes: [u16; DIST_CODES],
}

fn tables() -> Tables {
    let mut length_symbol = [0u16; MAX_MATCH + 1];
    let mut length_extra_value = [0u16; MAX_MATCH + 1];
    let mut length_extra_bits = [0u8; MAX_MATCH + 1];
    for len in MIN_MATCH..=MAX_MATCH {
        let mut i = LEN_BASE.len() - 1;
        while usize::from(LEN_BASE[i]) > len {
            i -= 1;
        }
        length_symbol[len] = (257 + i) as u16;
        length_extra_value[len] = (len - usize::from(LEN_BASE[i])) as u16;
        length_extra_bits[len] = LEN_EXTRA[i];
    }
    let mut dist_symbol = vec![0u8; WINDOW + 1];
    let mut i = 0;
    for (d, slot) in dist_symbol.iter_mut().enumerate().skip(1) {
        while i + 1 < DIST_BASE.len() && usize::from(DIST_BASE[i + 1]) <= d {
            i += 1;
        }
        *slot = i as u8;
    }
    let mut fixed_lit_lengths = [0u8; 288];
    fixed_lit_lengths[0..144].fill(8);
    fixed_lit_lengths[144..256].fill(9);
    fixed_lit_lengths[256..280].fill(7);
    fixed_lit_lengths[280..288].fill(8);
    let mut fixed_lit_codes = [0u16; 288];
    canonical_codes(&fixed_lit_lengths, &mut fixed_lit_codes);
    let fixed_dist_lengths = [5u8; DIST_CODES];
    let mut fixed_dist_codes = [0u16; DIST_CODES];
    canonical_codes(&fixed_dist_lengths, &mut fixed_dist_codes);
    Tables { length_symbol, length_extra_value, length_extra_bits, dist_symbol, fixed_lit_lengths, fixed_lit_codes, fixed_dist_lengths, fixed_dist_codes }
}

// ── Bit writer ───────────────────────────────────────────────────────

struct BitWriter {
    buf: Vec<u8>,
    /// Pending bits, fewer than 8 between calls.
    bit_buf: u32,
    bit_count: u32,
}

impl BitWriter {
    /// Write the low `count` (at most 16) bits of `value`, least significant first.
    fn put(&mut self, value: u32, count: u32) {
        let mut bb = self.bit_buf | (value << self.bit_count);
        let mut bc = self.bit_count + count;
        while bc >= 8 {
            self.buf.push(bb as u8);
            bb >>= 8;
            bc -= 8;
        }
        self.bit_buf = bb;
        self.bit_count = bc;
    }

    /// Pad to a byte boundary with zero bits.
    fn align(&mut self) {
        if self.bit_count > 0 {
            self.buf.push(self.bit_buf as u8);
            self.bit_buf = 0;
            self.bit_count = 0;
        }
    }
}

// ── Huffman codes ────────────────────────────────────────────────────

/// Canonical codes (RFC 1951 §3.2.2) for `lengths` (each at most 15),
/// bit-reversed so they can be written least significant bit first.
fn canonical_codes(lengths: &[u8], codes: &mut [u16]) {
    let mut bl_count = [0u16; MAX_BITS + 1];
    for &len in lengths {
        bl_count[usize::from(len) & 15] += 1;
    }
    bl_count[0] = 0;
    let mut next = [0u16; MAX_BITS + 1];
    let mut code: u32 = 0;
    for bits in 1..=MAX_BITS {
        code = (code + u32::from(bl_count[bits - 1])) << 1;
        next[bits] = code as u16;
    }
    for (sym, &len) in lengths.iter().enumerate() {
        let len = usize::from(len) & 15;
        if len == 0 {
            codes[sym] = 0;
            continue;
        }
        let mut c = next[len];
        next[len] = next[len].wrapping_add(1);
        let mut rev: u16 = 0;
        for _ in 0..len {
            rev = (rev << 1) | (c & 1);
            c >>= 1;
        }
        codes[sym] = rev;
    }
}

fn pow2(exponent: usize) -> f64 {
    let mut v = 1.0;
    for _ in 0..exponent {
        v *= 2.0;
    }
    v
}

/// Optimal prefix code lengths for `freq`, no longer than `max_bits`, into
/// `lengths` (one per frequency).
///
/// Code lengths come from Moffat and Katajainen's in-place algorithm over the
/// frequencies sorted ascending (ties by symbol, so the result is
/// deterministic). When the longest exceeds `max_bits`, the overflow is folded
/// into `max_bits` and the Kraft sum repaired by lengthening the longest code
/// shorter than the limit, as zlib and miniz do. At least two symbols always
/// get a code: some decoders refuse a code with a single symbol (zlib's
/// deflate makes the same guarantee).
fn build_lengths(freq: &[u32], max_bits: usize, lengths: &mut [u8]) {
    let count = freq.len();
    for len in lengths.iter_mut().take(count) {
        *len = 0;
    }
    // freq * 512 + symbol, exact in a double as the TypeScript holds it.
    let mut keys: Vec<u64> = Vec::with_capacity(count);
    for (s, &f) in freq.iter().enumerate() {
        if f > 0 {
            keys.push(u64::from(f) * 512 + s as u64);
        }
    }
    let used = keys.len();
    if used <= 1 {
        let s = if used == 1 { (keys[0] % 512) as usize } else { 0 };
        if let Some(slot) = lengths.get_mut(s) {
            *slot = 1;
        }
        if let Some(slot) = lengths.get_mut(usize::from(s == 0)) {
            *slot = 1;
        }
        return;
    }
    keys.sort_unstable();
    let syms: Vec<usize> = keys.iter().map(|key| (key % 512) as usize).collect();
    let mut a: Vec<u64> = syms.iter().map(|&s| u64::from(freq.get(s).copied().unwrap_or(0))).collect();

    // Moffat & Katajainen, "In-place calculation of minimum-redundancy codes" (1995).
    let n = used;
    a[0] += a[1];
    let mut root = 0usize;
    let mut leaf = 2usize;
    for next in 1..n - 1 {
        if leaf >= n || a[root] < a[leaf] {
            a[next] = a[root];
            a[root] = next as u64;
            root += 1;
        } else {
            a[next] = a[leaf];
            leaf += 1;
        }
        if leaf >= n || (root < next && a[root] < a[leaf]) {
            a[next] += a[root];
            a[root] = next as u64;
            root += 1;
        } else {
            a[next] += a[leaf];
            leaf += 1;
        }
    }
    a[n - 2] = 0;
    for next in (0..n.saturating_sub(2)).rev() {
        let parent = a[next] as usize;
        a[next] = a.get(parent).copied().unwrap_or(0) + 1;
    }
    let mut avbl: u64 = 1;
    let mut used_at_depth: u64 = 0;
    let mut depth: u64 = 0;
    let mut root = n as isize - 2;
    let mut next = n as isize - 1;
    while avbl > 0 {
        while root >= 0 && a[root as usize] == depth {
            used_at_depth += 1;
            root -= 1;
        }
        while avbl > used_at_depth {
            if next >= 0 {
                a[next as usize] = depth;
            }
            next -= 1;
            avbl -= 1;
        }
        avbl = 2 * used_at_depth;
        depth += 1;
        used_at_depth = 0;
    }

    // a[i] is now the length for the i-th least frequent symbol. Limit it.
    let mut num_codes = vec![0u32; max_bits.max(n) + 2];
    for &len in a.iter().take(n) {
        if let Some(slot) = num_codes.get_mut(len as usize) {
            *slot = slot.wrapping_add(1);
        }
    }
    for len in max_bits + 1..num_codes.len() {
        num_codes[max_bits] = num_codes[max_bits].wrapping_add(num_codes[len]);
        num_codes[len] = 0;
    }
    let mut total = 0.0f64;
    for len in (1..=max_bits).rev() {
        total += f64::from(num_codes[len]) * pow2(max_bits - len);
    }
    let full = pow2(max_bits);
    while total > full {
        num_codes[max_bits] = num_codes[max_bits].wrapping_sub(1);
        for len in (1..max_bits).rev() {
            if num_codes[len] > 0 {
                num_codes[len] -= 1;
                num_codes[len + 1] = num_codes[len + 1].wrapping_add(2);
                break;
            }
        }
        total -= 1.0;
    }
    // Shortest codes to the most frequent symbols.
    let mut j = n;
    'assign: for len in 1..=max_bits {
        for _ in 0..num_codes[len] {
            if j == 0 {
                break 'assign;
            }
            j -= 1;
            if let Some(slot) = lengths.get_mut(syms[j]) {
                *slot = len as u8;
            }
        }
    }
}

/// Prefix code lengths for symbol frequencies, none longer than `max_bits`
/// (the lengths `deflate_raw` uses, with `max_bits` 15; exported for tests).
pub fn huffman_code_lengths(freq: &[u32], max_bits: u8) -> Vec<u8> {
    let mut lengths = vec![0u8; freq.len()];
    build_lengths(freq, usize::from(max_bits), &mut lengths);
    lengths
}

// ── Blocks ───────────────────────────────────────────────────────────

/// Symbols of the block being collected, and their statistics.
struct BlockBuffer {
    /// Literal byte, or match length when `dist` is not 0.
    lit: Vec<u16>,
    /// Match distance, 0 for a literal.
    dist: Vec<u16>,
    lit_freq: [u32; LIT_CODES],
    dist_freq: [u32; DIST_CODES],
    count: usize,
    /// Extra bits of the block's lengths and distances.
    extra_bits: u64,
    /// First input byte of the block, and how many bytes its symbols cover.
    start: usize,
    bytes: usize,
}

impl BlockBuffer {
    fn reset(&mut self) {
        self.start += self.bytes;
        self.bytes = 0;
        self.count = 0;
        self.extra_bits = 0;
        self.lit_freq.fill(0);
        self.dist_freq.fill(0);
    }
}

/// Scratch space for writing dynamic blocks.
struct Scratch {
    lit_lengths: [u8; LIT_CODES],
    lit_codes: [u16; LIT_CODES],
    dist_lengths: [u8; DIST_CODES],
    dist_codes: [u16; DIST_CODES],
    all_lengths: [u8; LIT_CODES + DIST_CODES],
    rle_sym: [u8; LIT_CODES + DIST_CODES],
    rle_extra: [u8; LIT_CODES + DIST_CODES],
    cl_freq: [u32; CL_CODES],
    cl_lengths: [u8; CL_CODES],
    cl_codes: [u16; CL_CODES],
}

/// Run-length code `lengths` with the code length alphabet (RFC 1951 §3.2.7). Returns the number of symbols.
fn rle_code_lengths(lengths: &[u8], sym: &mut [u8], extra: &mut [u8]) -> usize {
    let total = lengths.len();
    let mut k = 0;
    let mut i = 0;
    while i < total {
        let v = lengths[i];
        let mut run = 1;
        while i + run < total && lengths[i + run] == v {
            run += 1;
        }
        i += run;
        if v == 0 {
            while run >= 11 {
                let r = run.min(138);
                sym[k] = 18;
                extra[k] = (r - 11) as u8;
                k += 1;
                run -= r;
            }
            if run >= 3 {
                sym[k] = 17;
                extra[k] = (run - 3) as u8;
                k += 1;
                run = 0;
            }
        } else {
            sym[k] = v;
            extra[k] = 0;
            k += 1;
            run -= 1;
            while run >= 3 {
                let r = run.min(6);
                sym[k] = 16;
                extra[k] = (r - 3) as u8;
                k += 1;
                run -= r;
            }
        }
        while run > 0 {
            sym[k] = v;
            extra[k] = 0;
            k += 1;
            run -= 1;
        }
    }
    k
}

fn sum_bits(freq: &[u32], lengths: &[u8]) -> u64 {
    freq.iter().zip(lengths).map(|(&f, &len)| u64::from(f) * u64::from(len)).sum()
}

/// Bits taken by stored blocks holding `len` bytes, starting `bit_count` bits into a byte.
fn stored_bits(len: usize, bit_count: u32) -> u64 {
    let chunks = len.div_ceil(MAX_STORED).max(1) as u64;
    let first_pad = u64::from((8 - ((bit_count + 3) & 7)) & 7);
    chunks * (3 + 32) + first_pad + (chunks - 1) * 5 + 8 * len as u64
}

fn write_stored(w: &mut BitWriter, data: &[u8], last: bool) {
    let mut rest = data;
    loop {
        let (chunk, after) = rest.split_at(rest.len().min(MAX_STORED));
        rest = after;
        w.put(u32::from(last && rest.is_empty()), 1);
        w.put(0, 2);
        w.align();
        let len = chunk.len() as u16;
        w.buf.extend_from_slice(&len.to_le_bytes());
        w.buf.extend_from_slice(&(!len).to_le_bytes());
        w.buf.extend_from_slice(chunk);
        if rest.is_empty() {
            break;
        }
    }
}

fn write_symbols(w: &mut BitWriter, t: &Tables, b: &BlockBuffer, lit_codes: &[u16], lit_lengths: &[u8], dist_codes: &[u16], dist_lengths: &[u8]) {
    for i in 0..b.count {
        let d = usize::from(b.dist[i]);
        if d == 0 {
            let c = usize::from(b.lit[i]);
            w.put(u32::from(lit_codes[c]), u32::from(lit_lengths[c]));
        } else {
            let len = usize::from(b.lit[i]);
            let ls = usize::from(t.length_symbol[len]);
            w.put(u32::from(lit_codes[ls]), u32::from(lit_lengths[ls]));
            let lb = t.length_extra_bits[len];
            if lb > 0 {
                w.put(u32::from(t.length_extra_value[len]), u32::from(lb));
            }
            let ds = usize::from(t.dist_symbol[d]);
            w.put(u32::from(dist_codes[ds]), u32::from(dist_lengths[ds]));
            let db = DIST_EXTRA[ds];
            if db > 0 {
                w.put((d - usize::from(DIST_BASE[ds])) as u32, u32::from(db));
            }
        }
    }
    w.put(u32::from(lit_codes[END_OF_BLOCK]), u32::from(lit_lengths[END_OF_BLOCK]));
}

/// Write the collected symbols as the smallest of a stored, fixed or dynamic block.
fn flush_block(w: &mut BitWriter, t: &Tables, s: &mut Scratch, data: &[u8], b: &mut BlockBuffer, last: bool) {
    b.lit_freq[END_OF_BLOCK] = 1;

    build_lengths(&b.lit_freq, MAX_BITS, &mut s.lit_lengths);
    build_lengths(&b.dist_freq, MAX_BITS, &mut s.dist_lengths);
    let mut hlit = LIT_CODES;
    while hlit > 257 && s.lit_lengths[hlit - 1] == 0 {
        hlit -= 1;
    }
    let mut hdist = DIST_CODES;
    while hdist > 1 && s.dist_lengths[hdist - 1] == 0 {
        hdist -= 1;
    }
    s.all_lengths[..hlit].copy_from_slice(&s.lit_lengths[..hlit]);
    s.all_lengths[hlit..hlit + hdist].copy_from_slice(&s.dist_lengths[..hdist]);
    let rle_count = rle_code_lengths(&s.all_lengths[..hlit + hdist], &mut s.rle_sym, &mut s.rle_extra);
    s.cl_freq.fill(0);
    let mut cl_extra_bits: u64 = 0;
    for &sym in &s.rle_sym[..rle_count] {
        s.cl_freq[usize::from(sym)] += 1;
        cl_extra_bits += match sym {
            16 => 2,
            17 => 3,
            18 => 7,
            _ => 0,
        };
    }
    build_lengths(&s.cl_freq, MAX_CL_BITS, &mut s.cl_lengths);
    let mut hclen = CL_CODES;
    while hclen > 4 && s.cl_lengths[CL_ORDER[hclen - 1]] == 0 {
        hclen -= 1;
    }

    let data_bits = b.extra_bits;
    let dynamic_bits = 3 + 5 + 5 + 4 + 3 * hclen as u64 + sum_bits(&s.cl_freq, &s.cl_lengths) + cl_extra_bits + sum_bits(&b.lit_freq, &s.lit_lengths) + sum_bits(&b.dist_freq, &s.dist_lengths) + data_bits;
    let fixed_bits = 3 + sum_bits(&b.lit_freq, &t.fixed_lit_lengths[..LIT_CODES]) + sum_bits(&b.dist_freq, &t.fixed_dist_lengths) + data_bits;
    let stored = stored_bits(b.bytes, w.bit_count);

    if stored < fixed_bits && stored < dynamic_bits {
        write_stored(w, &data[b.start..b.start + b.bytes], last);
    } else if fixed_bits <= dynamic_bits {
        w.put(u32::from(last), 1);
        w.put(1, 2);
        write_symbols(w, t, b, &t.fixed_lit_codes, &t.fixed_lit_lengths, &t.fixed_dist_codes, &t.fixed_dist_lengths);
    } else {
        canonical_codes(&s.lit_lengths, &mut s.lit_codes);
        canonical_codes(&s.dist_lengths, &mut s.dist_codes);
        canonical_codes(&s.cl_lengths, &mut s.cl_codes);
        w.put(u32::from(last), 1);
        w.put(2, 2);
        w.put((hlit - 257) as u32, 5);
        w.put((hdist - 1) as u32, 5);
        w.put((hclen - 4) as u32, 4);
        for &slot in CL_ORDER.iter().take(hclen) {
            w.put(u32::from(s.cl_lengths[slot]), 3);
        }
        for i in 0..rle_count {
            let sym = usize::from(s.rle_sym[i]);
            w.put(u32::from(s.cl_codes[sym]), u32::from(s.cl_lengths[sym]));
            match sym {
                16 => w.put(u32::from(s.rle_extra[i]), 2),
                17 => w.put(u32::from(s.rle_extra[i]), 3),
                18 => w.put(u32::from(s.rle_extra[i]), 7),
                _ => {}
            }
        }
        write_symbols(w, t, b, &s.lit_codes, &s.lit_lengths, &s.dist_codes, &s.dist_lengths);
    }
    b.reset();
}

// ── LZ77 ─────────────────────────────────────────────────────────────

/// The longest match for `pos` longer than `threshold`, following the hash
/// chain from `cand`: its length and distance, or `None` when there is none.
///
/// Every index is in range: a candidate is before `pos`, and a match is
/// compared no further than `max_len` bytes from `pos`.
fn longest_match(data: &[u8], prev: &[i32], pos: usize, mut cand: usize, threshold: usize, mut chain: u32, mut nice: usize) -> Option<(usize, usize)> {
    let max_len = MAX_MATCH.min(data.len() - pos);
    if max_len <= threshold {
        return None;
    }
    if nice > max_len {
        nice = max_len;
    }
    let limit = pos.saturating_sub(WINDOW);
    let mut best = threshold;
    let mut best_dist = 0;
    let mut scan_end1 = data[pos + best - 1];
    let mut scan_end = data[pos + best];
    let first = data[pos];
    let second = data[pos + 1];
    while cand >= limit && chain > 0 {
        chain -= 1;
        if data[cand + best] == scan_end && data[cand + best - 1] == scan_end1 && data[cand] == first && data[cand + 1] == second {
            let mut len = 2;
            while len < max_len && data[cand + len] == data[pos + len] {
                len += 1;
            }
            if len > best {
                best = len;
                best_dist = pos - cand;
                if len >= nice {
                    break;
                }
                scan_end1 = data[pos + best - 1];
                scan_end = data[pos + best];
            }
        }
        let next = prev[cand & WINDOW_MASK];
        // The end of the chain, or the slot was reused for a newer position.
        if next < 0 || next as usize >= cand {
            break;
        }
        cand = next as usize;
    }
    if best_dist == 0 {
        None
    } else {
        Some((best, best_dist))
    }
}

struct Deflater<'a> {
    data: &'a [u8],
    w: BitWriter,
    t: Tables,
    s: Scratch,
    b: BlockBuffer,
}

impl<'a> Deflater<'a> {
    fn literal(&mut self, byte: u8) {
        let b = &mut self.b;
        b.lit[b.count] = u16::from(byte);
        b.dist[b.count] = 0;
        b.count += 1;
        b.lit_freq[usize::from(byte)] += 1;
        b.bytes += 1;
        if b.count == BLOCK_SYMBOLS {
            flush_block(&mut self.w, &self.t, &mut self.s, self.data, &mut self.b, false);
        }
    }

    fn matched(&mut self, len: usize, dist: usize) {
        let b = &mut self.b;
        b.lit[b.count] = len as u16;
        b.dist[b.count] = dist as u16;
        b.count += 1;
        b.lit_freq[usize::from(self.t.length_symbol[len])] += 1;
        let ds = usize::from(self.t.dist_symbol[dist]);
        b.dist_freq[ds] += 1;
        b.extra_bits += u64::from(self.t.length_extra_bits[len]) + u64::from(DIST_EXTRA[ds]);
        b.bytes += len;
        if b.count == BLOCK_SYMBOLS {
            flush_block(&mut self.w, &self.t, &mut self.s, self.data, &mut self.b, false);
        }
    }
}

fn hash(data: &[u8], p: usize) -> usize {
    ((usize::from(data[p]) << 10) ^ (usize::from(data[p + 1]) << 5) ^ usize::from(data[p + 2])) & HASH_MASK
}

/// Raw DEFLATE (RFC 1951). Deterministic: the same input and level always
/// give the same bytes. `level` is 0 (store only) to 9 (smallest output),
/// with zlib's meaning; `None` is `DEFAULT_DEFLATE_LEVEL`. A level that is
/// not an integer from 0 to 9 is a `RangeError`.
pub fn deflate_raw(data: &[u8], level: Option<f64>) -> Result<Vec<u8>> {
    let level = level.unwrap_or(DEFAULT_DEFLATE_LEVEL);
    if !(level >= 0.0 && level <= 9.0 && level == (level as u8) as f64) {
        return Err(OefError::range(format!("Deflate level must be an integer from 0 to 9, not {}", number_to_string(level))));
    }
    let level = level as usize;
    let n = data.len();
    let mut w = BitWriter { buf: Vec::with_capacity(n / 3 + 64), bit_buf: 0, bit_count: 0 };
    if level == 0 {
        write_stored(&mut w, data, true);
        w.align();
        return Ok(w.buf);
    }
    let cfg = &LEVELS[level];
    let mut d = Deflater {
        data,
        w,
        t: tables(),
        s: Scratch {
            lit_lengths: [0; LIT_CODES],
            lit_codes: [0; LIT_CODES],
            dist_lengths: [0; DIST_CODES],
            dist_codes: [0; DIST_CODES],
            all_lengths: [0; LIT_CODES + DIST_CODES],
            rle_sym: [0; LIT_CODES + DIST_CODES],
            rle_extra: [0; LIT_CODES + DIST_CODES],
            cl_freq: [0; CL_CODES],
            cl_lengths: [0; CL_CODES],
            cl_codes: [0; CL_CODES],
        },
        b: BlockBuffer { lit: vec![0; BLOCK_SYMBOLS], dist: vec![0; BLOCK_SYMBOLS], lit_freq: [0; LIT_CODES], dist_freq: [0; DIST_CODES], count: 0, extra_bits: 0, start: 0, bytes: 0 },
    };
    let mut head = vec![-1i32; 1 << HASH_BITS];
    let mut prev = vec![-1i32; WINDOW];
    // One past the last position with three bytes to hash.
    let hashable_end = n.saturating_sub(MIN_MATCH - 1);

    let mut pos = 0usize;
    let mut match_length = MIN_MATCH - 1;
    let mut match_dist = 0usize;
    let mut available = false; // a literal at pos - 1 is waiting to be emitted
    while pos < n {
        let mut hash_head: i32 = -1;
        if pos < hashable_end {
            let h = hash(data, pos);
            hash_head = head[h];
            prev[pos & WINDOW_MASK] = hash_head;
            head[h] = pos as i32;
        }
        let prev_length = match_length;
        let prev_dist = match_dist;
        match_length = MIN_MATCH - 1;
        if hash_head >= 0 && prev_length < cfg.lazy && pos - hash_head as usize <= WINDOW {
            let chain = if prev_length >= cfg.good { cfg.chain >> 2 } else { cfg.chain };
            if let Some((len, dist)) = longest_match(data, &prev, pos, hash_head as usize, prev_length.max(MIN_MATCH - 1), chain, cfg.nice) {
                if len >= MIN_MATCH && !(len == MIN_MATCH && dist > TOO_FAR) {
                    match_length = len;
                    match_dist = dist;
                }
            }
        }
        if prev_length >= MIN_MATCH && match_length <= prev_length {
            // The match found at pos - 1 is at least as long: take it.
            d.matched(prev_length, prev_dist);
            let end = pos - 1 + prev_length;
            for p in pos + 1..end.min(hashable_end) {
                let h = hash(data, p);
                prev[p & WINDOW_MASK] = head[h];
                head[h] = p as i32;
            }
            pos = end;
            available = false;
            match_length = MIN_MATCH - 1;
        } else if available {
            d.literal(data[pos - 1]);
            pos += 1;
        } else {
            available = true;
            pos += 1;
        }
    }
    if available {
        d.literal(data[n - 1]);
    }
    flush_block(&mut d.w, &d.t, &mut d.s, data, &mut d.b, true);
    d.w.align();
    Ok(d.w.buf)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::inflate::inflate_raw;

    #[test]
    fn crc_of_check_string() {
        assert_eq!(crc32(b"123456789"), 0xcbf4_3926);
        assert_eq!(crc32(b""), 0);
    }

    /// Slicing-by-8 against the bytewise loop at every length and alignment.
    #[test]
    fn crc_matches_the_bytewise_loop() {
        let mut x = 99u32;
        let data: Vec<u8> = (0..20_000)
            .map(|_| {
                x = x.wrapping_mul(1_103_515_245).wrapping_add(12_345);
                (x >> 16) as u8
            })
            .collect();
        for start in 0..9 {
            for len in (0..300).chain([4095, 4096, 4097, 19_000]) {
                let d = &data[start..start + len];
                let bytewise = crc32_bytes(0xffff_ffff, d) ^ 0xffff_ffff;
                assert_eq!(crc32(d), bytewise);
                assert_eq!(crc32_slicing(0xffff_ffff, d) ^ 0xffff_ffff, bytewise);
            }
        }
    }
    #[test]
    fn round_trips_at_every_level() {
        let mut data = Vec::new();
        let mut x: u32 = 12345;
        for i in 0..200_000u32 {
            x = x.wrapping_mul(1_103_515_245).wrapping_add(12345);
            data.push(if i % 7 < 4 { (i % 251) as u8 } else { (x >> 16) as u8 % 16 });
        }
        for level in 0..=9 {
            let packed = deflate_raw(&data, Some(f64::from(level))).unwrap();
            assert_eq!(inflate_raw(&packed, f64::INFINITY, data.len()).unwrap(), data, "level {}", level);
        }
        assert_eq!(deflate_raw(b"", None).unwrap(), [0x03, 0x00]);
        assert_eq!(deflate_raw(b"", Some(0.0)).unwrap(), [0x01, 0x00, 0x00, 0xff, 0xff]);
        assert_eq!(deflate_raw(b"x", Some(9.5)).unwrap_err().message, "Deflate level must be an integer from 0 to 9, not 9.5");
        assert_eq!(huffman_code_lengths(&[1, 1, 2, 4, 8], 15), [4, 4, 3, 2, 1]);
        assert_eq!(huffman_code_lengths(&[0, 5], 15), [1, 1]);
    }
}
